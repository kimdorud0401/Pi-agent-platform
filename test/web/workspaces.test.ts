import assert from "node:assert/strict";
import { test } from "node:test";
import { groupByWorkspace, workspacePath } from "../../web/src/workspaces.ts";

test("세션을 작업 폴더별로 묶고 폴더 없는 세션은 loose에 둔다", () => {
  const win = "D:\\work\\a\\";
  const r = groupByWorkspace([{ id: 1 }, { id: 2, workspace: "D:/work/a" }, { id: 3, workspace: win }, { id: 4, workspace: "/srv/b" }]);
  assert.deepEqual(r.loose.map((s) => s.id), [1]);
  assert.equal(r.groups.length, 2);
  assert.deepEqual(r.groups[0], { path: "D:/work/a", name: "a", sessions: [{ id: 2, workspace: "D:/work/a" }, { id: 3, workspace: win }] });
  assert.equal(r.groups[1].name, "b");
  assert.deepEqual(r.groups[1].sessions.map((s) => s.id), [4]);
});

test("드라이브 문자 경로만 대소문자를 무시한다", () => {
  assert.equal(groupByWorkspace([{ workspace: "/srv/A" }, { workspace: "/srv/a" }]).groups.length, 2);
  assert.equal(groupByWorkspace([{ workspace: "D:/x" }, { workspace: "d:/x" }]).groups.length, 1);
});

test("이름이 빈 경로(루트)는 경로 자체를 이름으로 쓰고, 이름의 대소문자는 그대로다", () => {
  const g = groupByWorkspace([{ workspace: "/" }, { workspace: "D:/" }, { workspace: "D:/Work/Alpha" }]).groups;
  assert.deepEqual(g.map((x) => x.name), ["/", "D:/", "Alpha"]);
});

test("workspacePath: 빈 하위 경로면 루트를 그대로, 아니면 joinUnder", () => {
  assert.equal(workspacePath("D:\\", ""), "D:\\");
  assert.equal(workspacePath("/", "  "), "/");
  assert.equal(workspacePath("/data/work", "a/b"), "/data/work/a/b");
  assert.equal(workspacePath("/data/work", "../x"), null);
});
