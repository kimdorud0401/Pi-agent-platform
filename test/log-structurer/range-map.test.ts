import assert from "node:assert/strict";
import { test } from "node:test";
import { rangeMap } from "../../src/log-structurer/range-map.ts";

test("counts, range and notes", () => {
  const m = rangeMap(["a", "ERROR x", "warn y", "z"], 101, { notes: ["메모 하나"] });
  assert.match(m, /줄 4개, 줄 번호 101-104/);
  assert.match(m, /메모 하나/);
  assert.match(m, /오류류 1줄, 경고류 1줄/);
  assert.match(m, /102\| ERROR x/);
});

test("Korean keywords", () => {
  const m = rangeMap(["연결 실패", "알람 발생", "경고 있음", "주의"], 1);
  assert.match(m, /오류류 2줄, 경고류 2줄/);
});

test("masking and ranking with first/last lines", () => {
  const lines = [
    "id 123e4567-e89b-12d3-a456-426614174000 took 5ms",
    "other",
    "id 123e4567-e89b-12d3-a456-426614174001 took 77ms",
    "addr 0xdeadbeef ok",
    "addr deadbeef12 ok",
    "id 123e4567-e89b-12d3-a456-426614174002 took 9ms",
  ];
  const m = rangeMap(lines, 10);
  assert.match(m, /3회 \(줄 10~15\) id <ID> took <N>ms/);
  assert.match(m, /2회 \(줄 13~14\) addr <HEX> ok/);
  assert.match(m, /한 번만 나온 틀 1개/);
  assert.ok(m.indexOf("3회") < m.indexOf("2회"));
});

test("timestamps are reported as strings only when present", () => {
  assert.match(rangeMap(["2026-01-02 03:04:05 a", "x 2026-01-02T04:00:00 b"], 1), /시각: 2026-01-02 03:04:05 ~ 2026-01-02T04:00:00/);
  assert.doesNotMatch(rangeMap(["no time here"], 1), /시각/);
});

test("byte cap in UTF-8 bytes", () => {
  const lines = Array.from({ length: 200 }, (_, i) => `오류 항목 ${"가".repeat(i % 7 + 1)} ${i}`);
  const m = rangeMap(lines, 1, { maxBytes: 1024 });
  assert.ok(Buffer.byteLength(m) <= 1024);
  assert.match(m, /줄 200개/);
});

test("empty input", () => {
  assert.equal(rangeMap([], 1), "줄 0개\n오류류 0줄, 경고류 0줄\n한 번만 나온 틀 0개");
});

test("R6 tags are stripped", () => {
  const m = rangeMap(["[enc:euc-kr] 오류 a 1", "[bytes] 오류 a 2"], 1);
  assert.match(m, /2회 \(줄 1~2\) 오류 a <N>/);
  assert.match(m, /1\| 오류 a 1/);
});
