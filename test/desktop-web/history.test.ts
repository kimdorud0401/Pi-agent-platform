import assert from "node:assert/strict";
import { test } from "node:test";
import { attachNote, showAttach, splitAttach, toChat } from "../../desktop/web/src/history.ts";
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
test("real-pi form: text parts joined, tool calls become tool lines marked by their result, thinking skipped", () => {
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
    { role: "tool", text: "grep 완료", cmd: '{"pattern":"ERROR"}' },
    { role: "assistant", text: "done" },
  ]);
});

test("실패한 도구 결과는 그 호출 줄을 실패로 바꾸고 오류 글을 싣는다(delegate 포함), 결과가 없는 호출은 이름만", () => {
  const h = [
    { role: "assistant", content: [{ type: "toolCall", id: "d1", name: "delegate", arguments: { tasks: [] } }, { type: "toolCall", id: "b1", name: "bash", arguments: { command: "ls" } }, { type: "toolCall", id: "x", name: "read" }] },
    { role: "toolResult", toolCallId: "d1", toolName: "delegate", isError: true, content: [{ type: "text", text: "at most 20 tasks per session; 0 already delegated" }] },
    { role: "toolResult", toolCallId: "b1", toolName: "bash", isError: false, content: [{ type: "text", text: "a.txt" }] },
  ];
  assert.deepEqual(toChat(h), [
    { role: "tool", text: "delegate 실패", cmd: '{"tasks":[]}', err: "at most 20 tasks per session; 0 already delegated" },
    { role: "tool", text: "bash 완료", cmd: "ls" },
    { role: "tool", text: "read" },
  ]);
  const long = toChat([{ role: "toolResult", toolName: "bash", isError: true, content: [{ type: "text", text: "e".repeat(2500) }] }])[0]!;
  assert.equal(long.err, `${"e".repeat(2000)}…`);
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

test("splitAttach는 attachNote의 반대: 왕복, 첨부 없는 글은 그대로", () => {
  for (const [m, f] of [["읽어 줘", ["a.log"]], ["여러 줄\n\n글", ["a.log", "로그_1.txt"]]] as const) assert.deepEqual(splitAttach(m + attachNote([...f])), { message: m, files: [...f] });
  for (const t of ["그냥 글", "첨부: 가운데\n있음 끝"]) assert.deepEqual(splitAttach(t), { message: t, files: [] });
});

test("toChat: timestamp와 usage는 숫자일 때만 읽고, 턴 합계는 마지막 답 줄에(캐시 포함)", () => {
  const u = (input: number, output: number, cacheRead = 0, cacheWrite = 0) => ({ input, output, cacheRead, cacheWrite });
  const out = toChat([
    { role: "user", content: "q1", timestamp: 1000 },
    { role: "assistant", content: [{ type: "toolCall", name: "t" }], usage: u(10, 1, 5, 2) },
    { role: "assistant", content: "a1", timestamp: 2000, usage: u(20, 4) },
    { role: "user", content: "q2", timestamp: "x" },
    { role: "assistant", content: "a2", usage: { input: "9", output: 1 } },
  ]);
  assert.deepEqual(out, [
    { role: "user", text: "q1", at: 1000 },
    { role: "tool", text: "t" },
    { role: "assistant", text: "a1", at: 2000, usage: { input: 37, output: 5 } },
    { role: "user", text: "q2" },
    { role: "assistant", text: "a2" },
  ]);
});

test("toolCmd: 셸 명령은 그대로, 다른 인자는 JSON, 빈 인자는 없음", async () => {
  const { toolCmd } = await import("../../desktop/web/src/history.ts");
  assert.equal(toolCmd({ command: "ls -la /tmp" }), "ls -la /tmp");
  assert.equal(toolCmd({ path: "a.txt" }), '{"path":"a.txt"}');
  assert.equal(toolCmd({}), undefined);
  assert.equal(toolCmd(undefined), undefined);
});

test("같은 호출 id의 결과가 두 번 있어도 상태는 한 번만 붙는다", () => {
  const h = [
    { role: "assistant", content: [{ type: "toolCall", id: "1", name: "delegate", arguments: {} }] },
    { role: "toolResult", toolCallId: "1", content: [{ type: "text", text: "ok" }] },
    { role: "toolResult", toolCallId: "1", isError: true, content: [{ type: "text", text: "again" }] },
  ];
  assert.deepEqual(toChat(h), [{ role: "tool", text: "delegate 완료" }]);
});

test("a tool call id reused by a later call still marks that call; a doubled result marks once", () => {
  const call = (id: string, name: string) => ({ role: "assistant", content: [{ type: "toolCall", id, name, arguments: {} }] });
  const res = (id: string, isError?: boolean, text = "ok") => ({ role: "toolResult", toolCallId: id, ...(isError ? { isError } : {}), content: [{ type: "text", text }] });
  const tools = (h: unknown[]) => toChat(h).filter((l) => l.role === "tool").map((l) => `${l.text}${l.err ? ` [${l.err}]` : ""}`);
  assert.deepEqual(tools([call("call_0", "read"), res("call_0"), { role: "user", content: "b" }, call("call_0", "bash"), res("call_0", true, "boom")]), ["read 완료", "bash 실패 [boom]"]);
  assert.deepEqual(tools([call("1", "grep"), res("1"), res("1", true, "late")]), ["grep 완료"]);
});

test("toolCmd: 문자열 인자(잘린 JSON)는 그대로", async () => {
  const { toolCmd } = await import("../../desktop/web/src/history.ts");
  assert.equal(toolCmd('{"a":"b…'), '{"a":"b…');
  assert.equal(toolCmd(""), undefined);
});

const ASK = { kind: "approval", title: "지웁니다", rows: [{ name: "폴더", value: "D:/tmp" }] };
const call = (id: string, args: unknown = ASK) => ({ role: "assistant", content: [{ type: "toolCall", id, name: "ask_user", arguments: args }] });
const res = (id: string, text: string, isError = false) => ({ role: "toolResult", toolCallId: id, toolName: "ask_user", isError, content: [{ type: "text", text }] });
const spec = { kind: "approval", title: "지웁니다", rows: [{ name: "폴더", value: "D:/tmp" }] };

test("ask_user 호출은 카드 줄, 결과가 짝(toolCallId)으로 닫는다", () => {
  const h = [{ role: "user", content: "지워" }, call("a"), res("a", '{"outcome":"approved"}'), call("b"), res("b", '{"outcome":"rejected","reason":"아니오","note":"n"}'), { role: "assistant", content: "끝" }];
  const l = toChat(h);
  assert.deepEqual(l.map((x) => x.role), ["user", "card", "card", "assistant"]); // 결과 줄은 따로 없다
  assert.deepEqual(l[1]!.card, { id: "a", spec, result: { state: "approved" } });
  assert.deepEqual(l[2]!.card!.result, { state: "rejected", reason: "아니오" });
});
test("ask_user: 취소 오류는 취소됨, 그 밖의 오류는 카드가 아니라 실패 줄과 까닭", () => {
  const l = toChat([call("a"), res("a", "cancelled", true), call("b"), res("b", "confirmation cards are not available in this conversation", true)]);
  assert.deepEqual(l[0]!.card!.result, { state: "cancelled" });
  assert.deepEqual(l[1], { role: "tool", text: "ask_user 실패", err: "confirmation cards are not available in this conversation" });
});
test("ask_user: 결과가 없으면 결과 없는 카드 줄, 모양이 틀린 호출은 앱의 도구 줄(결과로 실패 표시)", () => {
  const l = toChat([call("a"), call("b", { kind: "approval" }), res("b", "ask_user: an approval card takes title", true)]);
  assert.equal(l[0]!.role, "card");
  assert.equal(l[0]!.card!.result, undefined);
  assert.deepEqual(l.slice(1).map((x) => [x.role, x.text]), [["tool", "ask_user 실패"]]);
});
test("ask_user: 긴 답(직접 입력 둘, 결과 글 2,000자 넘음)도 답한 카드로 읽는다; 화면 자르기는 실패 글에만", () => {
  const Q = { kind: "question", questions: [{ question: "a?", options: ["x", "y"] }, { question: "b?", options: ["x", "y"] }] };
  const long = "가".repeat(1000), out = JSON.stringify({ outcome: "answered", answers: [{ question: "a?", selected: [], text: long }, { question: "b?", selected: ["x"], text: long }] });
  assert.ok(out.length > 2000);
  const l = toChat([call("a", Q), res("a", out)]);
  assert.deepEqual(l[0]!.card!.result, { state: "answered", answers: [{ selected: [], text: long }, { selected: ["x"], text: long }] });
});
test("message guide prefix is hidden from user lines, with and without a lot summary", () => {
  const g = "[메시지 지침]\n표로 답한다\n\n";
  assert.deepEqual(toChat([{ role: "user", content: `${g}[요청]\n안녕` }, { role: "user", content: `${g}[lot 현황 요약]\nS\n\n[요청]\n요약해줘\n\n[첨부 파일]\n/u/a.log` }, { role: "user", content: "[메시지 지침]\nno mark" }]),
    [{ role: "user", text: "안녕" }, { role: "user", text: "요약해줘\n\n첨부: a.log" }, { role: "user", text: "[메시지 지침]\nno mark" }]);
});
