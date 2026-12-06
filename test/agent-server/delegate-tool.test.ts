import assert from "node:assert/strict";
import { test } from "node:test";
import delegateTool from "../../src/agent-server/delegate-tool.ts";
import { DELEGATE_TITLE } from "../../src/agent-server/pi-adapter.ts";

function load() {
  let tool: any;
  delegateTool({ registerTool: (t: any) => (tool = t) });
  return tool;
}
const args = { tasks: [{ title: "a", prompt: "do a" }] };
const run = (answer: unknown, seen: any[] = []) =>
  load().execute("id", args, undefined, undefined, { ui: { input: async (title: string, ph: string) => (seen.push([title, ph]), answer) } });

test("delegate 확장: 도구 이름, tasks는 title과 prompt를 가진 1개 이상의 배열", () => {
  const t = load();
  assert.equal(t.name, "delegate");
  assert.deepEqual(t.parameters.required, ["tasks"]);
  assert.equal(t.parameters.properties.tasks.minItems, 1);
  assert.deepEqual(t.parameters.properties.tasks.items.required, ["title", "prompt"]);
});

test("delegate 확장: 제목은 DELEGATE_TITLE, placeholder는 인자 JSON, ok면 글, 아니면 그 오류", async () => {
  const seen: any[] = [];
  assert.deepEqual(await run('{"ok":true,"text":"out"}', seen), { content: [{ type: "text", text: "out" }], details: {} });
  assert.deepEqual(seen, [[DELEGATE_TITLE, JSON.stringify(args)]]);
  await assert.rejects(run('{"ok":false,"error":"at most 20 tasks"}'), /^Error: at most 20 tasks$/);
  for (const a of [undefined, "nope", '{"ok":true}']) await assert.rejects(run(a), /^Error: delegate not available$/);
});
