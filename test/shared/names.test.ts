import assert from "node:assert/strict";
import { test } from "node:test";
import { assertName, uploadName } from "../../src/shared/names.ts";

test("허용 이름", () => {
  for (const v of ["lot-1", "A.b_c", "x"]) assertName("lot", v);
  assertName("session", "lot-" + "a".repeat(64));
  assertName("session", "a".repeat(96));
});

test("금지 이름", () => {
  for (const v of ["", "..", "a/..", "../x", "a/b", "a\\b", ".hidden", "a".repeat(65), "한글", "a..b"])
    assert.throws(() => assertName("lot", v), (e: any) => e.statusCode === 400);
  assert.throws(() => assertName("session", "a".repeat(97)), (e: any) => e.statusCode === 400);
});

test("uploadName: 경로 구분자·제어 문자 무해화, 맨 앞 점, 장치 이름, 길이, 빈 이름", () => {
  const cases: [string, string][] = [
    ["보고서.txt", "보고서.txt"], ["../x", "_._x"], ["a/b\\c", "a_b_c"], [".env", "_env"], ["..", "_"], [".", "_"], ["...", "_"],
    ["con.txt", "_con.txt"], ["NUL", "_NUL"], ["com1", "_com1"], ["console.txt", "console.txt"], ["a.", "a"], ["a b\u0000c", "a_b_c"], ["", "file"],
  ];
  for (const [raw, want] of cases) assert.equal(uploadName(raw), want, raw);
  assert.equal(uploadName("a".repeat(150)).length, 100);
  assert.equal(uploadName("가".repeat(150)), "가".repeat(85)); // 255 bytes
  assert.equal(uploadName("한.txt"), "한.txt"); // NFD Korean becomes NFC
});

test("uploadName은 두 번 적용해도 같음", () => {
  for (const raw of ["..", ".a", "con.txt", "con.", "." + "a".repeat(120), "한.txt", "a".repeat(99) + ".b", "x".repeat(99) + "..", "😀 smile.md", "é.txt", "가".repeat(84) + "..", "😀".repeat(70)])
    assert.equal(uploadName(uploadName(raw)), uploadName(raw), raw);
});
