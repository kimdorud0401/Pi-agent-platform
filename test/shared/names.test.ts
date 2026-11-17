import assert from "node:assert/strict";
import { test } from "node:test";
import { assertName } from "../../src/shared/names.ts";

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
