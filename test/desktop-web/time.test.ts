import assert from "node:assert/strict";
import { test } from "node:test";
import { dayStr, endOfDayIso } from "../../desktop/web/src/admin/time.ts";

test("endOfDayIso는 그 날 로컬 23:59:59.999", () => {
  const d = new Date(endOfDayIso("2026-12-31"));
  assert.deepEqual([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds()], [2026, 11, 31, 23, 59, 59, 999]);
});

test("dayStr은 로컬 YYYY-MM-DD, 한 자리 월·일은 0으로 채움", () => {
  assert.equal(dayStr(new Date(2026, 0, 5)), "2026-01-05");
  assert.equal(dayStr(new Date(2026, 11, 31, 23, 59)), "2026-12-31");
});
