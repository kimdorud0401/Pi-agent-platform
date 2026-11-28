// Real-Pi contract: a Pi session calls another session through the gateway's own /mcp (needs env PI_CLI).
// Profile a (and b, when it calls back) gets the gateway as a registry MCP server, the way the admin screen writes it.
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildAgentServer } from "../../src/agent-server/http.ts";
import { piAdapter } from "../../src/agent-server/pi-adapter.ts";
import { SessionManager } from "../../src/agent-server/session-manager.ts";
import { buildGateway } from "../../src/gateway/http.ts";
import { KeyStore } from "../../src/gateway/keys.ts";
import { computeMcpTools, planProfileMcp, writeProfileMcp } from "../../src/gateway/mcp-registry.ts";
import { UserStore } from "../../src/gateway/users.ts";
import { paths } from "../../src/shared/paths.ts";
import { startFakeModel } from "../fixtures/fake-model.mjs";

const TOKEN = "internal-secret";
const T = { skip: !process.env.PI_CLI, timeout: 120_000 };
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const freePort = () => new Promise<number>((res) => {
  const s = net.createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); });
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Model = Awaited<ReturnType<typeof startFakeModel>>;

// gateway + one agent server + profiles a and b, each with its own fake model (one FIFO tool queue per model).
async function stack(o: { maxActive?: number; bCallsBack?: boolean; mcpTimeoutSec?: number } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "a2a-pi-"));
  const p = paths(path.join(root, "nfs"), path.join(root, "logs"));
  const keys = new KeyStore(path.join(p.authDir, "keys.json"));
  const key = (await keys.issue({ subject: "agent", profiles: ["a", "b"] })).key;
  const models: Record<string, Model> = { a: await startFakeModel(), b: await startFakeModel() };
  const pids = new Set<number>();
  const adapter = { ...piAdapter, start: async (spec: any) => { const h = await piAdapter.start(spec); pids.add((h as any).pid); return h; } };
  const port = await freePort();
  const maxActive = o.maxActive ?? 10;
  // The default lease (30 s, hang fence at 25 s). A 5 s lease puts the fence at 3.3 s of wall clock, and a clock step of about 3 s (WSL2 does this every ~35 s)
  // reads as a lost lease: the server drops its sessions, which is right, but then this test saw a 503 that has nothing to do with what it proves.
  const mgr = new SessionManager({ scriptRoot: "/no-scripts", nfsRoot: path.join(root, "nfs"), logRoot: path.join(root, "logs"), serverId: "srv", addr: `127.0.0.1:${port}`, maxActive,
    extraPathRoots: [], localRunDir: path.join(root, "local"), adapters: { pi: adapter }, cliPathFor: () => process.env.PI_CLI!, leaseTtlMs: 30_000, renewMs: 500 });
  const app = buildAgentServer(mgr, TOKEN, { maxActive });
  await mgr.start();
  await app.listen({ port, host: "127.0.0.1" });
  const gw = buildGateway({ nfsRoot: path.join(root, "nfs"), logRoot: path.join(root, "logs"), internalToken: TOKEN, keys, users: new UserStore(path.join(p.authDir, "users.json"), []) });
  await gw.listen({ port: 0, host: "127.0.0.1" });
  const gwPort = (gw.server.address() as net.AddressInfo).port;
  const gwUrl = `http://127.0.0.1:${gwPort}/mcp`;
  // Profile `name` gets the gateway at `url` (this one, or another system's) as registry MCP server "gw"; Pi reads it at the next start.
  const useGateway = async (name: string, url: string, token: string) => {
    const dir = p.profileDir(name);
    const server = { url, tokenHeader: "Authorization", token: `Bearer ${token}`, exposure: "direct" as const, updatedAt: "", ...(o.mcpTimeoutSec ? { timeoutSec: o.mcpTimeoutSec } : {}) };
    await writeProfileMcp(dir, await planProfileMcp(dir, { gw: server }, ["gw"], existsSync(path.join(dir, "agent", "mcp.json")) ? ["gw"] : []));
    writeFileSync(path.join(dir, "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.5.2", model: "internal/fake", piContextFiles: false, piExtensions: false, idleTimeoutSec: 2,
      piMcp: true, mcpServers: ["gw"], mcpTools: computeMcpTools([{ name: "gw", exposure: "direct" }]) }));
  };
  for (const name of ["a", "b"]) {
    const dir = p.profileDir(name);
    mkdirSync(path.join(dir, "agent"), { recursive: true });
    writeFileSync(path.join(dir, "agent", "models.json"), JSON.stringify({ providers: { internal: { baseUrl: models[name].baseUrl, api: "openai-completions", apiKey: "dummy", models: [{ id: "fake" }] } } }));
    if (name === "a" || o.bCallsBack) await useGateway(name, gwUrl, key);
    else writeFileSync(path.join(dir, "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.5.2", model: "internal/fake", piContextFiles: false, piExtensions: false, idleTimeoutSec: 2, piMcp: false }));
  }
  const call = (method: string, url: string, body?: unknown) => new Promise<{ status: number; text: string; json: any }>((res, rej) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const r = http.request({ host: "127.0.0.1", port: gwPort, method, path: url, headers: { authorization: `Bearer ${key}`, ...(data ? { "content-type": "application/json", "content-length": Buffer.byteLength(data) } : {}) } }, (m) => {
      let text = "";
      m.setEncoding("utf8").on("data", (c) => (text += c)).on("end", () => { let json: any; try { json = JSON.parse(text); } catch {} res({ status: m.statusCode!, text, json }); });
    });
    r.on("error", rej);
    r.end(data);
  });
  const session = async (profile: string) => { const r = await call("POST", "/v1/sessions", { profile }); assert.equal(r.status, 200, r.text); return r.json.id as string; };
  const send = (profile: string, id: string, message: string, timeoutSec = 60) => call("POST", `/v1/sessions/${profile}/${id}/messages`, { message, stream: false, timeoutSec });
  const toolOut = (m: Model) => JSON.stringify((m.lastBody().messages ?? []).filter((x: any) => x.role === "tool").map((x: any) => x.content));
  const health = async () => (await (await fetch(`http://127.0.0.1:${port}/internal/health`, { headers: { "x-internal-token": TOKEN } })).json()) as { active: number };
  const close = async () => {
    await gw.close().catch(() => {}); await app.close().catch(() => {}); await mgr.stop().catch(() => {});
    for (const m of Object.values(models)) await m.close();
    for (let i = 0; i < 50 && [...pids].some(alive); i++) await sleep(100);
    rmSync(root, { recursive: true, force: true });
  };
  return { models, session, send, call, toolOut, health, pids, close, gwUrl, key, useGateway };
}

test("실제 Pi: A가 관문 MCP로 B 세션에 묻고 B의 답을 도구 결과로 받음", T, async () => {
  const s = await stack();
  try {
    const b1 = await s.session("b"), a1 = await s.session("a");
    s.models.a.queueToolCall("mcp__gw__send_message", { profile: "b", id: b1, message: "hello B" });
    const r = await s.send("a", a1, "ask B");
    assert.equal(r.status, 200, r.text);
    assert.equal(s.models.b.calls(), 1, "B's model answered once");
    assert.ok(s.toolOut(s.models.a).includes("reply 1 from the fake model"), s.toolOut(s.models.a));
  } finally { await s.close(); }
});

// Without the busy refusal each of these waited for the caller's MCP timeout (20 s here) and then ran the queued message as an extra turn.
const refused = (out: string) => assert.ok(out.includes("409") && out.includes("session is busy"), out);

for (const tool of ["send_message", "get_history"] as const) {
  test(`실제 Pi: 자기 세션에 ${tool}하면 기다리지 않고 바로 거절`, T, async () => {
    const s = await stack({ mcpTimeoutSec: 20 });
    try {
      const a1 = await s.session("a");
      s.models.a.queueToolCall(`mcp__gw__${tool}`, { profile: "a", id: a1, ...(tool === "send_message" ? { message: "to myself" } : {}) });
      const t0 = Date.now();
      const r = await s.send("a", a1, "call myself", 60);
      assert.equal(r.status, 200, r.text);
      assert.ok(Date.now() - t0 < 10_000, `took ${Date.now() - t0} ms`);
      refused(s.toolOut(s.models.a));
      await sleep(3000);
      assert.equal(s.models.a.calls(), 2, "no queued message ran as a later turn");
    } finally { await s.close(); }
  });
}

test("실제 Pi: A -> B -> A 같은 세션은 B 쪽에서 바로 거절", T, async () => {
  const s = await stack({ bCallsBack: true, mcpTimeoutSec: 20 });
  try {
    const a1 = await s.session("a"), b1 = await s.session("b");
    s.models.a.queueToolCall("mcp__gw__send_message", { profile: "b", id: b1, message: "hi B" });
    s.models.b.queueToolCall("mcp__gw__send_message", { profile: "a", id: a1, message: "hi A back" });
    const t0 = Date.now();
    const r = await s.send("a", a1, "start", 60);
    assert.equal(r.status, 200, r.text);
    assert.ok(Date.now() - t0 < 10_000, `took ${Date.now() - t0} ms`);
    refused(s.toolOut(s.models.b));
    await sleep(3000);
    assert.deepEqual([s.models.a.calls(), s.models.b.calls()], [2, 2], "no extra turns");
  } finally { await s.close(); }
});

test("실제 Pi: 연쇄 호출이 MAX_ACTIVE에 닿으면 도구 오류 503, 끝나면 프로세스 정리", T, async () => {
  const s = await stack({ maxActive: 2, bCallsBack: true, mcpTimeoutSec: 20 });
  try {
    const a1 = await s.session("a"), b1 = await s.session("b"), a2 = await s.session("a");
    s.models.a.queueToolCall("mcp__gw__send_message", { profile: "b", id: b1, message: "hop 1" });
    s.models.b.queueToolCall("mcp__gw__send_message", { profile: "a", id: a2, message: "hop 2" });
    const r = await s.send("a", a1, "start", 60);
    assert.equal(r.status, 200, r.text);
    assert.ok(s.toolOut(s.models.b).includes("503"), s.toolOut(s.models.b));
    let active = -1;
    for (let i = 0; i < 50 && active !== 0; i++) { await sleep(200); active = (await s.health()).active; }
    assert.equal(active, 0, "idle processes stopped");
    for (let i = 0; i < 50 && [...s.pids].some(alive); i++) await sleep(100);
    assert.deepEqual([...s.pids].filter(alive), [], "no Pi left running");
  } finally { await s.close(); }
});

test("실제 Pi: 시스템 둘 - X의 A가 Y의 B에 묻고, B가 X의 A를 되부르면 X 쪽에서 바로 거절", T, async () => {
  const x = await stack({ mcpTimeoutSec: 20 }), y = await stack({ mcpTimeoutSec: 20 });
  try {
    await x.useGateway("a", y.gwUrl, y.key);
    await y.useGateway("b", x.gwUrl, x.key);
    const a1 = await x.session("a"), b1 = await y.session("b");
    x.models.a.queueToolCall("mcp__gw__send_message", { profile: "b", id: b1, message: "hi Y" });
    y.models.b.queueToolCall("mcp__gw__send_message", { profile: "a", id: a1, message: "back to X" });
    const t0 = Date.now();
    const r = await x.send("a", a1, "start", 60);
    assert.equal(r.status, 200, r.text);
    assert.ok(Date.now() - t0 < 10_000, `took ${Date.now() - t0} ms`);
    refused(y.toolOut(y.models.b));
    assert.ok(x.toolOut(x.models.a).includes("from the fake model"), "A got B's answer from the other system");
    await sleep(3000);
    assert.deepEqual([x.models.a.calls(), y.models.b.calls()], [2, 2], "no extra turns");
  } finally { await x.close(); await y.close(); }
});

// The callee's turn would otherwise run on to its own timeout (600 s) with nobody reading the answer.
for (const how of ["MCP 시간 제한", "부른 쪽 중단"] as const) {
  test(`실제 Pi: ${how}으로 부른 쪽이 포기하면 불린 B의 턴도 중단`, T, async () => {
    const s = await stack({ mcpTimeoutSec: how === "MCP 시간 제한" ? 3 : 30 });
    try {
      const a1 = await s.session("a"), b1 = await s.session("b");
      s.models.b.setMode("hang");
      s.models.a.queueToolCall("mcp__gw__send_message", { profile: "b", id: b1, message: "slow" });
      const outer = s.send("a", a1, "start", 60);
      for (let i = 0; i < 100 && s.models.b.calls() === 0; i++) await sleep(100);
      assert.equal(s.models.b.calls(), 1, "B's turn reached its model");
      if (how === "부른 쪽 중단") assert.equal((await s.call("POST", `/v1/sessions/a/${a1}/abort`)).status, 204);
      await outer;
      s.models.b.setMode("ok");
      const t0 = Date.now();
      const r = await s.send("b", b1, "are you free?", 15);
      assert.equal(r.status, 200, r.text);
      assert.ok(Date.now() - t0 < 10_000, `B was still busy for ${Date.now() - t0} ms`);
    } finally { await s.close(); }
  });
}

test("실제 Pi: 사람의 요청은 바쁜 세션에서도 지금처럼 줄을 섬", T, async () => {
  const s = await stack();
  try {
    const b1 = await s.session("b");
    const [x, y] = await Promise.all([s.send("b", b1, "one"), s.send("b", b1, "two")]);
    assert.deepEqual([x.status, y.status], [200, 200], x.text + y.text);
  } finally { await s.close(); }
});
