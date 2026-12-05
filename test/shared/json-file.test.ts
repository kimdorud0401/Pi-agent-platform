import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdir, mkdtemp, open, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { statSync } from "node:fs";
import { readJson, withLock, writeJson } from "../../src/shared/json-file.ts";

const dir = await mkdtemp(join(tmpdir(), "json-file-test-"));
const f = join(dir, "x.json");
after(() => rm(dir, { recursive: true, force: true }));

test("없는 파일은 null", async () => assert.equal(await readJson(join(dir, "none.json")), null));
test("쓰고 읽기", async () => { await writeJson(f, { a: 1 }); assert.deepEqual(await readJson(f), { a: 1 }); });
test("깨진 파일은 예외", async () => { await writeFile(f, "{"); await assert.rejects(readJson(f)); });
test("쓰기 후 임시 파일이 남지 않음", async () => { await writeJson(f, {}); assert.deepEqual(await readdir(dir), ["x.json"]); });
test("Windows: 읽는 쪽이 파일을 잠깐 열고 있어도 쓰기가 성공함", { skip: process.platform !== "win32" }, async () => {
  await writeJson(f, { v: 1 });
  const h = await open(f, "r"); // a plain rename onto an open file fails with EPERM on Windows
  const closing = new Promise((r) => setTimeout(() => r(h.close()), 60));
  await writeJson(f, { v: 2 });
  await closing;
  assert.deepEqual(await readJson(f), { v: 2 });
  assert.deepEqual(await readdir(dir), ["x.json"]);
});

test("withLock: 같은 파일의 읽고-고쳐-쓰기가 겹치지 않음", async () => {
  const c = join(dir, "count.json");
  await writeJson(c, { n: 0 });
  await Promise.all(Array.from({ length: 30 }, () => withLock(c, async () => { const v = (await readJson<{ n: number }>(c))!; await new Promise((r) => setTimeout(r, 1)); await writeJson(c, { n: v.n + 1 }); })));
  assert.deepEqual(await readJson(c), { n: 30 });
  assert.ok(!(await readdir(dir)).includes("count.json.lock"));
});

test("withLock: 다른 서버가 잡고 있으면 기다리다 503, 오래된 잠금은 치우고 진행, 실패해도 잠금을 풂", async () => {
  const c = join(dir, "held.json");
  await mkdir(c + ".lock"); // another server's lock
  await assert.rejects(withLock(c, async () => 1, { waitMs: 100 }), (e: any) => e.statusCode === 503);
  await utimes(c + ".lock", new Date(Date.now() - 60_000), new Date(Date.now() - 60_000)); // its holder crashed long ago
  assert.equal(await withLock(c, async () => 2, { waitMs: 100 }), 2);
  await assert.rejects(withLock(c, async () => { throw new Error("boom"); }), /boom/);
  assert.equal(await withLock(c, async () => 3, { waitMs: 100 }), 3);
});

test("writeJson with a mode creates the file with that mode; without one, as before", { skip: process.platform === "win32" }, async () => {
  const m = join(dir, "mode.json"), plain = join(dir, "plain.json"), ref = join(dir, "ref.json");
  await writeJson(m, {}, 0o600);
  assert.equal(statSync(m).mode & 0o777, 0o600);
  await writeJson(plain, {});
  await writeFile(ref, "{}");
  assert.equal(statSync(plain).mode & 0o777, statSync(ref).mode & 0o777);
});
