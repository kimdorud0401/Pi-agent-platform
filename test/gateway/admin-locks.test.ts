import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { addProfile, mkEnv } from "./env.ts";

type Env = Awaited<ReturnType<typeof mkEnv>>;
const json = (f: string) => JSON.parse(readFileSync(f, "utf8"));
const setup = async () => { const e = await mkEnv(); addProfile(e, "m", { runtimeVersion: "1.5.2", piMcp: false, piExtensions: false }); return e; };
const A = (e: Env) => e.k.admin;

test("D6: 두 관리자가 동시에 다른 MCP 서버를 등록해도 둘 다 남는다", async () => {
  const e = await setup();
  const rs = await Promise.all(["a", "b", "c", "d"].map((name) => e.call("POST", "/v1/admin/mcp-servers", A(e), { name, url: `http://h/${name}` })));
  assert.deepEqual(rs.map((r) => r.status), [201, 201, 201, 201]);
  assert.deepEqual(Object.keys(json(path.join(e.p.authDir, "mcp-servers.json")).servers).sort(), ["a", "b", "c", "d"]);
});

test("D6: 두 관리자가 동시에 다른 모델 서버를 등록해도 둘 다 남는다", async () => {
  const e = await setup();
  const rs = await Promise.all(["a", "b", "c", "d"].map((name) => e.call("POST", "/v1/admin/model-servers", A(e), { name, baseUrl: `http://h/${name}`, models: [{ id: "m1" }] })));
  assert.deepEqual(rs.map((r) => r.status), [201, 201, 201, 201]);
  assert.deepEqual(Object.keys(json(path.join(e.p.authDir, "model-servers.json")).servers).sort(), ["a", "b", "c", "d"]);
});

test("D6: 한 프로파일의 설정·MCP 선택·모델 선택이 동시에 저장돼도 settings.json과 profile.json에서 서로를 지우지 않는다", async () => {
  const e = await setup();
  assert.equal((await e.call("POST", "/v1/admin/mcp-servers", A(e), { name: "docs", url: "http://h/docs" })).status, 201);
  assert.equal((await e.call("POST", "/v1/admin/model-servers", A(e), { name: "vllm", baseUrl: "http://h/v1", models: [{ id: "q" }] })).status, 201);
  const P = "/v1/admin/profiles/m";
  const rs = await Promise.all([
    e.call("PUT", `${P}/settings`, A(e), { maxRetries: 3 }),
    e.call("PUT", `${P}/settings`, A(e), { defaultThinkingLevel: "high" }),
    e.call("PUT", `${P}/mcp`, A(e), { servers: ["docs"] }),
    e.call("PUT", `${P}/models`, A(e), { refs: ["vllm/q"], default: "vllm/q" }),
  ]);
  assert.deepEqual(rs.map((r) => r.status), [200, 200, 200, 200]);
  const dir = e.p.profileDir("m");
  assert.deepEqual(json(path.join(dir, "agent", "settings.json")), { retry: { maxRetries: 3 }, defaultThinkingLevel: "high" });
  const pj = json(path.join(dir, "profile.json"));
  assert.deepEqual([pj.mcpServers, pj.modelRefs, pj.model], [["docs"], ["vllm/q"], "vllm/q"]);
  assert.ok(json(path.join(dir, "agent", "mcp.json")).mcpServers.docs);
  assert.ok(json(path.join(dir, "agent", "models.json")).providers.vllm);
  assert.equal(existsSync(path.join(dir, "profile.json.lock")), false);
  assert.equal(existsSync(path.join(dir, "agent", "profile.json.lock")), false);
});

test("D6: 레지스트리 수정(프로파일로 퍼짐)과 프로파일 저장이 동시에 와도 끝나고, 둘 다 반영된다", async () => {
  const e = await setup();
  const P = "/v1/admin/profiles/m";
  assert.equal((await e.call("POST", "/v1/admin/mcp-servers", A(e), { name: "docs", url: "http://h/docs" })).status, 201);
  assert.equal((await e.call("POST", "/v1/admin/model-servers", A(e), { name: "vllm", baseUrl: "http://h/v1", models: [{ id: "q" }, { id: "r" }] })).status, 201);
  assert.equal((await e.call("PUT", `${P}/mcp`, A(e), { servers: ["docs"] })).status, 200);
  assert.equal((await e.call("PUT", `${P}/models`, A(e), { refs: ["vllm/q"], default: "vllm/q" })).status, 200);
  const rs = await Promise.all([
    e.call("PUT", "/v1/admin/mcp-servers/docs", A(e), { description: "새 설명" }),
    e.call("PUT", "/v1/admin/model-servers/vllm", A(e), { api: "openai-responses" }),
    e.call("PUT", `${P}/settings`, A(e), { maxRetries: 2 }),
    e.call("PUT", `${P}`, A(e), { systemPrompt: "hi" }),
  ]);
  assert.deepEqual(rs.map((r) => r.status), [200, 200, 200, 200]);
  assert.deepEqual([rs[0].json.failed, rs[1].json.failed], [[], []]);
  const dir = e.p.profileDir("m");
  assert.equal(json(path.join(dir, "agent", "mcp.json")).mcpServers.docs.description, "새 설명");
  assert.equal(json(path.join(dir, "agent", "models.json")).providers.vllm.api, "openai-responses");
  assert.equal(json(path.join(dir, "agent", "settings.json")).retry.maxRetries, 2);
  assert.equal((await e.call("DELETE", "/v1/admin/mcp-servers/docs", A(e))).status, 409);
  assert.equal((await e.call("PUT", `${P}/skills`, A(e), { skills: [] })).status, 200);
  assert.equal((await e.call("PUT", `${P}/model`, A(e), { baseUrl: "http://h/v1", id: "z" })).status, 200);
});

test("D6: 프로파일을 복사해도 원본의 profile.json.lock 폴더는 따라오지 않는다", async () => {
  const e = await setup();
  mkdirSync(path.join(e.p.profileDir("m"), "profile.json.lock"));
  assert.equal((await e.call("POST", "/v1/admin/profiles", A(e), { name: "copy", from: "m" })).status, 201);
  assert.equal(existsSync(path.join(e.p.profileDir("copy"), "profile.json")), true);
  assert.equal(existsSync(path.join(e.p.profileDir("copy"), "profile.json.lock")), false);
});
