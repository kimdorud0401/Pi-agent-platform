import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { addProfile, mkEnv } from "./env.ts";

const clients: Client[] = [];
after(async () => { for (const c of clients) await c.close().catch(() => {}); });

test("GET /v1/sessions/<프로파일>/<id>/tasks: 세션 사용 권한과 같고, 에이전트 서버의 기록을 그대로 돌려준다", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const id = (await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1" })).json.id as string;
  assert.deepEqual((await e.call("GET", `/v1/sessions/p1/${id}/tasks`, e.k.alice)).json, { tasks: [] });
  const at = new Date().toISOString();
  writeFileSync(path.join(e.p.sessionDir("p1", id), "tasks.json"), JSON.stringify({ tasks: [
    { id: "t1", title: "끝남", session: "c1", state: "done", createdAt: at, startedAt: at, endedAt: at },
    { id: "t2", title: "돌던", session: "c2", state: "running", createdAt: at, startedAt: at },
  ] }));
  const r = await e.call("GET", `/v1/sessions/p1/${id}/tasks`, e.k.alice);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.tasks.map((t: any) => [t.id, t.state, t.reason]), [["t1", "done", undefined], ["t2", "failed", "agent server restarted"]]);
  assert.equal((await e.call("GET", `/v1/sessions/p1/${id}/tasks`, e.k.admin)).status, 200);
  assert.equal((await e.call("GET", `/v1/sessions/p1/${id}/tasks`, e.k.bob)).status, 403); // another user's session
  assert.equal((await e.call("GET", `/v1/sessions/p2/${id}/tasks`, e.k.alice)).status, 403); // profile not allowed
  assert.equal((await e.call("GET", "/v1/sessions/p1/nope/tasks", e.k.alice)).status, 404);
  assert.equal((await e.call("GET", `/v1/sessions/p1/${id}/tasks`)).status, 401);
});

test("세션 목록과 MCP list_sessions에 parent와 task가 나간다(있을 때만)", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const child = await e.agents[0]!.mgr.create({ profile: "p1", owner: "alice", name: "t", parent: "parent-id", task: "조사" });
  const plain = await e.agents[0]!.mgr.create({ profile: "p1", owner: "alice" });
  const l = (await e.call("GET", "/v1/sessions?profile=p1", e.k.alice)).json as any[];
  const mcp = new Client({ name: "test", version: "0.0.0" });
  await mcp.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${e.port}/mcp`), { requestInit: { headers: { authorization: "Bearer " + e.k.alice } } }));
  clients.push(mcp);
  const ls: any = await mcp.callTool({ name: "list_sessions", arguments: { profile: "p1" } });
  for (const list of [l, ls.structuredContent.sessions as any[]]) {
    const c = list.find((s) => s.id === child.id), p = list.find((s) => s.id === plain.id);
    assert.deepEqual([c.parent, c.task], ["parent-id", "조사"]);
    assert.equal("parent" in p || "task" in p, false);
  }
});

test("/v1/extra-paths: ALLOW_ORCHESTRATION이 없으면 orchestration 칸이 없고, 있으면 서버 설정과 이 프로파일의 결과를 알린다", async () => {
  const off = await mkEnv({ maxActive: [5] });
  assert.equal("orchestration" in (await off.call("GET", "/v1/extra-paths?profile=p1", off.k.admin)).json, false);
  const on = await mkEnv({ maxActive: [5], orchestration: true });
  addProfile(on, "p2", { free: true, orchestrate: true, runtimeVersion: "1.5.2" });
  addProfile(on, "p3", { free: true, orchestrate: true }); // runtime "1" without SYSTEM.md: the tool has no place for its block
  const a = (await on.call("GET", "/v1/extra-paths?profile=p1", on.k.admin)).json;
  const b = (await on.call("GET", "/v1/extra-paths?profile=p2", on.k.admin)).json;
  const c = (await on.call("GET", "/v1/extra-paths?profile=p3", on.k.admin)).json;
  assert.deepEqual([a.orchestration, a.orchestrate, b.orchestration, b.orchestrate, b.free, c.orchestration, c.orchestrate], [true, false, true, true, true, true, false]);
});

test("프로파일 저장: 자유 프로파일이 아니면 orchestrate는 꺼진 것으로 저장되고, 켜는 저장은 에이전트 서버가 일을 맡길 수 있을 때만 받는다", async () => {
  const PJ = { agent: "pi", runtimeVersion: "1", model: "internal/fake" };
  const off = await mkEnv({ maxActive: [5] });
  const put = (e: typeof off, pj: object) => e.call("PUT", "/v1/admin/profiles/p2", e.k.admin, { profileJson: pj });
  // Not free: saved (no server check), and the profile does not orchestrate (the web screen turning "free" off keeps orchestrate: true in the file).
  assert.equal((await put(off, { ...PJ, orchestrate: true })).status, 200);
  assert.equal("orchestrate" in (await off.call("GET", "/v1/extra-paths?profile=p2", off.k.admin)).json, false);
  const r2 = await put(off, { ...PJ, free: true, orchestrate: true });
  assert.deepEqual([r2.status, r2.json.error], [422, "orchestration is not allowed on this server (ALLOW_ORCHESTRATION and ALLOW_FREE_PROFILES)"]);
  assert.equal((await put(off, { ...PJ, free: true, orchestrate: false })).status, 200);
  // A profile that already has it keeps saving after the setting went off (other edits are not blocked).
  addProfile(off, "p2", { free: true, orchestrate: true });
  assert.equal((await put(off, { ...PJ, free: true, orchestrate: true, idleTimeoutSec: 60 })).status, 200);

  const on = await mkEnv({ maxActive: [5], orchestration: true });
  assert.equal((await put(on, { ...PJ, free: true, orchestrate: true })).status, 200);
});
