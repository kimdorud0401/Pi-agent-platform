import assert from "node:assert/strict";
import { after, test } from "node:test";
import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { headHash, readChunk, type ReadOpts } from "../../src/log-structurer/tail.ts";

const dir = await mkdtemp(join(tmpdir(), "tail-test-"));
after(() => rm(dir, { recursive: true, force: true }));

let n = 0;
const fileWith = async (content: string | Buffer) => {
  const f = join(dir, `t${n++}.log`);
  await writeFile(f, content);
  return f;
};
const opts = (o: Partial<ReadOpts> = {}): ReadOpts => ({ chunkChars: 1000, encoding: "utf-8", flushTail: false, ...o });

test("완성된 줄만, 끝나지 않은 줄은 넘김", async () => {
  const f = await fileWith("a\nb\nc");
  assert.deepEqual(await readChunk(f, 0, 0, opts()), { start: 0, end: 4, firstLine: 1, lines: ["a", "b"] });
  assert.equal(await readChunk(f, 4, 2, opts()), null);
  await appendFile(f, "\n");
  assert.deepEqual(await readChunk(f, 4, 2, opts()), { start: 4, end: 6, firstLine: 3, lines: ["c"] });
});

test("flushTail이면 꼬리를 한 줄로", async () => {
  const f = await fileWith("a\nb");
  assert.deepEqual(await readChunk(f, 2, 1, opts({ flushTail: true })), { start: 2, end: 3, firstLine: 2, lines: ["b"] });
  assert.deepEqual(await readChunk(f, 0, 0, opts({ flushTail: true })), { start: 0, end: 2, firstLine: 1, lines: ["a"] });
});

test("묶음 크기", async () => {
  const f = await fileWith("0123456789\n".repeat(100));
  const o = opts({ chunkChars: 35 });
  const c1 = (await readChunk(f, 0, 0, o))!;
  assert.equal(c1.lines.length, 3);
  assert.equal(c1.end, 33);
  const c2 = (await readChunk(f, c1.end, 3, o))!;
  assert.equal(c2.firstLine, 4);
});

test("긴 줄은 잘라 주되 번호는 유지", async () => {
  const f = await fileWith("x".repeat(200_000) + "\nnext\n");
  const o = opts({ chunkChars: 100 });
  const c1 = (await readChunk(f, 0, 0, o))!;
  assert.equal(c1.lines.length, 1);
  assert.ok(c1.lines[0]!.length < 120);
  assert.match(c1.lines[0]!, /잘림/);
  assert.equal(c1.end, 200_001);
  const c2 = (await readChunk(f, c1.end, 1, o))!;
  assert.equal(c2.firstLine, 2);
  assert.deepEqual(c2.lines, ["next"]);
});

test("CRLF, 빈 줄", async () => {
  const f = await fileWith("a\r\n\r\nb\r\n");
  assert.deepEqual((await readChunk(f, 0, 0, opts()))!.lines, ["a", "", "b"]);
});

test("EUC-KR과 깨진 바이트", async () => {
  const f1 = await fileWith(Buffer.from([0xc7, 0xd1, 0xb1, 0xdb, 0x0a]));
  assert.deepEqual((await readChunk(f1, 0, 0, opts({ encoding: "euc-kr" })))!.lines, ["한글"]);
  const f2 = await fileWith(Buffer.from([0xff, 0xfe, 0x00, 0x0a, 0x61, 0x0a]));
  const c = (await readChunk(f2, 0, 0, opts()))!;
  assert.equal(c.lines.length, 2);
  assert.equal(c.lines[1], "a");
});

test("headHash", async () => {
  const f = await fileWith("abcdef");
  const h = await headHash(f, 4);
  assert.equal(await headHash(await fileWith("abcdXf"), 4), h);
  assert.notEqual(await headHash(await fileWith("abXdef"), 4), h);
  assert.match(await headHash(f, 1000), /^[0-9a-f]{64}$/);
});
