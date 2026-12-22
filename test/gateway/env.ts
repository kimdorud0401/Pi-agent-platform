import http from "node:http";
import { lchownSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after } from "node:test";
import { buildAgentServer } from "../../src/agent-server/http.ts";
import { piAdapter } from "../../src/agent-server/pi-adapter.ts";
import { SessionManager } from "../../src/agent-server/session-manager.ts";
import type { Relay } from "../../src/agent-server/subscription-relay.ts";
import { createAudit, readAudit } from "../../src/gateway/audit.ts";
import { KeyStore } from "../../src/gateway/keys.ts";
import { UserStore } from "../../src/gateway/users.ts";
import { buildGateway } from "../../src/gateway/http.ts";
import { rmTree } from "../../src/gateway/skills.ts";
import { paths } from "../../src/shared/paths.ts";

export const TOKEN = "internal-secret";
const FAKE_PI = path.resolve(import.meta.dirname, "../fixtures/fake-pi.mjs");
// Runs `fn` as an ordinary user who owns everything under `root`. Folder and file modes do not stop root, so a test about them proves
// nothing when the suite runs as root (containers do). Otherwise `fn` just runs.
export async function asUser<T>(root: string, fn: () => T | Promise<T>): Promise<T> {
  if (process.getuid?.() !== 0) return fn();
  const uid = 65534; // nobody
  for (const f of [root, ...readdirSync(root, { recursive: true }).map((x) => path.join(root, String(x)))]) lchownSync(f, uid, uid);
  process.seteuid!(uid);
  try { return await fn(); } finally { process.seteuid!(0); }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const closers: (() => Promise<unknown>)[] = [];
export const dirs: string[] = [];
after(async () => {
  for (const c of closers) await c().catch(() => {});
  for (const d of dirs) await rmTree(d); // the skill library inside holds read-only folders: rm alone fails on Linux
});

// Resolves once fake Pi has taken the prompt `text` (it appends it to the session file): an abort sent before that is lost.
export async function promptReached(e: { p: ReturnType<typeof paths> }, profile: string, id: string, text: string) {
  const dir = e.p.sessionDir(profile, id), want = JSON.stringify({ role: "user", content: text });
  const has = () => { try { return readdirSync(dir, { recursive: true }).some((f) => String(f).endsWith(".jsonl") && readFileSync(path.join(dir, String(f)), "utf8").includes(want)); } catch { return false; } };
  for (const end = performance.now() + 5000; !has(); await sleep(10)) if (performance.now() > end) throw new Error(`prompt ${text} never reached fake Pi`);
}

export const freePort = () => new Promise<number>((res) => {
  const s = net.createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); });
});

type Agent = { addr: string; mgr: SessionManager; hits: { n: number } };
type Pick = (profile: string, id: string | null, exclude: string[]) => Promise<string | null | undefined>;
export async function mkEnv(opts: { gw?: object; mcpCommandServers?: boolean; maxActive?: number[]; pingMs?: number; scriptRoot?: string; gatewayScriptRoot?: string; libraryRoots?: string[]; pick?: (agents: Agent[]) => Pick; relay?: (i: number) => Relay; cli?: string; agentLogger?: object; orchestration?: boolean; runPathRoots?: string[]; agentCode?: "file" | "registry" | "no-git" } = {}) {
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
    admin: await issue("root", { profiles: ["p1", "p2"], admin: true }),
    alice: await issue("alice"),
    bob: await issue("bob"),
  };
  // Each agent server listens on port 0 and keeps it (a port freed and listened on later can be taken meanwhile: EADDRINUSE).
  // Its address, server id and limit are filled in afterwards, in port order, so maxActive[i] still goes to the i-th server in
  // pickServer's tie order. SessionManager and buildAgentServer read these config fields when used, not when built.
  const built = await Promise.all((opts.maxActive ?? []).map(async (_, i) => {
    const relay = opts.relay?.(i);
    const cfg = { ...(opts.scriptRoot ? { scriptRoot: opts.scriptRoot } : {}),
      nfsRoot, logRoot, serverId: "", addr: "", maxActive: 0, extraPathRoots: [], ...(opts.runPathRoots ? { runPathRoots: opts.runPathRoots } : {}), localRunDir: path.join(root, `local${i}`),
      adapters: { pi: piAdapter }, cliPathFor: () => opts.cli ?? FAKE_PI, leaseTtlMs: 3000, renewMs: 300, ...(relay ? { relay } : {}),
      ...(opts.orchestration ? { allowFreeProfiles: true, orchestration: { maxParallel: 4, maxChildren: 20, taskTimeoutSec: 1800 } } : {}),
    };
    const sopts = { maxActive: 0, ...(opts.pingMs ? { pingMs: opts.pingMs } : {}), ...(relay ? { relay } : {}), ...(opts.agentLogger ? { logger: opts.agentLogger } : {}), ...(opts.orchestration ? { orchestration: true } : {}), ...(opts.agentCode ? { code: opts.agentCode } : {}) };
    const mgr = new SessionManager(cfg);
    const app = buildAgentServer(mgr, TOKEN, sopts);
    const hits = { n: 0 };
    app.addHook("onRequest", async () => { hits.n++; });
    await app.listen({ port: 0, host: "127.0.0.1" });
    closers.push(async () => { await app.close(); await mgr.stop(); });
    return { cfg, sopts, mgr, hits, port: String((app.server.address() as net.AddressInfo).port) };
  }));
  built.sort((a, b) => (a.port < b.port ? -1 : a.port > b.port ? 1 : 0)); // string order == pickServer tie order
  const agents: Agent[] = [];
  for (const [i, b] of built.entries()) {
    Object.assign(b.cfg, { serverId: `srv${i}`, addr: `127.0.0.1:${b.port}`, maxActive: opts.maxActive![i] });
    b.sopts.maxActive = opts.maxActive![i]!;
    await b.mgr.start();
    agents.push({ addr: b.cfg.addr, mgr: b.mgr, hits: b.hits });
  }
  const users = new UserStore(path.join(p.authDir, "users.json"), []);
  const audit = createAudit(p.auditDir, "gw");
  const auditLines = async () => { await audit.flush(); return (await readAudit(p.auditDir, { from: "2000-01-01", to: "2999-12-31", limit: 1000 })).entries.reverse(); };
  const gw = buildGateway({ nfsRoot, logRoot, internalToken: TOKEN, keys, users, _audit: audit, mcpCommandServers: opts.mcpCommandServers === true, ...(opts.gatewayScriptRoot ? { scriptRoot: opts.gatewayScriptRoot } : {}), ...(opts.libraryRoots ? { libraryRoots: opts.libraryRoots } : {}), ...(opts.pick ? { _pick: opts.pick(agents) } : {}), ...opts.gw,
    _scheduler: { ticks: false, ...(opts.gw as { _scheduler?: object } | undefined)?._scheduler } } as any); // the schedules wake only when a test ticks them
  await gw.listen({ port: 0, host: "127.0.0.1" });
  closers.push(() => gw.close());
  const port = (gw.server.address() as net.AddressInfo).port;
  const call = (method: string, url: string, key?: string, body?: unknown, extra: Record<string, string> = {}) => new Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string; json: any }>((res, rej) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const r = http.request({ host: "127.0.0.1", port, method, path: url, headers: { ...extra, ...(key ? { authorization: `Bearer ${key}` } : {}), ...(data ? { "content-type": "application/json", "content-length": Buffer.byteLength(data) } : {}) } }, (m) => {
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
  return { p, keys, k, agents, call, port, hitCount, root, gw, users, nfsRoot, logRoot, audit, auditLines };
}
export const sseEvents = (t: string) => t.split("\n\n").filter((b) => b.startsWith("data: ")).map((b) => JSON.parse(b.slice(6)));

export const OWNER_SECRET = "10.9.8.7:4321";
// A fake "agent server" that reads the whole request, then either kills the socket or answers 409 with an internal address.
export async function fakeAgent(mode: "reset" | "409" | "busy" | "500" | "cut" | "sse-owner" | "bad-sse" | "sse-tools" | "sse-many" | "sse-slow" | "sse-stopped" | "sse-flood" | "extra" | "image", ownerAddr?: string) {
  const hits = { n: 0, done: 0, urls: [] as string[], bodies: [] as unknown[], reply: undefined as unknown, list: undefined as unknown };
  const srv = http.createServer((req, res) => {
    hits.n++;
    hits.urls.push(req.url ?? "");
    let raw = "";
    req.setEncoding("utf8").on("data", (c) => (raw += c));
    req.on("end", () => {
      if (mode === "extra") { // echoes the session's extraPaths; GET answers the extra-paths roots
        if (req.method === "GET" && hits.list !== undefined && req.url?.startsWith("/internal/sessions/")) return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(hits.list));
        if (req.method === "GET") return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ roots: ["/data/work"], sessionPaths: true, container: false, workspace: false })); // same four fields as the real agent server
        const body = JSON.parse(raw || "{}");
        hits.bodies.push(body);
        if (body.extraPaths?.some((x: { path: string }) => x.path === "/data/nope")) return void res.writeHead(422, { "content-type": "application/json" }).end(JSON.stringify({ error: "path not allowed" }));
        return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(hits.reply ?? { id: "s1", owner: "alice", ...(body.extraPaths ? { extraPaths: body.extraPaths } : {}), ...(body.workspace ? { workspace: body.workspace } : {}) }));
      }
      if (mode === "image") { // an image answer with hostile headers; hits.reply sets the content-type
        return void res.writeHead(200, { "content-type": String(hits.reply ?? "text/html"), "x-content-type-options": "sniff", "content-security-policy": "default-src *",
          "cache-control": "public, max-age=31536000", "cross-origin-resource-policy": "cross-origin" }).end("<svg></svg>");
      }
      if (mode === "reset") return req.socket.destroy();
      if (mode === "sse-flood") { // 256 KiB text events as fast as the reader takes them, until the reader cuts it (hits.done) or 256 MiB went
        res.writeHead(200, { "content-type": "text/event-stream" });
        const blk = `data: ${JSON.stringify({ type: "text", delta: "x".repeat(256 * 1024) })}

`;
        let n = 0;
        res.on("close", () => { if (!res.writableFinished) hits.done++; }); // cut by the reader, not ended here
        const pump = () => { while (!res.destroyed && n++ < 1024) if (!res.write(blk)) return void res.once("drain", pump); if (!res.destroyed) res.end(); };
        return pump();
      }
      if (mode === "sse-many") { // 400 one-char deltas in one burst
        res.writeHead(200, { "content-type": "text/event-stream" });
        for (let i = 0; i < 400; i++) res.write(`data: ${JSON.stringify({ type: "text", delta: "x" })}\n\n`);
        return void res.end(`data: ${JSON.stringify({ type: "done", text: "x".repeat(400) })}\n\n`);
      }
      if (mode === "sse-slow") { // still running 1 s after the first delta
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(`data: ${JSON.stringify({ type: "text", delta: "a" })}\n\n`);
        return void setTimeout(() => { res.end(`data: ${JSON.stringify({ type: "text", delta: "b" })}\n\ndata: ${JSON.stringify({ type: "done", text: "ab" })}\n\n`); hits.done++; }, 1000);
      }
      if (mode === "sse-tools") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        const evs = [{ type: "text", delta: "a" }, { type: "tool_start", name: "grep" }, { type: "tool_end", name: "grep", ok: true }, { type: "done", text: "a" }];
        return void res.end(evs.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""));
      }
      if (mode === "sse-owner") {
        const blk = `data: ${JSON.stringify({ type: "error", message: "x", status: 409, ownerAddr: OWNER_SECRET })}\n\n`;
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(": ping\n\n" + blk.slice(0, 30)); // the event is split across two chunks
        return void setTimeout(() => res.end(blk.slice(30)), 50);
      }
      if (mode === "sse-stopped") { // the runner stopped mid-run (rolling restart, lost lease)
        res.writeHead(200, { "content-type": "text/event-stream" });
        return void res.end(`data: ${JSON.stringify({ type: "text", delta: "a" })}\n\ndata: ${JSON.stringify({ type: "error", message: "session stopped", status: 503 })}\n\n`);
      }
      if (mode === "busy") { res.writeHead(409, { "content-type": "application/json" }); return void res.end(JSON.stringify({ error: "session is busy" })); }
      if (mode === "500") { res.writeHead(500, { "content-type": "application/json" }); return void res.end(JSON.stringify({ error: "boom" })); }
      if (mode === "bad-sse") { res.writeHead(200, { "content-type": "text/event-stream" }); return void res.end("data: {not json\n\n"); }
      if (mode === "cut") { res.writeHead(200, { "content-type": "text/event-stream" }); res.write('data: {"type":"text","delta":"x"}\n\n'); return void setTimeout(() => req.socket.destroy(), 50); }
      res.writeHead(409, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "owned elsewhere", ownerAddr: ownerAddr ?? `127.0.0.1:${(srv.address() as net.AddressInfo).port}` }));
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  closers.push(() => new Promise((r) => { srv.closeAllConnections(); srv.close(r); }));
  return { addr: `127.0.0.1:${(srv.address() as net.AddressInfo).port}`, hits };
}
export const announce = (e: Awaited<ReturnType<typeof mkEnv>>, addr: string) => {
  mkdirSync(e.p.serversDir, { recursive: true });
  writeFileSync(path.join(e.p.serversDir, "fake.json"), JSON.stringify({ addr, active: -1, updatedAt: new Date().toISOString() }));
};

export const SCHEMA = { type: "object", required: ["ok"], properties: { ok: { type: "boolean" } } };
export function addProfile(e: Awaited<ReturnType<typeof mkEnv>>, name: string, extra: object) {
  mkdirSync(path.join(e.p.profileDir(name), "agent"), { recursive: true });
  writeFileSync(path.join(e.p.profileDir(name), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1", model: "internal/fake", ...extra }));
}
export const mkSession = async (e: Awaited<ReturnType<typeof mkEnv>>, profile: string) => (await e.call("POST", "/v1/sessions", e.k.admin, { profile })).json.id as string;
