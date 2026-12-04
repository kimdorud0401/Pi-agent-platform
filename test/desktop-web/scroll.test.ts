import { test } from "node:test";
import assert from "node:assert/strict";
import { nearBottom } from "../../desktop/web/src/scroll.ts";

const el = (scrollHeight: number, scrollTop: number, clientHeight: number) => ({ scrollHeight, scrollTop, clientHeight });

test("nearBottom: 바닥에서 80px 이내면 참", () => {
  assert.equal(nearBottom(el(1000, 600, 400)), true);
  assert.equal(nearBottom(el(1000, 520, 400)), true); // exactly 80
  assert.equal(nearBottom(el(1000, 519, 400)), false);
  assert.equal(nearBottom(el(300, 0, 400)), true); // not scrollable
  assert.equal(nearBottom(el(1000, 400, 400), 700), true);
});
