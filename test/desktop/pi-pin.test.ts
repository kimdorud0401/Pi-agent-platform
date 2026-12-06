import assert from "node:assert/strict";
import { test } from "node:test";
// @ts-expect-error plain JS modules without type declarations
import { piPinProblem } from "../../desktop/lib/pi-pin.mjs";

test("piPinProblem: 같으면 빈 글, 다르거나 읽지 못하면 두 버전과 명령을 알린다", () => {
  assert.equal(piPinProblem("1.8.0", "1.8.0"), "");
  const m = piPinProblem("1.8.0", "1.5.2");
  assert.match(m, /1\.5\.2/); assert.match(m, /1\.8\.0/); assert.match(m, /npm run setup:pi/);
  assert.match(piPinProblem("1.8.0", undefined), /not readable/);
});
