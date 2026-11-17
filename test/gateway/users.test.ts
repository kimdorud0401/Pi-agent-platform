import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UserStore } from "../../src/gateway/users.ts";

// One fresh temp directory per test; removed when the test ends.
async function fresh(t: { after(fn: () => unknown): void }): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "users-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, "users.json");
}

test("처음 로그인한 사용자는 권한 없이 등록", async (t) => {
  const f = await fresh(t);
  const s = new UserStore(f, []);
  await s.recordLogin("u1");
  assert.deepEqual(await s.resolve("u1"), { subject: "u1", profiles: [], admin: false, canWriteBaseSession: false });
  const data = JSON.parse(await readFile(f, "utf8"));
  assert.equal(typeof data.users.u1.createdAt, "string");
  assert.equal(typeof data.users.u1.lastLoginAt, "string");
});

test("seed가 있으면 seed 권한으로 등록, 이미 있으면 seed 무시", async (t) => {
  const s = new UserStore(await fresh(t), []);
  await s.recordLogin("u2", { profiles: ["p1"] });
  assert.deepEqual((await s.resolve("u2"))?.profiles, ["p1"]);
  await s.recordLogin("u2", { profiles: ["p9"] });
  assert.deepEqual((await s.resolve("u2"))?.profiles, ["p1"]);
});

test("disabled 사용자는 null", async (t) => {
  const s = new UserStore(await fresh(t), []);
  await s.recordLogin("u4", { profiles: ["p1"], canWriteBaseSession: true });
  assert.ok(await s.resolve("u4"));
  await s.put("u4", { disabled: true });
  assert.equal(await s.resolve("u4"), null);
});

test("없는 사용자는 null (파일이 없어도)", async (t) => {
  const s = new UserStore(await fresh(t), []);
  assert.equal(await s.resolve("nobody"), null);
});

test("ADMIN_SUBJECTS는 기록 없이도, disabled여도 관리자", async (t) => {
  const f = await fresh(t);
  const s = new UserStore(f, ["boss"]);
  assert.deepEqual(await s.resolve("boss"), { subject: "boss", profiles: [], admin: true, canWriteBaseSession: true });
  await s.recordLogin("boss", { profiles: ["p1"] });
  await s.put("boss", { disabled: true });
  assert.deepEqual(await s.resolve("boss"), { subject: "boss", profiles: ["p1"], admin: true, canWriteBaseSession: true });
});

test("put은 없는 사용자를 미리 등록하고 patch만 바꿈", async (t) => {
  const f = await fresh(t);
  const s = new UserStore(f, []);
  const created = await s.put("u3", { profiles: ["p1"] });
  assert.deepEqual(created.profiles, ["p1"]);
  assert.equal(created.admin, false);
  assert.equal(created.disabled, false);
  assert.deepEqual(await s.resolve("u3"), { subject: "u3", profiles: ["p1"], admin: false, canWriteBaseSession: false });
  const updated = await s.put("u3", { admin: true });
  assert.equal(updated.createdAt, created.createdAt);
  assert.deepEqual(await s.resolve("u3"), { subject: "u3", profiles: ["p1"], admin: true, canWriteBaseSession: false });
});

test("put은 profiles가 문자열 배열이 아니면 400으로 거부하고 파일을 쓰지 않음", async (t) => {
  const f = await fresh(t);
  const s = new UserStore(f, []);
  await assert.rejects(s.put("u3", { profiles: "p1" as unknown as string[] }), { statusCode: 400 });
  assert.equal(existsSync(f), false);
});

test("remove 후 resolve는 null", async (t) => {
  const s = new UserStore(await fresh(t), []);
  await s.put("u3", { profiles: ["p1"] });
  assert.ok(await s.resolve("u3"));
  assert.equal(await s.remove("u3"), true);
  assert.equal(await s.resolve("u3"), null);
  assert.equal(await s.remove("u3"), false);
});

test("list에 fixedAdmin 표시", async (t) => {
  const s = new UserStore(await fresh(t), ["boss"]);
  await s.recordLogin("boss");
  await s.recordLogin("u1");
  const rows = await s.list();
  const boss = rows.find((r) => r.subject === "boss");
  const u1 = rows.find((r) => r.subject === "u1");
  assert.equal(boss?.fixedAdmin, true);
  assert.equal(u1?.fixedAdmin, false);
  assert.equal(typeof u1?.createdAt, "string");
});

test("권한 변경은 같은 인스턴스에서 바로 보임", async (t) => {
  const s = new UserStore(await fresh(t), []);
  await s.recordLogin("u1");
  assert.equal((await s.resolve("u1"))?.admin, false); // fills the cache
  await s.put("u1", { admin: true });
  assert.equal((await s.resolve("u1"))?.admin, true);
});

test("다른 인스턴스가 쓴 변경도 보임", async (t) => {
  const f = await fresh(t);
  const a = new UserStore(f, []);
  const b = new UserStore(f, []);
  await a.recordLogin("u1");
  assert.ok(await b.resolve("u1")); // B caches the file now
  await a.put("u1", { disabled: true });
  assert.equal(await b.resolve("u1"), null);
});

test("손상된 users.json은 예외(빈 사용자로 넘어가지 않음)", async (t) => {
  const f = await fresh(t);
  const s = new UserStore(f, []);
  await s.recordLogin("u1");
  assert.ok(await s.resolve("u1")); // populate the cache first, so the reload path is exercised
  await writeFile(f, "{");
  await assert.rejects(s.resolve("u1"));
  await assert.rejects(s.recordLogin("u2"));
  await assert.rejects(s.put("u2", { admin: true }));
  await writeFile(f, JSON.stringify({ other: 1 }));
  await assert.rejects(s.resolve("u1"));
  await writeFile(f, "null"); // valid JSON, but not a user file: must not read as "no users"
  await assert.rejects(s.list());
  await assert.rejects(s.put("u2", { admin: true }));
  assert.equal(await readFile(f, "utf8"), "null");
});

test("profiles가 문자열 배열이 아닌 기록은 null", async (t) => {
  const f = await fresh(t);
  const s = new UserStore(f, []);
  await s.recordLogin("u5", { profiles: ["p1"] });
  const data = JSON.parse(await readFile(f, "utf8"));
  data.users.u5.profiles = "p1";
  await writeFile(f, JSON.stringify(data));
  assert.equal(await s.resolve("u5"), null);
});
