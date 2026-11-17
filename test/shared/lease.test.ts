import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireLease, readLease, releaseLease, renewLease, type Lease } from "../../src/shared/lease.ts";
import { readJson } from "../../src/shared/json-file.ts";

const dir = await mkdtemp(join(tmpdir(), "lease-test-"));
after(() => rm(dir, { recursive: true, force: true }));

// Each test gets its own lease file so the sequential tests do not share state.
let seq = 0;
const fresh = () => join(dir, `lease-${seq++}.json`);

test("빈 자리는 획득", async () => assert.equal(await acquireLease(fresh(), "A", "a:1"), true));

test("남이 잡고 있으면 실패", async () => {
  const f = fresh();
  await acquireLease(f, "A", "a:1");
  assert.equal(await acquireLease(f, "B", "b:1"), false);
  assert.equal((await readLease(f))?.owner, "A");
});

test("자기 것은 다시 획득", async () => {
  const f = fresh();
  await acquireLease(f, "A", "a:1");
  assert.equal(await acquireLease(f, "A", "a:1"), true);
});

test("만료되면 인수", async () => {
  const f = fresh();
  await acquireLease(f, "A", "a:1", 30_000, () => 0);
  assert.equal(await acquireLease(f, "B", "b:1", 30_000, () => 30_001), true);
  assert.equal((await readLease(f, () => 30_002))?.owner, "B");
});

test("동시 인수는 하나만 성공", async () => {
  const f = fresh();
  await acquireLease(f, "A", "a:1", 30_000, () => 0);
  const r = await Promise.all(["B", "C", "D", "E"].map((o) => acquireLease(f, o, "x:1", 30_000, () => 40_000)));
  assert.equal(r.filter(Boolean).length, 1);
  const winner = ["B", "C", "D", "E"][r.indexOf(true)];
  assert.equal((await readLease(f, () => 40_000))?.owner, winner);
});

test("인수당한 뒤 갱신은 실패", async () => {
  const f = fresh();
  await acquireLease(f, "A", "a:1", 30_000, () => 0);
  assert.equal(await acquireLease(f, "B", "b:1", 30_000, () => 30_001), true);
  assert.equal(await renewLease(f, "A", 30_000, () => 30_002), false);
  assert.equal((await readLease(f, () => 30_002))?.owner, "B");
});

test("만료된 자기 임대의 갱신은 실패", async () => {
  const f = fresh();
  await acquireLease(f, "A", "a:1", 30_000, () => 0);
  assert.equal(await renewLease(f, "A", 30_000, () => 30_001), false);
  assert.equal((await readJson<Lease>(f))?.expiresAt, 30_000);
});

test("남의 임대는 해제하지 않음", async () => {
  const f = fresh();
  await acquireLease(f, "A", "a:1");
  await releaseLease(f, "B");
  assert.equal((await readLease(f))?.owner, "A");
});

test("살아 있는 자기 임대는 갱신되어 만료가 밀림", async () => {
  const f = fresh();
  await acquireLease(f, "A", "a:1", 30_000, () => 0);
  assert.equal(await renewLease(f, "A", 30_000, () => 20_000), true);
  assert.equal((await readJson<Lease>(f))?.expiresAt, 50_000);
  assert.equal((await readLease(f, () => 40_000))?.owner, "A");
});

test("자기 임대 해제 후 파일이 사라짐", async () => {
  const f = fresh();
  await acquireLease(f, "A", "a:1");
  await releaseLease(f, "A");
  assert.equal(await readJson(f), null);
});

test("깨진 파일은 획득 실패(인수하지 않음)", async () => {
  const f = fresh();
  await writeFile(f, "{\"owner\":");
  assert.equal(await acquireLease(f, "B", "b:1", 30_000, () => 1e12), false);
});

test("깨진 파일은 readLease에서 null", async () => {
  const f = fresh();
  await writeFile(f, "");
  assert.equal(await readLease(f), null);
});
