import assert from "node:assert/strict";
import { test } from "node:test";
import { matchSession } from "../../desktop/web/src/session-filter.ts";

const list = [
  { id: "aaa111", name: "Build Fix", lot: "LOT-7" },
  { id: "bbb222", name: undefined, lot: "lot-9" },
  { id: "ccc333abc", name: "Notes" },
];

test("빈 검색어(공백 포함)는 목록 전체를 그대로 돌려준다", () => {
  assert.equal(matchSession(list, ""), list);
  assert.equal(matchSession(list, "   "), list);
});

test("이름·lot·ID에 대소문자 무관 부분 일치", () => {
  assert.deepEqual(matchSession(list, "fix").map((s) => s.id), ["aaa111"]);
  assert.deepEqual(matchSession(list, "LOT").map((s) => s.id), ["aaa111", "bbb222"]);
  assert.deepEqual(matchSession(list, "c333a").map((s) => s.id), ["ccc333abc"]);
});

test("검색어 앞뒤 공백은 무시한다", () => {
  assert.deepEqual(matchSession(list, "  notes  ").map((s) => s.id), ["ccc333abc"]);
});

test("일치하는 것이 없으면 빈 배열, 원래 목록은 바뀌지 않는다", () => {
  assert.deepEqual(matchSession(list, "zzz"), []);
  assert.equal(list.length, 3);
});

test("작업 폴더에 부분 일치해도 남는다", () => {
  const l = [{ id: "a1", workspace: "D:/Work/Alpha" }, { id: "b2" }];
  assert.deepEqual(matchSession(l, "alpha").map((s) => s.id), ["a1"]);
});
