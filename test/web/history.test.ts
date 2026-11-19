import assert from "node:assert/strict";
import { test } from "node:test";
import { showAttach, toChat } from "../../web/src/history.ts";
import { ATTACH_MARK } from "../../src/shared/names.ts";

test("첨부 블록은 경로 없이 '첨부: 이름'으로, lot 요약을 걷어낸 뒤에도", () => {
  const msg = `읽어 줘${ATTACH_MARK}/nfs/agent/sessions/p/s1/uploads/a.log\nD:\\nfs\\agent\\sessions\\p\\s1\\uploads\\로그_1.txt`;
  assert.equal(showAttach(msg), "읽어 줘\n\n첨부: a.log, 로그_1.txt");
  assert.deepEqual(toChat([{ role: "user", content: [{ type: "text", text: `[lot 현황 요약]\nS\n\n[요청]\n${msg}` }] }]), [{ role: "user", text: "읽어 줘\n\n첨부: a.log, 로그_1.txt" }]);
  for (const t of ["그냥 글", `질문${ATTACH_MARK}경로 아님`, `질문${ATTACH_MARK}/a/b\n그리고 더`]) assert.equal(showAttach(t), t);
});

test("fake-pi form: string content", () => {
  assert.deepEqual(toChat([{ role: "user", content: "hi" }, { role: "assistant", content: "echo: hi" }]),
    [{ role: "user", text: "hi" }, { role: "assistant", text: "echo: hi" }]);
});
test("real-pi form: text parts joined, tool calls become tool lines, thinking and results skipped", () => {
  const h = [
    { role: "user", content: [{ type: "text", text: "summarize" }] },
    { role: "assistant", content: [{ type: "thinking", thinking: "hmm" }, { type: "text", text: "Let me " }, { type: "text", text: "look." },
      { type: "toolCall", id: "1", name: "grep", arguments: { pattern: "ERROR" } }] },
    { role: "toolResult", toolCallId: "1", content: [{ type: "text", text: "big output" }] },
    { role: "assistant", content: [{ type: "text", text: "done" }] },
  ];
  assert.deepEqual(toChat(h), [
    { role: "user", text: "summarize" },
    { role: "assistant", text: "Let me look." },
    { role: "tool", text: 'grep {"pattern":"ERROR"}' },
    { role: "assistant", text: "done" },
  ]);
});
test("unknown items are ignored", () => {
  assert.deepEqual(toChat([null, 3, { role: "system", content: "x" }, { role: "user" }, { role: "assistant", content: [{ type: "image" }] }, { role: "user", content: "ok" }]),
    [{ role: "user", text: "ok" }]);
});
test("lot summary prefix is hidden from user lines", () => {
  const body = "[lot 현황 요약]\n# summary\nline\n\n[요청]\n이슈 요약해줘";
  assert.deepEqual(toChat([{ role: "user", content: body }, { role: "user", content: [{ type: "text", text: body }] }, { role: "user", content: "[lot 현황 요약]\nno mark" }]),
    [{ role: "user", text: "이슈 요약해줘" }, { role: "user", text: "이슈 요약해줘" }, { role: "user", text: "[lot 현황 요약]\nno mark" }]);
});
test("failed/aborted turns, failed tool results and compaction leave markers", () => {
  assert.deepEqual(toChat([
    { role: "assistant", content: [], stopReason: "error", errorMessage: "x" },
    { role: "assistant", content: [{ type: "text", text: "part" }], stopReason: "aborted" },
    { role: "toolResult", toolName: "grep", isError: true, content: [] },
    { role: "toolResult", toolName: "grep", isError: false, content: [] },
    { role: "compactionSummary", summary: "s" },
  ]), [
    { role: "assistant", text: "(응답 실패)" },
    { role: "assistant", text: "part" }, { role: "assistant", text: "(중단됨)" },
    { role: "tool", text: "grep 실패" },
    { role: "assistant", text: "(이전 대화 요약됨)" },
  ]);
});
