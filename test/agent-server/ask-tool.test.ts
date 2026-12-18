import assert from "node:assert/strict";
import { test } from "node:test";
import askTool from "../../src/agent-server/ask-tool.ts";
import { ASK_TITLE, ASK_TURN_TITLE } from "../../src/agent-server/pi-adapter.ts";

// The extension against a stand-in for Pi: the tool it registers, its before_agent_start handler and the active tool set.
function load(active: string[] = ["read", "ask_user"]) {
  let tool: any, start: any;
  const sets: string[][] = [];
  askTool({
    registerTool: (t: any) => (tool = t), on: (ev: string, fn: any) => { if (ev === "before_agent_start") start = fn; },
    getActiveTools: () => [...active], setActiveTools: (names: string[]) => { sets.push(names); active = names; },
  });
  const turn = (answer: () => Promise<unknown>, seen: any[] = []) => start({}, { ui: { input: (title: string, ph: string) => { seen.push([title, ph]); return answer(); } } });
  return { tool, turn, sets };
}

test("ask_user 확장: 도구 이름, 설명의 규칙, 이름을 단 promptGuidelines, 형만 있는 인자", () => {
  const { tool } = load();
  assert.equal(tool.name, "ask_user");
  assert.ok(tool.description.startsWith("사용자에게 카드로 묻고 답을 기다린다."), tool.description);
  assert.ok(tool.description.includes("(6) rejected나 no_answer면 추측으로 진행하지 않는다."), tool.description);
  assert.ok(tool.description.includes("(7) 질문 카드에서 추천하는 선택지가 있으면 첫째에 두고, 무엇을 왜 추천하는지 질문 글에 짧게 적는다."), tool.description);
  assert.equal(tool.promptGuidelines.length, 7);
  assert.ok(tool.promptGuidelines.every((l: string) => l.includes("ask_user")));
  assert.equal(tool.parameters.required, undefined); // the server checks and names the limits
  assert.deepEqual(Object.keys(tool.parameters.properties), ["kind", "questions", "title", "rows", "note"]);
});

test("ask_user 확장: 제목은 ASK_TITLE, placeholder는 인자 JSON, ok면 글, 아니면 그 오류나 고정 문구", async () => {
  const { tool } = load();
  const seen: any[] = [];
  const run = (answer: unknown) => tool.execute("call_1", { kind: "approval", title: "t" }, undefined, undefined, { ui: { input: async (t: string, p: string) => (seen.push([t, p]), answer) } });
  assert.deepEqual(await run('{"ok":true,"text":"{\\"outcome\\":\\"approved\\"}"}'), { content: [{ type: "text", text: '{"outcome":"approved"}' }], details: {} });
  assert.deepEqual(seen, [[ASK_TITLE, '{"kind":"approval","title":"t"}']]);
  await assert.rejects(run('{"ok":false,"error":"cancelled"}'), /^Error: cancelled$/);
  for (const a of [undefined, "nope", '{"ok":true}']) await assert.rejects(run(a), /^Error: confirmation card not available$/);
});

test("ask_user 확장: 턴 시작에 서버에 묻고 on이면 켜고 아니면 끈다, 같으면 그대로, 실패하면 손대지 않는다", async () => {
  const off = load(["read", "ask_user"]);
  const seen: any[] = [];
  await off.turn(async () => '{"ok":true,"text":"off"}', seen);
  assert.deepEqual(seen, [[ASK_TURN_TITLE, "{}"]]);
  assert.deepEqual(off.sets, [["read"]]);
  await off.turn(async () => "not json");
  assert.deepEqual(off.sets, [["read"]]); // already off
  await off.turn(async () => '{"ok":true,"text":"on"}');
  assert.deepEqual(off.sets.at(-1), ["read", "ask_user"]);
  await off.turn(async () => '{"ok":true,"text":"on"}');
  assert.equal(off.sets.length, 2);

  const failing = load(["read", "ask_user"]);
  await failing.turn(async () => { throw new Error("rpc gone"); });
  await failing.turn(async () => undefined); // Pi's own timeout answer
  assert.deepEqual(failing.sets, [["read"]]); // a throw leaves the set alone; an empty answer reads as off
});
