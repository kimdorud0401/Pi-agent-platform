import assert from "node:assert/strict";
import { test } from "node:test";
import scriptTool from "../../src/agent-server/script-tool.ts";
import { RUN_SCRIPT_TITLE } from "../../src/agent-server/pi-adapter.ts";

function load() {
  let tool: any;
  scriptTool({ registerTool: (t: any) => (tool = t) });
  return tool;
}
const run = (answer: unknown, seen: any[] = []) =>
  load().execute("id", { bundle: "b1", file: "a.sh", args: ["x"] }, undefined, undefined, { ui: { input: async (title: string, ph: string) => (seen.push([title, ph]), answer) } });

test("run_script 확장: 도구 이름, 필수 인자, args는 문자열 배열", () => {
  const t = load();
  assert.equal(t.name, "run_script");
  assert.deepEqual(t.parameters.required, ["bundle", "file"]);
  assert.deepEqual(t.parameters.properties.args.items, { type: "string" });
});

test("run_script 확장: 제목은 RUN_SCRIPT_TITLE, placeholder는 인자 JSON, ok면 글, 아니면 그 오류", async () => {
  const seen: any[] = [];
  assert.deepEqual(await run('{"ok":true,"text":"out"}', seen), { content: [{ type: "text", text: "out" }], details: {} });
  assert.deepEqual(seen, [[RUN_SCRIPT_TITLE, '{"bundle":"b1","file":"a.sh","args":["x"]}']]);
  await assert.rejects(run('{"ok":false,"error":"unknown script"}'), /^Error: unknown script$/);
  for (const a of [undefined, "nope", '{"ok":true}']) await assert.rejects(run(a), /^Error: script not available$/);
});
