import assert from "node:assert/strict";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { addProfile, mkEnv } from "./env.ts";

const URL_ = "/v1/admin/profiles/m/settings";
type Env = Awaited<ReturnType<typeof mkEnv>>;
const setup = async () => { const e = await mkEnv(); addProfile(e, "m", { runtimeVersion: "1.5.2" }); return e; };
const file = (e: Env) => path.join(e.p.profileDir("m"), "agent", "settings.json");
const read = (e: Env) => JSON.parse(readFileSync(file(e), "utf8"));
const put = (e: Env, body: object, key = e.k.admin) => e.call("PUT", URL_, key, body);

test("설정 저장: 보낸 키만 바뀌고 settings.json의 다른 키(extensions 등)와 compaction의 다른 값은 보존", async () => {
  const e = await setup();
  writeFileSync(file(e), JSON.stringify({ extensions: ["x"], compaction: { enabled: true, reserveTokens: 1 }, theme: "dark" }));
  assert.equal((await put(e, { keepRecentTokens: 8000, maxRetries: 5, httpIdleTimeoutMs: 0, defaultThinkingLevel: "high", httpProxy: "http://proxy.local:3128" })).status, 200);
  assert.deepEqual(read(e), { extensions: ["x"], compaction: { enabled: true, reserveTokens: 1, keepRecentTokens: 8000 }, theme: "dark", retry: { maxRetries: 5 }, httpIdleTimeoutMs: 0, defaultThinkingLevel: "high", httpProxy: "http://proxy.local:3128" });
  const g = await e.call("GET", URL_, e.k.admin);
  assert.deepEqual(g.json, { reserveTokens: 1, keepRecentTokens: 8000, maxRetries: 5, httpIdleTimeoutMs: 0, defaultThinkingLevel: "high", httpProxy: "http://proxy.local:3128", httpProxyHasAuth: false, compactionOverrides: false, otherKeys: ["extensions", "theme"] });
});

test("null이면 키 삭제, 비워진 compaction 객체는 제거", async () => {
  const e = await setup();
  assert.equal((await put(e, { reserveTokens: 100, keepRecentTokens: 200, defaultThinkingLevel: "low" })).status, 200);
  assert.equal((await put(e, { reserveTokens: null, keepRecentTokens: null, defaultThinkingLevel: null })).status, 200);
  assert.deepEqual(read(e), {});
});

test("검증: 음수·범위 밖·잘못된 수준·scheme 없는 프록시는 400, 1.5 미만 422, 깨진 settings.json 422(파일 불변), 심볼릭 링크 422", async (t) => {
  const e = await setup();
  for (const b of [{ reserveTokens: -1 }, { maxRetries: 21 }, { httpIdleTimeoutMs: 5000 }, { defaultThinkingLevel: "ultra" }, { httpProxy: "proxy:3128" }, { httpProxy: "http://a b" }, {}, { other: 1 }])
    assert.equal((await put(e, b)).status, 400, JSON.stringify(b));
  assert.equal((await put(e, { maxRetries: 1 }, e.k.alice)).status, 403);
  addProfile(e, "old", { runtimeVersion: "1.4.0" });
  assert.equal((await e.call("PUT", "/v1/admin/profiles/old/settings", e.k.admin, { maxRetries: 1 })).status, 422);
  writeFileSync(file(e), "{ broken");
  const r = await put(e, { maxRetries: 1 });
  assert.equal(r.status, 422); assert.equal(readFileSync(file(e), "utf8"), "{ broken");
  assert.equal((await e.call("GET", URL_, e.k.admin)).status, 422);
  const other = path.join(e.root, "outside.json");
  writeFileSync(other, "{}");
  addProfile(e, "lnk", { runtimeVersion: "1.5.2" });
  try { symlinkSync(other, path.join(e.p.profileDir("lnk"), "agent", "settings.json")); } catch { return t.skip("symlink not permitted"); }
  assert.equal((await e.call("PUT", "/v1/admin/profiles/lnk/settings", e.k.admin, { maxRetries: 1 })).status, 422);
  assert.equal(readFileSync(other, "utf8"), "{}");
});

test("GET: 없는 파일이면 모두 null, otherKeys에 extensions", async () => {
  const e = await setup();
  const g = await e.call("GET", URL_, e.k.admin);
  assert.deepEqual(g.json, { reserveTokens: null, keepRecentTokens: null, maxRetries: null, httpIdleTimeoutMs: null, defaultThinkingLevel: null, httpProxy: null, httpProxyHasAuth: false, compactionOverrides: false, otherKeys: [] });
  mkdirSync(path.dirname(file(e)), { recursive: true });
  writeFileSync(file(e), JSON.stringify({ extensions: ["x"], httpIdleTimeoutMs: "disabled" }));
  const g2 = await e.call("GET", URL_, e.k.admin);
  assert.deepEqual(g2.json.otherKeys, ["extensions"]); assert.equal(g2.json.httpIdleTimeoutMs, 0);
});

test("I2: 프록시의 사용자·비밀번호는 GET에서 가려지고, 고치지 않으면 그대로 남고, 가린 값을 보내면 400", async () => {
  const e = await setup();
  assert.equal((await put(e, { httpProxy: "http://bob:s3cret@proxy.local:3128" })).status, 200);
  assert.equal(read(e).httpProxy, "http://bob:s3cret@proxy.local:3128");
  const g = await e.call("GET", URL_, e.k.admin);
  assert.equal(g.json.httpProxy, "http://***@proxy.local:3128"); assert.equal(g.json.httpProxyHasAuth, true);
  assert.ok(!g.text.includes("s3cret") && !g.text.includes("bob"));
  assert.equal((await put(e, { maxRetries: 2 })).status, 200); // other field: proxy untouched
  assert.equal(read(e).httpProxy, "http://bob:s3cret@proxy.local:3128");
  assert.equal((await put(e, { httpProxy: "http://***@proxy.local:3128" })).status, 400);
  assert.equal(read(e).httpProxy, "http://bob:s3cret@proxy.local:3128");
  assert.equal((await put(e, { httpProxy: "http://plain.local:3128" })).status, 200);
  assert.equal((await e.call("GET", URL_, e.k.admin)).json.httpProxyHasAuth, false);
});

test("M4: compaction.modelOverrides가 있으면 GET이 알려 줌; 없는 프로파일 404도 감사에 대상이 남음", async () => {
  const e = await setup();
  mkdirSync(path.dirname(file(e)), { recursive: true });
  writeFileSync(file(e), JSON.stringify({ compaction: { modelOverrides: { "a/b": {} } } }));
  assert.equal((await e.call("GET", URL_, e.k.admin)).json.compactionOverrides, true);
  assert.equal((await e.call("PUT", "/v1/admin/profiles/nope/settings", e.k.admin, { maxRetries: 1 })).status, 404);
  assert.equal((await e.auditLines()).at(-1)!.target, "nope");
});
