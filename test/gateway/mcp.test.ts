import assert from "node:assert/strict";
import http from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { buildGateway } from "../../src/gateway/http.ts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { failure } from "../../src/gateway/mcp.ts";
import { OWNER_SECRET, SCHEMA, TOKEN, addProfile, announce, fakeAgent, mkEnv, sleep } from "./env.ts";

const clients: Client[] = [];
after(async () => { for (const c of clients) await c.close().catch(() => {}); });

async function mcpClient(port: number, key: string) {
  const c = new Client({ name: "test", version: "0.0.0" });
  await c.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), { requestInit: { headers: { authorization: "Bearer " + key } } }));
  clients.push(c);
  return c;
}

type Rpc = { status: number; headers: http.IncomingHttpHeaders; text: string; messages: any[] };
function rpc(port: number, key: string | undefined, body: unknown, method = "POST"): Promise<Rpc> {
  const data = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((res, rej) => {
    const r = http.request({
      host: "127.0.0.1", port, method, path: "/mcp",
      headers: { accept: "application/json, text/event-stream", ...(data ? { "content-type": "application/json", "content-length": Buffer.byteLength(data) } : {}), ...(key ? { authorization: "Bearer " + key } : {}) },
    }, (m) => {
      let text = "";
      m.setEncoding("utf8").on("data", (c) => (text += c)).on("end", () => {
        let messages: any[] = [];
        const sse = text.split("\n").filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5)));
        if (sse.length) messages = sse;
        else { try { messages = [JSON.parse(text)]; } catch {} }
        res({ status: m.statusCode!, headers: m.headers, text, messages });
      });
    });
    r.on("error", rej);
    r.end(data);
  });
}

const INIT = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } };
const errStatus = (r: any) => (r.isError ? Number(/^error (\d+):/.exec(r.content[0].text)?.[1]) : 200);
const text = (r: any) => r.content[0].text as string;

test("도구는 11개뿐", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const c = await mcpClient(e.port, e.k.alice);
  const { tools } = await c.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ["abort", "create_session", "get_history", "list_library", "list_library_items", "list_profiles", "list_sessions", "list_wiki_pages", "read_wiki_page", "search_wiki", "send_message"]);
  for (const t of tools) { assert.equal(t.inputSchema.type, "object"); assert.ok(t.outputSchema, t.name); }
});

test("create_session: 자유 프로파일 세션은 감사 파일에 session_paths(free \"1\", route mcp)로 남고 결과에 free가 없음", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const f = await fakeAgent("extra");
  announce(e, f.addr);
  f.hits.reply = { id: "s7", profile: "p1", owner: "alice", free: true };
  const c = await mcpClient(e.port, e.k.alice);
  const cs: any = await c.callTool({ name: "create_session", arguments: { profile: "p1" } });
  assert.deepEqual(cs.structuredContent, { id: "s7", profile: "p1", owner: "alice" });
  assert.equal((await c.callTool({ name: "create_session", arguments: { profile: "p1", lot: "L1" } })).isError, undefined);
  const l = (await e.auditLines()).filter((x) => x.event === "session_paths");
  assert.deepEqual(l.map((x) => [x.profile, x.id, x.free, x.route, x.status]), [["p1", "s7", "1", "mcp", 200], ["p1", "s7", "1", "mcp", 200]]);
  assert.equal(l[1]!.lot, "L1");
});

test("6개 도구 실행", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const c = await mcpClient(e.port, e.k.alice);
  const lp: any = await c.callTool({ name: "list_profiles", arguments: {} });
  assert.deepEqual(lp.structuredContent, { profiles: [{ name: "p1", agent: "pi", model: "internal/fake", models: ["internal/fake"] }] });
  assert.equal(text(lp), JSON.stringify(lp.structuredContent));
  const cs: any = await c.callTool({ name: "create_session", arguments: { profile: "p1", name: "mine" } });
  assert.equal(cs.structuredContent.owner, "alice");
  const id = cs.structuredContent.id;
  const sm: any = await c.callTool({ name: "send_message", arguments: { profile: "p1", id, message: "hello" } });
  assert.deepEqual(sm.structuredContent, { text: "echo: hello" });
  assert.equal(text(sm), "echo: hello");
  const gh: any = await c.callTool({ name: "get_history", arguments: { profile: "p1", id } });
  assert.ok(JSON.stringify(gh.structuredContent.messages).includes("echo: hello"));
  const ls: any = await c.callTool({ name: "list_sessions", arguments: { profile: "p1" } });
  assert.deepEqual(ls.structuredContent.sessions.map((s: any) => s.id), [id]);
  const ab: any = await c.callTool({ name: "abort", arguments: { profile: "p1", id } });
  assert.deepEqual(ab.structuredContent, { ok: true });
  const lotS: any = await c.callTool({ name: "create_session", arguments: { profile: "p1", lot: "L1" } });
  assert.equal(lotS.structuredContent.lot, "L1");
});

test("인증: 키 없음·틀린 키·정지된 subject는 401, keys.json 손상은 503", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const ok = await rpc(e.port, e.k.alice, INIT);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers["mcp-session-id"], undefined);
  assert.equal(ok.messages[0].result.serverInfo.name, "agent-gateway");
  for (const key of [undefined, "wrong-key"]) {
    const r = await rpc(e.port, key, INIT);
    assert.equal(r.status, 401);
    assert.deepEqual(JSON.parse(r.text), { error: "unauthorized" });
  }
  await e.users.put("alice", { disabled: true });
  assert.equal((await rpc(e.port, e.k.alice, INIT)).status, 401);
  writeFileSync(path.join(e.p.authDir, "keys.json"), "{not json at all");
  const bad = await rpc(e.port, e.k.bob, INIT);
  assert.equal(bad.status, 503);
  assert.deepEqual(JSON.parse(bad.text), { error: "key store unavailable" });
});

test("GET /mcp는 405", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const r = await rpc(e.port, e.k.alice, undefined, "GET");
  assert.equal(r.status, 405);
  assert.equal(r.headers.allow, "POST");
  assert.deepEqual(JSON.parse(r.text), { jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null });
  assert.equal((await rpc(e.port, undefined, undefined, "GET")).status, 401);
});

test("권한 오류는 도구 오류", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const a = await mcpClient(e.port, e.k.alice);
  const r: any = await a.callTool({ name: "create_session", arguments: { profile: "p2" } });
  assert.equal(r.isError, true);
  assert.equal(text(r), "error 403: profile not allowed");
  assert.equal(r.structuredContent, undefined);
  assert.equal(errStatus(await a.callTool({ name: "create_session", arguments: { profile: "p1", base: true } })), 400);
  const id = ((await a.callTool({ name: "create_session", arguments: { profile: "p1" } })) as any).structuredContent.id;
  const b = await mcpClient(e.port, e.k.bob);
  assert.equal(text(await b.callTool({ name: "get_history", arguments: { profile: "p1", id } })), "error 403: forbidden");
  assert.equal(text(await a.callTool({ name: "get_history", arguments: { profile: "p1", id: "nope" } })), "error 404: session not found");
});

test("잘못된 인자는 400이고 서버에 닿지 않음", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const lines: any[] = [];
  (e.gw.log as any).info = (o: any) => lines.push(o);
  const c = await mcpClient(e.port, e.k.alice);
  const before = e.hitCount();
  const calls: [string, object][] = [
    ["list_sessions", { profile: ".." }],
    ["list_sessions", { profile: "p1", lot: "a..b" }],
    ["create_session", { profile: "p1", bogus: 1 }],
    ["send_message", { profile: "p1", id: "x", message: "" }],
    ["get_history", { profile: "p1", id: "../x" }],
  ];
  for (const [name, args] of calls) assert.equal(errStatus(await c.callTool({ name, arguments: args as any })), 400, `${name} ${JSON.stringify(args)}`);
  await assert.rejects(c.callTool({ name: "delete_session", arguments: {} }), (err: any) => err.code === -32602);
  assert.equal(e.hitCount(), before);
  assert.ok(!lines.some((l) => l.tool === "delete_session"));
  assert.ok(!JSON.stringify(lines).includes(".."), JSON.stringify(lines));
});

test("503·504 안내와 내부 주소 숨김", async () => {
  const none = await mkEnv({ maxActive: [] });
  const c0 = await mcpClient(none.port, none.k.alice);
  assert.equal(text(await c0.callTool({ name: "create_session", arguments: { profile: "p1" } })), "error 503: no agent server available Retry later.");

  const f = await mkEnv({ maxActive: [] });
  const owner = await fakeAgent("409");
  announce(f, owner.addr);
  const c1 = await mcpClient(f.port, f.k.alice);
  const r = await c1.callTool({ name: "create_session", arguments: { profile: "p1" } });
  assert.ok(text(r).startsWith("error 503: session owner unavailable, retry later"), text(r));
  assert.equal(owner.hits.n, 2, "the first request and the one redirect, no more");
  const all = JSON.stringify(r);
  assert.ok(!all.includes("ownerAddr") && !all.includes("127.0.0.1") && !all.includes(OWNER_SECRET), all);

  const e = await mkEnv({ maxActive: [5] });
  const c = await mcpClient(e.port, e.k.admin);
  const id = ((await c.callTool({ name: "create_session", arguments: { profile: "p1" } })) as any).structuredContent.id;
  const t = text(await c.callTool({ name: "send_message", arguments: { profile: "p1", id, message: "__hang__", timeoutSec: 1 } }));
  assert.match(t, /^error 504: .*timed out/);
  assert.ok(t.includes("Retry later.") && t.includes("get_history"), t);
});

test("send_message의 실행 중 503과 업스트림 500에도 get_history 안내", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const c = await mcpClient(e.port, e.k.alice);
  const idA = await mkSess(c), idB = await mkSess(c); // not yet leased, so each goes to the fake announced next
  announce(e, (await fakeAgent("sse-stopped")).addr);
  const stopped = text(await c.callTool({ name: "send_message", arguments: { profile: "p1", id: idA, message: "x" } }));
  assert.ok(stopped.startsWith("error 503: session stopped") && stopped.includes("Retry later.") && stopped.includes("get_history"), stopped);
  announce(e, (await fakeAgent("500")).addr);
  const boom = text(await c.callTool({ name: "send_message", arguments: { profile: "p1", id: idB, message: "x" } }));
  assert.ok(boom.startsWith("error 500: boom") && boom.includes("get_history"), boom);
});

test("responseSchema 프로파일은 structuredContent.structured", async () => {
  const e = await mkEnv({ maxActive: [5] });
  addProfile(e, "sch", { responseSchema: SCHEMA });
  const c = await mcpClient(e.port, e.k.admin);
  const id = ((await c.callTool({ name: "create_session", arguments: { profile: "sch" } })) as any).structuredContent.id;
  const r: any = await c.callTool({ name: "send_message", arguments: { profile: "sch", id, message: "hi" } });
  assert.deepEqual(r.structuredContent, { text: '{"ok":true}', structured: { ok: true } });
});

test("모르는 예외는 internal error", () => {
  assert.deepEqual(failure(new Error("secret detail")), { status: 500, reason: "internal error" });
  assert.deepEqual(failure(Object.assign(new Error("x"), { statusCode: 409 })), { status: 409, reason: "x" });
});

test("감사 로그", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const lines: any[] = [];
  (e.gw.log as any).info = (o: any) => lines.push(o);
  const c = await mcpClient(e.port, e.k.alice);
  await c.listTools();
  const id = ((await c.callTool({ name: "create_session", arguments: { profile: "p1", lot: "L9" } })) as any).structuredContent.id;
  await c.callTool({ name: "send_message", arguments: { profile: "p1", id, message: "SECRET-BODY-123" } });
  await c.callTool({ name: "create_session", arguments: { profile: "p2" } });
  const send = lines.find((l) => l.tool === "send_message");
  assert.equal(send.subject, "alice");
  assert.equal(send.route, "mcp");
  assert.equal(send.method, "POST");
  assert.equal(send.profile, "p1");
  assert.equal(send.id, id);
  assert.equal(send.status, 200);
  const creates = lines.filter((l) => l.tool === "create_session");
  assert.equal(creates[0].lot, "L9");
  assert.equal(creates[1].status, 403);
  assert.ok(lines.some((l) => l.route === "mcp" && l.tool === undefined), JSON.stringify(lines));
  assert.equal(lines.filter((l) => l.tool).length, 3);
  // initialize, notifications/initialized, tools/list: a tool call request has no extra HTTP-level line
  assert.equal(lines.filter((l) => l.method === "POST" && l.route === "mcp" && !l.tool).length, 3, JSON.stringify(lines));
  const all = JSON.stringify(lines);
  assert.ok(!all.includes("SECRET-BODY-123") && !all.includes(e.k.alice));
});

const callMsg = (id: number, args: object, token?: number) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "send_message", arguments: args, ...(token === undefined ? {} : { _meta: { progressToken: token } }) } });
const mkSess = async (c: Client, profile = "p1") => ((await c.callTool({ name: "create_session", arguments: { profile } })) as any).structuredContent.id as string;

test("진행 토큰이 있으면 글 조각을 진행 알림으로 받음", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const c = await mcpClient(e.port, e.k.alice);
  const id = await mkSess(c);
  const prog: any[] = [];
  const r: any = await c.callTool({ name: "send_message", arguments: { profile: "p1", id, message: "hi" } }, undefined, { onprogress: (p) => prog.push(p) });
  assert.ok(prog.length > 0);
  assert.equal(prog.map((p) => p.message).join(""), "echo: hi");
  assert.ok(prog.every((p, i) => i === 0 || p.progress > prog[i - 1].progress));
  assert.deepEqual(r.structuredContent, { text: "echo: hi" });
});

test("토큰이 없으면 알림 없음, 토큰 0도 토큰", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const id = await mkSess(await mcpClient(e.port, e.k.alice));
  announce(e, (await fakeAgent("sse-tools")).addr);
  const args = { profile: "p1", id, message: "x" };
  const none = await rpc(e.port, e.k.alice, callMsg(1, args));
  assert.ok(!none.text.includes("notifications/progress"), none.text);
  assert.deepEqual(none.messages.at(-1).result.structuredContent, { text: "a" });
  const zero = await rpc(e.port, e.k.alice, callMsg(2, args, 0));
  const notes = zero.messages.filter((m) => m.method === "notifications/progress");
  assert.deepEqual(notes.map((m) => m.params.message), ["a", "tool: grep"]);
  assert.deepEqual(notes.map((m) => m.params.progress), [1, 2]);
  assert.ok(notes.every((m) => m.params.progressToken === 0));
});

test("도중에 끊어도 작업은 끝나고 감사 줄이 남음", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const lines: any[] = [];
  (e.gw.log as any).info = (o: any) => lines.push(o);
  const id = await mkSess(await mcpClient(e.port, e.k.alice));
  const post = (body: string, onData?: () => void) => {
    const r = http.request({ host: "127.0.0.1", port: e.port, method: "POST", path: "/mcp", headers: { accept: "application/json, text/event-stream", "content-type": "application/json", "content-length": Buffer.byteLength(body), authorization: "Bearer " + e.k.alice } }, (m) => { if (onData) m.once("data", onData); });
    r.on("error", () => {});
    r.end(body);
    return r;
  };
  const req = post(JSON.stringify(callMsg(1, { profile: "p1", id, message: "__hang__", timeoutSec: 2 }, 7)));
  await sleep(300);
  req.destroy();
  let line: any;
  for (let i = 0; i < 100 && !(line = lines.find((l) => l.tool === "send_message")); i++) await sleep(50);
  assert.equal(line?.status, 504);
  const c2 = await mcpClient(e.port, e.k.alice);
  const id2 = await mkSess(c2);
  assert.deepEqual(((await c2.callTool({ name: "send_message", arguments: { profile: "p1", id: id2, message: "next" } })) as any).structuredContent, { text: "echo: next" });
  // The upstream is still running (slow fake) when the client leaves; it must run to the end.
  const id3 = await mkSess(c2); // never used, so not yet leased to the real agent
  const slow = await fakeAgent("sse-slow");
  announce(e, slow.addr);
  lines.length = 0;
  await new Promise<void>((res, rej) => {
    const r = post(JSON.stringify(callMsg(2, { profile: "p1", id: id3, message: "survive" }, 8)), () => { r.destroy(); res(); });
    setTimeout(() => rej(new Error("no data before timeout")), 10_000).unref();
  });
  assert.equal(slow.hits.done, 0, "upstream still running at disconnect");
  for (let i = 0; i < 100 && !lines.some((l) => l.tool === "send_message"); i++) await sleep(50);
  assert.equal(slow.hits.done, 1);
  assert.equal(lines.find((l) => l.tool === "send_message")?.status, 200);
});

test("에이전트 호출(X-Agent-Call)이 send_message 도중에 끊기면 그 세션의 턴을 중단", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const id = await mkSess(await mcpClient(e.port, e.k.alice)); // never used, so not yet leased to the real agent
  const slow = await fakeAgent("sse-slow");
  announce(e, slow.addr);
  const body = JSON.stringify(callMsg(1, { profile: "p1", id, message: "abandoned" }, 9));
  await new Promise<void>((res, rej) => {
    const r = http.request({ host: "127.0.0.1", port: e.port, method: "POST", path: "/mcp", headers: { accept: "application/json, text/event-stream", "content-type": "application/json", "content-length": Buffer.byteLength(body), authorization: "Bearer " + e.k.alice, "x-agent-call": "1" } },
      (m) => m.once("data", () => { r.destroy(); res(); }));
    r.on("error", () => {});
    r.end(body);
    setTimeout(() => rej(new Error("no data before timeout")), 10_000).unref();
  });
  for (let i = 0; i < 100 && !slow.hits.urls.some((u) => u.endsWith("/abort")); i++) await sleep(20);
  assert.deepEqual(slow.hits.urls, [`/internal/sessions/p1/${id}/messages?noWait=1`, `/internal/sessions/p1/${id}/abort`]);
});

test("진행 알림은 모아서 보내고 결과 뒤에는 없음", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const id = await mkSess(await mcpClient(e.port, e.k.alice));
  announce(e, (await fakeAgent("sse-many")).addr);
  const r = await rpc(e.port, e.k.alice, callMsg(1, { profile: "p1", id, message: "x" }, 1));
  const notes = r.messages.filter((m) => m.method === "notifications/progress");
  assert.ok(notes.length >= 1 && notes.length <= 20, String(notes.length));
  assert.equal(notes.map((m) => m.params.message).join(""), "x".repeat(400));
  assert.deepEqual(notes.map((m) => m.params.progress), notes.map((_, i) => i + 1));
  assert.ok(r.messages.at(-1).result, "the result is the last message");
});

test("한 요청에 도구 호출 둘이면 감사 줄 둘", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const lines: any[] = [];
  (e.gw.log as any).info = (o: any) => lines.push(o);
  const call = (id: number, name: string, args: object) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
  const r = await rpc(e.port, e.k.alice, [call(1, "list_profiles", {}), call(2, "list_sessions", { profile: "p1" })]);
  assert.equal(r.messages.length, 2);
  const tools = lines.filter((l) => l.route === "mcp" && l.tool).map((l) => l.tool).sort();
  assert.deepEqual(tools, ["list_profiles", "list_sessions"]);
});

test("DELETE /mcp는 405", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const r = await rpc(e.port, e.k.alice, undefined, "DELETE");
  assert.equal(r.status, 405);
  assert.equal(r.headers.allow, "POST");
});

test("관문 두 대를 번갈아 써도 동작", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const gw2 = buildGateway({ nfsRoot: e.nfsRoot, logRoot: e.logRoot, internalToken: TOKEN, keys: e.keys, users: e.users } as any);
  await gw2.listen({ port: 0, host: "127.0.0.1" });
  after(() => gw2.close());
  const port2 = (gw2.server.address() as any).port;
  let n = 0;
  const served = new Map<string, number>();
  const fetchAlt: typeof fetch = async (input, init) => {
    const u = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    u.port = String(n++ % 2 ? port2 : e.port);
    const r = await fetch(u, init);
    if (r.ok) served.set(u.port, (served.get(u.port) ?? 0) + 1);
    return r;
  };
  const c = new Client({ name: "test", version: "0.0.0" });
  await c.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${e.port}/mcp`), { fetch: fetchAlt, requestInit: { headers: { authorization: "Bearer " + e.k.alice } } }));
  clients.push(c);
  assert.equal((await c.listTools()).tools.length, 11);
  const id = await mkSess(c);
  await c.callTool({ name: "send_message", arguments: { profile: "p1", id, message: "hi" } });
  assert.ok(JSON.stringify(((await c.callTool({ name: "get_history", arguments: { profile: "p1", id } })) as any).structuredContent).includes("echo: hi"));
  assert.ok(served.get(String(e.port))! >= 2 && served.get(String(port2))! >= 2, JSON.stringify([...served]));
});

test("REST와 MCP의 권한 결과가 같음", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const A = (await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1" })).json.id;
  const B = (await e.call("POST", "/v1/sessions", e.k.bob, { profile: "p1" })).json.id;
  const mc: Record<string, Client> = {};
  for (const w of ["admin", "alice", "bob"] as const) mc[w] = await mcpClient(e.port, e.k[w]);
  const S = (id: string) => `/v1/sessions/p1/${id}`;
  const msg = { message: "x", stream: false };
  const rows: [string, string, object, string, string, unknown, number][] = [
    ["bob", "get_history", { profile: "p1", id: A }, "GET", S(A) + "/messages", undefined, 403],
    ["bob", "send_message", { profile: "p1", id: A, message: "x" }, "POST", S(A) + "/messages", msg, 403],
    ["admin", "get_history", { profile: "p1", id: A }, "GET", S(A) + "/messages", undefined, 200],
    ["alice", "send_message", { profile: "p1", id: B, message: "x" }, "POST", S(B) + "/messages", msg, 403],
    ["alice", "abort", { profile: "p1", id: B }, "POST", S(B) + "/abort", undefined, 403],
    ["alice", "get_history", { profile: "p1", id: B }, "GET", S(B) + "/messages", undefined, 403],
    ["alice", "create_session", { profile: "p2" }, "POST", "/v1/sessions", { profile: "p2" }, 403],
    ["alice", "create_session", { profile: "p1", base: true }, "POST", "/v1/sessions", { profile: "p1", base: true }, 400],
    ["alice", "get_history", { profile: "p1", id: "nope" }, "GET", S("nope") + "/messages", undefined, 404],
    ["alice", "list_sessions", { profile: "p2" }, "GET", "/v1/sessions?profile=p2", undefined, 403],
  ];
  for (const [w, tool, args, method, url, body, want] of rows) {
    const rest = (await e.call(method, url, (e.k as any)[w], body)).status;
    const mcp = errStatus(await mc[w].callTool({ name: tool, arguments: args as any }));
    assert.equal(mcp, rest === 204 ? 200 : rest, `${w} ${tool}`);
    assert.equal(mcp, want, `${w} ${tool}`);
  }
});

test("MCP create_session은 extraPaths를 받지 않음(400, 서버에 닿지 않음), 보통 생성은 그대로 됨", async () => {
  const e = await mkEnv();
  const f = await fakeAgent("extra");
  announce(e, f.addr);
  const c = await mcpClient(e.port, e.k.alice);
  const before = f.hits.n;
  assert.equal(errStatus(await c.callTool({ name: "create_session", arguments: { profile: "p1", extraPaths: [{ path: "/data/work/a", write: true }] } })), 400);
  assert.equal(f.hits.n, before, "rejected call never reached the agent server");
  assert.equal(errStatus(await c.callTool({ name: "create_session", arguments: { profile: "p1", workspace: "/data/work/a" } })), 400);
  assert.equal(f.hits.n, before, "rejected workspace call never reached the agent server");
  const ok: any = await c.callTool({ name: "create_session", arguments: { profile: "p1", lot: "L1" } });
  assert.equal(ok.structuredContent.id, "s1");
  assert.deepEqual(f.hits.bodies.at(-1), { lot: "L1" });
});

test("MCP list_sessions와 create_session의 답에도 extraPaths가 없음", async () => {
  const e = await mkEnv();
  const f = await fakeAgent("extra");
  announce(e, f.addr);
  f.hits.reply = { id: "s1", owner: "alice", workspace: "/data/work/a", extraPaths: [{ path: "/data/work/a", write: true }] };
  f.hits.list = [f.hits.reply];
  const c = await mcpClient(e.port, e.k.alice);
  const made: any = await c.callTool({ name: "create_session", arguments: { profile: "p1" } });
  assert.deepEqual(made.structuredContent, { id: "s1", owner: "alice", workspace: "/data/work/a" });
  const ls: any = await c.callTool({ name: "list_sessions", arguments: { profile: "p1" } });
  assert.deepEqual(ls.structuredContent.sessions, [{ id: "s1", owner: "alice", workspace: "/data/work/a" }]);
});

// Wiki reads: every tool answers with the body of its HTTP route, a hidden category like a missing one.
async function wikiEnv() {
  const e = await mkEnv({ maxActive: [5] });
  mkdirSync(path.dirname(e.p.libraryFile), { recursive: true });
  const cat = (name: string, extra: object = {}) => ({ name, source: path.join(e.root, "src", name), description: `${name} 설명`, ...extra });
  writeFileSync(e.p.libraryFile, JSON.stringify([cat("one", { wiki: true }), cat("two", { profiles: ["p2"] })]));
  mkdirSync(path.join(e.p.libraryRoot, "one", "a", "wiki", "sub"), { recursive: true });
  writeFileSync(path.join(e.p.libraryRoot, "one", "a", "wiki", "index.md"), "# 목차\n본문");
  writeFileSync(path.join(e.p.libraryRoot, "one", "a", "wiki", "sub", "x.md"), "x");
  return { e, c: await mcpClient(e.port, e.k.alice) };
}
const wikiCall = (c: Client, name: string, args: object) => c.callTool({ name, arguments: args as any }) as Promise<any>;

test("list_library·list_library_items: 경로와 같은 본문, 안 보이는 카테고리는 없는 것과 같음", async () => {
  const { e, c } = await wikiEnv();
  const lib = await wikiCall(c, "list_library", {});
  assert.deepEqual(lib.structuredContent, (await e.call("GET", "/v1/library", e.k.alice)).json);
  assert.deepEqual(lib.structuredContent.categories.map((x: any) => x.name), ["lot", "one"]);
  assert.equal(text(lib), JSON.stringify(lib.structuredContent));
  const items = await wikiCall(c, "list_library_items", { category: "one" });
  assert.deepEqual(items.structuredContent, (await e.call("GET", "/v1/library/one/items", e.k.alice)).json);
  assert.deepEqual(items.structuredContent.items.map((i: any) => [i.name, i.pages]), [["a", 2]]);
  for (const category of ["two", "nope", "a..b"]) assert.equal(text(await wikiCall(c, "list_library_items", { category })), "error 404: category not found", category);
  assert.equal(text(await wikiCall(c, "list_library_items", { category: "code" })), "error 404: category not found");
  assert.equal(errStatus(await wikiCall(c, "list_library_items", {})), 400);
});

test("read_wiki_page: 가장 긴 유효 경로도 목록에 나오고 읽힌다", async () => {
  const { e, c } = await wikiEnv();
  const long = ["a", "b", "c", "d"].map((x) => x.repeat(100)).concat("e".repeat(97) + ".md").join("/");
  assert.equal(long.length, 504);
  mkdirSync(path.join(e.p.libraryRoot, "one", "a", "wiki", path.dirname(long)), { recursive: true });
  writeFileSync(path.join(e.p.libraryRoot, "one", "a", "wiki", long), "깊다");
  const pages = await wikiCall(c, "list_wiki_pages", { category: "one", item: "a" });
  assert.ok(pages.structuredContent.pages.some((x: any) => x.path === long));
  assert.deepEqual((await wikiCall(c, "read_wiki_page", { category: "one", item: "a", path: long })).structuredContent, { path: long, content: "깊다" });
});

test("list_wiki_pages·read_wiki_page: 경로와 같은 본문과 오류 문구", async () => {
  const { e, c } = await wikiEnv();
  const lines: any[] = [];
  (e.gw.log as any).info = (o: any) => lines.push(o);
  const pages = await wikiCall(c, "list_wiki_pages", { category: "one", item: "a" });
  assert.deepEqual(pages.structuredContent, (await e.call("GET", "/v1/library/one/a/wiki", e.k.alice)).json);
  assert.deepEqual(pages.structuredContent.pages.map((x: any) => [x.path, x.title]), [["index.md", "목차"], ["sub/x.md", "x"]]);
  const page = await wikiCall(c, "read_wiki_page", { category: "one", item: "a", path: "sub/x.md" });
  assert.deepEqual(page.structuredContent, { path: "sub/x.md", content: "x" });
  assert.deepEqual(page.structuredContent, (await e.call("GET", "/v1/library/one/a/wiki/sub/x.md", e.k.alice)).json);
  assert.ok(lines.some((l) => l.tool === "read_wiki_page" && l.category === "one" && l.item === "a" && l.status === 200), JSON.stringify(lines));
  for (const [tool, args] of [["list_wiki_pages", { category: "two", item: "a" }], ["read_wiki_page", { category: "two", item: "a", path: "index.md" }], ["read_wiki_page", { category: "nope", item: "a", path: "index.md" }]] as const) {
    assert.equal(text(await wikiCall(c, tool, args)), "error 404: category not found", tool);
  }
  for (const [path_, status] of [["../x.md", 400], ["a.txt", 400], ["missing.md", 404]] as const) {
    const r = await wikiCall(c, "read_wiki_page", { category: "one", item: "a", path: path_ });
    const h = await e.call("GET", "/v1/library/one/a/wiki/" + path_, e.k.alice);
    assert.equal(text(r), `error ${status}: ${h.json.error}`, path_);
  }
  assert.equal(errStatus(await wikiCall(c, "read_wiki_page", { category: "one", item: "..", path: "index.md" })), 400);
});

test("search_wiki: 경로와 같은 본문, 감사 줄에는 글자 수만, 안 보이는 카테고리는 없는 것과 같음", async () => {
  const { e, c } = await wikiEnv();
  const lines: any[] = [];
  (e.gw.log as any).info = (o: any) => lines.push(o);
  const r = await wikiCall(c, "search_wiki", { q: "본문" });
  assert.deepEqual(r.structuredContent, { results: [{ category: "one", item: "a", path: "index.md", title: "목차", line: 2, text: "본문" }], truncated: false });
  assert.deepEqual(r.structuredContent, (await e.call("GET", "/v1/library/search?q=" + encodeURIComponent("본문"), e.k.alice)).json);
  assert.deepEqual((await wikiCall(c, "search_wiki", { q: "본문", category: "one", item: "a" })).structuredContent, r.structuredContent);
  const l = lines.find((x) => x.tool === "search_wiki");
  assert.equal(l.chars, "2");
  assert.ok(!JSON.stringify(lines).includes("본문"), JSON.stringify(lines));
  for (const category of ["two", "nope", "code"]) assert.equal(text(await wikiCall(c, "search_wiki", { q: "본문", category })), "error 404: category not found", category);
  for (const q of ["x", "x".repeat(101)]) assert.equal(errStatus(await wikiCall(c, "search_wiki", { q })), 400);
});

test("세션 묶음은 MCP에 없음: list_sessions·create_session 결과에 group이 없고 create_session은 group을 받지 않음", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const g = (await e.call("POST", "/v1/session-groups", e.k.alice, { profile: "p1", name: "a" })).json;
  const s = await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1", group: g.id });
  assert.equal(s.json.group, g.id);
  const c = await mcpClient(e.port, e.k.alice);
  const ls: any = await c.callTool({ name: "list_sessions", arguments: { profile: "p1" } });
  assert.deepEqual(ls.structuredContent.sessions.map((x: any) => [x.id, "group" in x]), [[s.json.id, false]]);
  assert.ok(!text(ls).includes(g.id));
  const cs: any = await c.callTool({ name: "create_session", arguments: { profile: "p1" } });
  assert.ok(cs.structuredContent.id && !("group" in cs.structuredContent));
  assert.equal(errStatus(await c.callTool({ name: "create_session", arguments: { profile: "p1", group: g.id } })), 400);
});
