import assert from "node:assert/strict";
import { test } from "node:test";
import { fmtAt, fmtTokens } from "../../desktop/web/src/stamp.ts";

test("fmtAt: 오늘은 HH:mm, 다른 날은 M/D HH:mm", () => {
  const now = new Date(2026, 10, 20, 15, 0).getTime();
  assert.equal(fmtAt(new Date(2026, 10, 20, 9, 5).getTime(), now), "09:05");
  assert.equal(fmtAt(new Date(2026, 10, 19, 14, 32).getTime(), now), "11/19 14:32");
});

test("fmtTokens", () => {
  assert.deepEqual([0, 850, 999, 1000, 12345, 999_949, 1_500_000].map(fmtTokens), ["0", "850", "999", "1k", "12.3k", "999.9k", "1.5M"]);
});
