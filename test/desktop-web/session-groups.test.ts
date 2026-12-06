import assert from "node:assert/strict";
import { test } from "node:test";
import { groupSessions, nestChildren } from "../../desktop/web/src/session-groups.ts";

const groups = [{ id: "g2", name: "나중" }, { id: "g1", name: "가장 먼저", workspace: "/w" }, { id: "g3", name: "빈 묶음" }];
const sessions = [{ id: "a" }, { id: "b", group: "g2" }, { id: "c", group: "gone" }, { id: "d", group: "g1" }, { id: "e", group: "g2" }];

test("묶음 없는 세션이 먼저, 묶음은 이름순, 지워진 묶음의 id는 묶음 없음", () => {
  const r = groupSessions(sessions, groups, false);
  assert.deepEqual(r.loose.map((s) => s.id), ["a", "c"]);
  assert.deepEqual(r.groups.map((g) => [g.group.id, g.sessions.map((s) => s.id)]), [["g1", ["d"]], ["g2", ["b", "e"]], ["g3", []]]);
});

test("빈 묶음은 검색 중에만 숨긴다", () => {
  assert.deepEqual(groupSessions([{ id: "b", group: "g2" }], groups, true).groups.map((g) => g.group.id), ["g2"]);
  assert.deepEqual(groupSessions([], groups, false).groups.map((g) => g.group.id), ["g1", "g2", "g3"]);
});

test("nestChildren: 자식은 부모 바로 아래에, 부모가 목록에 없으면 보통 세션", () => {
  const l = [{ id: "c1", parent: "p" }, { id: "x" }, { id: "p" }, { id: "c2", parent: "p" }, { id: "o", parent: "gone" }, { id: "y" }];
  assert.deepEqual(nestChildren(l).map((r) => [r.s.id, r.child]), [["x", false], ["p", false], ["c1", true], ["c2", true], ["o", false], ["y", false]]);
});

test("nestChildren: 자식의 자식이나 서로 가리키는 쌍은 모두 보통 세션으로 남아 사라지지 않는다", () => {
  const l = [{ id: "a", parent: "b" }, { id: "b", parent: "a" }, { id: "r" }, { id: "k", parent: "r" }, { id: "g", parent: "k" }];
  assert.deepEqual(nestChildren(l).map((r) => [r.s.id, r.child]), [["a", false], ["b", false], ["r", false], ["k", true], ["g", false]]);
  assert.deepEqual(nestChildren([]), []);
});
