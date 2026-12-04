import assert from "node:assert/strict";
import { test } from "node:test";
import { workspacePath } from "../../desktop/web/src/workspaces.ts";

test("workspacePath: 빈 하위 경로면 루트를 그대로, 아니면 joinUnder", () => {
  assert.equal(workspacePath("D:\\", ""), "D:\\");
  assert.equal(workspacePath("/", "  "), "/");
  assert.equal(workspacePath("/data/work", "a/b"), "/data/work/a/b");
  assert.equal(workspacePath("/data/work", "../x"), null);
});
