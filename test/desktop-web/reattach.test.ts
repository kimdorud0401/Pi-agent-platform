import assert from "node:assert/strict";
import { test } from "node:test";
import { follow, upToLastUser, type Deps, type Phase } from "../../desktop/web/src/reattach.ts";
import type { Line } from "../../desktop/web/src/history.ts";

const U = (text: string): Line => ({ role: "user", text }), A = (text: string): Line => ({ role: "assistant", text });
const tick = () => new Promise<void>((r) => setImmediate(r));

// A fake screen: records what it was shown, in order.
function rig(opt: { histories?: Array<Line[] | Promise<Line[]> | Error>; runnings?: boolean[]; attaches: Array<(on: (e: unknown) => void, signal: AbortSignal) => Promise<boolean>> }) {
  const log: string[] = [], shown: Line[][] = [], finished: Line[][] = [], events: unknown[] = [];
  const hs = [...(opt.histories ?? [])], rs = [...(opt.runnings ?? [])], as = [...opt.attaches];
  const d: Deps = {
    attach: (on, s) => (as.shift() ?? (async () => false))(on, s),
    history: async () => { log.push("history"); const h = hs.shift() ?? []; if (h instanceof Error) throw h; return h; },
    running: async () => { log.push("running"); return rs.shift() ?? false; },
    event: (e) => { log.push(`event:${(e as { type: string }).type}`); events.push(e); },
    show: (l) => { log.push("show"); shown.push(l); },
    finish: (l) => { log.push("finish"); finished.push(l); },
    phase: (p: Phase) => { log.push(`phase:${p}`); },
    sleep: async (_ms, s) => { log.push("sleep"); if (s.aborted) return; await tick(); },
  };
  return { d, log, shown, finished, events };
}
const text = (delta: string) => ({ type: "text", delta });

test("upToLastUser: 마지막 사용자 줄까지만 남긴다", () => {
  assert.deepEqual(upToLastUser([U("a"), A("b"), U("c"), A("d")]), [U("a"), A("b"), U("c")]);
  assert.deepEqual(upToLastUser([A("x")]), []);
  assert.deepEqual(upToLastUser([]), []);
});

test("기록은 마지막 사용자 줄까지, 모아 둔 사건이 먼저 그다음 이후 사건 순서대로, 끝나면 기록으로 바꾼다", async () => {
  let release!: (l: Line[]) => void;
  const late = new Promise<Line[]>((r) => { release = r; });
  const r = rig({
    histories: [late, [U("q1"), A("a1"), U("q2"), A("done")]],
    runnings: [false],
    attaches: [async (on) => {
      on(text("a")); on({ type: "tool_start", name: "bash" });
      await tick(); await tick();
      release([U("q1"), A("a1"), U("q2"), A("partial")]); // history answers after the first events
      await tick(); await tick();
      on(text("b")); on({ type: "end" });
      return true;
    }],
  });
  await follow(r.d, new AbortController().signal);
  assert.deepEqual(r.shown, [[U("q1"), A("a1"), U("q2")]]);
  assert.deepEqual(r.events, [text("a"), { type: "tool_start", name: "bash" }, text("b")]); // each once, in order; end is not passed on
  assert.ok(r.log.indexOf("show") < r.log.indexOf("event:text"));
  assert.deepEqual(r.finished, [[U("q1"), A("a1"), U("q2"), A("done")]]);
  assert.equal(r.log.at(-1), "finish");
});

test("사건이 도착하면 준비 문구를 끄고(phase stream), gap은 사건으로 그대로 넘긴다", async () => {
  const r = rig({ histories: [[U("q")], [U("q"), A("x")]], attaches: [async (on) => { on({ type: "gap" }); on(text("t")); return true; }] });
  await follow(r.d, new AbortController().signal);
  assert.deepEqual(r.events, [{ type: "gap" }, text("t")]);
  const ph = r.log.filter((x) => x.startsWith("phase:"));
  assert.deepEqual(ph, ["phase:wait", "phase:stream"]); // a gap alone does not count as an answer
});

test("스트림이 end 없이 닫혀도 끝으로 본다", async () => {
  const r = rig({ histories: [[U("q")], [U("q"), A("x")]], attaches: [async (on) => { on(text("t")); return true; }] });
  await follow(r.d, new AbortController().signal);
  assert.equal(r.finished.length, 1);
});

test("끝났는데 아직 running이면 기록을 다시 읽고 다시 붙는다", async () => {
  const r = rig({
    histories: [[U("q1")], [U("q1"), A("a1"), U("q2")], [U("q1"), A("a1"), U("q2"), A("a2")]],
    runnings: [true, false],
    attaches: [async (on) => { on(text("a1")); on({ type: "end" }); return true; }, async (on) => { on(text("a2")); on({ type: "end" }); return true; }],
  });
  await follow(r.d, new AbortController().signal);
  assert.deepEqual(r.events, [text("a1"), text("a2")]);
  assert.deepEqual(r.shown, [[U("q1")], [U("q1"), A("a1"), U("q2")]]); // the second pass cuts at the new last question
  assert.deepEqual(r.finished, [[U("q1"), A("a1"), U("q2"), A("a2")]]);
  assert.equal(r.log.filter((x) => x === "history").length, 3);
});

test("붙을 것이 없으면(204) 기록이 답하는 대로 보여 주고 턴이 끝날 때까지 상태를 묻다가 기록을 읽는다", async () => {
  const r = rig({
    histories: [[U("q"), A("old")], [U("q"), A("new")]],
    runnings: [true, true, false],
    attaches: [async () => false, async () => false, async () => false],
  });
  await follow(r.d, new AbortController().signal);
  assert.deepEqual(r.events, []);
  assert.ok(r.log.includes("phase:poll"));
  assert.deepEqual(r.shown.at(-1), [U("q"), A("old")]); // not cut at the end: nothing will stream
  assert.deepEqual(r.finished, [[U("q"), A("new")]]);
  assert.equal(r.log.filter((x) => x === "running").length, 3);
});

test("붙을 것이 없고 기록이 아직 답하지 않아도(프로세스가 뜨는 중) 기다리지 않고 끝까지 간다; 늦은 기록은 버린다", async () => {
  let release!: (l: Line[]) => void;
  const never = new Promise<Line[]>((r) => { release = r; });
  const r = rig({ histories: [never, [U("q"), A("final")]], runnings: [false], attaches: [async () => false] });
  await follow(r.d, new AbortController().signal);
  assert.deepEqual(r.finished, [[U("q"), A("final")]]);
  release([U("q"), A("stale")]);
  await tick();
  assert.deepEqual(r.shown, []); // the late answer never overwrites the final record
});

test("기록 읽기가 느리면 사건은 모아 두었다가 기록이 나온 뒤에만 보이고, 그 전에는 준비 문구 상태다", async () => {
  let release!: (l: Line[]) => void;
  const slow = new Promise<Line[]>((r) => { release = r; });
  let emit!: (e: unknown) => void;
  const r = rig({ histories: [slow, [U("q"), A("a")]], attaches: [(on) => { emit = on; return new Promise<boolean>((res) => { setTimeout(() => res(true), 30); }); }] });
  const p = follow(r.d, new AbortController().signal);
  await tick();
  emit(text("x"));
  await tick();
  assert.deepEqual(r.events, []);
  assert.equal(r.log.filter((x) => x.startsWith("phase:")).at(-1), "phase:wait");
  release([U("q")]);
  await p;
  assert.deepEqual(r.events, [text("x")]);
});

test("기록이 먼저 오고 그다음에 204가 오면 자른 기록 대신 전체 기록을 보여 준다", async () => {
  const r = rig({
    histories: [[U("q"), A("a")], [U("q"), A("a")]], runnings: [false],
    attaches: [async () => { await tick(); await tick(); return false; }],
  });
  await follow(r.d, new AbortController().signal);
  assert.deepEqual(r.shown, [[U("q")], [U("q"), A("a")]]);
});

test("중단하면 아무것도 더 하지 않고 붙기 연결도 끊는다", async () => {
  const ac = new AbortController();
  let stopped = false;
  const r = rig({
    histories: [[U("q")]],
    attaches: [(on, s) => new Promise<boolean>((res, rej) => { on(text("a")); s.addEventListener("abort", () => { stopped = true; rej(new DOMException("x", "AbortError")); }); })],
  });
  const p = follow(r.d, ac.signal);
  await tick(); await tick();
  const before = r.log.length;
  ac.abort();
  await p;
  assert.equal(stopped, true);
  assert.equal(r.finished.length, 0);
  assert.equal(r.log.slice(before).includes("finish"), false);
  assert.equal(r.log.slice(before).includes("running"), false);
});

test("기록 읽기가 실패하면 오류를 던지고 붙기를 끊는다", async () => {
  let stopped = false;
  const r = rig({ histories: [new Error("HTTP 500")], attaches: [(_on, s) => new Promise<boolean>((res) => { s.addEventListener("abort", () => { stopped = true; res(false); }); })] });
  await assert.rejects(follow(r.d, new AbortController().signal), /HTTP 500/);
  assert.equal(stopped, true);
});
