import assert from "node:assert/strict";
import http from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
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
  assert.equal((await e.call(e.admin, "PUT", "/v1/admin/users/carol", { profiles: ["p1"] })).status, 200);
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
  // The key where the route reads it (the profile's provider), so hasKey proves it was read and not returned.
  writeFileSync(path.join(e.p.profileDir("p1"), "agent", "models.json"), JSON.stringify({ providers: { internal: { baseUrl: "http://h/v1", apiKey: "SECRET-MODEL-KEY", models: [{ id: "fake" }] } } }));
  let g = await e.call(e.admin, "GET", "/v1/admin/profiles/p1");
  assert.equal(g.status, 200);
  assert.equal(g.json.model.hasKey, true);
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
  assert.deepEqual(d.json.model, { baseUrl: MODEL.baseUrl, id: "qwen-32b", contextWindow: 32000, maxTokens: 4096, hasKey: true, keyNeedsReview: false });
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

test("프로파일 삭제: 세션 없음 204, 세션 있음 409, 없음 404, 비관리자 403", async () => {
  const e = await mk();
  assert.equal((await e.call(e.user, "DELETE", "/v1/admin/profiles/p1")).status, 403);
  assert.equal((await e.call(e.admin, "DELETE", "/v1/admin/profiles/nope")).status, 404);
  mkdirSync(path.join(e.p.sessionsRoot("p1")), { recursive: true });
  writeFileSync(path.join(e.p.sessionsRoot("p1"), "x"), "");
  const r = await e.call(e.admin, "DELETE", "/v1/admin/profiles/p1");
  assert.equal(r.status, 409); assert.equal(r.json.error, "profile has sessions; delete them first");
  assert.ok(existsSync(e.p.profileDir("p1")));
  rmSync(path.join(e.p.sessionsRoot("p1"), "x"));
  assert.equal((await e.call(e.admin, "DELETE", "/v1/admin/profiles/p1")).status, 204);
  assert.ok(!existsSync(e.p.profileDir("p1")));
});

test("모델 연결 시험: 저장된 키 사용, 키 가림, 연결 실패, 본문 덮어쓰기, 비관리자 403", async () => {
  const e = await mk();
  const seen: (string | undefined)[] = [];
  let mode = 200;
  const srv = http.createServer((q, s) => {
    seen.push(q.headers.authorization);
    q.resume().on("end", () => {
      const key = String(q.headers.authorization ?? "").replace("Bearer ", "");
      s.writeHead(mode, { "content-type": "application/json" });
      s.end(mode === 200 ? '{"ok":1}' : `{"error":"bad key ${key}"}`);
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  closers.push(() => new Promise((r) => srv.close(r)));
  const base = `http://127.0.0.1:${(srv.address() as net.AddressInfo).port}/v1`;
  writeFileSync(path.join(e.p.profileDir("p1"), "agent", "models.json"), JSON.stringify({ providers: { internal: { baseUrl: base, apiKey: "STORED-KEY", models: [{ id: "fake" }] } } }));
  const url = "/v1/admin/profiles/p1/model-test";
  assert.equal((await e.call(e.user, "POST", url, {})).status, 403);
  let r = await e.call(e.admin, "POST", url, {});
  assert.equal(r.json.ok, true); assert.equal(r.json.status, 200);
  assert.equal(seen[0], "Bearer STORED-KEY");
  assert.ok(!r.text.includes("STORED-KEY"));
  r = await e.call(e.admin, "POST", url, { apiKey: "other" });
  assert.equal(seen[1], "Bearer other");
  mode = 401;
  r = await e.call(e.admin, "POST", url, {});
  assert.equal(r.status, 200); assert.equal(r.json.ok, false); assert.equal(r.json.status, 401);
  assert.ok(r.json.error.includes("***") && !r.text.includes("STORED-KEY"));
  r = await e.call(e.admin, "POST", url, { baseUrl: "http://127.0.0.1:1/v1" });
  assert.equal(r.json.ok, false); assert.equal(r.json.status, null); assert.ok(r.json.error);
});

test("lot·메신저 상태: 폴더가 없으면 0, 있으면 개수만", async () => {
  const e = await mk();
  assert.deepEqual((await e.call(e.admin, "GET", "/v1/admin/lots")).json, []);
  assert.deepEqual((await e.call(e.admin, "GET", "/v1/admin/bridge")).json, { conversations: 0, seen: 0, lastActivityAt: null });
  assert.equal((await e.call(e.user, "GET", "/v1/admin/lots")).status, 403);
  assert.equal((await e.call(e.user, "GET", "/v1/admin/bridge")).status, 403);
  const out = e.p.lotOut("L1");
  mkdirSync(out, { recursive: true }); mkdirSync(e.p.lotLogs("L1"), { recursive: true });
  mkdirSync(e.p.lotOut("L0"), { recursive: true });
  writeFileSync(path.join(out, "summary.md"), "SECRET-SUMMARY");
  mkdirSync(path.join(out, "wiki", "issues"), { recursive: true });
  writeFileSync(path.join(out, "wiki", "index.md"), "# SECRET-PAGE");
  writeFileSync(path.join(out, "wiki", "issues", "a.md"), "x");
  writeFileSync(path.join(out, "wiki", "x.txt"), "not a page");
  writeFileSync(path.join(out, "wiki", "log.md"), "# 처리 기록\n"); // newest, but written by the service: not counted
  utimesSync(path.join(out, "wiki", "index.md"), new Date("2026-01-02T03:04:05Z"), new Date("2026-01-02T03:04:05Z"));
  utimesSync(path.join(out, "wiki", "issues", "a.md"), new Date("2026-01-01T00:00:00Z"), new Date("2026-01-01T00:00:00Z"));
  writeFileSync(path.join(out, "state.json"), JSON.stringify({ version: 1, unprocessed: 2, files: { "a.log": { offset: 4 }, "sub/b.log": { offset: 1 } }, replaceWarnings: [{ at: "2026-11-28T14:05:00.000Z", file: "a.log", pages: ["SECRET-PAGE.md"] }, { bad: 1 }] }));
  writeFileSync(path.join(e.p.lotLogs("L1"), "a.log"), "0123456789");
  mkdirSync(path.join(e.p.lotLogs("L1"), "sub")); // subfolders count too, keyed "sub/b.log"
  writeFileSync(path.join(e.p.lotLogs("L1"), "sub", "b.log"), "012");
  const r = await e.call(e.admin, "GET", "/v1/admin/lots");
  assert.deepEqual(r.json.map((l: any) => l.lot), ["L0", "L1"]);
  assert.deepEqual(r.json[0], { lot: "L0", pages: 0, wikiUpdatedAt: null, unprocessed: null, backlogBytes: null, replaceWarnings: null, replaceWarningFiles: [] });
  assert.deepEqual(r.json[1], { lot: "L1", pages: 2, wikiUpdatedAt: "2026-01-02T03:04:05.000Z", unprocessed: 2, backlogBytes: 8, replaceWarnings: 1, replaceWarningFiles: [{ at: "2026-11-28T14:05:00.000Z", file: "a.log" }] });
  assert.ok(!r.text.includes("SECRET"));
  // a hand-edited or oversized list: the latest 5 well-typed entries leave, strings cut, page names never
  const many = [
    ...Array.from({ length: 6 }, (_, i) => ({ at: `2026-11-28T14:0${i}:00.000Z`, file: `f${i}.log`, pages: ["SECRET-PAGE.md"] })),
    { at: 5, file: "n.log", pages: [] }, { at: "2026-11-28T15:00:00.000Z", file: { x: 1 } }, "str", null,
    { at: "2026-11-28T16:00:00.000Z" + "Z".repeat(500), file: "y".repeat(5000) + ".log", pages: [] },
  ];
  writeFileSync(path.join(out, "state.json"), JSON.stringify({ version: 1, files: {}, replaceWarnings: many }));
  const capped = (await e.call(e.admin, "GET", "/v1/admin/lots")).json[1];
  assert.equal(capped.replaceWarnings, 5);
  assert.deepEqual(capped.replaceWarningFiles.slice(0, 4).map((w: any) => w.file), ["f2.log", "f3.log", "f4.log", "f5.log"]);
  const last = capped.replaceWarningFiles[4];
  assert.ok(last.file.length <= 200 && last.at.length <= 40 && last.file.startsWith("yyy"), JSON.stringify(last).slice(0, 100));
  for (const bad of [{ x: 1 }, "x"]) {
    writeFileSync(path.join(out, "state.json"), JSON.stringify({ version: 1, files: {}, replaceWarnings: bad }));
    assert.deepEqual((await e.call(e.admin, "GET", "/v1/admin/lots")).json[1].replaceWarningFiles, []);
  }
  rmSync(e.p.lotLogs("L1"), { recursive: true }); // state.json without a readable log folder: unknown, not 0
  assert.equal((await e.call(e.admin, "GET", "/v1/admin/lots")).json[1].backlogBytes, null);
  const b = path.join(e.p.lotsRoot, "..", "bridge");
  mkdirSync(path.join(b, "conversations"), { recursive: true }); mkdirSync(path.join(b, "seen"), { recursive: true });
  writeFileSync(path.join(b, "conversations", "c1.json"), "{}"); writeFileSync(path.join(b, "seen", "s1"), ""); writeFileSync(path.join(b, "seen", "s2"), "");
  const br = (await e.call(e.admin, "GET", "/v1/admin/bridge")).json;
  assert.equal(br.conversations, 1); assert.equal(br.seen, 2); assert.equal(typeof br.lastActivityAt, "string");
});

test("모델 시험: 키가 300자 경계에 걸리거나 인코딩돼도 가린다", async () => {
  const e = await mk();
  const key = "K!ey+/\"SECRET-0123456789";
  // The URL-encoded copy lies wholly inside the first 300 characters; the JSON-escaped copy straddles the cut (5 characters before it).
  const head = `x ${encodeURIComponent(key)} `;
  const body = head + "p".repeat(300 - head.length - 5) + JSON.stringify(key).slice(1, -1);
  const srv = http.createServer((q, s) => q.resume().on("end", () => s.writeHead(401).end(body)));
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  closers.push(() => new Promise((r) => srv.close(r)));
  const base = `http://127.0.0.1:${(srv.address() as net.AddressInfo).port}/v1`;
  const r = await e.call(e.admin, "POST", "/v1/admin/profiles/p1/model-test", { baseUrl: base, id: "m", apiKey: key });
  assert.equal(r.json.ok, false);
  for (const frag of ["SECRET", "0123456789", "K!ey"]) assert.ok(!r.text.includes(frag), frag);
  assert.ok(r.json.error.length <= 300);
});

test("lot 상태: 위키가 파일이거나 심볼릭 링크면 페이지 0, 다른 lot은 그대로", async () => {
  const e = await mk();
  for (const l of ["A", "B", "C"]) mkdirSync(e.p.lotOut(l), { recursive: true });
  writeFileSync(path.join(e.p.lotOut("A"), "wiki"), "not a folder");
  mkdirSync(path.join(e.p.lotOut("C"), "wiki"));
  writeFileSync(path.join(e.p.lotOut("C"), "wiki", "index.md"), "# x");
  let linked = true;
  try { symlinkSync(path.join(e.p.lotOut("C"), "wiki"), path.join(e.p.lotOut("B"), "wiki"), process.platform === "win32" ? "junction" : "dir"); } catch { linked = false; }
  const r = await e.call(e.admin, "GET", "/v1/admin/lots");
  assert.equal(r.status, 200);
  const by = Object.fromEntries(r.json.map((l: any) => [l.lot, l]));
  assert.equal(by.A.pages, 0);
  if (linked) assert.equal(by.B.pages, 0);
  assert.equal(by.C.pages, 1);
});

test("모델 키의 $·! 는 Pi 규칙대로 이스케이프 저장되고 연결 시험·표시가 따른다", async () => {
  const e = await mk();
  const seen: (string | undefined)[] = [];
  const srv = http.createServer((q, s) => { seen.push(q.headers.authorization); q.resume().on("end", () => s.writeHead(200).end("{}")); });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  closers.push(() => new Promise((r) => srv.close(r)));
  const base = `http://127.0.0.1:${(srv.address() as net.AddressInfo).port}/v1`;
  assert.equal((await e.call(e.admin, "POST", "/v1/admin/profiles", { name: "esc", runtimeVersion: "1.5.2", model: { baseUrl: base, id: "m", apiKey: "ab$cd" } })).status, 201);
  const file = path.join(e.p.profileDir("esc"), "agent", "models.json");
  assert.equal(JSON.parse(readFileSync(file, "utf8")).providers.internal.apiKey, "ab$$cd");
  assert.equal((await e.call(e.admin, "PUT", "/v1/admin/profiles/esc/model", { baseUrl: base, id: "m", apiKey: "" })).status, 200);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).providers.internal.apiKey, "ab$$cd");
  assert.equal((await e.call(e.admin, "GET", "/v1/admin/profiles/esc")).json.model.keyNeedsReview, false);
  const url = "/v1/admin/profiles/esc/model-test";
  assert.equal((await e.call(e.admin, "POST", url, {})).json.ok, true);
  assert.equal(seen[0], "Bearer ab$cd");
  // legacy raw key: not reproducible, nothing sent
  writeFileSync(file, JSON.stringify({ providers: { internal: { baseUrl: base, apiKey: "k$HOME", models: [{ id: "m" }] } } }));
  const r = await e.call(e.admin, "POST", url, {});
  assert.equal(r.json.ok, false); assert.match(r.json.error, /환경변수/); assert.equal(seen.length, 1);
  const d = await e.call(e.admin, "GET", "/v1/admin/profiles/esc");
  assert.equal(d.json.model.keyNeedsReview, true); assert.ok(!d.text.includes("k$HOME"));
});

test("키 고치기: 200 후 목록에 반영, 없는 id 404, 빈 본문 400, 비관리자 403, 응답에 hash·enc 없음", async () => {
  const e = await mk();
  const issued = (await e.call(e.admin, "POST", "/v1/admin/keys", { subject: "dave", profiles: ["p1"] })).json;
  const r = await e.call(e.admin, "PUT", `/v1/admin/keys/${issued.id}`, { profiles: ["p1", "p2"], admin: true, expiresAt: "2099-01-01T00:00:00.000Z" });
  assert.equal(r.status, 200);
  assert.ok(!("hash" in r.json) && !("enc" in r.json));
  const row = (await e.call(e.admin, "GET", "/v1/admin/keys")).json.find((k: any) => k.id === issued.id);
  assert.deepEqual(row.profiles, ["p1", "p2"]);
  assert.equal(row.admin, true);
  assert.equal((await e.call(e.admin, "PUT", `/v1/admin/keys/${issued.id}`, { expiresAt: null })).json.expiresAt, undefined);
  assert.equal((await e.call(e.admin, "PUT", "/v1/admin/keys/deadbeef", { admin: true })).status, 404);
  assert.equal((await e.call(e.admin, "PUT", `/v1/admin/keys/${issued.id}`, {})).status, 400);
  assert.equal((await e.call(e.user, "PUT", `/v1/admin/keys/${issued.id}`, { admin: true })).status, 403);
});

test("모델 설정 변경: api를 보내지 않으면 기존 api 유지, 보내면 바뀜, 새 provider는 openai-completions", async () => {
  const e = await mk();
  await e.call(e.admin, "POST", "/v1/admin/profiles", { name: "m4", runtimeVersion: "1.5.2", model: MODEL });
  const file = path.join(e.p.profileDir("m4"), "agent", "models.json");
  const api = () => JSON.parse(readFileSync(file, "utf8")).providers.internal.api;
  assert.equal(api(), "openai-completions");
  const cur = JSON.parse(readFileSync(file, "utf8"));
  cur.providers.internal.api = "anthropic-messages";
  writeFileSync(file, JSON.stringify(cur));
  assert.equal((await e.call(e.admin, "PUT", "/v1/admin/profiles/m4/model", { baseUrl: "http://m/v1", id: "a" })).status, 200);
  assert.equal(api(), "anthropic-messages");
  assert.equal((await e.call(e.admin, "PUT", "/v1/admin/profiles/m4/model", { baseUrl: "http://m/v1", id: "a", api: "openai-responses" })).status, 200);
  assert.equal(api(), "openai-responses");
  assert.equal((await e.call(e.admin, "PUT", "/v1/admin/profiles/m4/model", { baseUrl: "http://m/v1", id: "a", api: "bogus" })).status, 400);
});

test("profile.json 직접 편집으로 modelRefs·skills·mcpServers·mcpTools를 바꾸면 400, 다른 필드만 바꾸면 저장", async () => {
  const e = await mk();
  const base = { agent: "pi", runtimeVersion: "1.5.2", model: "internal/fake", modelRefs: ["s/a"] };
  mkdirSync(e.p.profileDir("d1"), { recursive: true });
  writeFileSync(path.join(e.p.profileDir("d1"), "profile.json"), JSON.stringify(base));
  for (const extra of [{ modelRefs: ["s/b"] }, { modelRefs: undefined }, { skills: ["x"] }, { mcpServers: ["m"] }, { mcpTools: ["codemode"] }]) {
    const r = await e.call(e.admin, "PUT", "/v1/admin/profiles/d1", { profileJson: { ...base, ...extra } });
    assert.equal(r.status, 400, JSON.stringify(extra));
  }
  assert.equal((await e.call(e.admin, "PUT", "/v1/admin/profiles/d1", { profileJson: { ...base, idleTimeoutSec: 99 } })).status, 200);
});

test("piMcp·piMcpLocal은 직접 편집으로 못 바꿈(400); 1.5 미만 piContextFiles:false·piMcpLocal:true는 422, piMcp:false는 1.5 미만으로 내려도 됨", async () => {
  const e = await mk();
  const old = { agent: "pi", runtimeVersion: "1", model: "internal/fake" };
  assert.equal((await e.call(e.admin, "PUT", "/v1/admin/profiles/p1", { profileJson: { ...old, piMcp: false } })).status, 400);
  assert.equal((await e.call(e.admin, "PUT", "/v1/admin/profiles/p1", { profileJson: { ...old, piMcpLocal: true } })).status, 422);
  assert.equal((await e.call(e.admin, "PUT", "/v1/admin/profiles/p1", { profileJson: { ...old, runtimeVersion: "1.5.2", piMcpLocal: true } })).status, 400);
  assert.equal((await e.call(e.admin, "PUT", "/v1/admin/profiles/p1", { profileJson: { ...old, piContextFiles: false } })).status, 422);
  assert.equal((await e.call(e.admin, "PUT", "/v1/admin/profiles/p1", { profileJson: { ...old, runtimeVersion: "1.5.2", piContextFiles: false } })).status, 200);
  await e.call(e.admin, "POST", "/v1/admin/profiles", { name: "n15", runtimeVersion: "1.5.2", model: MODEL });
  const pj = JSON.parse(readFileSync(path.join(e.p.profileDir("n15"), "profile.json"), "utf8"));
  assert.equal(pj.piMcp, false);
  assert.equal((await e.call(e.admin, "PUT", "/v1/admin/profiles/n15", { profileJson: { ...pj, runtimeVersion: "1.4.0", piContextFiles: true, piExtensions: true } })).status, 200);
});

test("새 프로파일(1.5.2)은 세 플래그가 false, 복사본은 원본 값", async () => {
  const e = await mk();
  const pjOf = (n: string) => JSON.parse(readFileSync(path.join(e.p.profileDir(n), "profile.json"), "utf8"));
  await e.call(e.admin, "POST", "/v1/admin/profiles", { name: "n15", runtimeVersion: "1.5.2", model: MODEL });
  const a = pjOf("n15");
  assert.deepEqual([a.piContextFiles, a.piMcp, a.piExtensions], [false, false, false]);
  await e.call(e.admin, "POST", "/v1/admin/profiles", { name: "n1", runtimeVersion: "1", model: MODEL });
  assert.equal("piMcp" in pjOf("n1"), false);
  await e.call(e.admin, "POST", "/v1/admin/profiles", { name: "n15c", from: "n15" });
  assert.deepEqual(pjOf("n15c"), a);
  await e.call(e.admin, "POST", "/v1/admin/profiles", { name: "n1c", from: "p1" });
  assert.equal("piMcp" in pjOf("n1c"), false);
});

test("expiresAt는 ISO 날짜-시각만: 발급·고치기 모두 '12/31'·'2027'·숫자는 400", async () => {
  const e = await mk();
  for (const bad of ["12/31", "2027", 123, "2027-01-01"]) {
    assert.equal((await e.call(e.admin, "POST", "/v1/admin/keys", { subject: "x", profiles: [], expiresAt: bad })).status, 400, String(bad));
  }
  const issued = (await e.call(e.admin, "POST", "/v1/admin/keys", { subject: "x", profiles: [], expiresAt: "2099-01-01T00:00:00.000Z" })).json;
  for (const bad of ["12/31", "2027", 123, "nonsense"]) {
    assert.equal((await e.call(e.admin, "PUT", `/v1/admin/keys/${issued.id}`, { expiresAt: bad })).status, 400, String(bad));
  }
  const row = (await e.call(e.admin, "GET", "/v1/admin/keys")).json.find((k: any) => k.id === issued.id);
  assert.equal(row.expiresAt, "2099-01-01T00:00:00.000Z");
});

test("profile.json이 null이어도 직접 편집으로 modelRefs를 넣을 수 없음", async () => {
  const e = await mk();
  mkdirSync(e.p.profileDir("d2"), { recursive: true });
  writeFileSync(path.join(e.p.profileDir("d2"), "profile.json"), "null");
  assert.equal((await e.call(e.admin, "PUT", "/v1/admin/profiles/d2", { profileJson: { agent: "pi", runtimeVersion: "1.5.2", model: "internal/x", modelRefs: ["s/a"] } })).status, 400);
});
