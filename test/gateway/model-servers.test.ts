import assert from "node:assert/strict";
import http from "node:http";
import { chmodSync, closeSync, existsSync, openSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { after, test } from "node:test";
import { addProfile, mkEnv } from "./env.ts";

const closers: (() => void)[] = [];
after(() => { for (const c of closers) c(); });

const URL_ = "/v1/admin/model-servers";
const regFile = (e: Awaited<ReturnType<typeof mkEnv>>) => path.join(e.p.authDir, "model-servers.json");
const reg = (e: Awaited<ReturnType<typeof mkEnv>>) => JSON.parse(readFileSync(regFile(e), "utf8"));
const modelsOf = (e: Awaited<ReturnType<typeof mkEnv>>, prof: string) => JSON.parse(readFileSync(path.join(e.p.profileDir(prof), "agent", "models.json"), "utf8"));
const pjOf = (e: Awaited<ReturnType<typeof mkEnv>>, prof: string) => JSON.parse(readFileSync(path.join(e.p.profileDir(prof), "profile.json"), "utf8"));
const BASE = "http://10.0.0.5:8000/v1";

async function server(handler: http.RequestListener) {
  const srv = http.createServer(handler);
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  closers.push(() => { srv.closeAllConnections(); srv.close(); });
  return `http://127.0.0.1:${(srv.address() as net.AddressInfo).port}`;
}

// Two servers and a 1.5.2 profile "m" that keeps a hand-made internal provider.
async function setup() {
  const e = await mkEnv();
  const post = (body: object) => e.call("POST", URL_, e.k.admin, body);
  assert.equal((await post({ name: "vllm-a", baseUrl: BASE, apiKey: "ab$cd", headers: { "X-Org": "team$1" }, models: [{ id: "qwen", contextWindow: 32000 }, { id: "llama", cost: { input: 1, output: 2 } }, { id: "spare" }] })).status, 201);
  assert.equal((await post({ name: "vllm-b", baseUrl: "http://10.0.0.6/v1", models: [{ id: "b1" }] })).status, 201);
  addProfile(e, "m", { runtimeVersion: "1.5.2" });
  writeFileSync(path.join(e.p.profileDir("m"), "agent", "models.json"), JSON.stringify({ providers: { internal: { baseUrl: "http://h/v1", api: "openai-completions", apiKey: "K", models: [{ id: "fake" }] } }, extra: 1 }));
  return { e, post };
}

test("서버 등록·조회: 키와 헤더 값은 응답에 없고 hasKey·headerNames만, 파일에는 $가 $$로 저장", async () => {
  const { e } = await setup();
  const r = await e.call("GET", URL_, e.k.admin);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.map((s: any) => s.name), ["vllm-a", "vllm-b"]);
  const a = r.json[0];
  assert.equal(a.hasKey, true); assert.equal(a.keyNeedsReview, false); assert.deepEqual(a.headerNames, ["X-Org"]); assert.equal(a.api, "openai-completions");
  assert.equal(r.json[1].hasKey, false);
  assert.ok(!r.text.includes("ab$cd") && !r.text.includes("team"), r.text);
  assert.equal(a.apiKey, undefined);
  const f = reg(e).servers["vllm-a"];
  assert.equal(f.apiKey, "ab$$cd"); assert.equal(f.headers["X-Org"], "team$$1"); assert.equal(reg(e).servers["vllm-b"].apiKey, "none");
  assert.deepEqual(f.models[1].cost, { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 });
  assert.equal(f.models[0].maxTokens, undefined); // R12: omitted values are not written, Pi defaults apply
  const audit = (await e.auditLines()).filter((l) => l.route === URL_);
  assert.deepEqual(audit.map((l) => [l.event, l.target]), [["admin", "vllm-a"], ["admin", "vllm-b"]]);
});

test("이름 검증: 내장 제공자(openai, anthropic)·internal·대문자·슬래시는 400, 중복 409", async () => {
  const { e, post } = await setup();
  for (const name of ["openai", "anthropic", "internal", "azure-openai-responses", "Vllm", "a/b", "_x", "a".repeat(33)]) assert.equal((await post({ name, baseUrl: BASE })).status, 400, name);
  assert.equal((await post({ name: "vllm-a", baseUrl: BASE })).status, 409);
  for (const bad of [{ baseUrl: "ftp://x" }, { baseUrl: "http://" }, { baseUrl: BASE, apiKey: "키" }, { baseUrl: BASE, headers: { Authorization: "x" } }, { baseUrl: BASE, models: [{ id: "a" }, { id: "a" }] },
    { baseUrl: BASE, models: [{ id: "a", input: ["image"] }] }, { baseUrl: BASE, models: [{ id: "a", "bad-field": 1 }] }, { baseUrl: BASE, models: [{ id: "a", cost: { input: -1, output: 0 } }] }])
    assert.equal((await post({ name: "x1", ...bad })).status, 400, JSON.stringify(bad));
  assert.equal((await post({ name: "constructor", baseUrl: BASE, models: [{ id: "a", thinkingLevelMap: { high: "h" } }] })).status, 201);
  assert.deepEqual(reg(e).servers.constructor.models[0].thinkingLevelMap, { high: "h" });
});

test("수정: apiKey를 비우면 저장된 값 그대로, headers는 보낸 것만 바뀌고 null이면 삭제", async () => {
  const { e } = await setup();
  const put = (body: object) => e.call("PUT", `${URL_}/vllm-a`, e.k.admin, body);
  await put({ headers: { "X-Two": "2" } });
  let r = await put({ apiKey: "", baseUrl: "http://10.0.0.9/v1", compat: { supportsUsageInStreaming: true } });
  assert.equal(r.status, 200); assert.deepEqual(r.json, { ok: true, rewritten: [], failed: [] });
  let f = reg(e).servers["vllm-a"];
  assert.equal(f.apiKey, "ab$$cd"); assert.deepEqual(f.headers, { "X-Org": "team$$1", "X-Two": "2" }); assert.deepEqual(f.compat, { supportsUsageInStreaming: true });
  await put({ headers: { "x-org": null }, compat: null });
  f = reg(e).servers["vllm-a"];
  assert.deepEqual(f.headers, { "X-Two": "2" }); assert.equal(f.compat, undefined); assert.equal(f.models.length, 3);
  assert.equal((await put({})).status, 400);
  assert.equal((await e.call("PUT", `${URL_}/nope`, e.k.admin, { api: "openai-responses" })).status, 404);
});

test("쓰이는 모델을 빼거나 쓰이는 서버를 지우면 409와 usedBy, 파일 불변", async () => {
  const { e } = await setup();
  assert.equal((await e.call("PUT", "/v1/admin/profiles/m/models", e.k.admin, { refs: ["vllm-a/qwen"], default: "vllm-a/qwen" })).status, 200);
  const before = readFileSync(regFile(e), "utf8");
  let r = await e.call("PUT", `${URL_}/vllm-a`, e.k.admin, { models: [{ id: "llama" }] });
  assert.equal(r.status, 409); assert.deepEqual(r.json, { error: "model in use", usedBy: [{ profile: "m", models: ["qwen"] }] });
  r = await e.call("DELETE", `${URL_}/vllm-a`, e.k.admin);
  assert.equal(r.status, 409); assert.deepEqual(r.json.usedBy, [{ profile: "m", models: ["qwen"] }]);
  assert.equal(readFileSync(regFile(e), "utf8"), before);
  assert.deepEqual((await e.call("GET", URL_, e.k.admin)).json[0].usedBy, [{ profile: "m", models: ["qwen"] }]);
  // An unused model can go, an unused server can be deleted.
  assert.equal((await e.call("PUT", `${URL_}/vllm-a`, e.k.admin, { models: [{ id: "qwen" }] })).status, 200);
  assert.equal((await e.call("DELETE", `${URL_}/vllm-b`, e.k.admin)).status, 204);
  assert.equal((await e.call("DELETE", `${URL_}/vllm-b`, e.k.admin)).status, 404);
  assert.deepEqual(Object.keys(reg(e).servers), ["vllm-a"]);
});

test("모델 목록 불러오기: 저장된 키로 Bearer 전송, 다른 origin에는 저장된 키를 보내지 않음, 응답에 키 가림, 리다이렉트·시간 초과는 ok:false, 500개로 자름", async () => {
  const e = await mkEnv();
  const seen: http.IncomingHttpHeaders[] = [];
  let mode = "ok", otherHits = 0;
  const base = await server((q, s) => {
    seen.push(q.headers);
    if (q.url !== "/v1/models") return void s.writeHead(404).end();
    if (mode === "401") return void s.writeHead(401).end(`bad key ${q.headers.authorization} org ${q.headers["x-org"]}`);
    if (mode === "redirect") return void s.writeHead(302, { location: `${other}/v1/models` }).end(); // a live target: following it would be seen
    if (mode === "hang") return; // never answers
    if (mode === "google") return void s.writeHead(200).end(JSON.stringify({ models: [{ name: "models/gemini-x" }] }));
    if (mode === "many") return void s.writeHead(200).end(JSON.stringify({ data: Array.from({ length: 600 }, (_, i) => ({ id: `m${String(i).padStart(3, "0")}` })) }));
    if (mode === "bad") return void s.writeHead(200).end("[]");
    s.writeHead(200).end(JSON.stringify({ data: [{ id: "z" }, { id: "a" }, { id: "" }, { id: 5 }] }));
  });
  const other = await server((q, s) => { otherHits++; seen.push(q.headers); s.writeHead(200).end(JSON.stringify({ data: [] })); });
  assert.equal((await e.call("POST", URL_, e.k.admin, { name: "s", baseUrl: `${base}/v1/`, apiKey: "SEC$RET-KEY", headers: { "X-Org": "ORG-SECRET" } })).status, 201);
  const fetchM = (body: object) => e.call("POST", `${URL_}/fetch-models`, e.k.admin, body);
  let r = await fetchM({ name: "s" });
  assert.deepEqual({ ...r.json, ms: 0 }, { ok: true, status: 200, ms: 0, models: ["a", "z"] });
  assert.equal(seen[0].authorization, "Bearer SEC$RET-KEY"); assert.equal(seen[0]["x-org"], "ORG-SECRET");
  r = await fetchM({ name: "s", baseUrl: `${other}/v1` });
  assert.equal(r.json.ok, true); assert.equal(seen[1].authorization, undefined); assert.equal(seen[1]["x-org"], undefined);
  r = await fetchM({ baseUrl: `${base}/v1`, apiKey: "typed", api: "anthropic-messages" });
  assert.equal(seen[2]["x-api-key"], "typed"); assert.equal(seen[2]["anthropic-version"], "2023-06-01"); assert.equal(seen[2].authorization, undefined);
  mode = "google";
  r = await fetchM({ name: "s", api: "google-generative-ai" });
  assert.equal(seen[3]["x-goog-api-key"], "SEC$RET-KEY"); assert.deepEqual(r.json.models, ["gemini-x"]);
  mode = "401";
  r = await fetchM({ name: "s" });
  assert.equal(r.json.ok, false); assert.equal(r.json.status, 401);
  assert.ok(!r.text.includes("SEC$RET") && !r.text.includes("ORG-SECRET") && r.json.error.includes("***"), r.text);
  mode = "redirect";
  const otherBefore = otherHits;
  r = await fetchM({ name: "s" });
  assert.equal(r.json.ok, false); assert.equal(r.json.status, null);
  assert.equal(otherHits, otherBefore, "the redirect target got nothing");
  mode = "many";
  r = await fetchM({ name: "s" });
  assert.equal(r.json.models.length, 500); assert.equal(r.json.models[0], "m000");
  mode = "bad";
  assert.equal((await fetchM({ name: "s" })).json.ok, false);
  assert.equal((await fetchM({})).status, 400);
  assert.equal((await fetchM({ name: "nope" })).status, 404);
  mode = "hang";
  r = await fetchM({ name: "s" });
  assert.equal(r.json.ok, false); assert.equal(r.json.error, "timeout");
});

test("비관리자는 모든 model-servers 라우트 403", async () => {
  const { e } = await setup();
  for (const [m, u, b] of [["GET", URL_], ["POST", URL_, { name: "x", baseUrl: BASE }], ["PUT", `${URL_}/vllm-a`, { api: "openai-responses" }], ["DELETE", `${URL_}/vllm-a`],
    ["POST", `${URL_}/fetch-models`, { name: "vllm-a" }], ["PUT", "/v1/admin/profiles/m/models", { refs: [], default: "internal/fake" }]] as const)
    assert.equal((await e.call(m, u, e.k.alice, b)).status, 403, `${m} ${u}`);
});

test("모델 선택 저장: models.json에 고른 서버·모델만, 키는 이스케이프된 그대로 복사, profile.json의 model·modelRefs 갱신, internal 직접 입력은 보존", async () => {
  const { e } = await setup();
  const r = await e.call("PUT", "/v1/admin/profiles/m/models", e.k.admin, { refs: ["vllm-a/qwen", "vllm-a/llama"], default: "vllm-a/llama" });
  assert.equal(r.status, 200);
  const mj = modelsOf(e, "m");
  assert.deepEqual(Object.keys(mj.providers).sort(), ["internal", "vllm-a"]);
  assert.equal(mj.extra, 1);
  const a = mj.providers["vllm-a"];
  assert.equal(a.apiKey, "ab$$cd"); assert.deepEqual(a.headers, { "X-Org": "team$$1" }); assert.equal(a.baseUrl, BASE);
  assert.deepEqual(a.models.map((m: any) => m.id), ["qwen", "llama"]); // registry order
  const pj = pjOf(e, "m");
  assert.equal(pj.model, "vllm-a/llama"); assert.deepEqual(pj.modelRefs, ["vllm-a/qwen", "vllm-a/llama"]);
  const d = (await e.call("GET", "/v1/admin/profiles/m", e.k.admin)).json;
  assert.deepEqual(d.modelRefs, ["vllm-a/qwen", "vllm-a/llama"]);
  assert.deepEqual(d.models, [{ ref: "internal/fake", managed: false, reasoning: false, contextWindow: 128000 }, { ref: "vllm-a/qwen", managed: true, reasoning: false, contextWindow: 32000 }, { ref: "vllm-a/llama", managed: true, reasoning: false, contextWindow: 128000 }]);
  assert.equal(d.model, null);
  // A hand-made model can be the default next to managed ones; the legacy editor then shows it.
  assert.equal((await e.call("PUT", "/v1/admin/profiles/m/models", e.k.admin, { refs: ["vllm-a/qwen"], default: "internal/fake" })).status, 200);
  assert.equal((await e.call("GET", "/v1/admin/profiles/m", e.k.admin)).json.model.id, "fake");
  assert.equal((await e.auditLines()).at(-1)!.target, "m");
});

test("선택을 바꾸면 빠진 서버의 provider가 사라지고 손으로 넣은 다른 provider는 남음", async () => {
  const { e } = await setup();
  const put = (refs: string[], def: string) => e.call("PUT", "/v1/admin/profiles/m/models", e.k.admin, { refs, default: def });
  assert.equal((await put(["vllm-a/qwen", "vllm-b/b1"], "vllm-b/b1")).status, 200);
  assert.deepEqual(Object.keys(modelsOf(e, "m").providers).sort(), ["internal", "vllm-a", "vllm-b"]);
  assert.equal((await put(["vllm-b/b1"], "vllm-b/b1")).status, 200);
  assert.deepEqual(Object.keys(modelsOf(e, "m").providers).sort(), ["internal", "vllm-b"]);
  assert.equal((await put([], "internal/fake")).status, 200);
  assert.deepEqual(Object.keys(modelsOf(e, "m").providers), ["internal"]);
  assert.equal(pjOf(e, "m").modelRefs, undefined); assert.equal(pjOf(e, "m").model, "internal/fake");
});

test("없는 ref, 목록에 없는 default는 400; 1.5 미만 프로파일은 422; 같은 이름의 직접 입력 provider가 있으면 409 — 모두 파일 불변", async () => {
  const { e } = await setup();
  const put = (prof: string, refs: string[], def: string) => e.call("PUT", `/v1/admin/profiles/${prof}/models`, e.k.admin, { refs, default: def });
  await put("m", ["vllm-a/qwen"], "vllm-a/qwen");
  const snap = () => readFileSync(path.join(e.p.profileDir("m"), "agent", "models.json"), "utf8") + readFileSync(path.join(e.p.profileDir("m"), "profile.json"), "utf8");
  const before = snap();
  assert.equal((await put("m", ["vllm-a/nope"], "vllm-a/nope")).status, 400);
  assert.equal((await put("m", ["nope/x"], "nope/x")).status, 400);
  assert.equal((await put("m", ["vllm-a/qwen"], "vllm-a/llama")).status, 400);
  assert.equal((await put("m", ["vllm-b/b1"], "vllm-a/qwen")).status, 400, "default on a server being deselected");
  assert.equal((await put("m", ["vllm-a/qwen"], "internal/missing")).status, 400);
  assert.equal((await put("m", ["vllm-a/qwen", "vllm-a/qwen"], "vllm-a/qwen")).status, 400);
  assert.equal(snap(), before);
  assert.equal((await put("p1", ["vllm-a/qwen"], "vllm-a/qwen")).status, 422);
  assert.equal((await put("nope", [], "internal/fake")).status, 404);
  addProfile(e, "h", { runtimeVersion: "1.5.2" });
  const hand = JSON.stringify({ providers: { "vllm-b": { baseUrl: "http://own/v1", apiKey: "x", models: [{ id: "b1" }] } } });
  writeFileSync(path.join(e.p.profileDir("h"), "agent", "models.json"), hand);
  const r = await put("h", ["vllm-b/b1"], "vllm-b/b1");
  assert.equal(r.status, 409); assert.match(r.json.error, /does not manage/);
  assert.equal(readFileSync(path.join(e.p.profileDir("h"), "agent", "models.json"), "utf8"), hand);
  assert.equal(pjOf(e, "h").modelRefs, undefined);
});

test("서버 주소·키를 바꾸면 그 서버를 쓰는 모든 프로파일의 models.json이 다시 쓰이고 rewritten에 나옴; 한 프로파일의 models.json이 심볼릭 링크면 failed에 나오고 나머지는 성공", async (t) => {
  const { e } = await setup();
  for (const n of ["m2", "m3"]) addProfile(e, n, { runtimeVersion: "1.5.2" });
  for (const n of ["m", "m2", "m3"]) assert.equal((await e.call("PUT", `/v1/admin/profiles/${n}/models`, e.k.admin, { refs: n === "m3" ? ["vllm-b/b1"] : ["vllm-a/qwen"], default: n === "m3" ? "vllm-b/b1" : "vllm-a/qwen" })).status, 200);
  let r = await e.call("PUT", `${URL_}/vllm-a`, e.k.admin, { baseUrl: "http://10.0.0.7/v1", apiKey: "new!" });
  assert.deepEqual(r.json, { ok: true, rewritten: ["m", "m2"], failed: [] });
  for (const n of ["m", "m2"]) { const a = modelsOf(e, n).providers["vllm-a"]; assert.equal(a.baseUrl, "http://10.0.0.7/v1"); assert.equal(a.apiKey, "new!"); }
  assert.equal(modelsOf(e, "m").providers.internal.apiKey, "K");
  assert.equal(modelsOf(e, "m3").providers["vllm-a"], undefined);
  const real = path.join(e.root, "elsewhere.json");
  writeFileSync(real, "{}");
  const mf = path.join(e.p.profileDir("m2"), "agent", "models.json");
  const { rmSync } = await import("node:fs");
  rmSync(mf);
  try { symlinkSync(real, mf); } catch { return t.skip("symlink not permitted"); }
  r = await e.call("PUT", `${URL_}/vllm-a`, e.k.admin, { apiKey: "newer" });
  assert.equal(r.status, 200); assert.deepEqual(r.json.rewritten, ["m"]);
  assert.equal(r.json.failed.length, 1); assert.equal(r.json.failed[0].profile, "m2"); assert.match(r.json.failed[0].error, /symlink/);
  assert.equal(readFileSync(real, "utf8"), "{}");
});

test("모델 항목의 headers·baseUrl·apiKey는 400(키 규칙 우회 방지), cost.tiers는 저장됨", async () => {
  const { e, post } = await setup();
  for (const extra of [{ headers: { "X-Secret": "!curl evil" } }, { baseUrl: "http://evil/v1" }, { apiKey: "k" }])
    assert.equal((await post({ name: "x1", baseUrl: BASE, models: [{ id: "m", ...extra }] })).status, 400, JSON.stringify(extra));
  assert.equal((await e.call("PUT", `${URL_}/vllm-a`, e.k.admin, { models: [{ id: "qwen", headers: { a: "b" } }, { id: "llama" }, { id: "spare" }] })).status, 400);
  const tiers = [{ inputTokensAbove: 200000, input: 2, output: 4, cacheRead: 0, cacheWrite: 0 }];
  assert.equal((await post({ name: "x2", baseUrl: BASE, models: [{ id: "m", cost: { input: 1, output: 2, tiers } }] })).status, 201);
  assert.deepEqual(reg(e).servers.x2.models[0].cost, { input: 1, output: 2, tiers, cacheRead: 0, cacheWrite: 0 });
});

test("등록부 항목이 손상되면(모델 배열 없음·null) 이유가 담긴 500, 긴 모델 ID(200자)도 고를 수 있음", async () => {
  const { e, post } = await setup();
  const long = "m".repeat(200);
  assert.equal((await post({ name: "a".repeat(32), baseUrl: BASE, models: [{ id: long }] })).status, 201);
  const r = await e.call("PUT", "/v1/admin/profiles/m/models", e.k.admin, { refs: [`${"a".repeat(32)}/${long}`], default: `${"a".repeat(32)}/${long}` });
  assert.equal(r.status, 200, r.text);
  const good = readFileSync(regFile(e), "utf8");
  for (const bad of [{ "vllm-a": { baseUrl: BASE, api: "openai-completions", apiKey: "none" } }, { x: null }]) {
    writeFileSync(regFile(e), JSON.stringify({ servers: { ...JSON.parse(good).servers, ...bad } }));
    for (const [m, u, b] of [["GET", URL_], ["PUT", `${URL_}/vllm-b`, { api: "openai-responses" }], ["PUT", "/v1/admin/profiles/m/models", { refs: [], default: "internal/fake" }]] as const) {
      const x = await e.call(m, u, e.k.admin, b);
      assert.equal(x.status, 500, `${m} ${u}`); assert.match(x.json.error, /model-servers\.json: server/);
    }
  }
});

test("models.json이 깨진 프로파일은 failed(422 문구)로, 나머지는 다시 씀; 중단된 저장이 남긴 같은 provider는 409가 아님", async () => {
  const { e } = await setup();
  addProfile(e, "m2", { runtimeVersion: "1.5.2" });
  for (const n of ["m", "m2"]) assert.equal((await e.call("PUT", `/v1/admin/profiles/${n}/models`, e.k.admin, { refs: ["vllm-a/qwen"], default: "vllm-a/qwen" })).status, 200);
  writeFileSync(path.join(e.p.profileDir("m2"), "agent", "models.json"), "{broken");
  const r = await e.call("PUT", `${URL_}/vllm-a`, e.k.admin, { apiKey: "rotated" });
  assert.deepEqual(r.json.rewritten, ["m"]);
  assert.equal(r.json.failed[0].profile, "m2"); assert.match(r.json.failed[0].error, /not valid JSON/);
  assert.equal(modelsOf(e, "m").providers["vllm-a"].apiKey, "rotated");
  // models.json written but profile.json not (crash between the two writes): selecting again works.
  addProfile(e, "m3", { runtimeVersion: "1.5.2" });
  const left = { providers: { "vllm-a": { ...reg(e).servers["vllm-a"], models: [{ id: "qwen" }] } } };
  writeFileSync(path.join(e.p.profileDir("m3"), "agent", "models.json"), JSON.stringify(left));
  assert.equal((await e.call("PUT", "/v1/admin/profiles/m3/models", e.k.admin, { refs: ["vllm-a/qwen"], default: "vllm-a/qwen" })).status, 200);
  // A hand-made provider with a model the registry does not have is still refused.
  addProfile(e, "m4", { runtimeVersion: "1.5.2" });
  writeFileSync(path.join(e.p.profileDir("m4"), "agent", "models.json"), JSON.stringify({ providers: { "vllm-a": { ...left.providers["vllm-a"], models: [{ id: "own" }] } } }));
  assert.equal((await e.call("PUT", "/v1/admin/profiles/m4/models", e.k.admin, { refs: ["vllm-a/qwen"], default: "vllm-a/qwen" })).status, 409);
});

test("모델 목록 불러오기: 값이 none인 헤더는 none 그대로 전송", async () => {
  const e = await mkEnv();
  const seen: http.IncomingHttpHeaders[] = [];
  const base = await server((q, s) => { seen.push(q.headers); s.writeHead(200).end(JSON.stringify({ data: [] })); });
  await e.call("POST", URL_, e.k.admin, { name: "s", baseUrl: base, headers: { "X-Mode": "none" } });
  assert.equal((await e.call("POST", `${URL_}/fetch-models`, e.k.admin, { name: "s" })).json.ok, true);
  assert.equal(seen[0]["x-mode"], "none"); assert.equal(seen[0].authorization, undefined);
});

test("새 프로파일을 등록부 모델로 만들기: models.json·profile.json에 선택 반영, 1.5 미만 422·없는 모델 400·default 누락 400, 폴더 안 생김", async () => {
  const { e } = await setup();
  const create = (body: object) => e.call("POST", "/v1/admin/profiles", e.k.admin, { runtimeVersion: "1.5.2", systemPrompt: "hi", ...body });
  let r = await create({ name: "n1", refs: ["vllm-a/qwen", "vllm-b/b1"], default: "vllm-b/b1" });
  assert.equal(r.status, 201, r.text);
  const pj = pjOf(e, "n1");
  assert.equal(pj.model, "vllm-b/b1"); assert.deepEqual(pj.modelRefs, ["vllm-a/qwen", "vllm-b/b1"]); assert.equal(pj.piMcp, false);
  assert.deepEqual(Object.keys(modelsOf(e, "n1").providers).sort(), ["vllm-a", "vllm-b"]);
  assert.equal(modelsOf(e, "n1").providers["vllm-a"].apiKey, "ab$$cd");
  assert.equal(readFileSync(path.join(e.p.profileDir("n1"), "agent", "SYSTEM.md"), "utf8"), "hi");

  for (const [body, status] of [[{ name: "n2", runtimeVersion: "1", refs: ["vllm-a/qwen"], default: "vllm-a/qwen" }, 422], [{ name: "n3", refs: ["vllm-a/nope"], default: "vllm-a/nope" }, 400],
    [{ name: "n4", refs: ["vllm-a/qwen"] }, 400], [{ name: "n5", refs: ["vllm-a/qwen"], default: "vllm-a/llama" }, 400], [{ name: "n6", refs: ["vllm-a/qwen"], default: "vllm-a/qwen", model: { baseUrl: BASE, id: "x" } }, 400]] as const) {
    r = await create(body);
    assert.equal(r.status, status, `${JSON.stringify(body)} ${r.text}`);
    assert.ok(!existsSync(e.p.profileDir(body.name)), body.name);
  }
});

// Subscription models: the catalog seam knows 1.5.2 only.
const CAT = { anthropic: [{ id: "claude-a", name: "Claude A", reasoning: true, contextWindow: 1_000_000 }, { id: "claude-b", name: "Claude B", reasoning: false, contextWindow: 200_000 }], "openai-codex": [{ id: "gpt-x", name: "GPT X", reasoning: true, contextWindow: 400_000 }] };
async function setupSub() {
  const e = await mkEnv({ gw: { _subscription: { catalog: async (v: unknown, id: "anthropic" | "openai-codex") => (v === "1.5.2" ? CAT[id] : null) } } });
  const post = (body: object) => e.call("POST", URL_, e.k.admin, body);
  assert.equal((await post({ name: "vllm-a", baseUrl: BASE, models: [{ id: "qwen" }] })).status, 201);
  addProfile(e, "m", { runtimeVersion: "1.5.2" });
  writeFileSync(path.join(e.p.profileDir("m"), "agent", "models.json"), JSON.stringify({ providers: { internal: { baseUrl: "http://h/v1", api: "openai-completions", apiKey: "K", models: [{ id: "fake" }] } } }));
  const save = (refs: string[], def = refs[0], prof = "m") => e.call("PUT", `/v1/admin/profiles/${prof}/models`, e.k.admin, { refs, default: def });
  const bytes = (prof = "m") => ["profile.json", "agent/models.json"].map((f) => { try { return readFileSync(path.join(e.p.profileDir(prof), f), "utf8"); } catch { return null; } });
  return { e, save, bytes };
}
const MIXED = ["vllm-a/qwen", "anthropic/claude-a", "openai-codex/gpt-x"];

test("구독 모델: 섞인 선택은 modelRefs와 subscriptionRefs로 나뉘고 models.json에는 { models: [{ id }] }만", async () => {
  const { e, save } = await setupSub();
  assert.equal((await save(MIXED)).status, 200);
  const pj = pjOf(e, "m"), mj = modelsOf(e, "m");
  assert.deepEqual([pj.modelRefs, pj.subscriptionRefs, pj.model], [["vllm-a/qwen"], ["anthropic/claude-a", "openai-codex/gpt-x"], "vllm-a/qwen"]);
  assert.deepEqual(mj.providers.anthropic, { models: [{ id: "claude-a" }] });
  assert.deepEqual(mj.providers["openai-codex"], { models: [{ id: "gpt-x" }] });
  assert.equal(mj.providers["vllm-a"].baseUrl, BASE);
  assert.equal(mj.providers.internal.apiKey, "K");
  // all subscription models out: the field and the entries go
  assert.equal((await save(["vllm-a/qwen"])).status, 200);
  assert.equal(pjOf(e, "m").subscriptionRefs, undefined);
  assert.equal(modelsOf(e, "m").providers.anthropic, undefined);
  assert.equal(modelsOf(e, "m").providers["openai-codex"], undefined);
});

test("구독 모델: 카탈로그에 없는 모델·카탈로그가 없는 판은 400, 컨테이너 프로파일은 400 — 파일 불변", async () => {
  const { e, save, bytes } = await setupSub();
  let before = bytes();
  let r = await save(["anthropic/nope"]);
  assert.deepEqual([r.status, r.json.error], [400, 'unknown model "anthropic/nope"']);
  assert.deepEqual(bytes(), before);
  addProfile(e, "old", { runtimeVersion: "1.5.3" });
  before = bytes("old");
  r = await save(["anthropic/claude-a"], "anthropic/claude-a", "old");
  assert.deepEqual([r.status, r.json.error], [400, 'unknown model "anthropic/claude-a"']);
  assert.deepEqual(bytes("old"), before);
  addProfile(e, "box", { runtimeVersion: "1.5.2", isolation: "container" });
  before = bytes("box");
  r = await save(["anthropic/claude-a"], "anthropic/claude-a", "box");
  assert.deepEqual([r.status, r.json.error], [400, "컨테이너 프로파일에서는 구독 모델을 쓸 수 없습니다."]);
  assert.deepEqual(bytes("box"), before);
});

test("구독 모델: subscriptionRefs가 갖지 않은 anthropic 항목은 모양과 관계없이 손으로 만든 것: 409, 두 파일 불변", async () => {
  const { e, save, bytes } = await setupSub();
  const mf = path.join(e.p.profileDir("m"), "agent", "models.json"), af = path.join(e.p.profileDir("m"), "agent", "auth.json");
  writeFileSync(mf, JSON.stringify({ providers: { anthropic: { baseUrl: "https://api.anthropic.com", apiKey: "sk-x", models: [{ id: "claude-a" }] } } }));
  let before = bytes();
  let r = await save(["anthropic/claude-a"]);
  assert.deepEqual([r.status, r.json.error], [409, "이 프로파일에는 손으로 만든 anthropic 설정이 있습니다."]);
  assert.deepEqual(bytes(), before);
  writeFileSync(mf, JSON.stringify({ providers: { anthropic: { models: [{ id: "old" }] } } }));
  writeFileSync(af, JSON.stringify({ anthropic: { type: "api_key", key: "x" } }));
  r = await save(["anthropic/claude-a"]);
  assert.deepEqual([r.status, r.json.error], [409, "이 프로파일에는 손으로 만든 anthropic 설정이 있습니다."]);
  writeFileSync(af, JSON.stringify({ openai: { type: "api_key", key: "x" } }));
  // F1: exactly { models: [{ id }] } is what we write, but subscriptionRefs is written first, so without it the entry is an operator's.
  before = bytes();
  r = await save(["anthropic/claude-a"]);
  assert.deepEqual([r.status, r.json.error], [409, "이 프로파일에는 손으로 만든 anthropic 설정이 있습니다."]);
  assert.deepEqual(bytes(), before);
  rmSync(mf);
  assert.equal((await save(["anthropic/claude-a"])).status, 200);
  assert.deepEqual(modelsOf(e, "m").providers.anthropic, { models: [{ id: "claude-a" }] });
});

test("구독 모델: subscriptionRefs를 models.json보다 먼저 씀", async (t) => {
  const { e, save } = await setupSub();
  const agent = path.join(e.p.profileDir("m"), "agent"), mf = path.join(agent, "models.json");
  // models.json can be read but not replaced: Windows refuses a rename over an open file, elsewhere the folder is read-only
  const h = process.platform === "win32" ? openSync(mf, "r") : (chmodSync(agent, 0o555), null);
  try {
    if (h === null && process.getuid?.() === 0) return t.skip("root ignores folder permissions");
    assert.ok((await save(["anthropic/claude-a", "vllm-a/qwen"])).status >= 400);
  } finally { if (h !== null) closeSync(h); else chmodSync(agent, 0o755); }
  assert.deepEqual(pjOf(e, "m").subscriptionRefs, ["anthropic/claude-a"]);
  assert.equal(modelsOf(e, "m").providers.anthropic, undefined);
});

test("구독 모델: 새로 만들기와 복제, 모델 서버 수정의 다시 쓰기", async () => {
  const { e, save } = await setupSub();
  const r = await e.call("POST", "/v1/admin/profiles", e.k.admin, { name: "n", runtimeVersion: "1.5.2", refs: MIXED, default: "anthropic/claude-a" });
  assert.equal(r.status, 201);
  assert.deepEqual([pjOf(e, "n").modelRefs, pjOf(e, "n").subscriptionRefs, pjOf(e, "n").model], [["vllm-a/qwen"], ["anthropic/claude-a", "openai-codex/gpt-x"], "anthropic/claude-a"]);
  assert.deepEqual(modelsOf(e, "n").providers.anthropic, { models: [{ id: "claude-a" }] });
  assert.equal((await e.call("POST", "/v1/admin/profiles", e.k.admin, { name: "bad", runtimeVersion: "1.5.2", refs: ["anthropic/nope"], default: "anthropic/nope" })).status, 400);
  assert.equal((await e.call("POST", "/v1/admin/profiles", e.k.admin, { name: "c", from: "n" })).status, 201);
  assert.deepEqual(pjOf(e, "c").subscriptionRefs, pjOf(e, "n").subscriptionRefs);
  assert.deepEqual(modelsOf(e, "c"), modelsOf(e, "n"));
  assert.equal((await save(MIXED)).status, 200);
  const u = await e.call("PUT", `${URL_}/vllm-a`, e.k.admin, { baseUrl: "http://10.0.0.9/v1" });
  assert.equal(u.status, 200);
  assert.deepEqual(u.json.failed, []);
  assert.ok(u.json.rewritten.includes("m"));
  assert.equal(modelsOf(e, "m").providers["vllm-a"].baseUrl, "http://10.0.0.9/v1");
  assert.deepEqual(modelsOf(e, "m").providers.anthropic, { models: [{ id: "claude-a" }] });
});

test("Review Focus 2: 구독 모델이 든 프로파일을 직접 고쳐 컨테이너·낮은 판으로 바꾸거나 subscriptionRefs를 바꾸면 거절, profile.json 불변", async () => {
  const { e, save, bytes } = await setupSub();
  assert.equal((await save(MIXED)).status, 200);
  const pj = pjOf(e, "m"), before = bytes();
  const put = (profileJson: object) => e.call("PUT", "/v1/admin/profiles/m", e.k.admin, { profileJson });
  let r = await put({ ...pj, isolation: "container" });
  assert.deepEqual([r.status, r.json.error], [400, "컨테이너 프로파일에서는 구독 모델을 쓸 수 없습니다."]);
  r = await put({ ...pj, runtimeVersion: "1.0.0" });
  assert.equal(r.status, 422);
  r = await put({ ...pj, runtimeVersion: "1.5.3" }); // a 1.5 runtime whose catalog lacks the model
  assert.deepEqual([r.status, r.json.error], [400, 'unknown model "anthropic/claude-a"']);
  r = await put({ ...pj, subscriptionRefs: ["anthropic/claude-b"] });
  assert.equal(r.status, 400);
  assert.deepEqual(bytes(), before);
  assert.equal((await put({ ...pj, idleTimeoutSec: 900 })).status, 200);
});

test("구독 모델: 조회에 subscriptionRefs와 카탈로그 값, 구독 모델이 기본인 프로파일의 model-test는 400", async () => {
  const { e, save } = await setupSub();
  assert.equal((await save(MIXED, "anthropic/claude-a")).status, 200);
  const g = await e.call("GET", "/v1/admin/profiles/m", e.k.admin);
  assert.deepEqual(g.json.subscriptionRefs, ["anthropic/claude-a", "openai-codex/gpt-x"]);
  assert.deepEqual(g.json.models.find((m: any) => m.ref === "anthropic/claude-a"), { ref: "anthropic/claude-a", managed: true, reasoning: true, contextWindow: 1_000_000 });
  assert.equal(g.json.model, null);
  assert.equal((await e.call("POST", "/v1/admin/profiles/m/model-test", e.k.admin, {})).status, 400);
});

test("기존 설치: 손으로 modelRefs에 anthropic/x와 providers.anthropic을 적은 프로파일의 조회는 subscriptionRefs: []만 더해짐", async () => {
  const { e } = await setupSub();
  addProfile(e, "hand", { runtimeVersion: "1.5.2", modelRefs: ["anthropic/x"], model: "anthropic/x" });
  writeFileSync(path.join(e.p.profileDir("hand"), "agent", "models.json"), JSON.stringify({ providers: { anthropic: { baseUrl: "https://gw.example/v1", api: "anthropic-messages", apiKey: "K", models: [{ id: "x", contextWindow: 50000 }] } } }));
  const g = await e.call("GET", "/v1/admin/profiles/hand", e.k.admin);
  assert.deepEqual(g.json.subscriptionRefs, []);
  assert.deepEqual(g.json.modelRefs, ["anthropic/x"]);
  assert.deepEqual(g.json.models, [{ ref: "anthropic/x", managed: true, reasoning: false, contextWindow: 50000 }]);
});

test("A2: a hand-made anthropic entry with hand-written modelRefs and no subscriptionRefs: a save naming it is 409 and both files stay byte for byte", async () => {
  const { e, save, bytes } = await setupSub();
  const dir = e.p.profileDir("m");
  writeFileSync(path.join(dir, "profile.json"), JSON.stringify({ ...pjOf(e, "m"), model: "anthropic/claude-a", modelRefs: ["anthropic/claude-a"] }));
  writeFileSync(path.join(dir, "agent", "models.json"), JSON.stringify({ providers: { anthropic: { baseUrl: "https://api.anthropic.com", api: "anthropic-messages", apiKey: "sk-ant-api-HANDKEY", models: [{ id: "claude-a" }] } } }));
  const before = bytes();
  // what the screens send: the existing modelRefs again, plus a registry model
  const r = await save(["anthropic/claude-a", "vllm-a/qwen"], "anthropic/claude-a");
  assert.deepEqual([r.status, r.json.error], [409, "이 프로파일에는 손으로 만든 anthropic 설정이 있습니다."]);
  assert.deepEqual(bytes(), before);
  // F2: a save that leaves the hand-written ref out keeps it in modelRefs where it was; the hand-made entry and its key stay, and its model may stay the default.
  const hand = JSON.stringify(modelsOf(e, "m").providers.anthropic);
  const s = await save(["vllm-a/qwen"], "anthropic/claude-a");
  assert.equal(s.status, 200, s.text);
  assert.deepEqual([pjOf(e, "m").modelRefs, pjOf(e, "m").subscriptionRefs, pjOf(e, "m").model], [["anthropic/claude-a", "vllm-a/qwen"], undefined, "anthropic/claude-a"]);
  assert.equal(JSON.stringify(modelsOf(e, "m").providers.anthropic), hand);
  const g = await e.call("GET", "/v1/admin/profiles/m", e.k.admin);
  assert.equal(g.json.models.find((m: any) => m.ref === "anthropic/claude-a")?.managed, true); // as on any install with the hand-written ref in modelRefs; the screens list it under "프로파일 전용 설정"
  assert.equal((await save(["vllm-a/qwen"])).status, 200);
  assert.equal(JSON.stringify(modelsOf(e, "m").providers.anthropic), hand);
});

test("F2: unticking a hand-written anthropic ref never deletes the hand-made entry; its file entry stays byte for byte", async () => {
  const { e, save } = await setupSub();
  const dir = e.p.profileDir("m"), mf = path.join(dir, "agent", "models.json");
  writeFileSync(path.join(dir, "profile.json"), JSON.stringify({ ...pjOf(e, "m"), model: "vllm-a/qwen", modelRefs: ["anthropic/x", "vllm-a/qwen"] }));
  const entry = '{"baseUrl":"https://api.anthropic.com","api":"anthropic-messages","apiKey":"sk-ant-api-HANDKEY","models":[{"id":"x"}]}';
  writeFileSync(mf, `{"providers":{"anthropic":${entry}}}`);
  assert.equal((await save(["vllm-a/qwen"])).status, 200);
  assert.deepEqual(pjOf(e, "m").modelRefs, ["anthropic/x", "vllm-a/qwen"]);
  assert.equal(JSON.stringify(modelsOf(e, "m").providers.anthropic), entry);
});

test("L2, L3: a hand-written anthropic ref survives a save; a no-change save leaves both files byte for byte; the 409 is judged before the default-model check", async () => {
  const { e, save, bytes } = await setupSub();
  const dir = e.p.profileDir("m");
  writeFileSync(path.join(dir, "profile.json"), JSON.stringify({ ...pjOf(e, "m"), model: "anthropic/claude-a", modelRefs: ["anthropic/claude-a"] }, null, 1));
  writeFileSync(path.join(dir, "agent", "models.json"), '{ "providers": {"anthropic": {"baseUrl":"https://api.anthropic.com","api":"anthropic-messages","apiKey":"sk-ant-api-HANDKEY","models":[{"id":"claude-a"}]}} }');
  const before = bytes();
  // what the screens send for it: no ref of the hand-written entry, and it as the default
  const same = await save([], "anthropic/claude-a");
  assert.equal(same.status, 200, same.text);
  assert.deepEqual(bytes(), before);
  // ticking a catalogue model next to it while the default stays the hand-made one: the Korean 409, not the English 400
  const tick = await save(["anthropic/claude-a"], "anthropic/claude-a");
  assert.deepEqual([tick.status, tick.json.error], [409, "이 프로파일에는 손으로 만든 anthropic 설정이 있습니다."]);
  assert.deepEqual(bytes(), before);
  const other = await save(["anthropic/claude-b"], "anthropic/claude-a");
  assert.deepEqual([other.status, other.json.error], [409, "이 프로파일에는 손으로 만든 anthropic 설정이 있습니다."]);
  assert.deepEqual(bytes(), before);
});

test("B10: a clone runs the catalogue and isolation checks of a model save", async () => {
  const { e } = await setupSub();
  const clone = (from: string, name: string) => e.call("POST", "/v1/admin/profiles", e.k.admin, { name, from });
  addProfile(e, "gone", { runtimeVersion: "1.5.3", subscriptionRefs: ["anthropic/claude-a"], model: "anthropic/claude-a" }); // the 1.5.3 catalogue lacks it
  let r = await clone("gone", "gone2");
  assert.deepEqual([r.status, r.json.error], [400, 'unknown model "anthropic/claude-a"']);
  assert.equal(existsSync(e.p.profileDir("gone2")), false);
  addProfile(e, "box", { runtimeVersion: "1.5.2", isolation: "container", subscriptionRefs: ["anthropic/claude-a"], model: "anthropic/claude-a" });
  r = await clone("box", "box2");
  assert.deepEqual([r.status, r.json.error], [400, "컨테이너 프로파일에서는 구독 모델을 쓸 수 없습니다."]);
  assert.equal(existsSync(e.p.profileDir("box2")), false);
  assert.equal((await clone("m", "m2")).status, 201); // no subscription models: as before
});

test("B10: the model-server fan-out runs the same check; a failing profile is listed and its models.json stays", async () => {
  const { e, save, bytes } = await setupSub();
  assert.equal((await save(MIXED)).status, 200);
  const pf = path.join(e.p.profileDir("m"), "profile.json");
  writeFileSync(pf, JSON.stringify({ ...pjOf(e, "m"), runtimeVersion: "1.5.3" }));
  const before = bytes();
  const u = await e.call("PUT", `${URL_}/vllm-a`, e.k.admin, { baseUrl: "http://10.0.0.9/v1" });
  assert.equal(u.status, 200);
  assert.deepEqual(u.json.failed, [{ profile: "m", error: 'unknown model "anthropic/claude-a"' }]);
  assert.deepEqual(bytes(), before);
});
