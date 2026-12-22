import assert from "node:assert/strict";
import { test } from "node:test";
import { REASONS as SERVER } from "../../src/gateway/feedback.ts";
import { answerAt, REASONS, topReason, upRate } from "../../desktop/web/src/feedback-reasons.ts";

test("싫어요 이유의 이름은 관문이 받는 것과 같다", () => assert.deepEqual(Object.keys(REASONS), [...SERVER]));

test("answerAt: 제 시각, 없으면 같은 턴의 다음 시각, 턴을 넘어가지 않는다", () => {
  const l = [{ role: "user", at: 1 }, { role: "assistant" }, { role: "tool" }, { role: "assistant", at: 5 }, { role: "user", at: 9 }, { role: "assistant" }] as const;
  assert.deepEqual([1, 3, 5].map((i) => answerAt(l, i)), [5, 5, undefined]);
  assert.equal(answerAt([{ role: "assistant" }, { role: "user", at: 9 }], 0), undefined);
});

test("upRate, topReason: 10건 미만은 표본 적음, 평가가 없으면 비율도 없다", () => {
  assert.equal(upRate({ up: 0, down: 0 }), null);
  assert.deepEqual(upRate({ up: 8, down: 1 }), { text: "89%", few: true });
  assert.deepEqual(upRate({ up: 5, down: 5 }), { text: "50%", few: false });
  assert.equal(topReason({ reasons: { none: 9, slow: 1, wrong: 2 } }), "사실이 틀림 2건");
  assert.equal(topReason({ reasons: { none: 3 } }), "이유 없음 3건");
  assert.equal(topReason({ reasons: {} }), "-");
});
