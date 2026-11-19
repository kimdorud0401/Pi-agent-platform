import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
  assert.deepEqual(await s.resolve("u1"), { subject: "u1", profiles: [], admin: false, chat: false });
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
  await s.recordLogin("u4", { profiles: ["p1"] });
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
  assert.deepEqual(await s.resolve("boss"), { subject: "boss", profiles: [], admin: true, chat: true });
  await s.recordLogin("boss", { profiles: ["p1"] });
  await s.put("boss", { disabled: true });
  assert.deepEqual(await s.resolve("boss"), { subject: "boss", profiles: ["p1"], admin: true, chat: true });
});

test("ADMIN_SUBJECTS는 기록의 profiles가 잘못돼도, 기록이 null이어도 관리자", async (t) => {
  const f = await fresh(t);
  const s = new UserStore(f, ["boss"]);
  await writeFile(f, JSON.stringify({ users: { boss: { profiles: "p1", admin: false, canWriteBaseSession: false, disabled: true, createdAt: "x" } } }));
  assert.deepEqual(await s.resolve("boss"), { subject: "boss", profiles: [], admin: true, chat: true });
  await writeFile(f, JSON.stringify({ users: { boss: null } }));
  assert.deepEqual(await s.resolve("boss"), { subject: "boss", profiles: [], admin: true, chat: true });
});

test("기록이 null인 일반 사용자는 던지지 않고 null", async (t) => {
  const f = await fresh(t);
  const s = new UserStore(f, []);
  await writeFile(f, JSON.stringify({ users: { u8: null } }));
  assert.equal(await s.resolve("u8"), null);
});

test("seed와 patch에 권한 네 필드 외 키(subject 등)는 저장되지 않음", async (t) => {
  const f = await fresh(t);
  const s = new UserStore(f, []);
  // A whole Caller-shaped object passed where a UserPatch is expected (not a literal, so no excess-property check).
  const callerLike = { subject: "evil", profiles: ["p1"], admin: false, extra: 1 };
  await s.recordLogin("u6", callerLike);
  await s.put("u6", { subject: "evil2", extra: 2 } as unknown as Parameters<UserStore["put"]>[1]);
  const data = JSON.parse(await readFile(f, "utf8"));
  assert.equal("subject" in data.users.u6, false);
  assert.equal("extra" in data.users.u6, false);
  assert.deepEqual((await s.list())[0].subject, "u6");
  assert.deepEqual((await s.resolve("u6"))?.profiles, ["p1"]);
});

test("put의 undefined 값은 기존 권한을 지우지 않음", async (t) => {
  const s = new UserStore(await fresh(t), []);
  await s.put("u3", { profiles: ["p1"] });
  await s.put("u3", { profiles: undefined, admin: true });
  assert.deepEqual(await s.resolve("u3"), { subject: "u3", profiles: ["p1"], admin: true, chat: true });
});

test("기존 사용자를 다시 로그인시키면 lastLoginAt만 바뀌고 권한과 createdAt은 그대로", async (t) => {
  const f = await fresh(t);
  const s = new UserStore(f, []);
  await s.recordLogin("u7", { profiles: ["p1"] });
  const first = JSON.parse(await readFile(f, "utf8")).users.u7;
  // Pin lastLoginAt to an old instant so the second login's new value must differ.
  const data = JSON.parse(await readFile(f, "utf8"));
  data.users.u7.lastLoginAt = "2000-01-01T00:00:00.000Z";
  await writeFile(f, JSON.stringify(data));
  await s.recordLogin("u7", { profiles: ["p9"], admin: true });
  const second = JSON.parse(await readFile(f, "utf8")).users.u7;
  assert.notEqual(second.lastLoginAt, "2000-01-01T00:00:00.000Z");
  assert.equal(second.createdAt, first.createdAt);
  assert.deepEqual(second.profiles, ["p1"]);
  assert.equal(second.admin, false);
});

test("put은 없는 사용자를 미리 등록하고 patch만 바꿈", async (t) => {
  const f = await fresh(t);
  const s = new UserStore(f, []);
  const created = await s.put("u3", { profiles: ["p1"] });
  assert.deepEqual(created.profiles, ["p1"]);
  assert.equal(created.admin, false);
  assert.equal(created.disabled, false);
  assert.deepEqual(await s.resolve("u3"), { subject: "u3", profiles: ["p1"], admin: false, chat: false });
  const updated = await s.put("u3", { admin: true });
  assert.equal(updated.createdAt, created.createdAt);
  assert.deepEqual(await s.resolve("u3"), { subject: "u3", profiles: ["p1"], admin: true, chat: true });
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

test("비밀번호: 맞으면 true, 틀리거나 없는 id·비밀번호 없는 사용자는 false, 목록에 hash 없음", async (t) => {
  const f = await fresh(t);
  const s = new UserStore(f, []);
  await s.put("u7", { profiles: ["p1"] });
  assert.equal(await s.checkPassword("u7", "x"), false); // no password set
  await s.setPassword("u7", "secret1");
  assert.equal(await s.checkPassword("u7", "secret1"), true);
  assert.equal(await s.checkPassword("u7", "secret2"), false);
  assert.equal(await s.checkPassword("nobody", "secret1"), false);
  assert.deepEqual((await s.resolve("u7"))?.profiles, ["p1"]); // setPassword keeps permissions
  const [u] = await s.list();
  assert.equal("passwordHash" in u, false);
  assert.equal(u.hasPassword, true);
  assert.ok(!(await readFile(f, "utf8")).includes("secret1"));
  await s.put("u7", { passwordHash: "x" } as any); // put cannot overwrite the hash
  assert.equal(await s.checkPassword("u7", "secret1"), true);
});

test("ensureDefaultAdmin: 비밀번호 가진 계정이 없을 때만 admin/pass00 관리자 생성", async (t) => {
  const s = new UserStore(await fresh(t), []);
  assert.equal(await s.ensureDefaultAdmin(), true);
  assert.equal(await s.checkPassword("admin", "pass00"), true);
  assert.deepEqual(await s.resolve("admin"), { subject: "admin", profiles: [], admin: true, chat: true });
  await s.setPassword("admin", "changed1");
  assert.equal(await s.ensureDefaultAdmin(), false);
  assert.equal(await s.checkPassword("admin", "changed1"), true);
});

test("옛 canWriteBaseSession이 남은 기록도 읽히고, 목록·put에 나오지 않고 쓰기에서 사라짐", async (t) => {
  const f = await fresh(t);
  await writeFile(f, JSON.stringify({ users: { old: { admin: false, profiles: ["p1"], canWriteBaseSession: true, disabled: false, createdAt: "x" } } }));
  const s = new UserStore(f, []);
  assert.deepEqual(await s.resolve("old"), { subject: "old", profiles: ["p1"], admin: false, chat: true });
  assert.equal("canWriteBaseSession" in (await s.list())[0], false);
  assert.equal("canWriteBaseSession" in (await s.put("old", { chat: false })), false);
  assert.equal("canWriteBaseSession" in JSON.parse(await readFile(f, "utf8")).users.old, false);
});

test("chat: 새 사용자는 꺼짐, 필드 없는 옛 기록은 허용, 관리자는 항상 허용", async (t) => {
  const f = await fresh(t);
  await writeFile(f, JSON.stringify({ users: { old: { admin: false, profiles: [], canWriteBaseSession: false, disabled: false, createdAt: "x" } } }));
  const s = new UserStore(f, []);
  assert.equal((await s.resolve("old"))?.chat, true);
  await s.put("new1", {});
  assert.equal((await s.resolve("new1"))?.chat, false);
  await s.put("new1", { chat: true });
  assert.equal((await s.resolve("new1"))?.chat, true);
  await s.put("boss", { admin: true, chat: false });
  assert.equal((await s.resolve("boss"))?.chat, true);
});

test("로그인과 관리자 정지가 겹쳐도 정지가 사라지지 않음(다른 관문 인스턴스 포함)", async (t) => {
  const f = await fresh(t);
  const a = new UserStore(f, []), b = new UserStore(f, []);
  await a.put("u1", { chat: true });
  await Promise.all([...Array.from({ length: 20 }, (_, i) => (i % 2 ? a : b).recordLogin("u1")), b.put("u1", { disabled: true }), ...Array.from({ length: 20 }, () => a.recordLogin("u1"))]);
  assert.equal(await a.resolve("u1"), null);
  assert.equal((await a.list()).find((u) => u.subject === "u1")!.disabled, true);
});

test("쓰기가 막혀도 이미 있는 사용자의 로그인은 통과, 새 사용자는 실패", async (t) => {
  const f = await fresh(t);
  const s = new UserStore(f, []);
  await s.recordLogin("u1");
  const before = await readFile(f, "utf8");
  await mkdir(f + ".lock"); // another gateway holds the lock for longer than the wait
  const [known, fresh2] = await Promise.allSettled([s.recordLogin("u1"), s.recordLogin("u2")]);
  assert.equal(known.status, "fulfilled");
  assert.equal(fresh2.status, "rejected");
  assert.equal((fresh2 as PromiseRejectedResult).reason.statusCode, 503);
  assert.equal(await readFile(f, "utf8"), before);
});
