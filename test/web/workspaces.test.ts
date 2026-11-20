import assert from "node:assert/strict";
import { test } from "node:test";
import { groupByWorkspace } from "../../web/src/workspaces.ts";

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
