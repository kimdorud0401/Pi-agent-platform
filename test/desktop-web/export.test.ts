import { test } from "node:test";
import assert from "node:assert/strict";
import { toMarkdown, exportName } from "../../desktop/web/src/export.ts";

test("renders markdown", () => {
  const md = toMarkdown({ name: "N", profile: "p", lot: "L1", id: "x" }, [
    { role: "user", text: "hi" }, { role: "tool", text: "bash ls\nx" }, { role: "assistant", text: "yo" }, { role: "assistant", text: "(중단됨)" },
  ], new Date("2026-01-01T00:00:00Z"));
  assert.equal(md, "# N\n\n- 프로파일: p\n- lot: L1\n- 내보낸 시각: 2026-01-01T00:00:00.000Z\n\n## 사용자\n\nhi\n\n> 도구: bash ls x\n\n## 에이전트\n\nyo\n\n*중단됨*\n");
});
test("sanitizes the file name", () => {
  assert.equal(exportName({ name: 'a/b:c*"d', id: "x" }), "a_b_c__d.md");
  assert.equal(exportName({ id: "x" }), "x.md");
  assert.equal(exportName({ name: "a\\b", id: "x" }), "a_b.md");
});

test("확인 카드는 > [질문 카드] 인용 줄로, 결과 없는 카드는 취소됨", () => {
  const q = { kind: "question" as const, questions: [{ question: "브랜치?", options: ["main", "dev"], multiple: false }, { question: "어디?", options: ["a", "b"], multiple: false }] };
  const a = { kind: "approval" as const, title: "지웁니다", rows: [] };
  const md = toMarkdown({ profile: "p", id: "x" }, [
    { role: "card", text: "브랜치?", card: { id: "1", spec: q, result: { state: "answered", answers: [{ selected: ["main"], text: "" }, { selected: [], text: "집" }] } } },
    { role: "card", text: "지웁니다", card: { id: "2", spec: a } },
  ], new Date("2026-01-01T00:00:00Z"));
  assert.ok(md.endsWith("\n\n> [질문 카드] 브랜치? — main\n\n> [질문 카드] 어디? — 직접 입력: 집\n\n> [승인 카드] 지웁니다 — 취소됨\n"));
});
