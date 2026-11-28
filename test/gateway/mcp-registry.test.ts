import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { test } from "node:test";
import { computeMcpTools } from "../../src/gateway/mcp-registry.ts";
import { addProfile, mkEnv } from "./env.ts";
import { startMcpTest } from "../fixtures/mcp-test-server.mjs";

type Env = Awaited<ReturnType<typeof mkEnv>>;
const U = "/v1/admin/mcp-servers";
const setup = async () => { const e = await mkEnv(); addProfile(e, "m", { runtimeVersion: "1.5.2", piMcp: false, piExtensions: false }); return e; };
const pjOf = (e: Env, n = "m") => JSON.parse(readFileSync(path.join(e.p.profileDir(n), "profile.json"), "utf8"));
const mcpFile = (e: Env, n = "m") => path.join(e.p.profileDir(n), "agent", "mcp.json");
const mcpOf = (e: Env, n = "m") => JSON.parse(readFileSync(mcpFile(e, n), "utf8"));
const reg = (e: Env) => JSON.parse(readFileSync(path.join(e.p.authDir, "mcp-servers.json"), "utf8")).servers;

test("등록·조회: 토큰은 응답에 없고 hasToken만, Authorization이면 Bearer가 붙고 $는 이스케이프", async () => {
  const e = await setup();
  assert.equal((await e.call("POST", U, e.k.admin, { name: "docs", url: "http://10.0.0.7:9000/mcp", token: "ab$cd", description: "제품 문서 검색", hiddenTools: ["delete_*"], timeoutSec: 60 })).status, 201);
  assert.equal((await e.call("POST", U, e.k.admin, { name: "x-api", url: "https://h/mcp", tokenHeader: "X-Api-Key", token: "!k$ey", exposure: "codemode" })).status, 201);
  assert.equal((await e.call("POST", U, e.k.admin, { name: "docs", url: "http://h/mcp" })).status, 409);
  const r = await e.call("GET", U, e.k.admin);
  assert.equal(JSON.stringify(r.json).includes("ab$"), false);
  assert.deepEqual(r.json.map((s: any) => [s.name, s.hasToken, s.tokenHeader, s.exposure, s.usedBy]), [["docs", true, "Authorization", "direct", []], ["x-api", true, "X-Api-Key", "codemode", []]]);
  assert.deepEqual([r.json[0].description, r.json[0].hiddenTools, r.json[0].timeoutSec], ["제품 문서 검색", ["delete_*"], 60]);
  assert.equal(reg(e).docs.token, "Bearer ab$$cd");
  assert.equal(reg(e)["x-api"].token, "$!k$$ey");
  // A token with a space is the whole value; "" keeps, null removes.
  await e.call("PUT", `${U}/docs`, e.k.admin, { token: "Basic a b" });
  assert.equal(reg(e).docs.token, "Basic a b");
  await e.call("PUT", `${U}/docs`, e.k.admin, { token: "", description: "새 설명" });
  assert.deepEqual([reg(e).docs.token, reg(e).docs.description], ["Basic a b", "새 설명"]);
  // Changing the header without the token again would leave a Bearer prefix on the wrong header.
  assert.equal((await e.call("PUT", `${U}/docs`, e.k.admin, { tokenHeader: "X-Key" })).status, 400);
  assert.equal((await e.call("PUT", `${U}/docs`, e.k.admin, { tokenHeader: "X-Key", token: "k1" })).status, 200);
  assert.equal(reg(e).docs.token, "k1");
  await e.call("PUT", `${U}/docs`, e.k.admin, { token: null, timeoutSec: null });
  assert.equal(reg(e).docs.token, undefined); assert.equal(reg(e).docs.timeoutSec, undefined);
  assert.ok((await e.auditLines()).some((x) => x.method === "PUT" && x.target === "docs"));
});

test("검증: 밑줄 이름·command 필드·sse/stdio URL 아님·exposure 값·hiddenTools 형식·설명 줄바꿈 → 400", async () => {
  const e = await setup();
  const bad = [
    { name: "my_srv", url: "http://h/mcp" }, { name: "Up", url: "http://h/mcp" }, { name: "constructor_", url: "http://h/mcp" },
    { name: "a", url: "http://h/mcp", command: "npx" }, { name: "a", url: "ftp://h/mcp" }, { name: "a", url: "http://" },
    { name: "a", url: "http://h/mcp", exposure: "hidden" }, { name: "a", url: "http://h/mcp", hiddenTools: ["a b"] },
    { name: "a", url: "http://h/mcp", description: "two\nlines" }, { name: "a", url: "http://h/mcp", tokenHeader: "X Y" },
    { name: "a", url: "http://h/mcp", token: "한글" }, { name: "a", url: "http://h/mcp", timeoutSec: 0 }, { name: "a", url: "http://h/mcp", oauth: {} }, { name: "a", url: "http://u:p@h/mcp" }, { name: "a", url: "http://u@h/mcp" },
  ];
  for (const b of bad) assert.equal((await e.call("POST", U, e.k.admin, b)).status, 400, JSON.stringify(b));
  assert.equal(existsSync(path.join(e.p.authDir, "mcp-servers.json")), false);
  assert.equal((await e.call("PUT", `${U}/constructor`, e.k.admin, { description: "x" })).status, 404);
});

test("computeMcpTools: direct 둘 → mcp__a__*, mcp__b_c__*; codemode가 있으면 codemode, 손으로 넣은 서버도 포함", () => {
  assert.deepEqual(computeMcpTools([{ name: "a", exposure: "direct" }, { name: "b-c", exposure: "direct" }]), ["mcp__a__*", "mcp__b_c__*"]);
  assert.deepEqual(computeMcpTools([{ name: "a", exposure: "direct" }, { name: "c", exposure: "codemode" }]), ["codemode", "mcp__a__*", "mcp__c__*"]);
  assert.deepEqual(computeMcpTools([{ name: "a", exposure: "direct" }], [{ name: "loc.al", exposure: "deferred" }]), ["mcp__a__*", "mcp__loc_al__*", "tool_search"]);
});

test("프로파일에 선택: mcp.json에 url·headers·exposure·toolExposure, profile.json에 mcpServers·mcpTools·piMcp; 손으로 넣은 서버는 보존", async () => {
  const e = await setup();
  await e.call("POST", U, e.k.admin, { name: "docs", url: "http://h/mcp", token: "t$1", description: "문서", hiddenTools: ["slow", "del_*"], timeoutSec: 30 });
  await e.call("POST", U, e.k.admin, { name: "code-x", url: "http://c/mcp", exposure: "codemode" });
  writeFileSync(mcpFile(e), JSON.stringify({ autoEnableCodemode: false, mcpServers: { mine: { command: "x" }, docs_old: { url: "http://o" } } }));
  assert.equal((await e.call("PUT", "/v1/admin/profiles/m/mcp", e.k.admin, { servers: ["nope"] })).status, 400);
  const r = await e.call("PUT", "/v1/admin/profiles/m/mcp", e.k.admin, { servers: ["docs", "code-x"] });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const m = mcpOf(e);
  assert.equal(m.autoEnableCodemode, false);
  // Hand-written servers stay but are switched off (marker) until piMcpLocal is turned on.
  assert.deepEqual(m.mcpServers.mine, { command: "x", enabled: false, "x-agent-gateway": "disabled" });
  assert.deepEqual(m.mcpServers.docs, { url: "http://h/mcp", headers: { "X-Agent-Call": "1", Authorization: "Bearer t$$1" }, description: "문서", exposure: "direct", toolExposure: { slow: "hidden", "del_*": "hidden" }, timeout: 30 });
  assert.deepEqual(m.mcpServers["code-x"], { url: "http://c/mcp", headers: { "X-Agent-Call": "1" }, exposure: "codemode" });
  let pj = pjOf(e);
  assert.deepEqual([pj.mcpServers, pj.piMcp, pj.piExtensions, pj.piMcpLocal], [["docs", "code-x"], true, false, undefined]);
  assert.deepEqual(pj.mcpTools, ["codemode", "mcp__code_x__*", "mcp__docs__*"]);
  // Turning hand-written servers on: markers go, their tools join --tools.
  assert.equal((await e.call("PUT", "/v1/admin/profiles/m/mcp", e.k.admin, { servers: ["docs", "code-x"], local: true })).status, 200);
  assert.deepEqual(mcpOf(e).mcpServers.mine, { command: "x" });
  assert.deepEqual([pjOf(e).piMcpLocal, pjOf(e).mcpTools], [true, ["codemode", "mcp__code_x__*", "mcp__docs__*", "mcp__docs_old__*", "mcp__mine__*"]]);
  assert.equal((await e.call("PUT", "/v1/admin/profiles/m", e.k.admin, { profileJson: { ...pjOf(e), piMcp: false } })).status, 400);
  const d = (await e.call("GET", "/v1/admin/profiles/m", e.k.admin)).json;
  assert.deepEqual([d.mcpServers, d.localMcp], [["docs", "code-x"], ["docs_old", "mine"]]);
  // Raw editor cannot change the derived fields.
  pj = pjOf(e);
  assert.equal((await e.call("PUT", "/v1/admin/profiles/m", e.k.admin, { profileJson: { ...pj, mcpTools: [] } })).status, 400);
  // A hand-made entry whose name matches a registry server up to -/_ is refused.
  writeFileSync(mcpFile(e), JSON.stringify({ mcpServers: { ...mcpOf(e).mcpServers, code_x: { url: "http://other" } } }));
  assert.equal((await e.call("PUT", "/v1/admin/profiles/m/mcp", e.k.admin, { servers: ["code-x"] })).status, 409);
});

test("선택을 모두 빼면 piMcp:false(손으로 적은 서버가 있어도), mcp.json은 그 서버가 있으면 남음; 손으로 적은 서버만 켜기; 중단된 저장은 다시 저장으로 복구", async () => {
  const e = await setup();
  await e.call("POST", U, e.k.admin, { name: "docs", url: "http://h/mcp" });
  await e.call("PUT", "/v1/admin/profiles/m/mcp", e.k.admin, { servers: ["docs"] });
  assert.equal((await e.call("PUT", "/v1/admin/profiles/m/mcp", e.k.admin, { servers: [] })).status, 200);
  assert.equal(existsSync(mcpFile(e)), false);
  let pj = pjOf(e);
  assert.deepEqual([pj.piMcp, pj.mcpServers, pj.mcpTools], [false, undefined, undefined]);
  // Interrupted save: mcp.json has the entry but profile.json does not name it.
  writeFileSync(mcpFile(e), JSON.stringify({ mcpServers: { docs: { url: "http://h/mcp" }, mine: { url: "http://m", exposure: "direct" }, off: { url: "http://o", enabled: false } } }));
  assert.equal((await e.call("PUT", "/v1/admin/profiles/m/mcp", e.k.admin, { servers: ["docs"] })).status, 200);
  assert.deepEqual(pjOf(e).mcpTools, ["mcp__docs__*"]);
  // Deselect with a hand-written server left: MCP goes off (I1), the entry stays, switched off.
  await e.call("PUT", "/v1/admin/profiles/m/mcp", e.k.admin, { servers: [] });
  pj = pjOf(e);
  assert.deepEqual(Object.keys(mcpOf(e).mcpServers), ["mine", "off"]);
  assert.deepEqual([pj.piMcp, pj.mcpTools, mcpOf(e).mcpServers.mine.enabled], [false, undefined, false]);
  // Only hand-written servers: piMcp on; an entry switched off by hand stays off and out of --tools.
  await e.call("PUT", "/v1/admin/profiles/m/mcp", e.k.admin, { servers: [], local: true });
  pj = pjOf(e);
  assert.deepEqual([pj.piMcp, pj.piMcpLocal, pj.mcpTools], [true, true, ["mcp__mine__*"]]);
  assert.deepEqual([mcpOf(e).mcpServers.mine, mcpOf(e).mcpServers.off], [{ url: "http://m", exposure: "direct" }, { url: "http://o", enabled: false }]);
  await e.call("PUT", "/v1/admin/profiles/m/mcp", e.k.admin, { servers: [], local: false });
  assert.deepEqual([pjOf(e).piMcp, pjOf(e).piMcpLocal], [false, undefined]);
  // A hand-written name that cannot fit mcpTools: a clear 422, nothing written.
  writeFileSync(mcpFile(e), JSON.stringify({ mcpServers: { ["n".repeat(70)]: { url: "http://m" } } }));
  const long = await e.call("PUT", "/v1/admin/profiles/m/mcp", e.k.admin, { servers: [], local: true });
  assert.equal(long.status, 422); assert.match(long.json.error, /longer than 64/);
  assert.equal(pjOf(e).piMcpLocal, undefined);
  // Broken or symlinked mcp.json: GET shows localMcp null; saving is 422.
  writeFileSync(mcpFile(e), "{broken");
  assert.equal((await e.call("GET", "/v1/admin/profiles/m", e.k.admin)).json.localMcp, null);
  assert.equal((await e.call("PUT", "/v1/admin/profiles/m/mcp", e.k.admin, { servers: ["docs"] })).status, 422);
});

test("서버 수정은 쓰는 프로파일의 mcp.json·mcpTools를 다시 씀; 쓰이는 서버 삭제 409", async () => {
  const e = await setup();
  addProfile(e, "n", { runtimeVersion: "1.5.2" });
  await e.call("POST", U, e.k.admin, { name: "docs", url: "http://h/mcp" });
  await e.call("PUT", "/v1/admin/profiles/m/mcp", e.k.admin, { servers: ["docs"] });
  await e.call("PUT", "/v1/admin/profiles/n/mcp", e.k.admin, { servers: ["docs"] });
  writeFileSync(mcpFile(e, "n"), "{broken");
  const r = await e.call("PUT", `${U}/docs`, e.k.admin, { exposure: "codemode", url: "http://h2/mcp" });
  assert.deepEqual([r.json.rewritten, r.json.failed.map((f: any) => f.profile)], [["m"], ["n"]]);
  assert.deepEqual(mcpOf(e).mcpServers.docs, { url: "http://h2/mcp", headers: { "X-Agent-Call": "1" }, exposure: "codemode" });
  assert.deepEqual(pjOf(e).mcpTools, ["codemode", "mcp__docs__*"]);
  assert.deepEqual((await e.call("GET", U, e.k.admin)).json[0].usedBy, ["m", "n"]);
  const d = await e.call("DELETE", `${U}/docs`, e.k.admin);
  assert.equal(d.status, 409); assert.deepEqual(d.json.usedBy, ["m", "n"]);
  await e.call("POST", U, e.k.admin, { name: "free", url: "http://f/mcp" });
  assert.equal((await e.call("DELETE", `${U}/free`, e.k.admin)).status, 204);
  assert.equal((await e.call("DELETE", `${U}/free`, e.k.admin)).status, 404);
});

test("1.5 미만 422, 비관리자 403", async () => {
  const e = await setup();
  addProfile(e, "old", {});
  await e.call("POST", U, e.k.admin, { name: "docs", url: "http://h/mcp" });
  assert.equal((await e.call("PUT", "/v1/admin/profiles/old/mcp", e.k.admin, { servers: ["docs"] })).status, 422);
  assert.equal((await e.call("PUT", "/v1/admin/profiles/old/mcp", e.k.admin, { servers: [] })).status, 200);
  assert.equal(pjOf(e, "old").piMcp, undefined);
  for (const [m, u, b] of [["GET", U, undefined], ["POST", U, { name: "z", url: "http://h/mcp" }], ["PUT", `${U}/docs`, { description: "x" }], ["DELETE", `${U}/docs`, undefined], ["POST", `${U}/tools`, { name: "docs" }], ["PUT", "/v1/admin/profiles/m/mcp", { servers: [] }]] as const)
    assert.equal((await e.call(m, u, e.k.alice, b)).status, 403, `${m} ${u}`);
});

test("도구 불러오기: 시험 서버의 도구 이름, 저장된 토큰은 같은 출처에만, 리다이렉트·시간 초과는 ok:false, 토큰 가림", async () => {
  const e = await setup();
  const s = await startMcpTest();
  const hits: string[] = [];
  const other = http.createServer((req, res) => { hits.push(String(req.headers.authorization ?? "")); res.writeHead(401).end("boom " + String(req.headers.authorization ?? "").replace(/^Bearer /, "")); });
  const redir = http.createServer((req, res) => res.writeHead(307, { location: s.url }).end());
  const hang = http.createServer(() => {});
  for (const x of [other, redir, hang]) await new Promise<void>((r) => x.listen(0, "127.0.0.1", r));
  const at = (x: http.Server) => `http://127.0.0.1:${(x.address() as any).port}/mcp`;
  try {
    await e.call("POST", U, e.k.admin, { name: "t", url: s.url, token: "sec$ret" });
    const r = await e.call("POST", `${U}/tools`, e.k.admin, { name: "t" });
    assert.equal(r.json.ok, true, JSON.stringify(r.json));
    assert.deepEqual(r.json.tools.map((x: any) => x.name), ["echo", "read_file", "slow"]);
    assert.equal(s.log.find((x: any) => x.rpc === "initialize")?.headers.authorization, "Bearer sec$ret");
    // Another origin: the stored token is not sent; a typed token is, and is masked in the error.
    const o = await e.call("POST", `${U}/tools`, e.k.admin, { name: "t", url: at(other) });
    assert.equal(o.json.ok, false);
    assert.equal(hits.at(-1), "");
    const o2 = await e.call("POST", `${U}/tools`, e.k.admin, { url: at(other), token: "sec$ret" });
    assert.equal(o2.json.ok, false); assert.equal(hits.at(-1), "Bearer sec$ret");
    assert.equal(JSON.stringify(o2.json).includes("sec$ret"), false, o2.json.error);
    // M2: a same-origin server that echoes the bare stored token gets it masked.
    await e.call("POST", U, e.k.admin, { name: "t2", url: at(other), token: "bare-tok1" });
    const t2 = await e.call("POST", `${U}/tools`, e.k.admin, { name: "t2" });
    assert.equal(hits.at(-1), "Bearer bare-tok1");
    assert.equal(t2.json.ok, false); assert.equal(JSON.stringify(t2.json).includes("bare-tok1"), false, t2.json.error); assert.match(t2.json.error, /boom \*\*\*/);
    const before = s.log.length;
    const rd = await e.call("POST", `${U}/tools`, e.k.admin, { url: at(redir), token: "zz" });
    assert.equal(rd.json.ok, false);
    assert.equal(s.log.length, before); // the redirect target got nothing
    const h = await e.call("POST", `${U}/tools`, e.k.admin, { url: at(hang) });
    assert.deepEqual([h.json.ok, h.json.error], [false, "timeout"]);
    assert.equal((await e.call("POST", `${U}/tools`, e.k.admin, { name: "none" })).status, 404);
    assert.equal((await e.call("POST", `${U}/tools`, e.k.admin, {})).status, 400);
  } finally {
    for (const x of [other, redir, hang]) { x.closeAllConnections(); x.close(); }
    await s.close();
  }
});

// Command (stdio) servers (docs/adr/0002): the gateway switch, the caller's password again, and the command in the audit log.
const PW = "pw-secret1";
const CMD = { name: "files", command: "node", args: ["C:/x/server.js", "--root", "$HOME"], env: { API_KEY: "a$b", MODE: "!x" }, description: "파일" };
const cmdSetup = async (on = true) => {
  const e = await mkEnv({ mcpCommandServers: on });
  addProfile(e, "m", { runtimeVersion: "1.5.2", piMcp: false, piExtensions: false });
  await e.users.setPassword("root", PW);
  return e;
};

test("명령 서버 등록: 스위치가 꺼져 있으면 403, 비밀번호가 없거나 틀리면 403, env 값은 응답·감사 기록에 없고 명령·인자는 감사 기록에 남음, 종류는 못 바꿈", async () => {
  const off = await cmdSetup(false);
  assert.equal((await off.call("POST", U, off.k.admin, { ...CMD, password: PW })).status, 403);
  assert.equal((await off.call("GET", `${U}/options`, off.k.admin)).json.command, false);
  const e = await cmdSetup();
  assert.equal((await e.call("POST", U, e.k.admin, CMD)).status, 403);
  assert.equal((await e.call("POST", U, e.k.admin, { ...CMD, password: "nope" })).status, 403);
  assert.equal(existsSync(path.join(e.p.authDir, "mcp-servers.json")), false);
  assert.equal((await e.call("POST", U, e.k.admin, { ...CMD, password: PW })).status, 201);
  const r = await e.call("GET", U, e.k.admin);
  assert.deepEqual([r.json[0].kind, r.json[0].command, r.json[0].args, r.json[0].envNames], ["command", "node", CMD.args, ["API_KEY", "MODE"]]);
  assert.equal(JSON.stringify(r.json).includes("a$b"), false);
  const lines = await e.auditLines();
  assert.ok(lines.some((x: any) => x.target === "files" && x.status === 201 && x.command === "node C:/x/server.js --root $HOME"));
  assert.equal(JSON.stringify(lines).includes("a$b"), false);
  // A remote server has no command fields and a command server no url: the kind is fixed.
  assert.equal((await e.call("PUT", `${U}/files`, e.k.admin, { url: "http://h/mcp", password: PW })).status, 400);
  assert.equal((await e.call("POST", U, e.k.admin, { name: "r", url: "http://h/mcp", args: ["x"] })).status, 400);
  assert.equal((await e.call("POST", U, e.k.admin, { name: "r" })).status, 400);
  // env is the whole set: "" keeps the stored value, a missing name is removed, a new name needs a value.
  assert.equal((await e.call("PUT", `${U}/files`, e.k.admin, { env: { API_KEY: "", NEW: "" }, password: PW })).status, 400);
  assert.equal((await e.call("PUT", `${U}/files`, e.k.admin, { env: { API_KEY: "" } })).status, 403);
  assert.equal((await e.call("PUT", `${U}/files`, e.k.admin, { env: { API_KEY: "" }, password: PW })).status, 200);
  assert.deepEqual([reg(e).files.env, reg(e).files.args], [{ API_KEY: "a$b" }, CMD.args]);
  assert.equal((await e.call("POST", `${U}/tools`, e.k.admin, { name: "files" })).status, 400);
});

test("명령 서버 비밀번호를 다섯 번 틀리면 잠김: 맞는 비밀번호도 429, 감사 기록에 lockout", async () => {
  const e = await cmdSetup();
  for (let i = 0; i < 5; i++) assert.equal((await e.call("POST", U, e.k.admin, { ...CMD, password: "nope" })).status, 403);
  assert.equal((await e.call("POST", U, e.k.admin, { ...CMD, password: PW })).status, 429);
  assert.ok((await e.auditLines()).some((x: any) => x.event === "lockout" && x.target === "files"));
});

test("명령 서버 배정: mcp.json에 command·args·env(env만 이스케이프); 손으로 적은 같은 이름은 409; 컨테이너 프로파일에는 422(격리를 바꾸는 저장도)", async () => {
  const e = await cmdSetup();
  await e.call("POST", U, e.k.admin, { ...CMD, password: PW });
  // A hand-written stdio entry of the same name is not ours to overwrite; one with the same command is an interrupted save.
  writeFileSync(mcpFile(e), JSON.stringify({ mcpServers: { files: { command: "node", args: ["other.js"] } } })); // the same command alone is not enough
  assert.equal((await e.call("PUT", "/v1/admin/profiles/m/mcp", e.k.admin, { servers: ["files"] })).status, 409);
  writeFileSync(mcpFile(e), JSON.stringify({ mcpServers: { files: { command: "node", args: CMD.args } } }));
  assert.equal((await e.call("PUT", "/v1/admin/profiles/m/mcp", e.k.admin, { servers: ["files"] })).status, 200);
  assert.deepEqual(mcpOf(e).mcpServers.files, { command: "node", args: CMD.args, env: { API_KEY: "a$$b", MODE: "$!x" }, description: "파일", exposure: "direct" });
  assert.deepEqual([pjOf(e).mcpServers, pjOf(e).mcpTools, pjOf(e).piMcp], [["files"], ["mcp__files__*"], true]);
  const o = (await e.call("GET", `${U}/options`, e.k.admin)).json;
  assert.equal(o.command, true);
  assert.deepEqual(o.profiles.find((x: any) => x.name === "m"), { name: "m", pi15: true, container: false, servers: ["files"] });
  const c = await e.call("PUT", "/v1/admin/profiles/m", e.k.admin, { profileJson: { ...pjOf(e), isolation: "container" } });
  assert.equal(c.status, 422); assert.match(c.json.error, /command MCP servers \(files\)/);
  addProfile(e, "c", { runtimeVersion: "1.5.2", isolation: "container" });
  const a = await e.call("PUT", "/v1/admin/profiles/c/mcp", e.k.admin, { servers: ["files"] });
  assert.equal(a.status, 422); assert.match(a.json.error, /container profile/);
});

test("스위치를 끈 관문: 배정된 명령 서버는 남고 뺄 수 있고 지울 수 있지만, 새 배정과 수정은 403", async () => {
  const e = await cmdSetup(false);
  writeFileSync(path.join(e.p.authDir, "mcp-servers.json"), JSON.stringify({ servers: { files: { command: "node", exposure: "direct", updatedAt: "2026-01-01T00:00:00.000Z" } } }));
  addProfile(e, "m", { runtimeVersion: "1.5.2", piMcp: true, mcpServers: ["files"], mcpTools: ["mcp__files__*"] });
  addProfile(e, "n", { runtimeVersion: "1.5.2" });
  assert.equal((await e.call("PUT", "/v1/admin/profiles/m/mcp", e.k.admin, { servers: ["files"] })).status, 200);
  assert.equal(mcpOf(e).mcpServers.files.command, "node");
  assert.equal((await e.call("PUT", "/v1/admin/profiles/n/mcp", e.k.admin, { servers: ["files"] })).status, 403);
  assert.equal((await e.call("PUT", `${U}/files`, e.k.admin, { description: "x", password: PW })).status, 403);
  assert.equal((await e.call("PUT", "/v1/admin/profiles/m/mcp", e.k.admin, { servers: [] })).status, 200);
  assert.equal((await e.call("DELETE", `${U}/files`, e.k.admin)).status, 204);
});
