import assert from "node:assert/strict";
import http from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { buildGateway } from "../../src/gateway/http.ts";
import { KeyStore } from "../../src/gateway/keys.ts";
import { UserStore } from "../../src/gateway/users.ts";
import { paths } from "../../src/shared/paths.ts";
import { loadProfile } from "../../src/shared/profile.ts";

const dirs: string[] = [], closers: (() => Promise<unknown>)[] = [];
after(async () => { for (const c of closers) await c().catch(() => {}); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const OK = { agent: "pi", runtimeVersion: "1", model: "internal/fake" };
async function mk() {
  const root = mkdtempSync(path.join(tmpdir(), "admin-test-"));
  dirs.push(root);
  const p = paths(path.join(root, "nfs"), path.join(root, "logs"));
  const mkProfile = (name: string, body: unknown) => {
    mkdirSync(path.join(p.profileDir(name), "agent"), { recursive: true });
    writeFileSync(path.join(p.profileDir(name), "profile.json"), typeof body === "string" ? body : JSON.stringify(body));
  };
  mkProfile("p1", OK);
  writeFileSync(path.join(p.profileDir("p1"), "agent", "models.json"), JSON.stringify({ apiKey: "SECRET-MODEL-KEY" }));
  mkProfile("broken", "{not json");
  const keys = new KeyStore(path.join(p.authDir, "keys.json"));
  const users = new UserStore(path.join(p.authDir, "users.json"), ["root"]);
  const gw = buildGateway({ nfsRoot: path.join(root, "nfs"), logRoot: path.join(root, "logs"), internalToken: "t", keys, users });
  await gw.listen({ port: 0, host: "127.0.0.1" });
  closers.push(() => gw.close());
  const port = (gw.server.address() as net.AddressInfo).port;
  const call = (key: string, method: string, url: string, body?: unknown) => new Promise<{ status: number; json: any; text: string }>((res, rej) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const r = http.request({ host: "127.0.0.1", port, method, path: url, headers: { authorization: `Bearer ${key}`, ...(data ? { "content-type": "application/json", "content-length": String(Buffer.byteLength(data)) } : {}) } }, (m) => {
      let text = "";
      m.setEncoding("utf8").on("data", (c) => (text += c)).on("end", () => { let json: any; try { json = JSON.parse(text); } catch {} res({ status: m.statusCode!, json, text }); });
    });
    r.on("error", rej); r.end(data);
  });
  const admin = (await keys.issue({ subject: "root", profiles: [], admin: true })).key;
  const user = (await keys.issue({ subject: "bob", profiles: ["p1"] })).key;
  return { p, call, admin, user, users };
}

test("비관리자는 모든 admin 라우트 403", async () => {
  const e = await mk();
  for (const [m, u, b] of [["GET", "/v1/admin/users"], ["PUT", "/v1/admin/users/x", {}], ["DELETE", "/v1/admin/users/x"], ["GET", "/v1/admin/profiles"],
    ["POST", "/v1/admin/profiles", { name: "a", from: "p1" }], ["GET", "/v1/admin/profiles/p1"], ["PUT", "/v1/admin/profiles/p1", { systemPrompt: "x" }]] as const)
    assert.equal((await e.call(e.user, m, u, b)).status, 403, `${m} ${u}`);
});

test("사용자 put/list/delete, fixedAdmin", async () => {
  const e = await mk();
  assert.equal((await e.call(e.admin, "PUT", "/v1/admin/users/carol", { profiles: ["p1"], canWriteBaseSession: true })).status, 200);
  assert.equal((await e.call(e.admin, "PUT", "/v1/admin/users/carol", { bogus: 1 })).status, 400);
  const list = (await e.call(e.admin, "GET", "/v1/admin/users")).json;
  assert.deepEqual(list.find((u: any) => u.subject === "carol").profiles, ["p1"]);
  await e.users.recordLogin("root");
  assert.equal((await e.call(e.admin, "GET", "/v1/admin/users")).json.find((u: any) => u.subject === "root").fixedAdmin, true);
  assert.equal((await e.call(e.admin, "DELETE", "/v1/admin/users/carol")).status, 204);
  assert.equal((await e.call(e.admin, "DELETE", "/v1/admin/users/carol")).status, 404);
});

test("자기 자신 관리자 해제·정지·삭제는 400", async () => {
  const e = await mk();
  for (const b of [{ admin: false }, { disabled: true }]) {
    const r = await e.call(e.admin, "PUT", "/v1/admin/users/root", b);
    assert.equal(r.status, 400); assert.equal(r.json.error, "cannot remove your own admin access");
  }
  assert.equal((await e.call(e.admin, "PUT", "/v1/admin/users/root", { admin: true })).status, 200);
  assert.equal((await e.call(e.admin, "DELETE", "/v1/admin/users/root")).status, 400);
});

test("프로파일 목록: 깨진 것은 valid:false", async () => {
  const e = await mk();
  const l = (await e.call(e.admin, "GET", "/v1/admin/profiles")).json;
  assert.equal(l.find((x: any) => x.name === "p1").valid, true);
  const b = l.find((x: any) => x.name === "broken");
  assert.equal(b.valid, false); assert.match(b.error, /not valid JSON/);
});

test("프로파일 복사: 201, 중복 409, 원본 없음 404, 나쁜 이름 400", async () => {
  const e = await mk();
  assert.equal((await e.call(e.admin, "POST", "/v1/admin/profiles", { name: "p2", from: "p1" })).status, 201);
  assert.equal((await e.call(e.admin, "POST", "/v1/admin/profiles", { name: "p2", from: "p1" })).status, 409);
  assert.equal((await e.call(e.admin, "POST", "/v1/admin/profiles", { name: "p3", from: "nope" })).status, 404);
  assert.equal((await e.call(e.admin, "POST", "/v1/admin/profiles", { name: "../x", from: "p1" })).status, 400);
  assert.equal((await e.call(e.admin, "POST", "/v1/admin/profiles", { name: "p4", from: "../p1" })).status, 400);
  assert.equal((await loadProfile(e.p, "p2")).model, "internal/fake");
});

test("프로파일 GET: models.json 비노출, SYSTEM.md 저장·읽기", async () => {
  const e = await mk();
  let g = await e.call(e.admin, "GET", "/v1/admin/profiles/p1");
  assert.equal(g.status, 200);
  assert.ok(!g.text.includes("SECRET-MODEL-KEY"));
  assert.deepEqual(g.json.profileJson, OK); assert.equal(g.json.systemPrompt, "");
  assert.equal((await e.call(e.admin, "PUT", "/v1/admin/profiles/p1", { systemPrompt: "hello 안녕" })).status, 200);
  g = await e.call(e.admin, "GET", "/v1/admin/profiles/p1");
  assert.equal(g.json.systemPrompt, "hello 안녕");
  assert.equal(readFileSync(path.join(e.p.profileDir("p1"), "agent", "SYSTEM.md"), "utf8"), "hello 안녕");
  assert.equal((await e.call(e.admin, "PUT", "/v1/admin/profiles/p1", { systemPrompt: "x".repeat(200_001) })).status, 400);
  assert.equal((await e.call(e.admin, "PUT", "/v1/admin/profiles/p1", {})).status, 400);
  assert.equal((await e.call(e.admin, "PUT", "/v1/admin/profiles/p1", { profileJson: [] })).status, 400);
  const b = await e.call(e.admin, "GET", "/v1/admin/profiles/broken");
  assert.equal(b.status, 200); assert.ok(b.json.error);
});

test("프로파일 PUT: 검증 실패 422 + 파일 불변, 정상은 저장", async () => {
  const e = await mk();
  const file = path.join(e.p.profileDir("p1"), "profile.json");
  const before = readFileSync(file, "utf8");
  const r = await e.call(e.admin, "PUT", "/v1/admin/profiles/p1", { profileJson: { ...OK, tools: ["bash"] } });
  assert.equal(r.status, 422);
  assert.equal(readFileSync(file, "utf8"), before);
  assert.equal((await e.call(e.admin, "PUT", "/v1/admin/profiles/p1", { profileJson: { ...OK, model: "internal/new" } })).status, 200);
  assert.equal((await loadProfile(e.p, "p1")).model, "internal/new");
  assert.equal((await e.call(e.admin, "PUT", "/v1/admin/profiles/..x", { systemPrompt: "x" })).status, 400);
});

test("복사: 대상 폴더가 이미 있으면(profile.json 없어도) 409, 기존 파일 그대로. from에 profile.json 없으면 404", async () => {
  const e = await mk();
  mkdirSync(e.p.profileDir("old"), { recursive: true });
  writeFileSync(path.join(e.p.profileDir("old"), "keep.txt"), "mine");
  assert.equal((await e.call(e.admin, "POST", "/v1/admin/profiles", { name: "old", from: "p1" })).status, 409);
  assert.equal(readFileSync(path.join(e.p.profileDir("old"), "keep.txt"), "utf8"), "mine");
  assert.equal((await e.call(e.admin, "POST", "/v1/admin/profiles", { name: "n2", from: "old" })).status, 404);
});

test("subject __proto__는 400", async () => {
  const e = await mk();
  assert.equal((await e.call(e.admin, "PUT", "/v1/admin/users/__proto__", { admin: true })).status, 400);
});

test("SYSTEM.md가 심볼릭 링크면 GET/PUT 422", async (t) => {
  const e = await mk();
  const target = path.join(path.dirname(e.p.profileDir("p1")), "outside.txt");
  writeFileSync(target, "outside");
  try { symlinkSync(target, path.join(e.p.profileDir("p1"), "agent", "SYSTEM.md")); } catch { return t.skip("symlink not permitted"); }
  const g = await e.call(e.admin, "GET", "/v1/admin/profiles/p1");
  assert.equal(g.status, 422); assert.match(g.json.error, /symlink/);
  assert.equal((await e.call(e.admin, "PUT", "/v1/admin/profiles/p1", { systemPrompt: "x" })).status, 422);
  assert.equal(readFileSync(target, "utf8"), "outside");
});

const MODEL = { baseUrl: "http://model.internal:8000/v1", id: "qwen-32b", apiKey: "sk-test-123", contextWindow: 32000 };

test("새 프로파일: 세 파일 생성, loadProfile 통과, 상세에 키 값 없이 모델·런타임 표시", async () => {
  const e = await mk();
  const r = await e.call(e.admin, "POST", "/v1/admin/profiles", { name: "fresh", runtimeVersion: "1.5.2", model: MODEL, systemPrompt: "너는 도우미다." });
  assert.equal(r.status, 201);
  const dir = e.p.profileDir("fresh");
  const prof = await loadProfile(e.p, "fresh");
  assert.equal(prof.model, "internal/qwen-32b");
  assert.deepEqual(prof.tools, ["read", "grep", "find", "ls"]);
  const models = JSON.parse(readFileSync(path.join(dir, "agent", "models.json"), "utf8"));
  assert.deepEqual(models.providers.internal, { baseUrl: MODEL.baseUrl, api: "openai-completions", apiKey: "sk-test-123", models: [{ id: "qwen-32b", contextWindow: 32000, maxTokens: 4096 }] });
  assert.equal(readFileSync(path.join(dir, "agent", "SYSTEM.md"), "utf8"), "너는 도우미다.");
  const d = await e.call(e.admin, "GET", "/v1/admin/profiles/fresh");
  assert.deepEqual(d.json.model, { baseUrl: MODEL.baseUrl, id: "qwen-32b", contextWindow: 32000, maxTokens: 4096, hasKey: true });
  assert.equal(d.json.runtimeInstalled, false);
  assert.ok(!d.text.includes("sk-test-123"));
  assert.equal((await e.call(e.admin, "POST", "/v1/admin/profiles", { name: "fresh", runtimeVersion: "1.5.2", model: MODEL })).status, 409);
});

test("새 프로파일 거부: 한글 키·http 아닌 주소·경로 runtimeVersion·from과 섞기·필수값 없음 → 400, 폴더 안 생김", async () => {
  const e = await mk();
  for (const body of [
    { name: "x1", runtimeVersion: "1.5.2", model: { ...MODEL, apiKey: "키없음" } },
    { name: "x2", runtimeVersion: "1.5.2", model: { ...MODEL, baseUrl: "ftp://m" } },
    { name: "x3", runtimeVersion: "../../etc", model: MODEL },
    { name: "x4", runtimeVersion: "..", model: MODEL },
    { name: "x5", from: "p1", model: MODEL },
    { name: "x6", model: MODEL },
  ]) {
    assert.equal((await e.call(e.admin, "POST", "/v1/admin/profiles", body)).status, 400, JSON.stringify(body));
    assert.equal(existsSync(e.p.profileDir(body.name)), false, body.name);
  }
});

test("모델 설정 변경: 키를 비우면 기존 키 유지, profile.json의 model도 바뀜, 다른 provider 보존", async () => {
  const e = await mk();
  await e.call(e.admin, "POST", "/v1/admin/profiles", { name: "m1", runtimeVersion: "1.5.2", model: MODEL });
  const file = path.join(e.p.profileDir("m1"), "agent", "models.json");
  const cur = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ providers: { ...cur.providers, other: { baseUrl: "http://o/v1", apiKey: "o" } } }));
  assert.equal((await e.call(e.admin, "PUT", "/v1/admin/profiles/m1/model", { baseUrl: "https://m2.internal/v1", id: "llama-70b", apiKey: "" })).status, 200);
  const models = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(models.providers.internal.apiKey, "sk-test-123");
  assert.equal(models.providers.internal.baseUrl, "https://m2.internal/v1");
  assert.equal(models.providers.other.apiKey, "o");
  assert.equal((await loadProfile(e.p, "m1")).model, "internal/llama-70b");
  assert.equal((await e.call(e.admin, "PUT", "/v1/admin/profiles/m1/model", { baseUrl: "http://m/v1", id: "a", apiKey: "새키" })).status, 400);
  assert.equal((await e.call(e.user, "PUT", "/v1/admin/profiles/m1/model", MODEL)).status, 403);
  assert.equal((await e.call(e.admin, "PUT", "/v1/admin/profiles/none/model", MODEL)).status, 404);
});

test("런타임 목록: cli.js가 있는 버전만", async () => {
  const e = await mk();
  assert.deepEqual((await e.call(e.admin, "GET", "/v1/admin/runtimes")).json, []);
  const cli = path.join(e.p.runtime("pi", "1.5.2"), "node_modules/@earendil-works/pi-coding-agent/dist/bundle");
  mkdirSync(cli, { recursive: true });
  writeFileSync(path.join(cli, "cli.js"), "");
  mkdirSync(e.p.runtime("pi", "9.9.9"), { recursive: true }); // empty: not installed
  assert.deepEqual((await e.call(e.admin, "GET", "/v1/admin/runtimes")).json, ["1.5.2"]);
  await e.call(e.admin, "POST", "/v1/admin/profiles", { name: "rt", runtimeVersion: "1.5.2", model: MODEL });
  assert.equal((await e.call(e.admin, "GET", "/v1/admin/profiles/rt")).json.runtimeInstalled, true);
  assert.equal((await e.call(e.user, "GET", "/v1/admin/runtimes")).status, 403);
});

test("모델 설정 변경: 다른 모델 항목과 생략한 contextWindow/maxTokens 보존, 새 id는 기본값으로 추가", async () => {
  const e = await mk();
  await e.call(e.admin, "POST", "/v1/admin/profiles", { name: "m2", runtimeVersion: "1.5.2", model: MODEL });
  const file = path.join(e.p.profileDir("m2"), "agent", "models.json");
  const cur = JSON.parse(readFileSync(file, "utf8"));
  cur.providers.internal.models = [{ id: "a", contextWindow: 32000, maxTokens: 8192 }, { id: "b", contextWindow: 16000, maxTokens: 2048 }];
  writeFileSync(file, JSON.stringify(cur));
  assert.equal((await e.call(e.admin, "PUT", "/v1/admin/profiles/m2/model", { baseUrl: "http://m/v1", id: "a" })).status, 200);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).providers.internal.models, [{ id: "a", contextWindow: 32000, maxTokens: 8192 }, { id: "b", contextWindow: 16000, maxTokens: 2048 }]);
  assert.equal((await e.call(e.admin, "PUT", "/v1/admin/profiles/m2/model", { baseUrl: "http://m/v1", id: "c" })).status, 200);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).providers.internal.models, [{ id: "a", contextWindow: 32000, maxTokens: 8192 }, { id: "b", contextWindow: 16000, maxTokens: 2048 }, { id: "c", contextWindow: 64000, maxTokens: 4096 }]);
});

test("모델 설정 변경: 기존 internal provider의 다른 필드 보존", async () => {
  const e = await mk();
  await e.call(e.admin, "POST", "/v1/admin/profiles", { name: "m3", runtimeVersion: "1.5.2", model: MODEL });
  const file = path.join(e.p.profileDir("m3"), "agent", "models.json");
  const cur = JSON.parse(readFileSync(file, "utf8"));
  cur.providers.internal.headers = { "x-team": "t" };
  writeFileSync(file, JSON.stringify(cur));
  assert.equal((await e.call(e.admin, "PUT", "/v1/admin/profiles/m3/model", { baseUrl: "http://m/v1", id: "a" })).status, 200);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).providers.internal.headers, { "x-team": "t" });
});

test("/v1/admin/warnings: 기본 관리자 비밀번호 여부, 비관리자 403", async () => {
  const e = await mk();
  await e.users.ensureDefaultAdmin();
  assert.deepEqual((await e.call(e.admin, "GET", "/v1/admin/warnings")).json, { defaultAdminPassword: true });
  await e.users.setPassword("admin", "other12");
  assert.deepEqual((await e.call(e.admin, "GET", "/v1/admin/warnings")).json, { defaultAdminPassword: false });
  assert.equal((await e.call(e.user, "GET", "/v1/admin/warnings")).status, 403);
});
