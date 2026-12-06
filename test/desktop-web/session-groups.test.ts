import assert from "node:assert/strict";
import { test } from "node:test";
import { alongText, childCount, deleteQuestion, groupSessions, nestChildren } from "../../desktop/web/src/session-groups.ts";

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

test("nestChildren: 자식은 목록 순서가 아니라 맡긴 순서(만든 시각 오름차순)로", () => {
  const l = [{ id: "p", createdAt: "1" }, { id: "c3", parent: "p", createdAt: "4" }, { id: "c1", parent: "p", createdAt: "2" }, { id: "c2", parent: "p", createdAt: "3" }];
  assert.deepEqual(nestChildren(l).map((r) => r.s.id), ["p", "c1", "c2", "c3"]);
});

test("nestChildren: 만든 시각이 같으면 이름이 아니라 목록(서버의 만든 순서) 순서를 지킨다", () => {
  const at = "2026-12-07T00:00:00.000Z";
  const l = [{ id: "p", createdAt: at }, { id: "z", name: "가", parent: "p", createdAt: at }, { id: "a", name: "하", parent: "p", createdAt: at }, { id: "m", name: "나", parent: "p", createdAt: "2026-12-07T00:00:00.001Z" }];
  assert.deepEqual(nestChildren(l).map((r) => r.s.id), ["p", "z", "a", "m"]);
});

test("삭제 확인: 자식이 있으면 함께 지워지는 수를 알린다(전체 목록에서 센다)", () => {
  const l = [{ id: "p" }, { id: "c1", parent: "p" }, { id: "c2", parent: "p" }, { id: "o", parent: "q" }];
  assert.equal(childCount(l, "p"), 2);
  assert.equal(childCount(l, "c1"), 0);
  assert.equal(deleteQuestion(2), "삭제할까요? 맡긴 일 세션 2개도 함께 지워집니다.");
  assert.equal(deleteQuestion(0), "삭제할까요?");
  assert.deepEqual([alongText(3), alongText(0)], ["맡긴 일 세션 3개도 함께 지워집니다.", ""]);
});

test("nestChildren: 자식의 자식이나 서로 가리키는 쌍은 모두 보통 세션으로 남아 사라지지 않는다", () => {
  const l = [{ id: "a", parent: "b" }, { id: "b", parent: "a" }, { id: "r" }, { id: "k", parent: "r" }, { id: "g", parent: "k" }];
  assert.deepEqual(nestChildren(l).map((r) => [r.s.id, r.child]), [["a", false], ["b", false], ["r", false], ["k", true], ["g", false]]);
  assert.deepEqual(nestChildren([]), []);
});
