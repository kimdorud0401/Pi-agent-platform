import { test } from "node:test";
import assert from "node:assert/strict";
import { nextScale, orbPoints } from "../../desktop/web/src/orb.ts";

test("orb: 점 개수와 같은 모양", () => { const a = orbPoints(), b = orbPoints(); assert.equal(a.length, 5850 * 4); assert.deepEqual(a, b); const half = orbPoints(0.5).length / 4; assert.ok(half > 5850 * 0.48 && half < 5850 * 0.52); });
test("orb: 점이 구 근처에 있음", () => { const p = orbPoints(); for (let i = 0; i < p.length; i += 4) { assert.ok(Math.hypot(p[i], p[i + 1], p[i + 2]) < 2.5); assert.ok(p[i + 3] > 0 && p[i + 3] <= 1); } });
test("orb: 느리면 점을 줄이고, 더 느리면 정지", () => { assert.equal(nextScale(16.7, 1), 1); assert.equal(nextScale(30, 1), 0.5); assert.equal(nextScale(30, 0.5), 0); assert.equal(nextScale(16.7, 0.5), 0.5); });
