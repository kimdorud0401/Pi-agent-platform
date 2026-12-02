import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { profileLock } from "../../src/gateway/profile-refs.ts";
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

test("D6: 지워진 프로파일에 profileLock을 걸면 404이고 폴더를 되살리지 않는다. 안쪽 함수의 ENOENT는 그대로 나온다", async () => {
  const e = await setup();
  const dir = e.p.profileDir("m");
  assert.equal((await e.call("DELETE", "/v1/admin/profiles/m", A(e))).status, 204);
  await assert.rejects(profileLock(dir, async () => "never"), (x: any) => x.statusCode === 404 && x.message === 'profile "m" not found');
  assert.equal(existsSync(dir), false);
  mkdirSync(dir, { recursive: true });
  await assert.rejects(profileLock(dir, async () => { throw Object.assign(new Error("inner"), { code: "ENOENT" }); }), (x: any) => x.statusCode === undefined && x.message === "inner");
});

// Either "assigned, and the delete answered 409" or "deleted, and the assign answered 400": never a profile naming a missing server.
test("D6: 프로파일에 서버를 배정하는 것과 서버 삭제가 동시에 와도 없는 서버를 가리키는 프로파일이 남지 않는다", async () => {
  const e = await setup();
  for (let i = 0; i < 8; i++) {
    const n = `s${i}`, prof = `r${i}`;
    addProfile(e, prof, { runtimeVersion: "1.5.2", piMcp: false, piExtensions: false });
    assert.equal((await e.call("POST", "/v1/admin/mcp-servers", A(e), { name: n, url: `http://h/${n}` })).status, 201);
    assert.equal((await e.call("POST", "/v1/admin/model-servers", A(e), { name: n, baseUrl: `http://h/${n}`, models: [{ id: "q" }] })).status, 201);
    const [a, d, ma, md] = await Promise.all([
      e.call("PUT", `/v1/admin/profiles/${prof}/mcp`, A(e), { servers: [n] }),
      e.call("DELETE", `/v1/admin/mcp-servers/${n}`, A(e)),
      e.call("PUT", `/v1/admin/profiles/${prof}/models`, A(e), { refs: [`${n}/q`], default: `${n}/q` }),
      e.call("DELETE", `/v1/admin/model-servers/${n}`, A(e)),
    ]);
    assert.ok((a.status === 200 && d.status === 409) || (a.status === 400 && d.status === 204), `mcp ${a.status}/${d.status}`);
    assert.ok((ma.status === 200 && md.status === 409) || (ma.status === 400 && md.status === 204), `models ${ma.status}/${md.status}`);
    const pj = json(path.join(e.p.profileDir(prof), "profile.json"));
    assert.deepEqual([pj.mcpServers?.includes(n) ?? false, pj.modelRefs?.includes(`${n}/q`) ?? false], [a.status === 200, ma.status === 200]);
  }
});
