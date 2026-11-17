import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import http from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { buildAgentServer } from "../../src/agent-server/http.ts";
import { piAdapter } from "../../src/agent-server/pi-adapter.ts";
import { SessionManager } from "../../src/agent-server/session-manager.ts";
import { KeyStore } from "../../src/gateway/keys.ts";
import { UserStore } from "../../src/gateway/users.ts";
import { buildGateway } from "../../src/gateway/http.ts";
import { pickServer } from "../../src/gateway/route.ts";
import { paths } from "../../src/shared/paths.ts";

const TOKEN = "internal-secret";
const FAKE_PI = path.resolve(import.meta.dirname, "../fixtures/fake-pi.mjs");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const closers: (() => Promise<unknown>)[] = [];
const dirs: string[] = [];
after(async () => {
  for (const c of closers) await c().catch(() => {});
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const freePort = () => new Promise<number>((res) => {
  const s = net.createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); });
});

type Agent = { addr: string; mgr: SessionManager; hits: { n: number } };
type Pick = (profile: string, id: string | null, exclude: string[]) => Promise<string | null | undefined>;
async function mkEnv(opts: { maxActive?: number[]; pingMs?: number; pick?: (agents: Agent[]) => Pick } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "gw-test-"));
  dirs.push(root);
  const nfsRoot = path.join(root, "nfs"), logRoot = path.join(root, "logs");
  const p = paths(nfsRoot, logRoot);
  for (const name of ["p1", "p2"]) {
    mkdirSync(path.join(p.profileDir(name), "agent"), { recursive: true });
    writeFileSync(path.join(p.profileDir(name), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1", model: "internal/fake" }));
  }
  const keys = new KeyStore(path.join(p.authDir, "keys.json"));
  const issue = async (subject: string, extra: object = {}) => (await keys.issue({ subject, profiles: ["p1"], ...extra })).key;
  const k = {
    admin: await issue("root", { profiles: ["p1", "p2"], admin: true, canWriteBaseSession: true }),
    writer: await issue("wendy", { canWriteBaseSession: true }),
    alice: await issue("alice"),
    bob: await issue("bob"),
  };
  const agents: Agent[] = [];
  const ports = (await Promise.all((opts.maxActive ?? []).map(() => freePort()))).map(String).sort(); // string order == pickServer tie order
  for (const [i, maxActive] of (opts.maxActive ?? []).entries()) {
    const addr = `127.0.0.1:${ports[i]}`;
    const mgr = new SessionManager({
      nfsRoot, logRoot, serverId: `srv${i}`, addr, maxActive, localRunDir: path.join(root, `local${i}`),
      adapters: { pi: piAdapter }, cliPathFor: () => FAKE_PI, leaseTtlMs: 3000, renewMs: 300,
    });
    const app = buildAgentServer(mgr, TOKEN, { maxActive, ...(opts.pingMs ? { pingMs: opts.pingMs } : {}) });
    const hits = { n: 0 };
    app.addHook("onRequest", async () => { hits.n++; });
    await mgr.start();
    await app.listen({ port: Number(ports[i]), host: "127.0.0.1" });
    closers.push(async () => { await app.close(); await mgr.stop(); });
    agents.push({ addr, mgr, hits });
  }
  const gw = buildGateway({ nfsRoot, logRoot, internalToken: TOKEN, keys, users: new UserStore(path.join(p.authDir, "users.json"), []), ...(opts.pick ? { _pick: opts.pick(agents) } : {}) } as any);
  await gw.listen({ port: 0, host: "127.0.0.1" });
  closers.push(() => gw.close());
  const port = (gw.server.address() as net.AddressInfo).port;
  const call = (method: string, url: string, key?: string, body?: unknown) => new Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string; json: any }>((res, rej) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const r = http.request({ host: "127.0.0.1", port, method, path: url, headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...(data ? { "content-type": "application/json", "content-length": Buffer.byteLength(data) } : {}) } }, (m) => {
      let text = "";
      m.setEncoding("utf8").on("data", (c) => (text += c)).on("end", () => {
        let json: any; try { json = JSON.parse(text); } catch {}
        res({ status: m.statusCode!, headers: m.headers, text, json });
      });
    });
    r.on("error", rej);
    r.end(data);
  });
  const hitCount = () => agents.reduce((n, a) => n + a.hits.n, 0);
  return { p, keys, k, agents, call, port, hitCount, root, gw };
}
const sseEvents = (t: string) => t.split("\n\n").filter((b) => b.startsWith("data: ")).map((b) => JSON.parse(b.slice(6)));

test("키 없으면 401, 틀린 키도 401", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const a = await e.call("GET", "/v1/profiles");
  const b = await e.call("GET", "/v1/profiles", "ak_00000000_" + "A".repeat(43));
  const c = await e.call("GET", "/v1/profiles", "garbage");
  for (const r of [a, b, c]) { assert.equal(r.status, 401); assert.deepEqual(r.json, { error: "unauthorized" }); }
  assert.equal((await e.call("GET", "/v1/profiles", e.k.alice)).status, 200);
});

test("keys.json이 깨지면 503", async () => {
  const e = await mkEnv({ maxActive: [5] });
  assert.equal((await e.call("GET", "/v1/profiles", e.k.alice)).status, 200);
  writeFileSync(path.join(e.p.authDir, "keys.json"), "{not json at all");
  const r = await e.call("GET", "/v1/profiles", e.k.alice);
  assert.equal(r.status, 503);
  assert.deepEqual(r.json, { error: "key store unavailable" });
  assert.equal((await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1" })).status, 503);
});

test("권한 없는 프로파일의 세션 생성은 403", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const r = await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p2" });
  assert.equal(r.status, 403);
  assert.equal((await e.call("POST", "/v1/sessions", e.k.admin, { profile: "p2" })).status, 200);
});

test("프로파일 목록은 권한 있는 것만", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const a = await e.call("GET", "/v1/profiles", e.k.alice);
  assert.deepEqual(a.json, [{ name: "p1", agent: "pi", model: "internal/fake" }]);
  assert.deepEqual((await e.call("GET", "/v1/profiles", e.k.admin)).json.map((x: any) => x.name), ["p1", "p2"]);
});

test("세션 생성 → 메시지 → 이력", async () => {
  const e = await mkEnv({ maxActive: [5, 5] });
  const c = await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1", name: "mine" });
  assert.equal(c.status, 200);
  assert.equal(c.json.owner, "alice"); assert.equal(c.json.kind, "plain");
  const m = await e.call("POST", `/v1/sessions/p1/${c.json.id}/messages`, e.k.alice, { message: "hello", stream: false });
  assert.equal(m.status, 200);
  assert.deepEqual(m.json, { text: "echo: hello" });
  const h = await e.call("GET", `/v1/sessions/p1/${c.json.id}/messages`, e.k.alice);
  assert.equal(h.status, 200);
  assert.ok(JSON.stringify(h.json).includes("echo: hello"));
  const l = await e.call("GET", "/v1/sessions?profile=p1", e.k.alice);
  assert.deepEqual(l.json.map((s: any) => s.id), [c.json.id]);
  assert.equal((await e.call("POST", `/v1/sessions/p1/${c.json.id}/abort`, e.k.alice)).status, 204);
  assert.equal((await e.call("DELETE", `/v1/sessions/p1/${c.json.id}`, e.k.alice)).status, 204);
  assert.equal((await e.call("GET", `/v1/sessions/p1/${c.json.id}/messages`, e.k.alice)).status, 404);
});

test("stream 요청은 SSE로 text와 done을 받음", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const c = await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1" });
  const m = await e.call("POST", `/v1/sessions/p1/${c.json.id}/messages`, e.k.alice, { message: "hi", stream: true });
  assert.equal(m.status, 200);
  assert.match(String(m.headers["content-type"]), /^text\/event-stream/);
  const ev = sseEvents(m.text);
  assert.ok(ev.some((x) => x.type === "text"));
  assert.deepEqual(ev.at(-1), { type: "done", text: "echo: hi" });
});

test("stream이 아니면 JSON으로 text를 받고, 에이전트 오류는 502로 받음", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const c = await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1" });
  const ok = await e.call("POST", `/v1/sessions/p1/${c.json.id}/messages`, e.k.alice, { message: "x" });
  assert.deepEqual(ok.json, { text: "echo: x" });
  const bad = await e.call("POST", `/v1/sessions/p1/${c.json.id}/messages`, e.k.alice, { message: "__crash__" });
  assert.equal(bad.status, 502);
  assert.equal(typeof bad.json.error, "string");
  // the next request starts a fresh process from the session file
  assert.equal((await e.call("POST", `/v1/sessions/p1/${c.json.id}/messages`, e.k.alice, { message: "again" })).status, 200);
});

test("base 생성은 canWriteBaseSession 없으면 403", async () => {
  const e = await mkEnv({ maxActive: [5] });
  assert.equal((await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1", base: true, lot: "L1" })).status, 403);
  assert.equal((await e.call("POST", "/v1/sessions", e.k.writer, { profile: "p1", base: true })).status, 400);
  const r = await e.call("POST", "/v1/sessions", e.k.writer, { profile: "p1", base: true, lot: "L1" });
  assert.equal(r.status, 200);
  assert.equal(r.json.kind, "base");
});

async function baseWithHistory(e: Awaited<ReturnType<typeof mkEnv>>) {
  const b = await e.call("POST", "/v1/sessions", e.k.writer, { profile: "p1", base: true, lot: "L1" });
  const m = await e.call("POST", `/v1/sessions/p1/${b.json.id}/messages`, e.k.writer, { message: "base-q" });
  assert.equal(m.status, 200);
  return b.json.id as string;
}

test("base에 메시지 전송은 canWriteBaseSession 없으면 403, 복사와 이력 조회는 됨", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const id = await baseWithHistory(e);
  assert.equal((await e.call("POST", `/v1/sessions/p1/${id}/messages`, e.k.alice, { message: "no" })).status, 403);
  assert.equal((await e.call("POST", `/v1/sessions/p1/${id}/abort`, e.k.alice)).status, 403);
  assert.equal((await e.call("DELETE", `/v1/sessions/p1/${id}`, e.k.writer)).status, 403);
  assert.equal((await e.call("GET", `/v1/sessions/p1/${id}/messages`, e.k.alice)).status, 200);
  assert.equal((await e.call("POST", `/v1/sessions/p1/${id}/copy`, e.k.alice, {})).status, 200);
  assert.ok((await e.call("GET", "/v1/sessions?profile=p1", e.k.alice)).json.some((s: any) => s.id === id));
});

test("남의 복사본은 목록에 없고 조회는 403", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const c = await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1" });
  assert.deepEqual((await e.call("GET", "/v1/sessions?profile=p1", e.k.bob)).json, []);
  assert.equal((await e.call("GET", `/v1/sessions/p1/${c.json.id}/messages`, e.k.bob)).status, 403);
  assert.equal((await e.call("POST", `/v1/sessions/p1/${c.json.id}/messages`, e.k.bob, { message: "x" })).status, 403);
  assert.equal((await e.call("DELETE", `/v1/sessions/p1/${c.json.id}`, e.k.bob)).status, 403);
  assert.equal((await e.call("POST", `/v1/sessions/p1/${c.json.id}/copy`, e.k.bob, {})).status, 403);
  assert.equal((await e.call("GET", `/v1/sessions/p1/${c.json.id}/messages`, e.k.admin)).status, 200);
  assert.equal((await e.call("GET", "/v1/sessions/p1/nope/messages", e.k.alice)).status, 404);
});

test("복사본은 만든 사람 소유이고 원본 이력을 담고 있음", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const id = await baseWithHistory(e);
  const cp = await e.call("POST", `/v1/sessions/p1/${id}/copy`, e.k.alice, { name: "mine" });
  assert.equal(cp.status, 200);
  assert.equal(cp.json.owner, "alice"); assert.equal(cp.json.kind, "copy"); assert.equal(cp.json.source, id);
  const h = await e.call("GET", `/v1/sessions/p1/${cp.json.id}/messages`, e.k.alice);
  assert.ok(JSON.stringify(h.json).includes("base-q"));
});

test("세션을 잡은 서버가 아닌 쪽으로 가도 409를 따라가 성공", async () => {
  // Test seam: the first pick for a session goes to A even though B holds the lease.
  const e = await mkEnv({ maxActive: [5, 5], pick: (agents) => async (_p, id, ex) => (id && !ex.length ? agents[0].addr : undefined) });
  const c = await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1" });
  await e.agents[1].mgr.send("p1", c.json.id, "held-by-B"); // B now holds the lease with a live process
  const before = e.agents[0].hits.n;
  const r = await e.call("POST", `/v1/sessions/p1/${c.json.id}/messages`, e.k.alice, { message: "via-A" });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { text: "echo: via-A" });
  assert.ok(e.agents[0].hits.n > before, "request reached A first");
});

test("상한이 찬 서버를 건너뛰고 다른 서버로 감", async () => {
  const e = await mkEnv({ maxActive: [0, 5] });
  const c = await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1" });
  const before = e.agents[0].hits.n;
  const r = await e.call("POST", `/v1/sessions/p1/${c.json.id}/messages`, e.k.alice, { message: "x" });
  assert.equal(r.status, 200);
  assert.ok(e.agents[0].hits.n > before, "full server was tried first");
});

test("살아 있는 서버가 없으면 503", async () => {
  const e = await mkEnv({ maxActive: [] });
  const r = await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1" });
  assert.equal(r.status, 503);
  assert.deepEqual(r.json, { error: "no agent server available" });
});

test("pickServer: 오래된 서버 파일과 제외 목록은 건너뜀", async () => {
  const e = await mkEnv({ maxActive: [] });
  mkdirSync(e.p.serversDir, { recursive: true });
  const w = (n: string, addr: string, active: number, age: number) =>
    writeFileSync(path.join(e.p.serversDir, `${n}.json`), JSON.stringify({ addr, active, updatedAt: new Date(Date.now() - age).toISOString() }));
  w("a", "h:1", 0, 60_000); w("b", "h:2", 3, 0); w("c", "h:3", 1, 0);
  assert.equal(await pickServer(e.p, "p1", null), "h:3");
  assert.equal(await pickServer(e.p, "p1", null, ["h:3"]), "h:2");
  assert.equal(await pickServer(e.p, "p1", null, ["h:3", "h:2"]), null);
});

test("경로에 ..이 있으면 400", async () => {
  const e = await mkEnv({ maxActive: [5, 5] });
  const c = await e.call("POST", "/v1/sessions", e.k.admin, { profile: "p1" });
  assert.equal(e.hitCount() > 0, true, "hit counter works");
  const base = e.hitCount();
  const urls: [string, string, unknown?][] = [
    ["GET", "/v1/sessions/p1/../messages"], ["GET", "/v1/sessions/p1/%2e%2e/messages"], ["GET", "/v1/sessions/%2e%2e/x/messages"],
    ["DELETE", "/v1/sessions/p1/..%2f..%2fp2"], ["GET", "/v1/sessions/..%2fp2/x/messages"], ["POST", "/v1/sessions/p1/%2e%2e/abort"],
    ["POST", "/v1/sessions/p1/a..b/copy", {}], ["POST", "/v1/sessions/p1/%2e%2e/messages", { message: "x" }],
    ["GET", "/v1/sessions?profile=.."], ["GET", "/v1/sessions?profile=p1&lot=.."],
  ];
  for (const [m, u, b] of urls) {
    const r = await e.call(m, u, e.k.admin, b);
    assert.ok(r.status === 400 || r.status === 404, `${m} ${u} -> ${r.status}`); // 404 only if the router itself rejects the shape
  }
  for (const u of ["/v1/sessions/p1/%2e%2e/messages", `/v1/sessions/%2e%2e/${c.json.id}/messages`, "/v1/sessions?profile=.."]) {
    assert.equal((await e.call("GET", u, e.k.admin)).status, 400, u);
  }
  for (const body of [{ profile: ".." }, { profile: "p1", lot: "..", base: true }, { profile: "p1", lot: "a..b" }]) {
    assert.equal((await e.call("POST", "/v1/sessions", e.k.admin, body)).status, 400, JSON.stringify(body));
  }
  assert.equal(e.hitCount(), base, "no request reached an agent server");
});

test("SSE 도중 호출자가 끊어도 이력에 답이 남고 다음 요청이 처리됨", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const c = await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1" });
  const body = JSON.stringify({ message: "survive", stream: true });
  await new Promise<void>((res, rej) => {
    const r = http.request({ host: "127.0.0.1", port: e.port, method: "POST", path: `/v1/sessions/p1/${c.json.id}/messages`,
      headers: { authorization: `Bearer ${e.k.alice}`, "content-type": "application/json", "content-length": Buffer.byteLength(body) } }, (m) => {
      m.once("data", () => { r.destroy(); res(); });
    });
    r.on("error", () => {});
    r.end(body);
    setTimeout(() => rej(new Error("no data before timeout")), 10_000).unref();
  });
  let hist = "";
  for (let i = 0; i < 100 && !hist.includes("echo: survive"); i++) {
    await sleep(50);
    hist = (await e.call("GET", `/v1/sessions/p1/${c.json.id}/messages`, e.k.alice)).text;
  }
  assert.ok(hist.includes("echo: survive"), hist);
  const next = await e.call("POST", `/v1/sessions/p1/${c.json.id}/messages`, e.k.alice, { message: "next" });
  assert.equal(next.status, 200);
  assert.deepEqual(next.json, { text: "echo: next" });
});

test("관리자가 아닌 키로 /admin/keys는 403", async () => {
  const e = await mkEnv({ maxActive: [] });
  assert.equal((await e.call("GET", "/v1/admin/keys", e.k.alice)).status, 403);
  assert.equal((await e.call("POST", "/v1/admin/keys", e.k.alice, { subject: "x", profiles: [] })).status, 403);
  assert.equal((await e.call("DELETE", "/v1/admin/keys/abcd", e.k.alice)).status, 403);
  assert.equal((await e.call("GET", "/v1/admin/keys")).status, 401);
});

test("관리자가 발급한 키로 바로 호출 가능, 폐기 후 401", async () => {
  const e = await mkEnv({ maxActive: [] });
  const r = await e.call("POST", "/v1/admin/keys", e.k.admin, { subject: "carol", profiles: ["p1"] });
  assert.equal(r.status, 201);
  assert.match(r.json.key, /^ak_/);
  assert.equal((await e.call("GET", "/v1/profiles", r.json.key)).status, 200);
  const list = await e.call("GET", "/v1/admin/keys", e.k.admin);
  assert.ok(list.json.some((x: any) => x.id === r.json.id && x.subject === "carol"));
  assert.ok(!list.text.includes(r.json.key) && !list.text.includes("hash"));
  assert.equal((await e.call("POST", "/v1/admin/keys", e.k.admin, { subject: "x", profiles: [], bogus: 1 })).status, 400);
  assert.equal((await e.call("DELETE", `/v1/admin/keys/${r.json.id}`, e.k.admin)).status, 204);
  assert.equal((await e.call("GET", "/v1/profiles", r.json.key)).status, 401);
  assert.equal((await e.call("DELETE", `/v1/admin/keys/${r.json.id}`, e.k.admin)).status, 404);
});

test("issue-key 명령은 키를 한 번 출력하고 0으로 끝남", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "gw-cli-"));
  dirs.push(root);
  const main = path.resolve(import.meta.dirname, "../../src/gateway/main.ts");
  const r = spawnSync(process.execPath, [main, "issue-key", "--subject", "boot", "--profiles", "a,b", "--admin", "--base"], { env: { ...process.env, NFS_ROOT: root, LOG_ROOT: root }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const key = /ak_[0-9a-f]{8}_[A-Za-z0-9_-]{43}/.exec(r.stdout)![0];
  const caller = await new KeyStore(path.join(paths(root, root).authDir, "keys.json")).verify(key);
  assert.deepEqual(caller, { subject: "boot", profiles: ["a", "b"], admin: true, canWriteBaseSession: true });
  const bad = spawnSync(process.execPath, [main], { env: { PATH: process.env.PATH }, encoding: "utf8" });
  assert.notEqual(bad.status, 0);
});

const OWNER_SECRET = "10.9.8.7:4321";
// A fake "agent server" that reads the whole request, then either kills the socket or answers 409 with an internal address.
async function fakeAgent(mode: "reset" | "409" | "cut" | "sse-owner", ownerAddr?: string) {
  const hits = { n: 0 };
  const srv = http.createServer((req, res) => {
    hits.n++;
    req.resume();
    req.on("end", () => {
      if (mode === "reset") return req.socket.destroy();
      if (mode === "sse-owner") {
        const blk = `data: ${JSON.stringify({ type: "error", message: "x", status: 409, ownerAddr: OWNER_SECRET })}\n\n`;
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(": ping\n\n" + blk.slice(0, 30)); // the event is split across two chunks
        return void setTimeout(() => res.end(blk.slice(30)), 50);
      }
      if (mode === "cut") { res.writeHead(200, { "content-type": "text/event-stream" }); res.write('data: {"type":"text","delta":"x"}\n\n'); return void setTimeout(() => req.socket.destroy(), 50); }
      res.writeHead(409, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "owned elsewhere", ownerAddr: ownerAddr ?? `127.0.0.1:${(srv.address() as net.AddressInfo).port}` }));
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  closers.push(() => new Promise((r) => { srv.closeAllConnections(); srv.close(r); }));
  return { addr: `127.0.0.1:${(srv.address() as net.AddressInfo).port}`, hits };
}
const announce = (e: Awaited<ReturnType<typeof mkEnv>>, addr: string) => {
  mkdirSync(e.p.serversDir, { recursive: true });
  writeFileSync(path.join(e.p.serversDir, "fake.json"), JSON.stringify({ addr, active: -1, updatedAt: new Date().toISOString() }));
};

test("한글 subject 키로 세션을 만들면 meta.json의 owner가 그대로임", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const key = (await e.keys.issue({ subject: "홍길동", profiles: ["p1"] })).key;
  const c = await e.call("POST", "/v1/sessions", key, { profile: "p1" });
  assert.equal(c.status, 200, c.text);
  assert.equal(c.json.owner, "홍길동");
  const meta = JSON.parse(readFileSync(path.join(e.p.sessionDir("p1", c.json.id), "meta.json"), "utf8"));
  assert.equal(meta.owner, "홍길동");
  assert.equal((await e.call("POST", `/v1/sessions/p1/${c.json.id}/messages`, key, { message: "안녕" })).status, 200);
});

test("subject에 제어 문자가 있거나 길이가 맞지 않으면 발급 거부", async () => {
  const e = await mkEnv({ maxActive: [] });
  for (const subject of ["a\r\nb", "a\u0000b", "x".repeat(129), "a\u007fb"]) {
    assert.equal((await e.call("POST", "/v1/admin/keys", e.k.admin, { subject, profiles: [] })).status, 400, JSON.stringify(subject));
  }
  assert.equal((await e.call("POST", "/v1/admin/keys", e.k.admin, { subject: "x".repeat(128), profiles: [] })).status, 201);
  const main = path.resolve(import.meta.dirname, "../../src/gateway/main.ts");
  const r = spawnSync(process.execPath, [main, "issue-key", "--subject", "a\nb", "--profiles", "p1"], { env: { ...process.env, NFS_ROOT: e.root, LOG_ROOT: e.root }, encoding: "utf8" });
  assert.equal(r.status, 1);
});

test("요청을 보낸 뒤 연결이 끊기면 다른 서버로 다시 보내지 않고 502", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const c = await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1" });
  const f = await fakeAgent("reset");
  announce(e, f.addr);
  const before = e.hitCount();
  const r = await e.call("POST", `/v1/sessions/p1/${c.json.id}/messages`, e.k.alice, { message: "once" });
  assert.equal(r.status, 502);
  assert.deepEqual(r.json, { error: "agent server connection lost" });
  assert.equal(f.hits.n, 1);
  assert.equal(e.hitCount(), before, "the other server got nothing");
});

test("연결 거부면 다른 서버로 넘어감", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const c = await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1" });
  announce(e, `127.0.0.1:${await freePort()}`);
  assert.equal((await e.call("POST", `/v1/sessions/p1/${c.json.id}/messages`, e.k.alice, { message: "ok" })).status, 200);
});

test("공개 응답에는 내부 주소 ownerAddr가 없음", async () => {
  const e = await mkEnv({ maxActive: [] });
  const f = await fakeAgent("409");
  announce(e, f.addr);
  const made = await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1" });
  assert.equal(made.status, 503); // the owner answers 409 again after the one redirect
  assert.deepEqual(made.json, { error: "session owner unavailable, retry later" });
  assert.ok(!made.text.includes("ownerAddr") && !made.text.includes("127.0.0.1"), made.text);
});

// ---- final C1: exactly one terminal event ----
const SCHEMA = { type: "object", required: ["ok"], properties: { ok: { type: "boolean" } } };
function addProfile(e: Awaited<ReturnType<typeof mkEnv>>, name: string, extra: object) {
  mkdirSync(path.join(e.p.profileDir(name), "agent"), { recursive: true });
  writeFileSync(path.join(e.p.profileDir(name), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1", model: "internal/fake", ...extra }));
}
const mkSession = async (e: Awaited<ReturnType<typeof mkEnv>>, profile: string) => (await e.call("POST", "/v1/sessions", e.k.admin, { profile })).json.id as string;

test("C1: responseSchema 프로파일은 structured를 돌려줌", async () => {
  const e = await mkEnv({ maxActive: [5] });
  addProfile(e, "sch", { responseSchema: SCHEMA });
  const id = await mkSession(e, "sch");
  const r = await e.call("POST", `/v1/sessions/sch/${id}/messages`, e.k.admin, { message: "```json\n{\"ok\":true}\n```" });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.structured, { ok: true });
});

test("C1: 형식 재시도가 성공하면 두 번째(올바른) 답을 돌려줌", async () => {
  const e = await mkEnv({ maxActive: [5] });
  addProfile(e, "sch", { responseSchema: SCHEMA });
  const id = await mkSession(e, "sch");
  const r = await e.call("POST", `/v1/sessions/sch/${id}/messages`, e.k.admin, { message: "hi" });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json, { text: '{"ok":true}', structured: { ok: true } });
});

test("C1: 시간 초과는 504", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const id = await mkSession(e, "p1");
  const r = await e.call("POST", `/v1/sessions/p1/${id}/messages`, e.k.admin, { message: "__hang__", timeoutSec: 1 });
  assert.equal(r.status, 504, r.text);
  assert.match(r.json.error, /timed out/);
});

test("C1: 실행 중 세션이 삭제되면 503 session stopped", async () => {
  const e = await mkEnv({ maxActive: [5], pingMs: 100 });
  const id = await mkSession(e, "p1");
  const run = e.call("POST", `/v1/sessions/p1/${id}/messages`, e.k.admin, { message: "__hang__", timeoutSec: 60 });
  for (let i = 0; i < 100 && e.agents[0].mgr.activeCount === 0; i++) await sleep(50);
  assert.equal((await e.call("DELETE", `/v1/sessions/p1/${id}`, e.k.admin)).status, 204);
  const r = await run;
  assert.equal(r.status, 503, r.text);
  assert.equal(r.json.error, "session stopped");
});

test("C1: stream 호출자는 종료 이벤트를 정확히 하나만 받음", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const id = await mkSession(e, "p1");
  const ok = sseEvents((await e.call("POST", `/v1/sessions/p1/${id}/messages`, e.k.admin, { message: "hi", stream: true })).text);
  assert.equal(ok.filter((x) => x.type === "done" || x.type === "error").length, 1);
  const bad = sseEvents((await e.call("POST", `/v1/sessions/p1/${id}/messages`, e.k.admin, { message: "__modelerror__", stream: true })).text);
  assert.equal(bad.filter((x) => x.type === "done" || x.type === "error").length, 1);
  assert.equal(bad.at(-1).type, "error");
  assert.equal(bad.at(-1).status, 502);
});

test("M4: 스트림 도중 업스트림 연결이 끊기면 non-stream은 502 agent server connection lost", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const c = await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1" });
  announce(e, (await fakeAgent("cut")).addr);
  const r = await e.call("POST", `/v1/sessions/p1/${c.json.id}/messages`, e.k.alice, { message: "x" });
  assert.equal(r.status, 502);
  assert.deepEqual(r.json, { error: "agent server connection lost" });
});

test("I3: 감사 로그 한 줄에 profile과 id가 들어감", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const lines: any[] = [];
  (e.gw.log as any).info = (o: any) => lines.push(o);
  const id = (await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1", lot: "L9" })).json.id;
  assert.equal((await e.call("POST", `/v1/sessions/p1/${id}/messages`, e.k.alice, { message: "hi" })).status, 200);
  await e.call("GET", "/v1/sessions?profile=p1&lot=L9", e.k.alice);
  await e.call("GET", "/v1/sessions/p1/..%2fx/messages", e.k.alice); // rejected name: must not be logged
  await sleep(50);
  const msg = lines.find((l) => l.route === "/v1/sessions/:profile/:id/messages");
  assert.equal(msg.profile, "p1"); assert.equal(msg.id, id); assert.equal(msg.subject, "alice");
  const list = lines.find((l) => l.route === "/v1/sessions" && l.method === "GET");
  assert.equal(list.profile, "p1"); assert.equal(list.lot, "L9");
  const rejected = lines.find((l) => l.status === 400);
  assert.ok(rejected && rejected.profile === undefined && rejected.id === undefined, JSON.stringify(rejected));
});

test("I5: 소유 서버가 연결 불가이면 503, 주소는 어디에도 없음", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const c = await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1" });
  const dead = `127.0.0.1:${await freePort()}`;
  announce(e, (await fakeAgent("409", dead)).addr);
  const r = await e.call("POST", `/v1/sessions/p1/${c.json.id}/messages`, e.k.alice, { message: "x" });
  assert.equal(r.status, 503);
  assert.deepEqual(r.json, { error: "session owner unavailable, retry later" });
  assert.ok(!r.text.includes(dead));
});

test("I5: stream 호출자에게 가는 error 이벤트에서 ownerAddr가 빠지고 나머지는 그대로", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const c = await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1" });
  announce(e, (await fakeAgent("sse-owner")).addr);
  const r = await e.call("POST", `/v1/sessions/p1/${c.json.id}/messages`, e.k.alice, { message: "x", stream: true });
  assert.equal(r.status, 200);
  assert.ok(!r.text.includes(OWNER_SECRET) && !r.text.includes("ownerAddr"), r.text);
  assert.ok(r.text.startsWith(": ping\n\n"));
  assert.deepEqual(sseEvents(r.text), [{ type: "error", message: "x", status: 409 }]);
});

test("PUBLIC_URL이 http://인데 COOKIE_SECURE가 false가 아니면 기동 거부", () => {
  const root = mkdtempSync(path.join(tmpdir(), "gw-boot-"));
  dirs.push(root);
  const main = path.resolve(import.meta.dirname, "../../src/gateway/main.ts");
  const env = { PATH: process.env.PATH, NFS_ROOT: root, LOG_ROOT: root, INTERNAL_TOKEN: "t", PORT: "65535", COOKIE_SECRET: "x".repeat(40), PUBLIC_URL: "http://agent.corp:8080" };
  const r = spawnSync(process.execPath, [main], { env, encoding: "utf8", timeout: 20_000 });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /https.*COOKIE_SECURE=false/);
});
