import assert from "node:assert/strict";
import { test } from "node:test";
import { prevOf, reasonText, rowsOf, sumText, tally, toMark, waiting, type Answer, type Run } from "../../desktop/web/src/profile-test-run.ts";

const ans = (item: string, profile: number, marks: string): Answer[] => [...marks].map((m, n) => ({ item, profile, n, at: "", ms: 1, ...(m === "e" ? { error: "x" } : { text: "t", ...(m === "?" ? {} : { ok: m === "o" }) }) }));
const run = (items: Record<string, string[]>): Run => ({
  id: "r", name: "s", by: "root", at: "", repeats: 3, planned: 0, state: "done",
  profiles: Object.values(items)[0]!.map((_, i) => ({ name: `p${i}`, model: "m", platform: 1 })),
  items: Object.keys(items).map((id) => ({ id, question: id, must: [], mustNot: [], files: [] })), marks: {}, answers: Object.entries(items).flatMap(([id, ms]) => ms.flatMap((m, i) => ans(id, i, m))),
});

test("tally·sumText: 실행 실패는 틀림이 아니고 규칙 없는 답은 채점 안 함", () => {
  assert.deepEqual(tally(ans("a", 0, "oxe?"), 2), [{ ok: 1, wrong: 1, unmarked: 1, failed: 1 }, { ok: 0, wrong: 0, unmarked: 0, failed: 0 }]);
  assert.deepEqual(tally(ans("a", 0, "oxe?"), 2).map(sumText), ["1/2 · 채점 안 함 1 · 실행 실패 1", "-"]);
});

test("rowsOf: 크게 달라진 문항, 차이가 작은 문항, 틀린 문항, 채점할 문항, 나머지 차례", () => {
  const r = rowsOf(run({ same: ["ooo", "ooo"], bothWrong: ["xxx", "xxx"], small: ["ooo", "oox"], worse: ["ooo", "oxx"], better: ["xxx", "ooo"], failed: ["ooo", "eee"], person: ["???", "???"] }));
  assert.deepEqual(r.map((x) => [x.item.id, x.diff, x.small]), [["worse", "worse", false], ["better", "better", false], ["small", "worse", true], ["bothWrong", null, false], ["failed", null, false], ["person", null, false], ["same", null, false]]);
  assert.deepEqual(rowsOf(run({ a: ["ooo"], b: ["xoo"] })).map((x) => x.item.id), ["b", "a"]); // one profile
  assert.equal(rowsOf(run({ a: ["ooe", "oxo"] }))[0]!.small, true);
});

test("reasonText: 아는 까닭은 우리말로, 모르는 것은 그대로", () => {
  assert.equal(reasonText('profile "p1" cannot be tested: it has tools other than read, grep, find and ls (bash, edit)'), "p1: 읽기 전용이 아닌 도구가 있음 (bash, edit)");
  assert.equal(reasonText("5 answers in a row failed: model error"), "답 5개가 잇달아 실패함: model error");
  assert.equal(reasonText("daily usage limit reached"), "하루 사용 한도에 닿음");
  assert.equal(reasonText('profile "x": bad json'), 'profile "x": bad json');
});

test("rowsOf: 지난 실행과 견주기. 질문이나 규칙이 바뀐 문항과 새 문항은 견주지 않는다", () => {
  const old = run({ worse: ["xxx", "ooo"], edited: ["xxx", "ooo"], noted: ["xxx", "ooo"] }), now = run({ fresh: ["ooo"], edited: ["ooo"], noted: ["ooo"], worse: ["xxx"] });
  now.items[1]!.must = [["새 규칙"]]; now.items[2]!.note = "메모만 바뀜";
  const r = rowsOf(now, { run: old, profile: 1 });
  assert.deepEqual(r.map((x) => [x.item.id, x.diff, x.changed, x.fresh]), [["worse", "worse", undefined, undefined], ["fresh", null, undefined, true], ["edited", null, true, undefined], ["noted", null, undefined, undefined]]);
  assert.deepEqual(r.map((x) => x.sums.map(sumText)), [["3/3", "0/3"], ["-", "3/3"], ["-", "3/3"], ["3/3", "3/3"]]);
});

test("prevOf: 프로파일 하나인 실행만, 같은 프로파일로 끝까지 돈 바로 앞 실행", () => {
  const row = (id: string, at: string, names: string[], state = "done") => ({ id, at, state, profiles: names.map((name) => ({ name, model: "m", platform: 1 })) }) as any;
  const runs = [row("6", "6", ["a"]), row("5", "5", ["a"]), row("4", "4", ["a"], "stopped"), row("3", "3", ["b"]), row("2", "2", ["b", "a"]), row("1", "1", ["a"])];
  assert.deepEqual(prevOf(runs, runs[1]), { id: "2", profile: 1 });
  assert.equal(prevOf(runs, runs[5]), null);
  assert.equal(prevOf(runs, runs[4]), null);
});

test("toMark·waiting: 규칙 없는 문항의 답을 섞되 차례는 늘 같고, 실패한 답과 도는 실행은 뺀다", () => {
  const r = run({ a: ["???e?", "?????"], b: ["ooo", "ooo"] }), a = r.items[0]!, order = (x: Run) => toMark(x, x.items[0]!).map((y) => `${y.profile}${y.n}`);
  r.items[1]!.must = [["x"]];
  assert.equal(order(r).length, 9);
  assert.deepEqual(order(r), order({ ...r, answers: [...r.answers].reverse() }));
  const orders = Array.from({ length: 40 }, (_, i) => order({ ...r, id: `run${i}` }));
  assert.ok(new Set(orders.map(String)).size > 30);
  const first = orders.filter((o) => o[0]![0] === "0").length; // either profile may come first
  assert.ok(first > 5 && first < 35, String(first));
  assert.deepEqual([toMark(r, r.items[1]!), toMark({ ...r, state: "running" }, a), waiting(r), waiting({ ...r, marks: { a: { by: "k", at: "" } } })], [[], [], 1, 0]);
});
