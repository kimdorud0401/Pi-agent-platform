import assert from "node:assert/strict";
import { test } from "node:test";
import { changedValues, dirtyGroups, hintText, restartText } from "../../desktop/web/src/admin/server-settings-form.ts";

test("항목 아래 안내 문구", () => {
  assert.equal(hintText({ def: 10, unit: "초", min: 1, max: 60 }), "기본값 10초, 1~60");
  assert.equal(hintText({ def: 10, shownDef: "10초 (자동)", unit: "초", min: 5 }), "기본값 10초 (자동), 5 이상");
  assert.equal(hintText({ def: 3, max: 9 }), "기본값 3, 9 이하");
  assert.equal(hintText({ min: 1, max: 9 }), "1~9");
  assert.equal(hintText({}), "");
});

test("바뀐 키만, 빈 글은 null", () => {
  assert.deepEqual(changedValues({ A: "1", B: "2" }, { A: "1", B: "" }), { B: null });
  assert.deepEqual(changedValues({}, { A: "", B: "3" }), { B: "3" });
});

test("바뀐 키가 든 묶음만", () => {
  const g = [{ id: "x", items: [{ key: "A" }] }, { id: "y", items: [{ key: "B" }] }];
  assert.deepEqual([...dirtyGroups(g, { A: "1", B: "2" }, { A: "1", B: "5" })], ["y"]);
});

test("다시 시작 확인 문구", () => {
  assert.equal(restartText(3, true, "10"), "서비스를 다시 시작합니다. 실행 중인 세션 3개는 최대 10초 기다린 뒤 중단됩니다.");
  assert.equal(restartText(0, false, "10"), "서비스를 다시 시작합니다. 실행 중인 세션 0개는 바로 중단됩니다.");
});
