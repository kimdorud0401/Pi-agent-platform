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
