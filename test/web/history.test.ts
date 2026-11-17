import assert from "node:assert/strict";
import { test } from "node:test";
import { toChat } from "../../web/src/history.ts";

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
