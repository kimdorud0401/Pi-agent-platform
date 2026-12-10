import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { test } from "node:test";
import { follow, sleep, upToLastUser, type Deps, type Phase } from "../../desktop/web/src/reattach.ts";
import type { Line } from "../../desktop/web/src/history.ts";

const U = (text: string): Line => ({ role: "user", text }), A = (text: string): Line => ({ role: "assistant", text });
const tick = () => new Promise<void>((r) => setImmediate(r));
const later = () => { let release!: (l: Line[]) => void; const p = new Promise<Line[]>((r) => { release = r; }); return { p, release }; };

// A fake screen: records what it was shown, in order. histories are answered in the order asked: per pass the display read,
// then the seam read (at the first event), and last the final read.
function rig(opt: { histories?: Array<Line[] | Promise<Line[]> | Error>; runnings?: boolean[]; attaches: Array<(on: (e: unknown) => void, signal: AbortSignal) => Promise<boolean>> }) {
  const log: string[] = [], shown: Line[][] = [], finished: Line[][] = [], events: unknown[] = [], signals: AbortSignal[] = [];
  const hs = [...(opt.histories ?? [])], rs = [...(opt.runnings ?? [])], as = [...opt.attaches];
  const d: Deps = {
    attach: (on, s) => (as.shift() ?? (async () => false))(on, s),
    history: (s, wait) => { // like fetch: the signal ends a read still out
      log.push(wait ? "history:wait" : "history"); signals.push(s);
      const h = hs.shift() ?? [];
      if (h instanceof Error) return Promise.reject(h);
      return new Promise<Line[]>((res, rej) => { s.addEventListener("abort", () => rej(new DOMException("x", "AbortError"))); void Promise.resolve(h).then(res); });
    },
    running: async () => { log.push("running"); return rs.shift() ?? false; },
    event: (e) => { log.push(`event:${(e as { type: string }).type}`); events.push(e); },
    show: (l) => { log.push("show"); shown.push(l); },
    finish: (l) => { log.push("finish"); finished.push(l); },
    phase: (p: Phase) => { log.push(`phase:${p}`); },
    sleep: async (_ms, s) => { log.push("sleep"); if (s.aborted) return; await tick(); },
  };
  const phases = () => log.filter((x) => x.startsWith("phase:")).map((x) => x.slice(6));
  const reads = () => log.filter((x) => x.startsWith("history")).length;
  return { d, log, shown, finished, events, signals, phases, reads };
}
const text = (delta: string) => ({ type: "text", delta });

test("upToLastUser: 마지막 사용자 줄까지만 남긴다", () => {
  assert.deepEqual(upToLastUser([U("a"), A("b"), U("c"), A("d")]), [U("a"), A("b"), U("c")]);
  assert.deepEqual(upToLastUser([A("x")]), []);
  assert.deepEqual(upToLastUser([]), []);
});

test("이전 대화는 자르지 않고 바로 보이고(Pi가 아직 이번 질문을 넣지 않았어도 앞 답이 숨지 않음), 첫 사건 뒤 읽은 기록을 마지막 사용자 줄에서 잘라 모아 둔 사건과 이후 사건을 한 번씩 순서대로 잇고, 끝나면 기록으로 바꾼다", async () => {
  const seam = later();
  let emit!: (e: unknown) => void, close!: (v: boolean) => void;
  const r = rig({
    histories: [[U("q1"), A("a1")], seam.p, [U("q1"), A("a1"), U("q2"), A("done")]],
    runnings: [false],
    attaches: [(on) => { emit = on; return new Promise<boolean>((res) => { close = res; }); }],
  });
  const p = follow(r.d, new AbortController().signal);
  await tick(); await tick();
  assert.deepEqual(r.shown, [[U("q1"), A("a1")]]); // the display read: the previous answer stays, not cut at q1
  assert.equal(r.reads(), 1); // no seam read before an event
  emit(text("a")); emit({ type: "tool_start", name: "bash" });
  await tick();
  assert.equal(r.reads(), 2); // the first event asked for the seam, once
  assert.deepEqual(r.events, []); // buffered while that read is out
  seam.release([U("q1"), A("a1"), U("q2"), A("partial")]);
  await tick(); await tick();
  emit(text("b")); emit({ type: "end" });
  close(true);
  await p;
  assert.deepEqual(r.shown, [[U("q1"), A("a1")], [U("q1"), A("a1"), U("q2")]]);
  assert.deepEqual(r.events, [text("a"), { type: "tool_start", name: "bash" }, text("b")]); // each once, in order; end is not passed on
  assert.ok(r.log.lastIndexOf("show") < r.log.indexOf("event:text"));
  assert.deepEqual(r.finished, [[U("q1"), A("a1"), U("q2"), A("done")]]);
  assert.equal(r.log.at(-1), "finish");
});

test("이전 대화 읽기가 프로세스가 뜨는 동안 답하지 않아도 사건은 막히지 않고, 늦게 온 그 답은 버린다", async () => {
  const display = later();
  let emit!: (e: unknown) => void, close!: (v: boolean) => void;
  const r = rig({
    histories: [display.p, [U("q1"), A("a1"), U("q2")], [U("q1"), A("a1"), U("q2"), A("x")]],
    attaches: [(on) => { emit = on; return new Promise<boolean>((res) => { close = res; }); }],
  });
  const p = follow(r.d, new AbortController().signal);
  await tick();
  assert.deepEqual(r.phases(), ["wait"]);
  emit(text("x"));
  await tick(); await tick();
  assert.deepEqual(r.events, [text("x")]); // shown while the display read is still out
  assert.deepEqual(r.shown, [[U("q1"), A("a1"), U("q2")]]);
  display.release([U("q1"), A("a1")]); // late: would hide the answer now streaming
  await tick();
  assert.deepEqual(r.shown, [[U("q1"), A("a1"), U("q2")]]);
  close(true);
  await p;
  assert.equal(r.finished.length, 1);
});

test("사건이 아직 없는 턴: 이전 대화를 보이고 준비 문구(wait) 상태로 연결을 열어 둔다", async () => {
  const ac = new AbortController();
  const r = rig({ histories: [[U("q1"), A("a1")]], attaches: [(_on, s) => new Promise<boolean>((res) => { s.addEventListener("abort", () => res(false)); })] });
  const p = follow(r.d, ac.signal);
  await tick(); await tick();
  assert.deepEqual(r.shown, [[U("q1"), A("a1")]]);
  assert.deepEqual(r.phases(), ["wait"]);
  assert.equal(r.reads(), 1);
  ac.abort();
  await p;
});

test("사건이 도착하면 준비 문구를 끄고(phase stream), gap은 사건으로 그대로 넘긴다", async () => {
  const r = rig({ histories: [[U("q")], [U("q")], [U("q"), A("x")]], attaches: [async (on) => { on({ type: "gap" }); on(text("t")); return true; }] });
  await follow(r.d, new AbortController().signal);
  assert.deepEqual(r.events, [{ type: "gap" }, text("t")]);
  assert.deepEqual(r.phases(), ["wait", "stream"]); // a gap alone does not count as an answer
});

test("스트림이 end 없이 닫혀도 끝으로 본다", async () => {
  const r = rig({ histories: [[U("q")], [U("q")], [U("q"), A("x")]], attaches: [async (on) => { on(text("t")); return true; }] });
  await follow(r.d, new AbortController().signal);
  assert.equal(r.finished.length, 1);
});

test("끝났는데 아직 running이면 기록을 다시 읽고 다시 붙는다(준비 문구로 돌아간다)", async () => {
  const r = rig({
    histories: [[U("q0"), A("a0")], [U("q1")], [U("q1"), A("a1")], [U("q1"), A("a1"), U("q2")], [U("q1"), A("a1"), U("q2"), A("a2")]],
    runnings: [true, false],
    attaches: [async (on) => { await tick(); on(text("a1")); on({ type: "end" }); return true; }, async (on) => { await tick(); on(text("a2")); on({ type: "end" }); return true; }],
  });
  await follow(r.d, new AbortController().signal);
  assert.deepEqual(r.events, [text("a1"), text("a2")]);
  assert.deepEqual(r.shown.filter((_, i) => i % 2 === 1), [[U("q1")], [U("q1"), A("a1"), U("q2")]]); // each seam is cut at its last question
  assert.deepEqual(r.finished, [[U("q1"), A("a1"), U("q2"), A("a2")]]);
  assert.equal(r.reads(), 5); // display and seam per pass, then the record
  assert.deepEqual(r.phases(), ["wait", "stream", "wait", "stream"]);
});

test("붙을 것이 없으면(204) 기록이 답하는 대로 전체를 보여 주고, 3초마다 다시 붙어 봐도 문구가 깜박이지 않으며, 턴이 끝나면 기록을 읽는다", async () => {
  const r = rig({
    histories: [[U("q"), A("old")], [U("q"), A("new")]],
    runnings: [true, true, false],
    attaches: [async () => false, async () => false, async () => false],
  });
  await follow(r.d, new AbortController().signal);
  assert.deepEqual(r.events, []);
  assert.deepEqual(r.phases(), ["wait", "poll"]); // not wait/poll again on every pass
  assert.deepEqual(r.shown, [[U("q"), A("old")]]); // not cut: nothing will stream
  assert.deepEqual(r.finished, [[U("q"), A("new")]]);
  assert.equal(r.log.filter((x) => x === "running").length, 3);
  assert.equal(r.reads(), 2); // the passes without a stream do not ask again
});

test("204 뒤 다음 시도에서 스트림이 열리면 그때 기록을 잘라 잇고, 앞 시도의 늦은 기록은 버린다", async () => {
  const display = later();
  let emit!: (e: unknown) => void, close!: (v: boolean) => void;
  const r = rig({
    histories: [display.p, [U("q"), A("a"), U("q2")], [U("q"), A("a"), U("q2"), A("b")]],
    runnings: [true, false],
    attaches: [async () => false, (on) => { emit = on; return new Promise<boolean>((res) => { close = res; }); }],
  });
  const p = follow(r.d, new AbortController().signal);
  for (let i = 0; i < 10 && !emit; i++) await tick();
  emit(text("b"));
  await tick(); await tick();
  assert.deepEqual(r.shown, [[U("q"), A("a"), U("q2")]]);
  display.release([U("q"), A("a")]);
  await tick();
  assert.deepEqual(r.shown, [[U("q"), A("a"), U("q2")]]); // the first pass's late answer is dropped
  assert.deepEqual(r.phases(), ["wait", "poll", "stream"]);
  close(true);
  await p;
});

test("붙을 것이 없고 기록이 아직 답하지 않아도(프로세스가 뜨는 중) 기다리지 않고 끝까지 간다; 늦은 기록은 버린다", async () => {
  const never = later();
  const r = rig({ histories: [never.p, [U("q"), A("final")]], runnings: [false], attaches: [async () => false] });
  await follow(r.d, new AbortController().signal);
  assert.deepEqual(r.finished, [[U("q"), A("final")]]);
  never.release([U("q"), A("stale")]);
  await tick();
  assert.deepEqual(r.shown, []); // the late answer never overwrites the final record
});

test("중단하면 아무것도 더 하지 않고 붙기 연결과 기록 읽기도 끊는다", async () => {
  const ac = new AbortController();
  let stopped = false;
  const r = rig({
    histories: [later().p, later().p],
    attaches: [(on, s) => new Promise<boolean>((res, rej) => { on(text("a")); s.addEventListener("abort", () => { stopped = true; rej(new DOMException("x", "AbortError")); }); })],
  });
  const p = follow(r.d, ac.signal);
  await tick(); await tick();
  assert.equal(r.reads(), 2);
  const before = r.log.length;
  ac.abort();
  await p;
  assert.equal(stopped, true);
  assert.ok(r.signals.every((s) => s.aborted)); // the reads get the screen's signal, so leaving drops them too
  assert.equal(r.finished.length, 0);
  assert.deepEqual(r.log.slice(before), []);
});

test("이음매 기록 읽기가 실패하면 오류를 던지고 붙기를 끊는다", async () => {
  let stopped = false;
  const r = rig({ histories: [[U("q")], new Error("HTTP 500")], attaches: [(on, s) => new Promise<boolean>((res) => { on(text("a")); s.addEventListener("abort", () => { stopped = true; res(false); }); })] });
  await assert.rejects(follow(r.d, new AbortController().signal), /HTTP 500/);
  assert.equal(stopped, true);
});

test("다시 붙기 전 쉬는 동안 화면을 떠나면 새 붙기도 기록 읽기도 열지 않는다", async () => {
  const ac = new AbortController();
  let attaches = 0;
  const r = rig({
    histories: [[U("q")], [U("q")]],
    runnings: [true],
    attaches: [async (on) => { attaches++; on(text("a")); return true; }, async () => { attaches++; return true; }],
  });
  r.d.sleep = async () => { ac.abort(); }; // left during the 0.5 s retry sleep
  await follow(r.d, ac.signal);
  assert.equal(attaches, 1);
  assert.equal(r.reads(), 2); // the first pass's display and seam reads only
  assert.equal(r.finished.length, 0);
});

test("첫 사건이 end뿐이면(질문이 기록되기 전에 끝난 턴) 이음매 읽기도 자르기도 없이 앞 답이 남고, 마지막 읽기가 실패해도 남는다", async () => {
  const endOnly = async (on: (e: unknown) => void) => { await tick(); on({ type: "end" }); return true; };
  const r = rig({ histories: [[U("q1"), A("a1")], [U("q1"), A("a1"), U("q2"), A("(응답 실패)")]], attaches: [endOnly] });
  await follow(r.d, new AbortController().signal);
  assert.deepEqual(r.shown, [[U("q1"), A("a1")]]); // uncut: never [q1, a1] cut at q1 or anything without a1
  assert.equal(r.reads(), 2); // display and final, no seam
  assert.deepEqual(r.events, []);
  assert.deepEqual(r.finished, [[U("q1"), A("a1"), U("q2"), A("(응답 실패)")]]);
  const f = rig({ histories: [[U("q1"), A("a1")], new Error("HTTP 500")], attaches: [endOnly] });
  await assert.rejects(follow(f.d, new AbortController().signal), /HTTP 500/);
  assert.deepEqual(f.shown, [[U("q1"), A("a1")]]);
});

test("마지막 기록 읽기만 줄 서는 읽기다(쉬는 것을 본 뒤 다른 턴이 시작해도 반쯤 된 기록으로 끝나지 않는다)", async () => {
  const r = rig({ histories: [[U("q")], [U("q")], [U("q"), A("x")]], attaches: [async (on) => { on(text("t")); return true; }] });
  await follow(r.d, new AbortController().signal);
  assert.deepEqual(r.log.filter((x) => x.startsWith("history")), ["history", "history", "history:wait"]);
});

test("sleep: 시간이 되거나 중단되면 풀리고, 어느 쪽이든 신호에 듣는 이를 남기지 않는다", async () => {
  const ac = new AbortController();
  await sleep(5, ac.signal);
  assert.equal(getEventListeners(ac.signal, "abort").length, 0);
  const t0 = Date.now();
  const p = sleep(10_000, ac.signal);
  ac.abort();
  await p;
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(getEventListeners(ac.signal, "abort").length, 0);
  await sleep(10_000, ac.signal); // already aborted: at once
});

// A waiting card while the seam read waits behind its turn (a live read past its 3 s falls back to the queue): the card must not wait for it.
const OPEN = { type: "card", id: "c1", state: "open", expiresAt: "2026-12-11T05:30:00.000Z", kind: "approval", title: "지웁니다", rows: [] };
const SHUT = { type: "card", id: "c1", state: "approved" };
test("확인 카드: 이음매 읽기가 답하지 않아도 card 사건은 바로 화면에 가고(phase stream), 이음매 뒤에 모아 둔 사건과 함께 한 번 더 간다", async () => {
  const seam = later();
  let emit!: (e: unknown) => void, close!: (v: boolean) => void;
  const r = rig({ histories: [[U("q1")], seam.p, [U("q1"), A("done")]], attaches: [(on) => { emit = on; return new Promise<boolean>((res) => { close = res; }); }] });
  const p = follow(r.d, new AbortController().signal);
  await tick(); await tick();
  emit(text("a")); emit(OPEN);
  await tick();
  assert.deepEqual(r.events, [OPEN]); // the text waits for the seam, the card does not
  assert.deepEqual(r.phases(), ["wait", "stream"]);
  emit(SHUT); // answered: the turn goes on, so the seam read can come back
  assert.deepEqual(r.events, [OPEN, SHUT]);
  seam.release([U("q1")]);
  await tick(); await tick();
  assert.deepEqual(r.events, [OPEN, SHUT, text("a"), OPEN, SHUT]); // the buffer, in order
  close(true);
  await p;
  assert.deepEqual(r.finished, [[U("q1"), A("done")]]);
});

test("확인 카드: 화면 모형(applyEvent, withOpen)으로 보면 열린 카드는 기록 읽기에 지워지지 않고 다시 받아도 하나이며 마지막 줄이다", async () => {
  const { applyEvent, parseEvent, withOpen } = await import("../../desktop/web/src/confirm-card.ts");
  const seam = later();
  let emit!: (e: unknown) => void, close!: (v: boolean) => void;
  const r = rig({ histories: [[U("q1")], seam.p, [U("q1"), A("done")]], attaches: [(on) => { emit = on; return new Promise<boolean>((res) => { close = res; }); }] });
  let lines: Line[] = [];
  r.d.show = (l) => { lines = withOpen(lines, l); };
  r.d.event = (e) => {
    const c = parseEvent(e);
    if (c) lines = applyEvent(lines, c);
    else if ((e as { type: string }).type === "text") lines = [...lines, A((e as { delta: string }).delta)];
  };
  const p = follow(r.d, new AbortController().signal);
  await tick(); await tick();
  emit(text("a")); emit(OPEN);
  await tick();
  assert.deepEqual(lines.map((l) => l.role), ["user", "card"]); // the display read, then the card at once
  const shown = lines[1];
  seam.release([U("q1"), { role: "card", text: "지웁니다", card: { id: "call_1", spec: { kind: "approval", title: "지웁니다", rows: [] } } }]);
  await tick(); await tick();
  assert.deepEqual(lines.map((l) => [l.role, l.text]), [["user", "q1"], ["assistant", "a"], ["card", "지웁니다"]]); // cut at the user line, the text before the card, the card last
  assert.equal(lines[2], shown); // the same line (its draft stays)
  close(true);
  await p;
});
