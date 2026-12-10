import assert from "node:assert/strict";
import { test } from "node:test";
import { createConfirmCards, parseCard } from "../../src/agent-server/confirm-cards.ts";
import type { AgentEvent } from "../../src/shared/types.ts";

const Q = { kind: "question", questions: [{ question: "어느 브랜치를 기준으로 볼까요?", options: ["main", "release/2.4"] }] };
const A = { kind: "approval", title: "임시 폴더의 파일 12개를 지웁니다", rows: [{ name: "폴더", value: "D:/work/tmp" }], note: "지운 뒤에는 복구할 수 없습니다." };
const bad = (args: unknown, why: string) => assert.throws(() => parseCard(args), { message: `ask_user: ${why}` });
const OPT = (n: number) => `question ${n}: options must be 2 to 5 different texts of 1 to 100 characters`;
const SHAPE = "an approval card takes title (1 to 120 characters), up to 8 rows of { name (1 to 40), value (1 to 200) } and an optional note (up to 200)";

test("parseCard: 질문 카드의 한도마다 통과와 거절", () => {
  assert.deepEqual(parseCard(Q), { kind: "question", questions: [{ question: "어느 브랜치를 기준으로 볼까요?", options: ["main", "release/2.4"], multiple: false }] });
  const q = (over: object) => ({ kind: "question", questions: [{ question: "q", options: ["a", "b"], ...over }] });
  assert.equal(parseCard({ kind: "question", questions: Array(4).fill(q({}).questions[0]) }).kind, "question");
  for (const questions of [[], Array(5).fill(q({}).questions[0]), undefined, "x"]) bad({ kind: "question", questions }, "a question card takes 1 to 4 questions");
  assert.equal((parseCard(q({ question: "x".repeat(300) })) as any).questions[0].question.length, 300);
  for (const question of ["x".repeat(301), "", " \n\t", 5]) bad(q({ question }), "question 1: question must be 1 to 300 characters on one line");
  assert.deepEqual((parseCard(q({ options: ["a", "b", "c", "d", "e"], multiple: true })) as any).questions[0], { question: "q", options: ["a", "b", "c", "d", "e"], multiple: true });
  for (const options of [["a"], ["a", "b", "c", "d", "e", "f"], ["a", "a"], ["a", " a\n"], ["a", ""], ["a", "x".repeat(101)], ["a", 1], "ab"]) bad(q({ options }), OPT(1));
  bad({ kind: "question", questions: [q({}).questions[0], { question: "q2", options: ["a"] }] }, OPT(2));
  bad(q({ multiple: "yes" }), "question 1: multiple must be true or false");
});

test("parseCard: 줄바꿈과 제어 문자는 빈칸, 앞뒤 빈칸을 떼고 센다", () => {
  const c = parseCard({ kind: "question", questions: [{ question: "  첫 줄\n둘째\t줄\u0007 ", options: ["a\r\nb", "c"] }] }) as any;
  assert.deepEqual(c.questions[0], { question: "첫 줄 둘째 줄", options: ["a  b", "c"], multiple: false });
  assert.equal((parseCard({ kind: "question", questions: [{ question: ` ${"x".repeat(300)}\n`, options: ["a", "b"] }] }) as any).questions[0].question.length, 300);
});

test("parseCard: 승인 카드의 한도와 모르는 칸, 종류와 맞지 않는 칸", () => {
  assert.deepEqual(parseCard(A), A);
  assert.deepEqual(parseCard({ kind: "approval", title: "t" }), { kind: "approval", title: "t", rows: [] });
  assert.equal((parseCard({ kind: "approval", title: "t", rows: Array(8).fill({ name: "n", value: "v" }) }) as any).rows.length, 8);
  for (const over of [{ title: "" }, { title: "x".repeat(121) }, { rows: Array(9).fill({ name: "n", value: "v" }) }, { rows: [{ name: "x".repeat(41), value: "v" }] },
    { rows: [{ name: "n", value: "x".repeat(201) }] }, { rows: [{ name: "n" }] }, { rows: "x" }, { note: "" }, { note: "x".repeat(201) }]) bad({ ...A, ...over }, SHAPE);
  for (const kind of [undefined, "both", 1]) bad({ ...Q, kind }, 'kind must be "question" or "approval"');
  bad(null, 'kind must be "question" or "approval"');
  bad({ ...Q, title: "t" }, 'unknown field "title"');
  bad({ ...A, questions: [] }, 'unknown field "questions"');
  bad({ ...A, buttons: ["ok"] }, 'unknown field "buttons"');
  bad({ kind: "question", questions: [{ question: "q", options: ["a", "b"], other: 1 }] }, 'unknown field "other"');
  bad({ ...A, rows: [{ name: "n", value: "v", x: 1 }] }, 'unknown field "x"');
});

// One session's turn with cards; events and the handler's outcome are collected.
function turn(waitMin = 30, offered = true) {
  const cards = createConfirmCards({ waitMin });
  const t = cards.begin("p/s", offered);
  const events: AgentEvent[] = [];
  const ctl = new AbortController();
  const ask = (args: unknown) => {
    const p = cards.ask("p/s", args, ctl.signal, (e) => events.push(e));
    const out = p.then((text) => ({ text }), (e: Error) => ({ error: e.message }));
    return out;
  };
  const id = () => (events.findLast((e) => e.type === "card" && e.state === "open") as any)?.id as string;
  return { cards, t, events, ctl, ask, id };
}

test("답함: 열림·닫힘 사건과 결과 글, 기다리는 동안 pending", async () => {
  const { cards, events, ask, id } = turn();
  const r = ask({ kind: "question", questions: [{ question: "q1", options: ["a", "b", "c"], multiple: true }, { question: "q2", options: ["x", "y"] }] });
  const open = events[0] as any;
  assert.equal(open.state, "open");
  assert.equal(open.kind, "question");
  assert.ok(Math.abs(Date.parse(open.expiresAt) - Date.now() - 30 * 60_000) < 2000);
  assert.deepEqual(cards.pending("p/s"), open);
  cards.answer("p/s", { id: id(), answers: [{ picked: [2, 0], text: "또\n다른 것" }, { picked: [], text: "직접" }] });
  assert.deepEqual(events[1], { type: "card", id: open.id, state: "answered", answers: [{ picked: [2, 0], text: "또 다른 것" }, { picked: [], text: "직접" }] });
  assert.deepEqual(await r, { text: '{"outcome":"answered","answers":[{"question":"q1","selected":["c","a"],"text":"또 다른 것"},{"question":"q2","selected":[],"text":"직접"}]}' });
  assert.equal(cards.pending("p/s"), undefined);
});

test("승인과 거절의 결과 글과 닫힘 사건", async () => {
  const { cards, events, ask, id } = turn();
  let r = ask(A);
  assert.equal((events[0] as any).note, A.note);
  cards.answer("p/s", { id: id(), approve: true });
  assert.deepEqual(await r, { text: '{"outcome":"approved"}' });
  assert.deepEqual(events[1], { type: "card", id: id(), state: "approved" });
  r = ask({ kind: "approval", title: "t" });
  cards.answer("p/s", { id: id(), approve: false, reason: " 다른\n폴더 " });
  assert.deepEqual(events.at(-1), { type: "card", id: id(), state: "rejected", reason: "다른 폴더" });
  assert.deepEqual(await r, { text: JSON.stringify({ outcome: "rejected", reason: "다른 폴더", note: "사용자가 승인하지 않았다. 그 일을 하지 않는다. 추측으로 다른 길을 택하지 말고, 무엇을 바꾸면 될지 묻거나 이번 답을 끝낸다." }) });
  r = ask({ kind: "approval", title: "t" });
  cards.answer("p/s", { id: id(), approve: false });
  assert.equal(JSON.parse((await r as any).text).reason, "");
});

test("답 검사: 카드와 맞지 않으면 400이고 카드는 그대로 기다린다", async () => {
  const { cards, events, ask, id } = turn();
  const r = ask({ kind: "question", questions: [{ question: "one", options: ["a", "b"] }, { question: "many", options: ["a", "b", "c"], multiple: true }] });
  const ok = { picked: [0], text: "" };
  for (const body of [
    { answers: [{ picked: [0, 1], text: "" }, ok] }, // two picks for a single choice
    { answers: [{ picked: [0], text: "x" }, ok] }, // a pick and the typed text for a single choice
    { answers: [{ picked: [], text: " \n" }, ok] }, // nothing (blank text) for a single choice
    { answers: [{ picked: [2], text: "" }, ok] }, // out of range
    { answers: [ok, { picked: [1, 1], text: "" }] }, // the same pick twice
    { answers: [ok, { picked: [], text: "" }] }, // nothing for a multiple choice
    { answers: [ok] }, // a question left out
    { answers: [ok, ok], approve: true },
    { approve: true },
  ]) assert.throws(() => cards.answer("p/s", { id: id(), ...body }), { statusCode: 400, message: "answer does not match the card" }, JSON.stringify(body));
  assert.equal(events.length, 1);
  cards.answer("p/s", { id: id(), answers: [{ picked: [], text: "직접만" }, { picked: [0], text: "더" }] });
  assert.equal(JSON.parse((await r as any).text).answers[0].text, "직접만");

  const r2 = ask(A);
  for (const body of [{ answers: [ok] }, { approve: true, reason: "x" }, {}]) assert.throws(() => cards.answer("p/s", { id: id(), ...body }), { statusCode: 400 });
  cards.answer("p/s", { id: id(), approve: true });
  await r2;
});

test("404·409·410: 없던 id, 답한 카드, 한도가 지난 카드, 중단된 카드, 턴이 끝난 뒤", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const { cards, t: turnState, ask, id } = turn(1);
  assert.throws(() => cards.answer("p/s", { id: "nope", approve: true }), { statusCode: 404, message: "card not found" });
  const r = ask(A);
  const first = id();
  cards.answer("p/s", { id: first, approve: true });
  await r;
  assert.throws(() => cards.answer("p/s", { id: first, approve: true }), { statusCode: 409, message: "card already answered" });
  const r2 = ask(A);
  const second = id();
  t.mock.timers.tick(60_000);
  assert.equal(JSON.parse((await r2 as any).text).outcome, "no_answer");
  assert.throws(() => cards.answer("p/s", { id: second, approve: true }), { statusCode: 410, message: "card expired" });
  assert.throws(() => cards.answer("p/s", { id: first, approve: true }), { statusCode: 404 }); // only the last closed card is known

  const other = turn();
  const r3 = other.ask(A);
  other.ctl.abort();
  assert.deepEqual(await r3, { error: "cancelled" });
  assert.throws(() => other.cards.answer("p/s", { id: other.id(), approve: true }), { statusCode: 404, message: "card not found" });

  cards.end("p/s", turnState);
  assert.throws(() => cards.answer("p/s", { id: second, approve: true }), { statusCode: 404, message: "card not found" });
});

test("답 없음: 결과 글, 닫힘 사건, 그 턴의 다음 ask_user는 바로 오류", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const { events, ask } = turn(30);
  const r = ask(Q);
  t.mock.timers.tick(30 * 60_000 - 1);
  assert.equal(events.length, 1);
  t.mock.timers.tick(1);
  assert.deepEqual(await r, { text: JSON.stringify({ outcome: "no_answer", waitedMinutes: 30, note: "사용자가 기다리는 시간 안에 답하지 않았다. 추측으로 진행하지 않는다. 무엇을 기다리는지 한두 문장으로 말하고 이번 답을 끝낸다." }) });
  assert.deepEqual(events[1], { type: "card", id: (events[0] as any).id, state: "no_answer" });
  assert.deepEqual(await ask(Q), { error: "the user did not answer the last card: do not ask again in this turn" });
  assert.equal(events.length, 2);
});

test("답과 시간이 겹치면 먼저 처리된 쪽만 이기고 닫힘 사건은 한 번", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const a = turn(1);
  const r = a.ask(A);
  a.cards.answer("p/s", { id: a.id(), approve: true });
  t.mock.timers.tick(60_000);
  assert.deepEqual(await r, { text: '{"outcome":"approved"}' });
  assert.deepEqual(a.events.map((e: any) => e.state), ["open", "approved"]);

  const b = turn(1);
  const r2 = b.ask(A);
  t.mock.timers.tick(60_000);
  assert.throws(() => b.cards.answer("p/s", { id: b.id(), approve: true }), { statusCode: 410 });
  b.ctl.abort();
  assert.equal(JSON.parse((await r2 as any).text).outcome, "no_answer");
  assert.deepEqual(b.events.map((e: any) => e.state), ["open", "no_answer"]);
});

test("밝히지 않은 턴, 이미 기다리는 카드, 틀린 호출은 카드 없이 오류", async () => {
  const off = turn(30, false);
  assert.deepEqual(await off.ask(Q), { error: "confirmation cards are not available in this conversation" });
  assert.equal(off.cards.offered("p/s"), false);
  const none = createConfirmCards({ waitMin: 1 });
  await assert.rejects(none.ask("p/s", Q, new AbortController().signal, () => {}), { message: "confirmation cards are not available in this conversation" });

  const on = turn();
  assert.equal(on.cards.offered("p/s"), true);
  assert.deepEqual(await on.ask({ kind: "x" }), { error: 'ask_user: kind must be "question" or "approval"' });
  const r = on.ask(Q);
  assert.deepEqual(await on.ask(A), { error: "another card is waiting for an answer: ask one card at a time" });
  assert.equal(on.events.length, 1);
  on.ctl.abort();
  assert.deepEqual(await r, { error: "cancelled" });
});

test("중단 신호: 카드를 cancelled로 닫고 사건을 낸다", async () => {
  const { cards, events, ask, ctl } = turn();
  const r = ask(Q);
  ctl.abort();
  assert.deepEqual(events[1], { type: "card", id: (events[0] as any).id, state: "cancelled" });
  assert.deepEqual(await r, { error: "cancelled" });
  assert.equal(cards.pending("p/s"), undefined);
  assert.deepEqual(await ask(Q), { error: "cancelled" }); // an aborted signal makes no card
  assert.equal(events.length, 2);
});

test("턴 정리: end는 자기 턴만 지우고, 다음 턴이 이미 시작했으면 그 턴을 둔다", () => {
  const cards = createConfirmCards({ waitMin: 1 });
  const a = cards.begin("p/s", true);
  const b = cards.begin("p/s", false);
  cards.end("p/s", a);
  assert.equal(cards.offered("p/s"), false);
  cards.begin("p/s", true);
  cards.end("p/s", b);
  assert.equal(cards.offered("p/s"), true);
});
