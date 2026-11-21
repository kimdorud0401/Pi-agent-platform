import assert from "node:assert/strict";
import { test } from "node:test";
import codeTool from "../../src/agent-server/code-tool.ts";
import { CODE_AT_TITLE } from "../../src/agent-server/pi-adapter.ts";

function load() {
  let tool: any;
  codeTool({ registerTool: (t: any) => (tool = t) });
  return tool;
}
const run = (answer: unknown, seen: any[] = []) =>
  load().execute("id", { repo: "r1", time: "t" }, undefined, undefined, { ui: { input: async (title: string, ph: string) => (seen.push([title, ph]), answer) } });

test("code_at 확장: 도구 이름과 필수 인자", () => {
  const t = load();
  assert.equal(t.name, "code_at");
  assert.deepEqual(t.parameters.required, ["repo"]);
});

test("code_at 확장: 제목은 CODE_AT_TITLE, placeholder는 인자 JSON", async () => {
  const seen: any[] = [];
  await run('{"ok":true,"text":"x"}', seen);
  assert.deepEqual(seen, [[CODE_AT_TITLE, '{"repo":"r1","time":"t"}']]);
});

test("code_at 확장: ok면 글, 아니면 그 오류", async () => {
  assert.deepEqual(await run('{"ok":true,"text":"hello"}'), { content: [{ type: "text", text: "hello" }], details: {} });
  await assert.rejects(run('{"ok":false,"error":"unknown repository"}'), /^Error: unknown repository$/);
});

test("code_at 확장: 답이 없거나 JSON이 아니거나 text가 없으면 repository not available", async () => {
  for (const a of [undefined, "nope", '{"ok":true}']) await assert.rejects(run(a), /^Error: repository not available$/);
});
