import assert from "node:assert/strict";
import http from "node:http";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { failure } from "../../src/gateway/mcp.ts";
import { OWNER_SECRET, SCHEMA, addProfile, announce, fakeAgent, mkEnv } from "./env.ts";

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

test("도구는 7개뿐", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const c = await mcpClient(e.port, e.k.alice);
  const { tools } = await c.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ["abort", "copy_session", "create_session", "get_history", "list_profiles", "list_sessions", "send_message"]);
  for (const t of tools) { assert.equal(t.inputSchema.type, "object"); assert.ok(t.outputSchema, t.name); }
});

test("7개 도구 실행", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const c = await mcpClient(e.port, e.k.alice);
  const lp: any = await c.callTool({ name: "list_profiles", arguments: {} });
  assert.deepEqual(lp.structuredContent, { profiles: [{ name: "p1", agent: "pi", model: "internal/fake" }] });
  assert.equal(text(lp), JSON.stringify(lp.structuredContent));
  const cs: any = await c.callTool({ name: "create_session", arguments: { profile: "p1", name: "mine" } });
  assert.equal(cs.structuredContent.owner, "alice");
  assert.equal(cs.structuredContent.kind, "plain");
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
  const w = await mcpClient(e.port, e.k.writer);
  const base: any = await w.callTool({ name: "create_session", arguments: { profile: "p1", base: true, lot: "L1" } });
  assert.equal(base.structuredContent.kind, "base");
  const cp: any = await c.callTool({ name: "copy_session", arguments: { profile: "p1", id: base.structuredContent.id } });
  assert.equal(cp.structuredContent.kind, "copy");
  assert.equal(cp.structuredContent.source, base.structuredContent.id);
  assert.equal(cp.structuredContent.owner, "alice");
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
  assert.equal(errStatus(await a.callTool({ name: "create_session", arguments: { profile: "p1", base: true, lot: "L1" } })), 403);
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
  announce(f, (await fakeAgent("409")).addr);
  const c1 = await mcpClient(f.port, f.k.alice);
  const r = await c1.callTool({ name: "create_session", arguments: { profile: "p1" } });
  assert.ok(text(r).startsWith("error 503: session owner unavailable, retry later"), text(r));
  const all = JSON.stringify(r);
  assert.ok(!all.includes("ownerAddr") && !all.includes("127.0.0.1") && !all.includes(OWNER_SECRET), all);

  const e = await mkEnv({ maxActive: [5] });
  const c = await mcpClient(e.port, e.k.admin);
  const id = ((await c.callTool({ name: "create_session", arguments: { profile: "p1" } })) as any).structuredContent.id;
  const t = text(await c.callTool({ name: "send_message", arguments: { profile: "p1", id, message: "__hang__", timeoutSec: 1 } }));
  assert.match(t, /^error 504: .*timed out/);
  assert.ok(t.includes("Retry later.") && t.includes("get_history"), t);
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
