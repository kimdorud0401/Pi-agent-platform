import assert from "node:assert/strict";
import { test } from "node:test";
import codeTool from "../../src/agent-server/code-tool.ts";
import { CODE_AT_TITLE, CODE_PR_TITLE } from "../../src/agent-server/pi-adapter.ts";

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

function loadAll(env?: string) {
  const old = process.env.AGENT_CODE_PR;
  if (env === undefined) delete process.env.AGENT_CODE_PR; else process.env.AGENT_CODE_PR = env;
  const tools: any[] = [];
  try { codeTool({ registerTool: (t: any) => tools.push(t) }); } finally { if (old === undefined) delete process.env.AGENT_CODE_PR; else process.env.AGENT_CODE_PR = old; }
  return tools;
}

test("code_pr 확장: AGENT_CODE_PR이 1일 때만 code_at과 함께 등록", () => {
  assert.deepEqual(loadAll().map((t) => t.name), ["code_at"]);
  assert.deepEqual(loadAll("0").map((t) => t.name), ["code_at"]);
  const tools = loadAll("1");
  assert.deepEqual(tools.map((t) => t.name), ["code_at", "code_pr"]);
  assert.deepEqual(tools[1].parameters.required, ["repo", "number"]);
  const { type, minimum } = tools[1].parameters.properties.number;
  assert.deepEqual({ type, minimum }, { type: "integer", minimum: 1 });
});

test("code_pr 확장: 제목은 CODE_PR_TITLE, ok면 글, 아니면 그 오류", async () => {
  const pr = loadAll("1")[1];
  const seen: any[] = [];
  const ctx = (answer: unknown) => ({ ui: { input: async (t: string, p: string) => (seen.push([t, p]), answer) } });
  assert.deepEqual(await pr.execute("id", { repo: "r1", number: 7 }, undefined, undefined, ctx('{"ok":true,"text":"hi"}')), { content: [{ type: "text", text: "hi" }], details: {} });
  assert.deepEqual(seen, [[CODE_PR_TITLE, '{"repo":"r1","number":7}']]);
  await assert.rejects(pr.execute("id", {}, undefined, undefined, ctx('{"ok":false,"error":"bad pull request number"}')), /^Error: bad pull request number$/);
  await assert.rejects(pr.execute("id", {}, undefined, undefined, ctx(undefined)), /^Error: pull request not available$/);
});
