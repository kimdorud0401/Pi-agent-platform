import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { test } from "node:test";
import { createOps, type OpCtx } from "../../src/gateway/ops.ts";
import { groupStore } from "../../src/gateway/session-groups.ts";
import { decodeHandoff, type Handoff, type SubProviderId } from "../../src/shared/subscription.ts";
import { addProfile, announce, mkEnv, TOKEN } from "./env.ts";

type Seen = { method: string; url: string; headers: http.IncomingHttpHeaders };
// A stand-in agent server: records every request; creates sessions (writing meta.json like the real one); answers messages with a done event.
async function agent(e: Awaited<ReturnType<typeof mkEnv>>, mode: "ok" | "503" | "409" = "ok", owner?: () => string) {
  const seen: Seen[] = [];
  let n = 0;
  const srv = http.createServer((req, res) => {
    seen.push({ method: req.method!, url: req.url!, headers: req.headers });
    let raw = "";
    req.setEncoding("utf8").on("data", (c) => (raw += c)).on("end", () => {
      const m = /^\/internal\/sessions\/([^/?]+)(?:\/([^/?]+))?(\/[^?]*)?/.exec(req.url!);
      if (req.method === "POST" && m && !m[2]) {
        const id = `s${++n}-${Date.now()}`, ownerSub = decodeURIComponent(String(req.headers["x-caller-subject"]));
        mkdirSync(e.p.sessionDir(m[1]!, id), { recursive: true });
        writeFileSync(path.join(e.p.sessionDir(m[1]!, id), "meta.json"), JSON.stringify({ id, profile: m[1], owner: ownerSub }));
        return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id, owner: ownerSub }));
      }
      if (req.method === "POST" && m?.[3] === "/messages") {
        if (mode === "503") return void res.writeHead(503, { "content-type": "application/json" }).end('{"error":"busy"}');
        if (mode === "409") return void res.writeHead(409, { "content-type": "application/json" }).end(JSON.stringify({ error: "not mine", ownerAddr: owner!() }));
        return void res.writeHead(200, { "content-type": "text/event-stream" }).end(`data: ${JSON.stringify({ type: "done", text: "ok" })}\n\n`);
      }
      res.writeHead(200, { "content-type": "application/json" }).end(req.method === "GET" ? "[]" : "{}");
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const addr = `127.0.0.1:${(srv.address() as net.AddressInfo).port}`;
  return { addr, seen, msgs: () => seen.filter((s) => s.method === "POST" && /\/messages(\?|$)/.test(s.url)), close: () => { srv.closeAllConnections(); srv.close(); } };
}

const LIVE: Handoff = { anthropic: { rev: 5, access: "sk-ant-oat01-HANDOFF-SECRET", expires: Date.now() + 8 * 3600_000 } };
const writeCreds = (e: Awaited<ReturnType<typeof mkEnv>>, v: unknown) => { mkdirSync(e.p.authDir, { recursive: true }); writeFileSync(path.join(e.p.authDir, "subscriptions.json"), typeof v === "string" ? v : JSON.stringify(v)); };
const subProfile = (e: Awaited<ReturnType<typeof mkEnv>>) => addProfile(e, "sub", { runtimeVersion: "1.5.2", subscriptionRefs: ["anthropic/claude-a"] });
const ctx: OpCtx = { caller: { subject: "root", profiles: ["p1", "sub"], admin: true }, audit: () => {} };

// createOps with a hand-made handoff, routed to the given servers in order (a server already tried is skipped).
async function opsEnv(handoff?: (ids: SubProviderId[]) => Promise<Handoff>, modes: ("ok" | "503" | "409")[] = ["ok"]) {
  const e = await mkEnv();
  subProfile(e);
  const agents: Awaited<ReturnType<typeof agent>>[] = [];
  for (const m of modes) agents.push(await agent(e, m, () => agents[1]!.addr));
  const logs: string[] = [], calls: SubProviderId[][] = [];
  const spy = handoff && (async (ids: SubProviderId[]) => { calls.push(ids); return handoff(ids); });
  const ops = createOps({ nfsRoot: e.nfsRoot, logRoot: e.logRoot, internalToken: TOKEN, keys: e.keys, users: e.users, _pick: async (_p: string, _id: string | null, ex: string[]) => agents.find((a) => !ex.includes(a.addr))?.addr ?? null } as any, e.p, groupStore(e.p.sessionGroupsDir), (m) => logs.push(m), spy);
  return { e, ops, agents, logs, calls, close: () => agents.forEach((a) => a.close()) };
}
const session = async (o: Awaited<ReturnType<typeof opsEnv>>, profile: string) => (o.ops.createSession(ctx, { profile }) as Promise<any>).then((r) => r.body.id as string);

test("no subscriptionRefs: the message request is byte for byte as before and handoff is never called", async () => {
  // A raw socket, so the exact bytes are seen (header order and case included).
  let raw = "";
  const sock = net.createServer((s) => {
    s.on("data", (b) => {
      raw += b.toString("latin1");
      if (raw.includes("\r\n\r\n") && raw.length >= raw.indexOf("\r\n\r\n") + 4 + Number(/content-length: (\d+)/.exec(raw)?.[1] ?? 0)) {
        s.end("HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n" + `data: ${JSON.stringify({ type: "done", text: "ok" })}\n\n`);
      }
    });
  });
  await new Promise<void>((r) => sock.listen(0, "127.0.0.1", r));
  const addr = `127.0.0.1:${(sock.address() as net.AddressInfo).port}`;
  const o = await opsEnv(async () => LIVE);
  try {
    const id = await session(o, "p1");
    const ops = createOps({ nfsRoot: o.e.nfsRoot, logRoot: o.e.logRoot, internalToken: TOKEN, keys: o.e.keys, users: o.e.users, _pick: async () => addr } as any, o.e.p, groupStore(o.e.p.sessionGroupsDir), () => {}, async (ids) => { o.calls.push(ids); return LIVE; });
    const r = await ops.sendMessage(ctx, { profile: "p1", id, message: "hi" });
    assert.equal(r.status, 200);
    const body = JSON.stringify({ message: "hi" });
    assert.equal(raw, `POST /internal/sessions/p1/${id}/messages HTTP/1.1\r\nx-internal-token: internal-secret\r\nx-caller-subject: root\r\ncontent-type: application/json\r\ncontent-length: ${body.length}\r\nHost: ${addr}\r\nConnection: keep-alive\r\n\r\n${body}`);
    assert.deepEqual(o.calls, []);
  } finally { o.close(); sock.close(); }
});

test("a subscription profile: the header on message sends only, the value is what handoff gave", async () => {
  const o = await opsEnv(async () => LIVE);
  try {
    const id = await session(o, "sub");
    await o.ops.sendMessage(ctx, { profile: "sub", id, message: "hi" });
    await o.ops.sendMessage({ ...ctx, agentCall: true }, { profile: "sub", id, message: "hi" });
    await o.ops.history(ctx, { profile: "sub", id });
    await o.ops.abort(ctx, { profile: "sub", id });
    await o.ops.setModel(ctx, { profile: "sub", id, model: "internal/fake" }).catch(() => {});
    await o.ops.rename(ctx, { profile: "sub", id, name: "x" });
    const a = o.agents[0]!;
    assert.deepEqual(a.msgs().map((s) => s.url), [`/internal/sessions/sub/${id}/messages`, `/internal/sessions/sub/${id}/messages?noWait=1`]);
    for (const s of a.msgs()) assert.deepEqual(decodeHandoff(String(s.headers["x-subscription"])), { items: LIVE, ignored: [] });
    const others = a.seen.filter((s) => !a.msgs().includes(s));
    assert.ok(others.length >= 4, JSON.stringify(others.map((s) => s.url)));
    for (const s of others) assert.equal(s.headers["x-subscription"], undefined, s.url);
    assert.deepEqual(o.calls, [["anthropic"], ["anthropic"]]);
  } finally { o.close(); }
});

test("the same header on the retry after a 503 and on the hop to the owner after a 409", async () => {
  for (const modes of [["503", "ok"], ["409", "ok"]] as const) {
    const o = await opsEnv(async () => LIVE, [...modes]);
    try {
      announce(o.e, o.agents[1]!.addr); // the owner must be a registered live server
      const id = await session(o, "sub");
      const r = await o.ops.sendMessage(ctx, { profile: "sub", id, message: "hi" });
      assert.equal(r.status, 200, modes[0]);
      const sent = [...o.agents[0]!.msgs(), ...o.agents[1]!.msgs()].map((s) => s.headers["x-subscription"]);
      assert.equal(sent.length, 2, modes[0]);
      assert.ok(sent[0] && sent[0] === sent[1], modes[0]);
    } finally { o.close(); }
  }
});

test("an empty hand-off sends no header", async () => {
  const o = await opsEnv(async () => ({}));
  try {
    const id = await session(o, "sub");
    await o.ops.sendMessage(ctx, { profile: "sub", id, message: "hi" });
    assert.equal(o.agents[0]!.msgs()[0]!.headers["x-subscription"], undefined);
  } finally { o.close(); }
});

test("Review Focus 5: a value over 8 KiB goes without the header, the send succeeds, the log has the code and no token", async () => {
  const long = "sk-ant-oat01-" + "L".repeat(7000);
  const o = await opsEnv(async () => ({ anthropic: { rev: 1, access: long, expires: Date.now() + 8 * 3600_000 } }));
  try {
    const id = await session(o, "sub");
    const r = await o.ops.sendMessage(ctx, { profile: "sub", id, message: "hi" });
    assert.deepEqual([r.status, r.body], [200, { text: "ok" }]);
    assert.equal(o.agents[0]!.msgs()[0]!.headers["x-subscription"], undefined);
    assert.deepEqual(o.logs, ["subscription hand-off skipped code=too_large"]);
  } finally { o.close(); }
});

// The whole gateway: the hand-off comes from the real credential file; chat, SSE, MCP and a schedule all carry it.
test("through the gateway: chat, SSE, MCP and a schedule run carry the header; the gateway log has neither the value nor the token", async () => {
  let sch: any;
  const lines: string[] = [];
  const write = process.stdout.write.bind(process.stdout);
  (process.stdout as any).write = (c: any, ...rest: any[]) => { lines.push(String(c)); return write(c, ...rest); };
  let e!: Awaited<ReturnType<typeof mkEnv>>, a!: Awaited<ReturnType<typeof agent>>;
  try {
    e = await mkEnv({ gw: { logger: true, _pick: async () => a.addr, _scheduler: { ticks: false, take: (s: any) => { sch = s; } } } });
    a = await agent(e);
    subProfile(e);
    await e.users.put("root", { admin: true });
    const creds = { anthropic: { gen: 1, rev: 7, access: "sk-ant-oat01-GW-SECRET", refresh: "sk-ant-ort01-GW-R", expires: Date.now() + 8 * 3600_000, loggedInAt: "2026-12-05T00:00:00.000Z" } };
    writeCreds(e, creds);
    const id = (await e.call("POST", "/v1/sessions", e.k.admin, { profile: "sub" })).json.id;
    assert.equal((await e.call("POST", `/v1/sessions/sub/${id}/messages`, e.k.admin, { message: "a" })).status, 200);
    assert.equal((await e.call("POST", `/v1/sessions/sub/${id}/messages`, e.k.admin, { message: "b", stream: true })).status, 200);
    const mcp = await new Promise<number>((res, rej) => {
      const data = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "send_message", arguments: { profile: "sub", id, message: "c" } } });
      const r = http.request({ host: "127.0.0.1", port: e.port, method: "POST", path: "/mcp", headers: { accept: "application/json, text/event-stream", "content-type": "application/json", "content-length": Buffer.byteLength(data), authorization: `Bearer ${e.k.admin}` } }, (m) => { m.resume(); m.on("end", () => res(m.statusCode!)); });
      r.on("error", rej); r.end(data);
    });
    assert.equal(mcp, 200);
    const made = await e.call("POST", "/v1/admin/schedules", e.k.admin, { name: "s", enabled: true, profile: "sub", wake: { kind: "daily", at: "09:00" }, message: "d" });
    assert.equal(made.status, 201);
    assert.equal((await e.call("POST", `/v1/admin/schedules/${made.json.id}/run`, e.k.admin)).status, 202);
    for (let i = 0; a.msgs().length < 4; i++) { if (i > 250) throw new Error("schedule run never sent"); await new Promise((r) => setTimeout(r, 20)); }
    for (let i = 0; sch.running(made.json.id); i++) { if (i > 250) break; await new Promise((r) => setTimeout(r, 20)); }
    const want = { anthropic: { rev: 7, access: creds.anthropic.access, expires: creds.anthropic.expires } };
    assert.equal(a.msgs().length, 4);
    for (const s of a.msgs()) assert.deepEqual(decodeHandoff(String(s.headers["x-subscription"])), { items: want, ignored: [] });
    const header = String(a.msgs()[0]!.headers["x-subscription"]);
    const log = lines.join("");
    assert.ok(log.includes('"msg":"request"'), "the logger was captured");
    for (const x of [header, "GW-SECRET", "GW-R"]) assert.ok(!log.includes(x), x);
  } finally { (process.stdout as any).write = write; a?.close(); }
});
