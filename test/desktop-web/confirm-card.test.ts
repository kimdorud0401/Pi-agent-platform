import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { answerBody, answerError, applyEvent, approveBody, clock, closing, collapsed, complete, drafts, hasOpen, parseEvent, parseSpec, pick, reconcile, rejectBody, resultOf, settle, tabTitle, typeText, withOpen } from "../../desktop/web/src/confirm-card.ts";
import type { CardLine, CardSpec } from "../../desktop/web/src/confirm-card.ts";

const Q: CardSpec = { kind: "question", questions: [{ question: "브랜치?", options: ["main", "release"], multiple: false }, { question: "무엇을?", options: ["a", "b", "c"], multiple: true }] };
const A: CardSpec = { kind: "approval", title: "파일 12개를 지웁니다", rows: [{ name: "폴더", value: "D:/tmp" }], note: "복구 불가" };
type L = { role: string; text: string; card?: CardLine };

test("parseSpec: 서버와 같은 한도, 한 줄 정리, 맞지 않으면 undefined", () => {
  assert.deepEqual(parseSpec({ kind: "question", questions: [{ question: " 질\n문 ", options: ["a", "b"] }] }), { kind: "question", questions: [{ question: "질 문", options: ["a", "b"], multiple: false }] });
  assert.deepEqual(parseSpec({ kind: "approval", title: "t", rows: [], note: "n" }), { kind: "approval", title: "t", rows: [], note: "n" });
  assert.equal(parseSpec({ kind: "question", questions: [] }), undefined);
  assert.equal(parseSpec({ kind: "question", questions: [{ question: "q", options: ["a", "a"] }] }), undefined); // 겹친 선택지
  assert.equal(parseSpec({ kind: "question", questions: [{ question: "q", options: ["a"] }] }), undefined);
  assert.equal(parseSpec({ kind: "question", questions: [{ question: "q".repeat(301), options: ["a", "b"] }] }), undefined);
  assert.equal(parseSpec({ kind: "approval", title: "x".repeat(121) }), undefined);
  assert.equal(parseSpec({ kind: "approval", title: "t", rows: Array.from({ length: 9 }, () => ({ name: "n", value: "v" })) }), undefined);
  assert.equal(parseSpec({ kind: "approval", title: " " }), undefined);
  assert.equal(parseSpec('{"kind":"approval"'), undefined); // 잘린 JSON 글
});

test("resultOf: 결과 글 네 가지와 cancelled, 그 밖의 오류는 카드가 아님", () => {
  assert.deepEqual(resultOf('{"outcome":"answered","answers":[{"question":"q","selected":["main"],"text":""},{"question":"r","selected":[],"text":"x"}]}', false), { state: "answered", answers: [{ selected: ["main"], text: "" }, { selected: [], text: "x" }] });
  assert.deepEqual(resultOf('{"outcome":"approved"}', false), { state: "approved" });
  assert.deepEqual(resultOf('{"outcome":"rejected","reason":"안 됨","note":"n"}', false), { state: "rejected", reason: "안 됨" });
  assert.deepEqual(resultOf('{"outcome":"no_answer","waitedMinutes":30}', false), { state: "no_answer" });
  assert.deepEqual(resultOf("cancelled", true), { state: "cancelled" });
  assert.equal(resultOf("ask_user: unknown field \"x\"", true), undefined);
  assert.equal(resultOf("그냥 글", false), undefined);
});

test("parseEvent와 closing: 번호가 선택지 글이 된다", () => {
  const open = parseEvent({ type: "card", id: "c1", state: "open", kind: "question", expiresAt: "2026-12-11T05:30:00.000Z", questions: [{ question: "q", options: ["a", "b"], multiple: false }] });
  assert.equal(open?.state, "open");
  assert.equal(parseEvent({ type: "card", id: "c1", state: "open", kind: "question", expiresAt: "x", questions: [] }), undefined);
  assert.equal(parseEvent({ type: "text", delta: "x" }), undefined);
  const e = parseEvent({ type: "card", id: "c1", state: "answered", answers: [{ picked: [1], text: "" }, { picked: [0, 2], text: "직접" }] });
  assert.ok(e && e.state === "answered");
  assert.deepEqual(closing(Q, e), { state: "answered", answers: [{ selected: ["release"], text: "" }, { selected: ["a", "c"], text: "직접" }] });
  assert.deepEqual(closing(A, { type: "card", id: "x", state: "rejected", reason: "r" }), { state: "rejected", reason: "r" });
});

test("접힌 한 줄 다섯 가지", () => {
  assert.deepEqual(collapsed(Q, { state: "answered", answers: [{ selected: ["main"], text: "" }, { selected: ["a", "c"], text: "메모" }] }), ["브랜치? — main", "무엇을? — a, c · 직접 입력: 메모"]);
  assert.deepEqual(collapsed(Q, { state: "answered", answers: [{ selected: [], text: "x" }, { selected: ["b"], text: "" }] }), ["브랜치? — 직접 입력: x", "무엇을? — b"]);
  assert.deepEqual(collapsed(A, { state: "approved" }), ["파일 12개를 지웁니다 — 승인함"]);
  assert.deepEqual(collapsed(A, { state: "rejected", reason: "다른 폴더" }), ["파일 12개를 지웁니다 — 거절함: 다른 폴더"]);
  assert.deepEqual(collapsed(A, { state: "rejected", reason: "" }), ["파일 12개를 지웁니다 — 거절함"]);
  assert.deepEqual(collapsed(A, { state: "no_answer" }), ["파일 12개를 지웁니다 — 답 없음"]);
  assert.deepEqual(collapsed(Q, { state: "no_answer" }), ["브랜치? — 답 없음"]);
  assert.deepEqual(collapsed(Q, { state: "cancelled" }), ["브랜치? — 취소됨"]);
  assert.deepEqual(collapsed(A, undefined), ["파일 12개를 지웁니다 — 취소됨"]);
});

test("하나 고르기와 직접 입력은 서로 지우고, 여럿 고르기는 겹쳐 쓴다", () => {
  let d = drafts(Q);
  assert.equal(complete(Q, d), false);
  d = pick(Q, d, 0, 1);
  d = typeText(Q, d, 0, "내 브랜치");
  assert.deepEqual(d[0], { picked: [], text: "내 브랜치" });
  d = pick(Q, d, 0, 0);
  assert.deepEqual(d[0], { picked: [0], text: "" });
  d = typeText(Q, d, 0, "   "); // 빈칸만은 고른 것을 풀지 않는다
  assert.deepEqual(d[0]!.picked, [0]);
  d = pick(Q, d, 1, 2); d = pick(Q, d, 1, 0);
  d = typeText(Q, d, 1, "더");
  assert.deepEqual(d[1], { picked: [2, 0], text: "더" });
  d = pick(Q, d, 1, 2);
  assert.deepEqual(d[1]!.picked, [0]);
});

test("complete: 모든 질문에 답이 있어야 한다", () => {
  let d = drafts(Q);
  d = pick(Q, d, 0, 0);
  assert.equal(complete(Q, d), false); // 둘째 질문이 비었다
  d = typeText(Q, d, 1, "직접만");
  assert.equal(complete(Q, d), true);
  assert.equal(complete(A, []), false);
});

test("답 본문: 번호는 오름차순, 직접 입력은 한 줄로, 승인과 거절", () => {
  let d = drafts(Q);
  d = pick(Q, d, 0, 1); d = pick(Q, d, 1, 2); d = pick(Q, d, 1, 0); d = typeText(Q, d, 1, "a\nb ");
  assert.deepEqual(answerBody("c1", d), { id: "c1", answers: [{ picked: [1], text: "" }, { picked: [0, 2], text: "a b" }] });
  assert.deepEqual(approveBody("c1"), { id: "c1", approve: true });
  assert.deepEqual(rejectBody("c1", " 다른 폴더 "), { id: "c1", approve: false, reason: "다른 폴더" });
  assert.deepEqual(rejectBody("c1", "  "), { id: "c1", approve: false });
});

test("오류 글과 제목 글", () => {
  assert.equal(answerError({ status: 409 }, "x"), "이미 답한 카드입니다");
  assert.equal(answerError({ status: 410 }, "x"), "기다리는 시간이 지났습니다");
  assert.equal(answerError({ status: 404 }, "x"), "카드가 닫혔습니다");
  assert.equal(answerError({ status: 500 }, "서버 오류"), "서버 오류");
  assert.equal(tabTitle("대화"), "확인 필요 · 대화");
  const iso = new Date(2026, 11, 11, 5, 7).toISOString();
  assert.equal(clock(iso), "05:07");
  assert.equal(clock("nope"), "");
});

test("applyEvent: 열림은 한 번만, 닫힘은 같은 id의 줄을 고치고 모르는 id는 버린다", () => {
  const open = parseEvent({ type: "card", id: "c1", state: "open", kind: "approval", expiresAt: "2026-12-11T05:30:00.000Z", title: "t", rows: [] })!;
  let l: L[] = [{ role: "user", text: "u" }];
  l = applyEvent(l, open);
  assert.equal(l.length, 2);
  assert.equal(hasOpen(l), true);
  assert.equal(l[1]!.role, "card");
  assert.equal(applyEvent(l, open), l); // 스트림이 같은 열림을 다시 보내도 같은 카드
  const closed = applyEvent(l, { type: "card", id: "c1", state: "approved" });
  assert.equal(hasOpen(closed), false);
  assert.deepEqual(closed[1]!.card!.result, { state: "approved" });
  assert.equal(applyEvent(closed, { type: "card", id: "zz", state: "cancelled" }), closed);
  assert.equal(reconcile(l, undefined).length, 1); // 도는데 상태에 카드가 없다: 다른 곳에서 닫혔다
  assert.equal(reconcile(closed, undefined), closed);
});

test("applyEvent: 이미 열린 카드의 열림을 다시 받으면 그 줄(초안 포함)을 그대로 맨 끝으로 옮긴다", () => {
  const open = parseEvent({ type: "card", id: "c1", state: "open", kind: "approval", expiresAt: "x", title: "t", rows: [] })!;
  const l = applyEvent<L>([{ role: "user", text: "u" }], open);
  const after: L[] = [...l, { role: "assistant", text: "a" }];
  const moved = applyEvent(after, open);
  assert.deepEqual(moved.map((x) => x.role), ["user", "assistant", "card"]);
  assert.equal(moved[2], l[1]);
  const closed = applyEvent(after, { type: "card", id: "c1", state: "approved" });
  assert.equal(applyEvent(closed, open), closed); // 닫힌 카드는 다시 열리지 않는다
});

test("reconcile: 상태의 카드 하나에 맞춘다(다른 열린 카드는 지우고, 같은 id면 줄과 초안을 둔다)", () => {
  const ev = (id: string) => parseEvent({ type: "card", id, state: "open", kind: "approval", expiresAt: "x", title: id, rows: [] })!;
  let l: L[] = [{ role: "user", text: "hi" }];
  l = reconcile(l, ev("A")); // 첫 상태 읽기: A가 기다린다
  const a = l[1];
  assert.equal(reconcile(l, ev("A")), l); // 같은 카드: 그대로
  l = reconcile(l, ev("B")); // A는 다른 탭에서 답했고 B가 열렸다
  assert.deepEqual(l.filter((x) => x.card?.open).map((x) => x.card!.id), ["B"]);
  assert.ok(!l.includes(a!));
});

test("withOpen: 도는 턴의 기록 읽기는 열린 카드를 지우지 않고 맨 끝에 둔다", () => {
  const card: L = { role: "card", text: "t", card: { id: "c1", spec: A, open: true } };
  const next: L[] = [{ role: "user", text: "q" }];
  assert.deepEqual(withOpen([{ role: "user", text: "old" }, card], next), [...next, card]);
  assert.equal(withOpen([{ role: "user", text: "old" }], next), next);
  const done: L = { role: "card", text: "t", card: { id: "c1", spec: A, result: { state: "approved" } } };
  assert.equal(withOpen([done], next), next); // 닫힌 카드는 기록이 그린다
});

test("settle: 결과 없는 기록의 카드는 돌고 있는 턴의 것이 아니면 취소됨", () => {
  const spec = A;
  const lines: L[] = [{ role: "user", text: "1" }, { role: "card", text: "t", card: { id: "old", spec } }, { role: "user", text: "2" }, { role: "card", text: "t", card: { id: "now", spec } }];
  const run = settle(lines, true);
  assert.equal(run.length, 3); // 마지막 사용자 줄 뒤의 것은 돌고 있는 턴의 몫
  assert.deepEqual(run[1]!.card!.result, { state: "cancelled" });
  const done = settle(lines, false);
  assert.deepEqual(done.map((x) => x.card?.result?.state), [undefined, "cancelled", undefined, "cancelled"]);
  const live: L[] = [{ role: "user", text: "2" }, { role: "card", text: "t", card: { id: "now", spec, open: true } }];
  assert.equal(settle(live, false).length, 2); // 열린 카드는 그대로
});

test("소스 글 검사: 보내기, 부품의 접근성, 카드 글은 Md를 거치지 않는다", () => {
  const read = (p: string) => readFileSync(path.resolve(import.meta.dirname, "../..", p), "utf8");
  assert.match(read("desktop/web/src/Chat.tsx"), /cards: true/);
  assert.ok(read("desktop/web/src/Chat.tsx").includes("b.attention(true)")); // 창 제목과 깜빡임(브라우저에는 bridge()가 null이라 건너뛴다)
  const card = read("desktop/web/src/ConfirmCard.tsx");
  for (const s of ["<fieldset", "<legend id=", 'role="group"', "aria-labelledby", "tabIndex={-1}", 'role="alert"', 'role="status"', "직접 입력", "답 보내기", "거절 까닭 (선택)", "거절 보내기", "돌아가기", "여러 개 고를 수 있습니다", "보내는 중…"]) assert.ok(card.includes(s), s);
  assert.ok(!/from "\.\/md\.ts"/.test(card));
  // its own class (the admin screens' inline .confirm is small and dim), focus without scrolling and once per card, each typed
  // answer named by its question, the deadline on both kinds; the chat keys an open card by its id, scrolls to it, and is not busy while it waits
  assert.ok(card.includes('className="confirm-card"') && !card.includes('className="confirm"'));
  assert.ok(card.includes("focus({ preventScroll: true })") && card.includes("opened.has(id)"));
  assert.ok(card.includes("aria-labelledby={`${uid}-l${qi} ${uid}-t${qi}`}"));
  assert.equal(card.match(/\{wait\}/g)?.length, 3);
  assert.match(read("desktop/web/src/style.css"), /\n\.confirm-card \{ display: grid;/);
  const chat = read("desktop/web/src/Chat.tsx");
  for (const s of ["key={l.card.open ? `open-${l.card.id}` : i}", "last?.card?.open) toBottom()", "aria-busy={busy && !open}", "withOpen(x, l)", "reconcile(l, e)", "settle(lines, locked)"]) assert.ok(chat.includes(s), s);
  assert.match(read("desktop/web/src/admin/Profiles.tsx"), /확인 카드<\/label>/);
  assert.match(read("desktop/web/src/admin/Profiles.tsx"), /에이전트가 일하다가 선택지나 승인을 카드로 묻습니다\./);
});
