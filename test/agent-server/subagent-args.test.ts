import assert from "node:assert/strict";
import { test } from "node:test";
import { childTools, confinementArgs, toolArgs } from "../../extensions/subagent/gateway-args.ts";

test("subagent: 자식 Pi는 확장 탐색을 끄고 관문의 가드를 싣는다", () => {
  assert.deepEqual(confinementArgs(["node", "cli.js", "--no-context-files"], { AGENT_ALLOWED_ROOTS: "/r", AGENT_GUARD_PATH: "/g.ts" }),
    ["--no-extensions", "--no-mcp", "--no-approve", "--no-context-files", "-e", "/g.ts"]);
  assert.deepEqual(confinementArgs(["node", "cli.js"], {}), ["--no-extensions", "--no-mcp", "--no-approve"]); // 관문 밖의 Pi
});

test("subagent: 자식 Pi는 부모의 --skill 경로를 그대로 받는다", () => {
  const a = confinementArgs(["--mode", "rpc", "--no-skills", "--skill", "/lib/a", "-e", "/g.ts", "--skill", "/lib/b"], { AGENT_ALLOWED_ROOTS: "/x", AGENT_GUARD_PATH: "/g.ts" });
  assert.deepEqual(a.slice(-5), ["--no-skills", "--skill", "/lib/a", "--skill", "/lib/b"]);
  assert.ok(!confinementArgs(["--mode", "rpc"], {}).includes("--no-skills")); // 부모가 받지 않았으면(Pi 1.5 미만) 자식도 받지 않는다
  assert.ok(!confinementArgs(["--skill"], {}).includes("--skill")); // 값이 없는 마지막 --skill은 버린다
});

test("subagent: 관문 안에서 가드 경로가 없으면 자식을 띄우지 않는다", () => {
  assert.throws(() => confinementArgs([], { AGENT_ALLOWED_ROOTS: "/r" }), /AGENT_GUARD_PATH/);
  assert.throws(() => confinementArgs([], { AGENT_ALLOWED_ROOTS: "/r", AGENT_GUARD_PATH: "" }), /AGENT_GUARD_PATH/);
});

test("subagent: 자식 도구는 부모의 활성 내장 도구 안에서만", () => {
  assert.deepEqual(childTools(["read", "bash", "grep"], ["read", "grep", "ls"]), ["read", "grep"]);
  assert.deepEqual(childTools(undefined, ["read", "ls"]), ["read", "ls"]); // tools 줄이 없는 worker
  assert.deepEqual(toolArgs([]), ["--no-tools"]); // 빈 목록이 Pi 기본 도구로 바뀌면 안 된다
  assert.deepEqual(toolArgs(["read", "ls"]), ["--tools", "read,ls"]);
});
