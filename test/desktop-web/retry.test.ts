import { test } from "node:test";
import assert from "node:assert/strict";
import { afterFailure } from "../../desktop/web/src/retry.ts";
import type { Line } from "../../desktop/web/src/history.ts";

const u = (text: string): Line => ({ role: "user", text }), a = (text: string): Line => ({ role: "assistant", text });

test("afterFailure: 사용자 줄이 늘면 전달됨", () => {
  assert.equal(afterFailure([u("q1"), a("x"), u("q2")], "q2", 1, "q1"), "delivered");
  assert.equal(afterFailure([u("q1"), u("other")], "q2", 1, "q1"), "delivered"); // grew: something arrived, never sent twice
});

test("afterFailure: 안 늘었고 마지막이 보낸 글이 아니면 다시 보냄", () => {
  assert.equal(afterFailure([u("q1"), a("x")], "q2", 1, "q1"), "resend");
  assert.equal(afterFailure([], "q1", 0, undefined), "resend");
});

test("afterFailure: 요약으로 줄 수가 줄어도 마지막이 보낸 글이고 직전은 달랐으면 전달됨", () => {
  assert.equal(afterFailure([a("(이전 대화 요약됨)"), u("q3")], "q3", 2, "q2"), "delivered");
});

test("afterFailure: 같은 글을 연달아 보냈으면 알 수 없음", () => {
  assert.equal(afterFailure([u("q"), a("x"), u("q")], "q", 2, "q"), "unsure");
});
