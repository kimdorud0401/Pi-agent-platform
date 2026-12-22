import assert from "node:assert/strict";
import { test } from "node:test";
import { reasonText, rowsOf, sumText, tally, type Answer, type Run } from "../../desktop/web/src/profile-test-run.ts";

const ans = (item: string, profile: number, marks: string): Answer[] => [...marks].map((m, n) => ({ item, profile, n, at: "", ms: 1, ...(m === "e" ? { error: "x" } : { text: "t", ...(m === "?" ? {} : { ok: m === "o" }) }) }));
const run = (items: Record<string, string[]>): Run => ({
  id: "r", name: "s", by: "root", at: "", repeats: 3, planned: 0, state: "done",
  profiles: Object.values(items)[0]!.map((_, i) => ({ name: `p${i}`, model: "m", platform: 1 })),
  items: Object.keys(items).map((id) => ({ id, question: id, must: [], mustNot: [], files: [] })), answers: Object.entries(items).flatMap(([id, ms]) => ms.flatMap((m, i) => ans(id, i, m))),
});

test("tally·sumText: 실행 실패는 틀림이 아니고 규칙 없는 답은 채점 안 함", () => {
  assert.deepEqual(tally(ans("a", 0, "oxe?"), 2), [{ ok: 1, wrong: 1, unmarked: 1, failed: 1 }, { ok: 0, wrong: 0, unmarked: 0, failed: 0 }]);
  assert.deepEqual(tally(ans("a", 0, "oxe?"), 2).map(sumText), ["1/2 · 채점 안 함 1 · 실행 실패 1", "-"]);
});

test("rowsOf: 크게 달라진 문항, 차이가 작은 문항, 틀린 문항, 나머지 차례", () => {
  const r = rowsOf(run({ same: ["ooo", "ooo"], bothWrong: ["xxx", "xxx"], small: ["ooo", "oox"], worse: ["ooo", "oxx"], better: ["xxx", "ooo"], failed: ["ooo", "eee"], person: ["???", "???"] }));
  assert.deepEqual(r.map((x) => [x.item.id, x.diff, x.small]), [["worse", "worse", false], ["better", "better", false], ["small", "worse", true], ["bothWrong", null, false], ["failed", null, false], ["same", null, false], ["person", null, false]]);
  assert.deepEqual(rowsOf(run({ a: ["ooo"], b: ["xoo"] })).map((x) => x.item.id), ["b", "a"]); // one profile
  assert.equal(rowsOf(run({ a: ["ooe", "oxo"] }))[0]!.small, true);
});

test("reasonText: 아는 까닭은 우리말로, 모르는 것은 그대로", () => {
  assert.equal(reasonText('profile "p1" cannot be tested: it has tools other than read, grep, find and ls (bash, edit)'), "p1: 읽기 전용이 아닌 도구가 있음 (bash, edit)");
  assert.equal(reasonText("5 answers in a row failed: model error"), "답 5개가 잇달아 실패함: model error");
  assert.equal(reasonText("daily usage limit reached"), "하루 사용 한도에 닿음");
  assert.equal(reasonText('profile "x": bad json'), 'profile "x": bad json');
});
