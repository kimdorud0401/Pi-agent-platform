import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, statSync, utimesSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KeyStore } from "../../src/gateway/keys.ts";

// One fresh temp directory per test; removed when the test ends.
async function fresh(t: { after(fn: () => unknown): void }): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "keys-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, "keys.json");
}

test("발급한 키는 검증됨", async (t) => {
  const s = new KeyStore(await fresh(t));
  const { key } = await s.issue({ subject: "sysA", profiles: ["p1"] });
  assert.deepEqual(await s.verify(key), { subject: "sysA", profiles: ["p1"], admin: false });
});

test("파일에 키 원문이 없음", async (t) => {
  const f = await fresh(t);
  const s = new KeyStore(f);
  const { key } = await s.issue({ subject: "sysA", profiles: ["p1"] });
  assert.equal((await readFile(f, "utf8")).includes(key), false);
});

test("틀린 키는 null", async (t) => {
  const s = new KeyStore(await fresh(t));
  const { key } = await s.issue({ subject: "sysA", profiles: ["p1"] });
  // Same id and shape, different secret: must fail the hash comparison.
  const wrong = key.slice(0, -1) + (key.endsWith("A") ? "B" : "A");
  assert.equal(await s.verify(wrong), null);
});

test("형식이 다른 문자열은 null", async (t) => {
  const f = await fresh(t);
  const s = new KeyStore(f);
  await s.issue({ subject: "sysA", profiles: ["p1"] });
  // Corrupt file: a shape check must reject these before the file is read.
  await writeFile(f, "{");
  const bad = [
    "",
    "bogus",
    "ak_0123abcd",
    "ak_0123ABCD_" + "a".repeat(43),
    "ak_0123abc_" + "a".repeat(43),
    "ak_0123abcd_",
    "ak_0123abcd_" + "a".repeat(42),
    "ak_0123abcd_" + "a".repeat(43) + "!",
    "xx_0123abcd_" + "a".repeat(43),
  ];
  for (const k of bad) assert.equal(await s.verify(k), null, k);
});

test("만료된 키는 null", async (t) => {
  const s = new KeyStore(await fresh(t));
  const { key } = await s.issue({ subject: "sysA", profiles: ["p1"], expiresAt: "2099-06-01T00:00:00.000Z" });
  assert.ok(await s.verify(key, new Date("2099-05-31T23:59:59.000Z")));
  assert.equal(await s.verify(key, new Date("2099-06-01T00:00:00.000Z")), null); // expiry instant itself is expired
  assert.equal(await s.verify(key, new Date("2099-07-01T00:00:00.000Z")), null);
});

test("폐기한 키는 null", async (t) => {
  const s = new KeyStore(await fresh(t));
  const { id, key } = await s.issue({ subject: "sysA", profiles: ["p1"] });
  assert.ok(await s.verify(key));
  assert.equal(await s.revoke(id), true);
  assert.equal(await s.verify(key), null);
  assert.equal(await s.revoke(id), false);
  assert.equal(await s.revoke("ffffffff"), false);
});

test("다른 KeyStore가 발급한 키도 검증됨", async (t) => {
  const f = await fresh(t);
  const a = new KeyStore(f);
  const b = new KeyStore(f);
  const first = await a.issue({ subject: "s1", profiles: ["p1"] });
  assert.ok(await b.verify(first.key)); // B caches the file now
  const { key } = await a.issue({ subject: "s2", profiles: ["p2"] });
  assert.deepEqual(await b.verify(key), { subject: "s2", profiles: ["p2"], admin: false });
});

test("깨진 파일이면 verify가 예외", async (t) => {
  const f = await fresh(t);
  const s = new KeyStore(f);
  const { key } = await s.issue({ subject: "sysA", profiles: ["p1"] });
  assert.ok(await s.verify(key)); // populate the cache first, so the reload path is exercised
  await writeFile(f, "{");
  await assert.rejects(s.verify(key));
  await writeFile(f, JSON.stringify({ other: 1 }));
  await assert.rejects(s.verify(key));
  await writeFile(f, "null"); // valid JSON, but not a key file: must not read as "no keys"
  await assert.rejects(s.list());
});

test("list에 hash가 없음", async (t) => {
  const s = new KeyStore(await fresh(t));
  await s.issue({ subject: "sysA", profiles: ["p1"], admin: true });
  const [rec] = await s.list();
  assert.equal("hash" in rec, false);
  assert.equal(rec.subject, "sysA");
  assert.equal(rec.admin, true);
});

test("파일이 없으면 검증은 null, 목록은 빈 배열", async (t) => {
  const s = new KeyStore(await fresh(t));
  assert.equal(await s.verify("ak_0123abcd_" + "a".repeat(43)), null);
  assert.deepEqual(await s.list(), []);
});

test("비밀에 _가 들어간 키도 검증됨", async (t) => {
  const s = new KeyStore(await fresh(t));
  let issued = await s.issue({ subject: "sysA", profiles: ["p1"] });
  // Prefix "ak_" + 8-char id + "_" is 12 chars; the secret is the rest. Issue until it contains "_".
  for (let i = 0; i < 200 && !issued.key.slice(12).includes("_"); i++) {
    issued = await s.issue({ subject: "sysA", profiles: ["p1"] });
  }
  assert.ok(issued.key.slice(12).includes("_"), "200번 안에 비밀에 _가 든 키가 나와야 함");
  assert.ok(await s.verify(issued.key));
});

// Rewrites the first record in keys.json directly, bypassing issue() validation.
async function patchFirstRecord(f: string, patch: (r: Record<string, unknown>) => void): Promise<void> {
  const data = JSON.parse(await readFile(f, "utf8"));
  patch(data.keys[0]);
  await writeFile(f, JSON.stringify(data, null, 2));
}

test("expiresAt이 날짜가 아니면 (\"x\") 검증 실패", async (t) => {
  const f = await fresh(t);
  const s = new KeyStore(f);
  const { key } = await s.issue({ subject: "sysA", profiles: ["p1"] });
  await patchFirstRecord(f, (r) => { r.expiresAt = "x"; });
  assert.equal(await s.verify(key), null);
});

test("expiresAt이 빈 문자열이면 검증 실패", async (t) => {
  const f = await fresh(t);
  const s = new KeyStore(f);
  const { key } = await s.issue({ subject: "sysA", profiles: ["p1"] });
  await patchFirstRecord(f, (r) => { r.expiresAt = ""; });
  assert.equal(await s.verify(key), null);
});

test("issue는 잘못된 expiresAt을 400으로 거부하고 파일을 쓰지 않음", async (t) => {
  const f = await fresh(t);
  const s = new KeyStore(f);
  await assert.rejects(
    s.issue({ subject: "sysA", profiles: ["p1"], expiresAt: "next week" }),
    { statusCode: 400, message: "invalid expiresAt" },
  );
  assert.equal(existsSync(f), false);
  await s.issue({ subject: "sysA", profiles: ["p1"] });
  const before = await readFile(f, "utf8");
  await assert.rejects(
    s.issue({ subject: "sysB", profiles: ["p2"], expiresAt: "2026-13-01" }),
    { statusCode: 400 },
  );
  assert.equal(await readFile(f, "utf8"), before);
});

test("list가 돌려준 profiles를 바꿔도 verify 결과는 그대로", async (t) => {
  const s = new KeyStore(await fresh(t));
  const { key } = await s.issue({ subject: "sysA", profiles: ["p1"] });
  const [listed] = await s.list();
  listed.profiles.push("evil");
  assert.deepEqual((await s.verify(key))?.profiles, ["p1"]);
});

test("profiles가 문자열 배열이 아니면 검증 실패", async (t) => {
  const f = await fresh(t);
  const s = new KeyStore(f);
  const { key } = await s.issue({ subject: "sysA", profiles: ["p1"] });
  await patchFirstRecord(f, (r) => { r.profiles = "p1"; });
  assert.equal(await s.verify(key), null);
});

test("다른 KeyStore에서 폐기한 키는 null", async (t) => {
  const f = await fresh(t);
  const a = new KeyStore(f);
  const b = new KeyStore(f);
  const { id, key } = await a.issue({ subject: "sysA", profiles: ["p1"] });
  assert.ok(await b.verify(key)); // B caches the file now
  assert.equal(await a.revoke(id), true);
  assert.equal(await b.verify(key), null);
});

test("바뀌지 않은 파일은 다시 읽지 않음 (캐시 사용)", async (t) => {
  const f = await fresh(t);
  const a = new KeyStore(f);
  const b = new KeyStore(f);
  const { key } = await a.issue({ subject: "sysA", profiles: ["p1"] });
  // A whole-second mtime: a Date holds milliseconds only, so a sub-millisecond mtime could never be restored exactly.
  const pinned = new Date(Math.floor(Date.now() / 1000) * 1000 - 10_000);
  utimesSync(f, pinned, pinned);
  assert.equal((await b.verify(key))?.subject, "sysA"); // fills B's cache
  const before = statSync(f);
  // Same-size in-place edit ("sysA" -> "sysB"), then restore the mtime so only a re-read could notice.
  await writeFile(f, (await readFile(f, "utf8")).replace('"sysA"', '"sysB"'));
  utimesSync(f, pinned, pinned);
  const after = statSync(f);
  if (after.mtimeMs !== before.mtimeMs || after.size !== before.size) {
    return t.skip("이 파일 시스템은 mtime을 정확히 되돌릴 수 없음");
  }
  assert.equal((await a.verify(key))?.subject, "sysB"); // proves the file really changed
  assert.equal((await b.verify(key))?.subject, "sysA"); // B still uses its cache
});

test("issue는 과거 expiresAt을 400으로 거부", async (t) => {
  const s = new KeyStore(await fresh(t));
  await assert.rejects(
    s.issue({ subject: "sysA", profiles: ["p1"], expiresAt: "2020-01-01T00:00:00.000Z" }),
    { statusCode: 400, message: "expiresAt is in the past" },
  );
});

test("비밀값이 있으면 키를 암호화해 저장하고 reveal로 원문을 돌려줌", async (t) => {
  const f = await fresh(t);
  const s = new KeyStore(f, "s".repeat(40));
  const { id, key } = await s.issue({ subject: "u", profiles: [] });
  assert.ok(!(await readFile(f, "utf8")).includes(key));
  assert.equal(await s.reveal(id), key);
  assert.equal(await s.reveal("00000000"), null);
  const [rec] = await s.list();
  assert.equal(rec.stored, true);
  assert.equal("enc" in rec, false);
  assert.equal(await new KeyStore(f, "t".repeat(40)).reveal(id), null); // other secret: unviewable
  assert.ok(await new KeyStore(f, "t".repeat(40)).verify(key)); // but the key still works
});

test("비밀값이 없으면 원문을 저장하지 않음", async (t) => {
  const s = new KeyStore(await fresh(t));
  const { id } = await s.issue({ subject: "u", profiles: [] });
  assert.equal(await s.reveal(id), null);
  assert.equal((await s.list())[0].stored, false);
});

test("update는 권한·만료만 바꾸고 키는 그대로 검증됨", async (t) => {
  const f = await fresh(t);
  const s = new KeyStore(f);
  const { id, key } = await s.issue({ subject: "sysA", profiles: ["p1"] });
  const hash = JSON.parse(await readFile(f, "utf8")).keys[0].hash;
  const rec = await s.update(id, { profiles: ["p2", "p3"], admin: true });
  assert.deepEqual(rec?.profiles, ["p2", "p3"]);
  assert.equal("hash" in rec!, false);
  assert.deepEqual(await s.verify(key), { subject: "sysA", profiles: ["p2", "p3"], admin: true });
  assert.equal(JSON.parse(await readFile(f, "utf8")).keys[0].hash, hash);
});

test("옛 canWriteBaseSession이 남은 기록도 읽히고, 목록·update에 나오지 않고 쓰기에서 사라짐", async (t) => {
  const f = await fresh(t);
  const s = new KeyStore(f);
  const { id, key } = await s.issue({ subject: "sysA", profiles: ["p1"] });
  const data = JSON.parse(await readFile(f, "utf8"));
  data.keys[0].canWriteBaseSession = true;
  await writeFile(f, JSON.stringify(data));
  assert.deepEqual(await s.verify(key), { subject: "sysA", profiles: ["p1"], admin: false });
  assert.equal("canWriteBaseSession" in (await s.list())[0], false);
  assert.equal("canWriteBaseSession" in (await s.update(id, { admin: true }))!, false);
  assert.equal("canWriteBaseSession" in JSON.parse(await readFile(f, "utf8")).keys[0], false);
});

test("update: 없는 id는 null, 잘못된 expiresAt 400, null이면 만료 제거, 과거 날짜면 즉시 만료", async (t) => {
  const s = new KeyStore(await fresh(t));
  assert.equal(await s.update("deadbeef", { admin: true }), null);
  const { id, key } = await s.issue({ subject: "sysA", profiles: ["p1"], expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
  await assert.rejects(s.update(id, { expiresAt: "nonsense" }), (e: any) => e.statusCode === 400);
  assert.equal((await s.update(id, { expiresAt: null }))?.expiresAt, undefined);
  assert.ok(await s.verify(key));
  await s.update(id, { expiresAt: new Date(Date.now() - 1000).toISOString() });
  assert.equal(await s.verify(key), null);
});
