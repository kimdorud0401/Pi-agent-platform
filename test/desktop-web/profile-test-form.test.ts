import assert from "node:assert/strict";
import { test } from "node:test";
import { bodyOf, EMPTY, findQuestion, formOf, rulesText } from "../../desktop/web/src/profile-test-form.ts";

test("bodyOf: 줄마다 규칙 하나, | 로 나눈 표현, 빈 칸은 뺀다. formOf와 서로 되돌린다", () => {
  const r = bodyOf({ question: " q ", lot: " ", note: "n", must: "진공 저하 | vacuum low |\n\n | \nAL-1", mustNot: "모름\n", files: " a.md " });
  const body = { question: "q", note: "n", must: [["진공 저하", "vacuum low"], ["AL-1"]], mustNot: ["모름"], files: ["a.md"] };
  assert.deepEqual(r, { body });
  assert.deepEqual(bodyOf(formOf({ id: "1", ...body })), { body });
  assert.equal(rulesText(body), "들어가야 할 말 2 · 들어가면 안 되는 말 1 · 읽어야 할 파일 1");
  assert.equal(rulesText({ must: [], mustNot: [], files: [] }), "사람이 채점");
  assert.deepEqual(bodyOf(EMPTY), { error: "질문을 적으세요" });
  assert.deepEqual(bodyOf({ ...EMPTY, question: "q", files: "x\n".repeat(21) }), { error: "규칙은 종류마다 20줄까지입니다" });
});

test("findQuestion: 답의 시각 앞에 보낸 질문의 전문을 찾고, 못 찾으면 null", () => {
  const long = "왜 멈췄나 " + "가".repeat(300);
  const h = [{ role: "user", content: long + " 첫째", timestamp: 10 }, { role: "assistant", content: "a", timestamp: 20 }, { role: "user", content: long + " 둘째", timestamp: 30 }, { role: "assistant", content: "b", timestamp: 40 }];
  const question = long.slice(0, 200);
  assert.deepEqual(findQuestion(h, { question, answerAt: 25 }), { question: long + " 첫째", earlier: false, files: [] });
  assert.deepEqual(findQuestion(h, { question, answerAt: 41 }), { question: long + " 둘째", earlier: true, files: [] });
  assert.equal(findQuestion(h, { question })!.question, long + " 둘째"); // an old rating without a time: the last that starts so
  assert.equal(findQuestion(h, { question: "다른 질문", answerAt: 41 }), null);
  assert.equal(findQuestion(h, { answerAt: 41 }), null);
  const a = [{ role: "user", content: "봐 줘\n\n[첨부 파일]\n/w/uploads/a.log", timestamp: 1 }];
  assert.deepEqual(findQuestion(a, { question: "봐 줘", answerAt: 2 }), { question: "봐 줘", earlier: false, files: ["a.log"] });
});
