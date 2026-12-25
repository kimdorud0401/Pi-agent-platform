import assert from "node:assert/strict";
import { test } from "node:test";
import { compact, fillDays, hasLimits, lastDays, limitWarnings, niceMax, scheduleWarnings } from "../../desktop/web/src/admin/dashboard.ts";

const row = (key: string, tokens: number, cost = 0) => ({ key, turns: 1, inputTokens: tokens, outputTokens: 0, cost });

test("days: today last in UTC, across a month end; a day without usage is 0", () => {
  const days = lastDays(3, Date.parse("2026-12-01T00:30:00Z"));
  assert.deepEqual(days, ["2026-11-29", "2026-11-30", "2026-12-01"]);
  assert.deepEqual(fillDays([{ key: "2026-11-30", turns: 2, inputTokens: 10, outputTokens: 5, cost: 0.5 }], days).map((d) => [d.turns, d.tokens, d.cost]), [[0, 0, 0], [2, 15, 0.5], [0, 0, 0]]);
});
test("axis top is the next clean number", () => {
  assert.deepEqual([0, 1, 7, 10, 11, 230, 0.03, 0.3].map(niceMax), [1, 1, 10, 10, 20, 500, 0.05, 0.5]);
});
test("numbers from 10,000 are shortened", () => {
  assert.equal(compact(9999), "9,999");
  assert.equal(compact(12_900), "1.3만");
});
test("limits: from 80%, fullest first, a user's own entry replaces the default whole", () => {
  assert.equal(hasLimits({ users: {} }), false);
  const l = { userDefault: { tokens: 100 }, users: { vip: { cost: 10 } }, profiles: { p1: { tokens: 1000, cost: 1 } } };
  assert.deepEqual(limitWarnings(l, [row("a", 79), row("b", 85), row("vip", 5000, 1), row("constructor", 1)], [row("p1", 10, 1.2), row("p2", 1e9)]),
    ["프로파일 p1: 오늘 비용 한도의 120%를 썼습니다(새 메시지가 막힘)", "사용자 b: 오늘 토큰 한도의 85%를 썼습니다"]);
  const many = limitWarnings({ userDefault: { tokens: 1 } }, Array.from({ length: 13 }, (_, i) => row(`u${i}`, 1)), []);
  assert.equal(many.length, 11);
  assert.match(many.at(-1)!, /3개 더/);
});
test("schedules: only switched-on ones whose last run did not do its work", () => {
  const s = (name: string, runs: object[], o: object = {}, st: object = {}) => ({ name, enabled: true, state: { runs, ...st }, ...o }) as any;
  const at = "2026-12-01T00:00:00Z";
  assert.deepEqual(scheduleWarnings([
    s("ok", [{ at, ok: false, error: "x" }, { at, ok: true }]), s("new", []), s("off", [{ at, ok: false }], { enabled: false }),
    s("late", [{ at, ok: false, skipped: "late" }]), s("sent", [{ at, ok: true, sendError: "E" }]), s("broken", [], {}, { unreadable: true }),
  ]), ["예약 late: 건너뜀 (10분 넘게 늦음)", "예약 sent: 성공, 메신저 보내기 실패 (E)", "예약 broken: 실행 기록을 읽지 못함"]);
  assert.match(scheduleWarnings([s("bad", [{ at, ok: false, error: "boom" }])])[0]!, /^예약 bad: 실패: /);
});
