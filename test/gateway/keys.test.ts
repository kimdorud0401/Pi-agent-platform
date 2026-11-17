import assert from "node:assert/strict";
import { test } from "node:test";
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
  assert.deepEqual(await s.verify(key), { subject: "sysA", profiles: ["p1"], admin: false, canWriteBaseSession: false });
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
  const { key } = await s.issue({ subject: "sysA", profiles: ["p1"], expiresAt: "2026-06-01T00:00:00.000Z" });
  assert.ok(await s.verify(key, new Date("2026-05-31T23:59:59.000Z")));
  assert.equal(await s.verify(key, new Date("2026-06-01T00:00:00.000Z")), null); // expiry instant itself is expired
  assert.equal(await s.verify(key, new Date("2026-07-01T00:00:00.000Z")), null);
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
  assert.deepEqual(await b.verify(key), { subject: "s2", profiles: ["p2"], admin: false, canWriteBaseSession: false });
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
