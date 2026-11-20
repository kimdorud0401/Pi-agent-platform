import assert from "node:assert/strict";
import { test } from "node:test";
import { crossTimeline, rangeMap } from "../../src/log-structurer/range-map.ts";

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

test("rare lines section: before distribution, 3x template excluded, capped", () => {
  const m = rangeMap(["MAINT door seal O-ring replaced", "tick 1", "tick 2", "tick 3", "LEAK CHECK PASSED"], 7);
  assert.match(m, /드문 줄 \(조치·복구·정비 기록일 수 있다\):\n7\| MAINT door seal O-ring replaced\n11\| LEAK CHECK PASSED/);
  assert.doesNotMatch(m, /\d+\| tick/);
  assert.ok(m.indexOf("드문 줄") < m.indexOf("분포:"));
  const uniq = Array.from({ length: 100 }, (_, i) => `u${"x".repeat(i)}`);
  assert.equal(rangeMap(uniq, 1).split("\n").filter((l) => /^\d+\| u/.test(l)).length, 30);
  assert.ok(Buffer.byteLength(rangeMap(uniq, 1, { maxBytes: 300 })) <= 300);
  assert.match(rangeMap(["[enc:cp949] RARE line"], 1), /1\| RARE line/);
});

test("crossTimeline: files interleaved by time, tags stripped", () => {
  const t = crossTimeline([
    { file: "eq1.log", lines: ["10:00:00 a ok 1", "10:00:01 a ok 2", "10:00:02 a ok 3", "10:05:30 INTERLOCK tripped"], firstLine: 10 },
    { file: "eq2.log", lines: ["[bytes] 10:05:00 chiller stopped ERROR"], firstLine: 1 },
  ]);
  assert.equal(t, "10:05:00 eq2.log:1| 10:05:00 chiller stopped ERROR\n10:05:30 eq1.log:13| 10:05:30 INTERLOCK tripped");
});

test("crossTimeline: fewer than 2 files with candidates gives empty string", () => {
  assert.equal(crossTimeline([{ file: "a", lines: ["10:00:00 ERROR"], firstLine: 1 }]), "");
  assert.equal(crossTimeline([{ file: "a", lines: ["10:00:00 ERROR"], firstLine: 1 }, { file: "b", lines: ["no time ERROR"], firstLine: 1 }]), "");
});

test("crossTimeline: cut ends with a more line within maxBytes", () => {
  const f = (file: string) => ({ file, firstLine: 1, lines: Array.from({ length: 10 }, (_, i) => `10:00:0${i} ERROR ${file}`) });
  const t = crossTimeline([f("a"), f("b")], 150);
  const rows = t.split("\n");
  assert.match(rows.at(-1)!, /^…\(\d+줄 더\)$/);
  assert.ok(Buffer.byteLength(t) + 1 <= 150);
  assert.equal(Number(/\((\d+)줄/.exec(rows.at(-1)!)![1]) + rows.length - 1, 20);
});
