import assert from "node:assert/strict";
import http from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
