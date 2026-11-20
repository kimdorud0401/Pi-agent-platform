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
const opts = (o: Partial<ReadOpts> = {}): ReadOpts => ({ rangeBytes: 1000, lineBytes: 100, encodings: ["utf-8", "euc-kr"], flushTail: false, ...o });
const plain = { enc: undefined, fallback: 0, escaped: 0, notes: {} };

test("완성된 줄만, 끝나지 않은 줄은 넘김", async () => {
  const f = await fileWith("a\nb\nc");
  assert.deepEqual(await readChunk(f, 0, 0, opts()), { start: 0, end: 4, firstLine: 1, lines: ["a", "b"], ...plain });
  assert.equal(await readChunk(f, 4, 2, opts()), null);
  await appendFile(f, "\n");
  assert.deepEqual(await readChunk(f, 4, 2, opts()), { start: 4, end: 6, firstLine: 3, lines: ["c"], ...plain });
});

test("flushTail이면 꼬리를 한 줄로", async () => {
  const f = await fileWith("a\nb");
  assert.deepEqual(await readChunk(f, 2, 1, opts({ flushTail: true })), { start: 2, end: 3, firstLine: 2, lines: ["b"], ...plain });
  assert.deepEqual(await readChunk(f, 0, 0, opts({ flushTail: true })), { start: 0, end: 2, firstLine: 1, lines: ["a"], ...plain });
});

test("범위 바이트 상한(첫 줄은 항상)", async () => {
  const f = await fileWith("0123456789\n".repeat(100));
  const o = opts({ rangeBytes: 35 });
  const c1 = (await readChunk(f, 0, 0, o))!;
  assert.equal(c1.lines.length, 3);
  assert.equal(c1.end, 33);
  const c2 = (await readChunk(f, c1.end, 3, o))!;
  assert.equal(c2.firstLine, 4);
});

test("긴 줄은 잘라 주되 번호는 유지", async () => {
  const f = await fileWith("x".repeat(200_000) + "\nnext\n");
  const o = opts({ lineBytes: 100 });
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

test("EUC-KR(CP949) 감지: 똠·뷁도 읽고, 저장된 인코딩은 그대로 씀", async () => {
  const f = await fileWith(Buffer.from([0xc7, 0xd1, 0x8c, 0x63, 0x94, 0xee, 0x0a, 0x61, 0x0a]));
  const c = (await readChunk(f, 0, 0, opts()))!;
  assert.deepEqual([c.lines, c.enc, c.fallback, c.escaped], [["한똠뷁", "a"], "euc-kr", 0, 0]);
  assert.deepEqual((await readChunk(f, 0, 0, opts({ enc: "euc-kr" })))!.lines, ["한똠뷁", "a"]);
  const ascii = await fileWith("a\nb\n");
  assert.equal((await readChunk(ascii, 0, 0, opts()))!.enc, undefined); // ASCII뿐이면 미정
});

test("UTF-8 BOM과 UTF-16LE BOM(上 = 0A 4E는 줄 끝이 아님)", async () => {
  const f8 = await fileWith(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("가\nb\n")]));
  const c8 = (await readChunk(f8, 0, 0, opts()))!;
  assert.deepEqual([c8.lines, c8.enc], [["가", "b"], "utf-8"]);
  const f16 = await fileWith(Buffer.from("﻿上a\r\nb\n", "utf16le"));
  const c = (await readChunk(f16, 0, 0, opts()))!;
  assert.deepEqual([c.lines, c.enc, c.end], [["上a", "b"], "utf-16le", 14]);
  assert.equal(await readChunk(f16, 14, 2, opts({ enc: "utf-16le" })), null);
  await appendFile(f16, Buffer.from("c上", "utf16le")); // 끝나지 않은 줄
  assert.equal(await readChunk(f16, 14, 2, opts({ enc: "utf-16le" })), null);
  assert.deepEqual((await readChunk(f16, 14, 2, opts({ enc: "utf-16le", flushTail: true })))!.lines, ["c上"]);
});

test("섞인 파일: 다른 인코딩 줄은 [enc:], 못 읽는 바이트는 \\xNN [bytes], U+FFFD 없음", async () => {
  const f = await fileWith(Buffer.concat([Buffer.from("한글\n"), Buffer.from([0xc7, 0xd1, 0x0a]), Buffer.from("x"), Buffer.from([0xff, 0x0a]), Buffer.from("끝\n")]));
  const c = (await readChunk(f, 0, 0, opts()))!;
  assert.deepEqual(c.lines, ["한글", "한", "x\\xFF", "끝"]);
  assert.deepEqual([c.enc, c.fallback, c.escaped, c.notes], ["utf-8", 1, 1, { 1: "enc:euc-kr", 2: "bytes" }]);
  assert.ok(!c.lines.join("").includes("�"));
});

test("긴 줄을 자른 자리의 덜 된 글자는 버리고 잘림 표시", async () => {
  const f = await fileWith("ab" + "가".repeat(40) + "\nc\n"); // 상한 100바이트는 33번째 "가" 중간
  const c = (await readChunk(f, 0, 0, opts()))!;
  assert.deepEqual([c.lines[0], c.escaped], ["ab" + "가".repeat(32) + "…(잘림)", 0]);
  assert.equal(c.lines[1], "c");
});

test("headHash", async () => {
  const f = await fileWith("abcdef");
  const h = await headHash(f, 4);
  assert.equal(await headHash(await fileWith("abcdXf"), 4), h);
  assert.notEqual(await headHash(await fileWith("abXdef"), 4), h);
  assert.match(await headHash(f, 1000), /^[0-9a-f]{64}$/);
});
