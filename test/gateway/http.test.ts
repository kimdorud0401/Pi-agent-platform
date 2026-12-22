import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import http from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { KeyStore } from "../../src/gateway/keys.ts";
import { pickServer } from "../../src/gateway/route.ts";
import { acquireLease } from "../../src/shared/lease.ts";
import { paths } from "../../src/shared/paths.ts";
import { OWNER_SECRET, SCHEMA, addProfile, announce, dirs, fakeAgent, freePort, mkEnv, mkSession, sleep, sseEvents } from "./env.ts";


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
  assert.deepEqual(a.json, [{ name: "p1", agent: "pi", model: "internal/fake", models: ["internal/fake"] }]);
  assert.deepEqual((await e.call("GET", "/v1/profiles", e.k.admin)).json.map((x: any) => x.name), ["p1", "p2"]);
});

test("세션 생성 → 메시지 → 이력", async () => {
  const e = await mkEnv({ maxActive: [5, 5] });
  const c = await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1", name: "mine" });
  assert.equal(c.status, 200);
  assert.equal(c.json.owner, "alice"); assert.ok(!("kind" in c.json));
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
  const { at, ...done } = ev.at(-1);
  assert.ok(Math.abs(at - Date.now()) < 60_000); // the turn's end: a rating names its answer by it
  assert.deepEqual(done, { type: "done", text: "echo: hi", contextPct: 12.3, usage: { input: 100, output: 10 } }); // the chat badge's value reaches the browser
  // the gateway's caller is the usage line's subject, and the admin usage route sees it
  await e.agents[0].mgr._usageFlush();
  const u = await e.call("GET", "/v1/admin/usage?groupBy=subject", e.k.admin);
  assert.deepEqual(u.json.rows.map((r: any) => [r.key, r.turns]), [["alice", 1]]);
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

test("lot 세션은 일반 세션이고 base 필드는 400, 예전 base 세션은 소유자의 일반 세션으로 동작", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const r = await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1", lot: "L1" });
  assert.equal(r.status, 200);
  assert.equal(r.json.lot, "L1");
  assert.equal(r.json.owner, "alice");
  assert.ok(!("kind" in r.json) && r.json.id !== "lot-L1");
  assert.equal((await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1", lot: "L1", base: true })).status, 400);
  const dir = e.p.sessionDir("p1", "lot-L9");
  mkdirSync(path.join(dir, "pi"), { recursive: true });
  writeFileSync(path.join(dir, "meta.json"), JSON.stringify({ id: "lot-L9", profile: "p1", kind: "base", owner: "alice", lot: "L9", filesDir: "pi", createdAt: "2026-01-01T00:00:00.000Z", lastUsedAt: "2026-01-01T00:00:00.000Z" }));
  assert.ok((await e.call("GET", "/v1/sessions?profile=p1", e.k.alice)).json.some((s: any) => s.id === "lot-L9"));
  assert.deepEqual((await e.call("GET", "/v1/sessions?profile=p1", e.k.bob)).json, []);
  assert.equal((await e.call("DELETE", "/v1/sessions/p1/lot-L9", e.k.bob)).status, 403);
  assert.equal((await e.call("POST", "/v1/sessions/p1/lot-L9/copy", e.k.alice, {})).status, 404);
  assert.equal((await e.call("DELETE", "/v1/sessions/p1/lot-L9", e.k.alice)).status, 204);
});

test("남의 세션은 목록에 없고 조회는 403", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const c = await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1" });
  assert.deepEqual((await e.call("GET", "/v1/sessions?profile=p1", e.k.bob)).json, []);
  assert.equal((await e.call("GET", `/v1/sessions/p1/${c.json.id}/messages`, e.k.bob)).status, 403);
  assert.equal((await e.call("POST", `/v1/sessions/p1/${c.json.id}/messages`, e.k.bob, { message: "x" })).status, 403);
  assert.equal((await e.call("DELETE", `/v1/sessions/p1/${c.json.id}`, e.k.bob)).status, 403);
  assert.equal((await e.call("GET", `/v1/sessions/p1/${c.json.id}/messages`, e.k.admin)).status, 200);
  assert.equal((await e.call("GET", "/v1/sessions/p1/nope/messages", e.k.alice)).status, 404);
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

test("pickServer: 임대 주소가 servers/에 없거나 오래됐으면 따르지 않음", async () => {
  const e = await mkEnv({ maxActive: [] });
  mkdirSync(e.p.serversDir, { recursive: true });
  const w = (n: string, addr: string, active: number, age: number) =>
    writeFileSync(path.join(e.p.serversDir, `${n}.json`), JSON.stringify({ addr, active, updatedAt: new Date(Date.now() - age).toISOString() }));
  w("a", "h:2", 3, 0); w("b", "h:9", 0, 60_000); w("c", "h:3", 1, 0);
  // One session folder per lease: a second acquire by the same owner would only renew the first address.
  for (const [i, [addr, want]] of ([["evil:1", "h:3"], ["h:9", "h:3"], ["h:2", "h:2"]] as const).entries()) {
    const dir = e.p.sessionDir("p1", `s${i}`);
    mkdirSync(dir, { recursive: true });
    assert.ok(await acquireLease(path.join(dir, "lease.json"), "x", addr, 60_000));
    assert.equal(await pickServer(e.p, "p1", `s${i}`), want, addr);
  }
});

test("경로에 ..이 있으면 400", async () => {
  const e = await mkEnv({ maxActive: [5, 5] });
  const c = await e.call("POST", "/v1/sessions", e.k.admin, { profile: "p1" });
  assert.equal(e.hitCount() > 0, true, "hit counter works");
  const base = e.hitCount();
  const urls: [string, string, unknown?][] = [
    ["GET", "/v1/sessions/p1/../messages"], ["GET", "/v1/sessions/p1/%2e%2e/messages"], ["GET", "/v1/sessions/%2e%2e/x/messages"],
    ["DELETE", "/v1/sessions/p1/..%2f..%2fp2"], ["GET", "/v1/sessions/..%2fp2/x/messages"], ["POST", "/v1/sessions/p1/%2e%2e/abort"],
    ["POST", "/v1/sessions/p1/%2e%2e/messages", { message: "x" }],
    ["GET", "/v1/sessions?profile=.."], ["GET", "/v1/sessions?profile=p1&lot=.."],
  ];
  for (const [m, u, b] of urls) {
    const r = await e.call(m, u, e.k.admin, b);
    assert.ok(r.status === 400 || r.status === 404, `${m} ${u} -> ${r.status}`); // 404 only if the router itself rejects the shape
  }
  for (const u of ["/v1/sessions/p1/%2e%2e/messages", `/v1/sessions/%2e%2e/${c.json.id}/messages`, "/v1/sessions?profile=.."]) {
    assert.equal((await e.call("GET", u, e.k.admin)).status, 400, u);
  }
  for (const body of [{ profile: ".." }, { profile: "p1", lot: ".." }, { profile: "p1", lot: "a..b" }]) {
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
  const r = spawnSync(process.execPath, [main, "issue-key", "--subject", "boot", "--profiles", "a,b", "--admin"], { env: { ...process.env, NFS_ROOT: root, LOG_ROOT: root }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const key = /ak_[0-9a-f]{8}_[A-Za-z0-9_-]{43}/.exec(r.stdout)![0];
  const caller = await new KeyStore(path.join(paths(root, root).authDir, "keys.json")).verify(key);
  assert.deepEqual(caller, { subject: "boot", profiles: ["a", "b"], admin: true });
  const bad = spawnSync(process.execPath, [main], { env: { PATH: process.env.PATH }, encoding: "utf8" });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /^missing required environment variables: NFS_ROOT, LOG_ROOT, INTERNAL_TOKEN$/m); // die(), not a crash
  const rel = spawnSync(process.execPath, [main], { env: { PATH: process.env.PATH, NFS_ROOT: root, LOG_ROOT: path.join(root, "logs"), INTERNAL_TOKEN: "t", PORT: "65533", SCRIPT_ROOT: "rel/dir" }, encoding: "utf8", timeout: 20_000 });
  assert.equal(rel.status, 1);
  assert.match(rel.stderr, /^SCRIPT_ROOT: "rel\/dir" is not an absolute path$/m);
  const opt = spawnSync(process.execPath, [main, "issue-key", "--subject", "x", "--profiles", "a", "--base"], { env: { ...process.env, NFS_ROOT: root, LOG_ROOT: root }, encoding: "utf8" });
  assert.equal(opt.status, 1);
  assert.match(opt.stderr, /^usage: issue-key/);
});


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
  assert.equal(f.hits.n, 2, "the first request and the one redirect, no more");
  assert.ok(!made.text.includes("ownerAddr") && !made.text.includes("127.0.0.1"), made.text);
});

test("임대와 409가 가리키는 주소가 등록된 서버가 아니면 그 주소로 보내지 않음", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const id = await mkSession(e, "p1");
  const B = await fakeAgent("409"); // never announced to servers/
  assert.ok(await acquireLease(path.join(e.p.sessionDir("p1", id), "lease.json"), "evil", B.addr, 60_000));
  const r = await e.call("POST", `/v1/sessions/p1/${id}/messages`, e.k.admin, { message: "x" });
  assert.equal(r.status, 503);
  assert.deepEqual(r.json, { error: "session owner unavailable, retry later" });
  assert.equal(B.hits.n, 0, "the unregistered address got nothing");
});

test("에이전트 호출(X-Agent-Call): noWait는 쿼리로 가고, 넘겨받은 소유 서버의 409 busy는 503이 아닌 409 그대로", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const id = await mkSession(e, "p1");
  const busy = await fakeAgent("busy");
  const redirect = await fakeAgent("409", busy.addr);
  announce(e, redirect.addr);
  writeFileSync(path.join(e.p.serversDir, "busy.json"), JSON.stringify({ addr: busy.addr, active: -1, updatedAt: new Date().toISOString() }));
  assert.ok(await acquireLease(path.join(e.p.sessionDir("p1", id), "lease.json"), "r", redirect.addr, 60_000));
  const agent = { "x-agent-call": "1" };
  const r = await e.call("POST", `/v1/sessions/p1/${id}/messages`, e.k.admin, { message: "x" }, agent);
  assert.equal(r.status, 409, r.text);
  assert.match(r.json.error, /session is busy/);
  assert.equal((await e.call("GET", `/v1/sessions/p1/${id}/messages`, e.k.admin, undefined, agent)).status, 409);
  await e.call("POST", `/v1/sessions/p1/${id}/messages`, e.k.admin, { message: "y" });
  const u = `/internal/sessions/p1/${id}/messages`;
  assert.deepEqual(busy.hits.urls, [`${u}?noWait=1`, `${u}?noWait=1`, u], "only the agent calls carry noWait");
});

// ---- final C1: exactly one terminal event ----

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
  // First pick for the message: the fake, which points at a registered owner that refuses connections; any later pick falls
  // through to the real server, which would answer 200 if the gateway tried a non-owner after the redirect.
  let first: string | undefined;
  const e = await mkEnv({ maxActive: [5], pick: () => async (_p, id, ex) => (id && !ex.length ? first : undefined) });
  const c = await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1" });
  const dead = `127.0.0.1:${await freePort()}`;
  writeFileSync(path.join(e.p.serversDir, "dead.json"), JSON.stringify({ addr: dead, active: 99, updatedAt: new Date().toISOString() }));
  first = (await fakeAgent("409", dead)).addr;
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

test("BRIDGE_URL: 경로·질의·조각이 있거나 BRIDGE_SEND_TOKEN이 없거나 짧으면 기동 거부", () => {
  const root = mkdtempSync(path.join(tmpdir(), "gw-bridge-"));
  dirs.push(root);
  const main = path.resolve(import.meta.dirname, "../../src/gateway/main.ts");
  const token = "b".repeat(32);
  const cases: [Record<string, string>, RegExp][] = [
    ...["http://127.0.0.1:8083/x", "http://127.0.0.1:8083/?a=1", "http://127.0.0.1:8083#f", "ftp://127.0.0.1"].map((u): [Record<string, string>, RegExp] => [{ BRIDGE_URL: u, BRIDGE_SEND_TOKEN: token }, /^invalid BRIDGE_URL \(need http:\/\/ or https:\/\/ with no path, query or fragment\)$/m]),
    [{ BRIDGE_URL: "http://127.0.0.1:8083" }, /^BRIDGE_SEND_TOKEN is required when BRIDGE_URL is set$/m],
    [{ BRIDGE_URL: "http://127.0.0.1:8083/", BRIDGE_SEND_TOKEN: "short" }, /^BRIDGE_SEND_TOKEN must be at least 32 bytes$/m],
  ];
  for (const [extra, want] of cases) {
    const r = spawnSync(process.execPath, [main], { env: { PATH: process.env.PATH, NFS_ROOT: root, LOG_ROOT: root, INTERNAL_TOKEN: "t", PORT: "65534", ...extra }, encoding: "utf8", timeout: 20_000 });
    assert.equal(r.status, 1, JSON.stringify(extra));
    assert.match(r.stderr, want);
    assert.ok(!r.stderr.includes("127.0.0.1:8083"), "the address is not echoed");
  }
});

test("main.ts는 SCRIPT_ROOT를 관문 설정으로 넘겨, 그 안의 라이브러리 원본 저장을 422로 거절한다", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "gw-sroot-"));
  dirs.push(root);
  const scripts = path.join(root, "scripts");
  const { key } = await new KeyStore(path.join(paths(root, root).authDir, "keys.json")).issue({ subject: "boot", profiles: [], admin: true });
  const port = await freePort();
  const main = path.resolve(import.meta.dirname, "../../src/gateway/main.ts");
  const child = spawn(process.execPath, [main], { env: { PATH: process.env.PATH, NFS_ROOT: root, LOG_ROOT: path.join(root, "logs"), INTERNAL_TOKEN: "t", PORT: String(port), SCRIPT_ROOT: scripts }, stdio: "ignore" });
  try {
    const put = (source: string) => fetch(`http://127.0.0.1:${port}/v1/admin/library`, { method: "PUT", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ categories: [{ name: "s", source, description: "d" }] }) });
    let r: Response | undefined;
    for (let i = 0; i < 200 && !r; i++) r = await put(path.join(scripts, "b1")).catch(() => sleep(100).then(() => undefined));
    assert.equal(r!.status, 422);
    assert.equal((await put(path.join(root, "agent", "run_script", "b1"))).status, 200); // the given value replaces the default <NFS_ROOT>/agent/run_script
  } finally { child.kill("SIGKILL"); }
});

test("/v1/admin/servers: 살아 있는 서버는 ok, 응답 없는 등록 서버는 ok:false, 비관리자 403", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const dead = `127.0.0.1:${await freePort()}`;
  writeFileSync(path.join(e.p.serversDir, "dead.json"), JSON.stringify({ addr: dead, active: 0, updatedAt: new Date().toISOString() }));
  const r = await e.call("GET", "/v1/admin/servers", e.k.admin);
  assert.equal(r.status, 200);
  const by = (a: string) => r.json.find((s: any) => s.addr === a);
  assert.equal(r.json.length, 2);
  assert.deepEqual(by(e.agents[0].addr), { addr: e.agents[0].addr, active: 0, max: 5, ok: true });
  assert.deepEqual(by(dead), { addr: dead, active: 0, max: null, ok: false });
  assert.equal((await e.call("GET", "/v1/admin/servers", e.k.alice)).status, 403);
  // skillLibraryError passes through only as an error code
  for (const [v, want] of [["EACCES", { skillLibraryError: "EACCES" }], ["<b>x</b>", {}]] as const) {
    writeFileSync(path.join(e.p.serversDir, "dead.json"), JSON.stringify({ addr: dead, active: 0, updatedAt: new Date().toISOString(), skillLibraryError: v }));
    const s = (await e.call("GET", "/v1/admin/servers", e.k.admin)).json.find((x: any) => x.addr === dead);
    assert.deepEqual(s, { addr: dead, active: 0, max: null, ok: false, ...want });
  }
});

test("/v1/admin/scripts: 관리자에게 에이전트 서버의 묶음 이름만, 비관리자 403, 답하는 서버가 없으면 503", async () => {
  const scriptRoot = mkdtempSync(path.join(tmpdir(), "gw-scripts-"));
  dirs.push(scriptRoot);
  for (const b of ["b2", "b1"]) mkdirSync(path.join(scriptRoot, b));
  writeFileSync(path.join(scriptRoot, "b1", "secret-name.sh"), "");
  writeFileSync(path.join(scriptRoot, "loose.sh"), "");
  const e = await mkEnv({ maxActive: [5], scriptRoot });
  const r = await e.call("GET", "/v1/admin/scripts", e.k.admin);
  assert.deepEqual([r.status, r.json], [200, { bundles: ["b1", "b2"] }]);
  assert.equal((await e.call("GET", "/v1/admin/scripts", e.k.alice)).status, 403);
  // Only a registered server that does not answer: the screen must learn the list is unavailable.
  const none = await mkEnv();
  mkdirSync(none.p.serversDir, { recursive: true });
  writeFileSync(path.join(none.p.serversDir, "dead.json"), JSON.stringify({ addr: `127.0.0.1:${await freePort()}`, active: 0, updatedAt: new Date().toISOString() }));
  const d = await none.call("GET", "/v1/admin/scripts", none.k.admin);
  assert.deepEqual([d.status, d.json], [503, { error: "no agent server answered with its script bundles" }]);
});

// p1 becomes a Pi 1.5 profile with two models (m2 listed first in models.json); p2 stays at runtime "1".
function twoModelP1(e: Awaited<ReturnType<typeof mkEnv>>) {
  writeFileSync(path.join(e.p.profileDir("p1"), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.5.2", model: "internal/fake" }));
  writeFileSync(path.join(e.p.profileDir("p1"), "agent", "models.json"), JSON.stringify({ providers: { internal: { baseUrl: "x", apiKey: "SECRET-KEY-1", headers: { "X-Org": "SECRET-HDR" }, models: [{ id: "m2" }, { id: "fake" }] } } }));
}

test("모델 바꾸기: 허용 목록의 모델은 200이고 세션 meta에 남음, 목록 밖(내장 제공자 이름 포함)은 400, 남의 세션 403", async () => {
  const e = await mkEnv({ maxActive: [5] });
  twoModelP1(e);
  const s = (await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1" })).json.id;
  const put = (key: string, id: string, model: unknown) => e.call("PUT", `/v1/sessions/p1/${id}/model`, key, { model });
  const r = await put(e.k.alice, s, "internal/m2");
  assert.equal(r.status, 200);
  assert.equal(r.json.model, "internal/m2");
  assert.equal((await e.call("GET", "/v1/sessions?profile=p1", e.k.alice)).json.find((x: any) => x.id === s).model, "internal/m2");
  for (const bad of ["openai/gpt-4o", "anthropic/claude", "internal/nope", "internal"]) assert.equal((await put(e.k.alice, s, bad)).status, 400, bad);
  assert.equal((await e.call("PUT", `/v1/sessions/p1/${s}/model`, e.k.alice, {})).status, 400);
  assert.equal((await put(e.k.bob, s, "internal/fake")).status, 403);
  assert.equal((await put(e.k.alice, "nope", "internal/fake")).status, 404);
  assert.equal((await e.call("GET", `/v1/sessions?profile=p1`, e.k.alice)).json.find((x: any) => x.id === s).model, "internal/m2"); // the refused calls changed nothing
});

test("세션 이름: 첫 메시지로 자동 지정, PUT …/name은 쓰기 권한(남의 세션 403), 빈 이름 400", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const s = (await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1" })).json.id;
  const name = async () => (await e.call("GET", "/v1/sessions?profile=p1", e.k.alice)).json.find((x: any) => x.id === s).name;
  assert.equal((await e.call("POST", `/v1/sessions/p1/${s}/messages`, e.k.alice, { message: "로그 분석 부탁해" })).status, 200);
  assert.equal(await name(), "로그 분석 부탁해");
  const put = (key: string, id: string, body: unknown) => e.call("PUT", `/v1/sessions/p1/${id}/name`, key, body);
  const r = await put(e.k.alice, s, { name: "내 세션" });
  assert.equal(r.status, 200);
  assert.equal(r.json.name, "내 세션");
  assert.equal(await name(), "내 세션");
  for (const bad of [{}, { name: "" }, { name: "x".repeat(101) }]) assert.equal((await put(e.k.alice, s, bad)).status, 400);
  assert.equal((await put(e.k.alice, s, { name: "  " })).status, 400);
  assert.equal((await put(e.k.bob, s, { name: "남의 것" })).status, 403);
  assert.equal((await put(e.k.alice, "nope", { name: "x" })).status, 404);
  assert.equal(await name(), "내 세션"); // the refused calls changed nothing
});

test("/v1/profiles에 models 목록(기본 모델이 첫째), 키·주소는 없음; 1.5 미만 프로파일은 기본 모델 하나뿐이고 모델 바꾸기는 422", async () => {
  const e = await mkEnv({ maxActive: [5] });
  twoModelP1(e);
  writeFileSync(path.join(e.p.profileDir("p2"), "agent", "models.json"), JSON.stringify({ providers: { internal: { baseUrl: "x", apiKey: "k", models: [{ id: "fake" }, { id: "m2" }] } } }));
  const a = await e.call("GET", "/v1/profiles", e.k.alice);
  assert.deepEqual(a.json, [{ name: "p1", agent: "pi", model: "internal/fake", models: ["internal/fake", "internal/m2"] }]);
  assert.ok(!/SECRET|baseUrl|X-Org/.test(a.text));
  const all = (await e.call("GET", "/v1/profiles", e.k.admin)).json;
  assert.deepEqual(all.find((x: any) => x.name === "p2").models, ["internal/fake"]);
  const s = await mkSession(e, "p2");
  const r = await e.call("PUT", `/v1/sessions/p2/${s}/model`, e.k.admin, { model: "internal/m2" });
  assert.equal(r.status, 422);
  assert.match(r.json.error, /Pi 1\.5/);
});

test("모델을 바꾼 뒤 메시지를 보내면 fake-pi가 그 모델로 시작", async () => {
  const e = await mkEnv({ maxActive: [5] });
  twoModelP1(e);
  const s = (await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1" })).json.id;
  assert.equal((await e.call("PUT", `/v1/sessions/p1/${s}/model`, e.k.alice, { model: "internal/m2" })).status, 200);
  const m = await e.call("POST", `/v1/sessions/p1/${s}/messages`, e.k.alice, { message: "__model__" });
  assert.equal(m.status, 200);
  assert.equal(m.json.text, "model: internal/m2");
});

test("POST /v1/sessions의 extraPaths는 그대로 전달, 모양이 틀리면 400으로 에이전트 서버에 닿지 않음; GET /v1/extra-paths는 권한을 봄", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const f = await fakeAgent("extra");
  announce(e, f.addr);
  const extraPaths = [{ path: "/data/work/a", write: true }];
  const ok = await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1", extraPaths });
  assert.equal(ok.status, 200);
  assert.deepEqual(f.hits.bodies, [{ extraPaths }]);
  assert.equal(ok.json.id, "s1");
  assert.ok(!("extraPaths" in ok.json), "the response does not carry the paths");
  const before = f.hits.n;
  assert.equal((await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1", extraPaths: [{ path: "/x", extra: 1 }] })).status, 400);
  assert.equal(f.hits.n, before, "rejected body never reached the agent server");
  const g = await e.call("GET", "/v1/extra-paths?profile=p1", e.k.alice);
  assert.equal(g.status, 200);
  assert.deepEqual(g.json, { roots: ["/data/work"], sessionPaths: true, container: false, workspace: false });
  assert.equal((await e.call("GET", "/v1/extra-paths?profile=p2", e.k.alice)).status, 403);
});

test("GET /v1/extra-paths: 에이전트 서버에 추가 경로가 꺼져 있으면(roots 비어 있음) 500이 아니라 200과 꺼짐 표시", async () => {
  const e = await mkEnv({ maxActive: [5] }); // real agent server with extraPathRoots: []
  const g = await e.call("GET", "/v1/extra-paths?profile=p1", e.k.alice);
  assert.equal(g.status, 200);
  assert.deepEqual(g.json, { roots: [], runPathRoots: [], sessionPaths: false, container: false, workspace: false, free: false });
});

test("GET /v1/extra-paths: runPathRoots는 에이전트 서버의 RUN_PATH_ROOTS(화면이 실행 경로를 쓸 수 있는지 보는 칸), roots와 따로", async () => {
  const run = mkdtempSync(path.join(tmpdir(), "gw-run-"));
  dirs.push(run);
  const e = await mkEnv({ maxActive: [5], runPathRoots: [run] });
  const g = await e.call("GET", "/v1/extra-paths?profile=p1", e.k.alice);
  assert.equal(g.status, 200);
  assert.deepEqual([g.json.roots, g.json.runPathRoots], [[], [run]]);
});

test("POST /v1/sessions의 workspace는 1~1024자 문자열만 받아 그대로 전달, 성공하면 session_paths 감사", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const f = await fakeAgent("extra");
  announce(e, f.addr);
  for (const workspace of [1, "", "a".repeat(1025)]) {
    assert.equal((await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1", workspace })).status, 400, String(workspace).slice(0, 10));
  }
  assert.equal(f.hits.n, 0, "rejected bodies never reached the agent server");
  const ok = await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1", workspace: "/data/work/a" });
  assert.equal(ok.status, 200);
  assert.deepEqual(f.hits.bodies, [{ workspace: "/data/work/a" }]);
  assert.equal(ok.json.workspace, "/data/work/a");
  const l = await e.auditLines();
  assert.deepEqual(l.map((x) => [x.event, x.id, x.extraWrite]), [["session_paths", "s1", ["/data/work/a"]]]);
});

test("쓰기 경로가 있는 세션 생성은 session_paths 감사 줄 하나(id·경로 포함), 읽기 전용·없음·실패는 기록 없음", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const f = await fakeAgent("extra");
  announce(e, f.addr);
  const w = await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1", extraPaths: [{ path: "/data/work/a", write: true }] });
  assert.equal(w.status, 200);
  const l = await e.auditLines();
  assert.deepEqual(l.map((x) => [x.event, x.profile, x.id, x.extraWrite, x.status, x.route]), [["session_paths", "p1", "s1", ["/data/work/a"], 200, "/v1/sessions"]]);
  assert.equal((await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1", extraPaths: [{ path: "/data/work/b" }] })).status, 200);
  assert.equal((await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1" })).status, 200);
  assert.equal((await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1", extraPaths: [{ path: "/data/nope", write: true }] })).status, 422);
  assert.equal((await e.auditLines()).length, 1, "only the write-path create was recorded");
});

test("감사의 extraWrite는 요청이 아니라 응답 meta의 쓰기 경로에서 옴", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const f = await fakeAgent("extra");
  announce(e, f.addr);
  f.hits.reply = { id: "s9", owner: "alice", extraPaths: [{ path: "/data/work/r", write: true }, { path: "/data/work/s" }] };
  const r = await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1", extraPaths: [{ path: "/data/work/a", write: true }, { path: "/data/work/b", write: true }] });
  assert.equal(r.status, 200);
  assert.ok(!("extraPaths" in r.json));
  const l = await e.auditLines();
  assert.deepEqual(l.map((x) => [x.event, x.id, x.extraWrite]), [["session_paths", "s9", ["/data/work/r"]]]);
});

test("자유 프로파일 세션 생성: 경로가 없어도 session_paths 감사에 free \"1\", 응답에는 free가 없음", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const f = await fakeAgent("extra");
  announce(e, f.addr);
  f.hits.reply = { id: "s7", profile: "p1", owner: "alice", free: true };
  const r = await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1" });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { id: "s7", profile: "p1", owner: "alice" });
  const l = await e.auditLines();
  assert.deepEqual(l.map((x) => [x.event, x.profile, x.id, x.extraWrite, x.free, x.route]), [["session_paths", "p1", "s7", undefined, "1", "/v1/sessions"]]);
});

test("GET /v1/sessions 목록: owner도 admin도 extraPaths 없이 받고 workspace 등 나머지는 그대로", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const f = await fakeAgent("extra");
  announce(e, f.addr);
  f.hits.list = [{ id: "s1", profile: "p1", owner: "alice", workspace: "/data/work/a", model: "m", name: "n", lot: "L", contextPct: 3, createdAt: "t0", lastUsedAt: "t1", extraPaths: [{ path: "/data/work/a", write: true }] }];
  for (const k of [e.k.alice, e.k.admin]) {
    const l = await e.call("GET", "/v1/sessions?profile=p1", k);
    assert.equal(l.status, 200);
    assert.deepEqual(l.json, [{ id: "s1", profile: "p1", owner: "alice", workspace: "/data/work/a", model: "m", name: "n", lot: "L", contextPct: 3, createdAt: "t0", lastUsedAt: "t1" }]);
  }
});
