import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { begin, createScheduler, due, finish, ITEM_GAP_MS, KEEP_RUNS, scheduleStore, slotAt, type Job, type Observed, type Schedule, type Scheduler, type SchedulerDeps, type ScheduleState } from "../../src/gateway/schedules.ts";
import { readLease, renewLease } from "../../src/shared/lease.ts";
import { createOps } from "../../src/gateway/ops.ts";
import { groupStore } from "../../src/gateway/session-groups.ts";
import { writeJson } from "../../src/shared/json-file.ts";
import type { Caller } from "../../src/shared/types.ts";
import { mkEnv, TOKEN } from "./env.ts";

const dirs: string[] = [], made: Scheduler[] = [];
// A run outlives stop() by design: wait for every one to finish writing before the folders go.
after(async () => { for (const s of made) await waitFor(() => !s.running(ID), 10_000); for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 }); });
const tmp = () => { const d = mkdtempSync(path.join(tmpdir(), "sched-test-")); dirs.push(d); return d; };
const waitFor = async (cond: () => Promise<boolean> | boolean, ms = 5000) => { for (const end = Date.now() + ms; !(await cond()); await new Promise((r) => setTimeout(r, 10))) if (Date.now() > end) throw new Error("waitFor timed out"); };

// Local time: the daily wake is the gateway host's clock.
const at = (h: number, m: number, s = 0, day = 2) => new Date(2026, 11, day, h, m, s).getTime();
const ID = "00000000-0000-4000-8000-000000000001";
const sched = (wake: Schedule["wake"], armed: number, extra: Partial<Schedule> = {}): Schedule =>
  ({ id: ID, name: "아침 요약", enabled: true, profile: "p1", wake, message: "{category}/{item} 정리", owner: "root", armedAt: new Date(armed).toISOString(), createdAt: "", updatedAt: "", ...extra });
const none: Observed = { running: false };
const every5 = sched({ kind: "every", minutes: 5 }, at(10, 2));
const daily9 = sched({ kind: "daily", at: "09:00" }, at(9, 5));
const armed5 = (slot: number): ScheduleState => ({ armedAt: every5.armedAt, slot, runs: [] });

test("slotAt: every는 UTC 0시부터 N분 간격, daily는 현지 HH:MM에서 지금 이전의 가장 최근", () => {
  assert.equal(slotAt({ kind: "every", minutes: 5 }, at(10, 7, 30)), at(10, 5));
  assert.equal(slotAt({ kind: "daily", at: "09:00" }, at(9, 0)), at(9, 0));
  assert.equal(slotAt({ kind: "daily", at: "09:00" }, at(8, 59, 59)), at(9, 0, 0, 1)); // yesterday
  assert.equal(slotAt({ kind: "daily", at: "23:30" }, at(0, 10, 0, 1)), new Date(2026, 10, 30, 23, 30).getTime()); // across a month edge
});

// [what, schedule, state before, now, observed, expected run, expected change to the state]
const timeCases: [string, Schedule, ScheduleState, number, Observed, Job | null, ((st: ScheduleState) => void) | "same"][] = [
  ["처음 보면 만든 때의 차례만 적고 실행하지 않음", every5, { runs: [] }, at(10, 3), none, null, (st) => assert.deepEqual(st, { runs: [], armedAt: every5.armedAt, slot: at(10, 0) })],
  ["다음 차례가 오면 실행", every5, armed5(at(10, 0)), at(10, 5, 10), none, { slot: at(10, 5) }, "same"],
  ["이미 가진 차례면 아무것도 안 함", every5, armed5(at(10, 5)), at(10, 6), none, null, "same"],
  ["앞 실행이 돌고 있으면 그 차례를 건너뛰고 기록", every5, armed5(at(10, 0)), at(10, 5, 10), { running: true }, null,
    (st) => { assert.equal(st.slot, at(10, 5)); assert.deepEqual(st.runs, [{ at: new Date(at(10, 5, 10)).toISOString(), ok: false, slot: new Date(at(10, 5)).toISOString(), skipped: "running" }]); }],
  ["관문이 내려가 놓친 차례 수를 실행에 붙임", every5, armed5(at(10, 0)), at(10, 15, 10), none, { slot: at(10, 15), missed: 2 }, "same"],
  ["10분이 넘게 늦은 차례는 건너뛰고 기록(몰아서 실행하지 않음)", sched({ kind: "every", minutes: 60 }, at(6, 0)), { armedAt: new Date(at(6, 0)).toISOString(), slot: at(7, 0), runs: [] }, at(10, 10, 1), none, null,
    (st) => { assert.equal(st.slot, at(10, 0)); assert.equal(st.runs[0]!.skipped, "late"); assert.equal(st.runs[0]!.missed, 2); }],
  ["딱 10분 늦은 차례는 아직 실행", sched({ kind: "every", minutes: 60 }, at(6, 0)), { armedAt: new Date(at(6, 0)).toISOString(), slot: at(9, 0), runs: [] }, at(10, 10), none, { slot: at(10, 0) }, "same"],
  ["매일 09:00를 09:05에 만들면 오늘 차례는 적기만 함", daily9, { runs: [] }, at(9, 5, 30), none, null, (st) => assert.equal(st.slot, at(9, 0))],
  ["…그리고 다음 날 09:00에 실행", daily9, { armedAt: daily9.armedAt, slot: at(9, 0), runs: [] }, at(9, 0, 20, 3), none, { slot: at(9, 0, 0, 3) }, "same"],
  // The first look counts from its own time: a tick between the creation and that look is only recorded.
  ["08:59:50에 만들고 첫 확인이 09:00:15면 그 09:00은 적기만 함", sched({ kind: "daily", at: "09:00" }, at(8, 59, 50)), { runs: [] }, at(9, 0, 15), none, null,
    (st) => assert.equal(st.slot, at(9, 0))],
  ["실행 기록 파일을 지우면 지금부터 셈: 지난 차례도 놓친 차례도 없음", sched({ kind: "every", minutes: 5 }, at(10, 2, 0, 1)), { runs: [] }, at(10, 5, 10), none, null,
    (st) => assert.deepEqual(st, { runs: [], armedAt: new Date(at(10, 2, 0, 1)).toISOString(), slot: at(10, 5) })],
  ["…그리고 다음 차례는 보통대로 실행", sched({ kind: "every", minutes: 5 }, at(10, 2, 0, 1)), { armedAt: new Date(at(10, 2, 0, 1)).toISOString(), slot: at(10, 5), runs: [] }, at(10, 10, 5), none, { slot: at(10, 10) }, "same"],
  ["다시 켜면(armedAt이 바뀜) 그때 차례부터 다시 셈", sched({ kind: "every", minutes: 5 }, at(11, 2)), armed5(at(10, 0)), at(11, 3), none, null, (st) => { assert.equal(st.slot, at(11, 0)); assert.equal(st.armedAt, new Date(at(11, 2)).toISOString()); }],
  ["시계가 늦은 관문이 다시 세도 가진 차례를 낮추지 않음", sched({ kind: "every", minutes: 5 }, at(10, 4, 59)), armed5(at(10, 5)), at(10, 6), none, null,
    (st) => { assert.equal(st.slot, at(10, 5)); assert.equal(st.armedAt, new Date(at(10, 4, 59)).toISOString()); }],
  ["꺼져 있으면 아무것도 안 함", { ...every5, enabled: false }, armed5(at(10, 0)), at(10, 5, 10), none, null, "same"],
];
for (const [name, s, st, now, o, run, check] of timeCases) test(`due 시각: ${name}`, () => {
  const r = due(s, st, now, o);
  assert.deepEqual(r.run, run);
  if (check === "same") assert.equal(r.state, st); else check(r.state);
});

const wikiS = sched({ kind: "wiki", category: "docs" }, at(10, 0));
const wst = (x: Partial<ScheduleState>): ScheduleState => ({ armedAt: wikiS.armedAt, seen: { a: 100, b: 100 }, last: {}, runs: [], ...x });
const wikiCases: [string, ScheduleState, number, Observed, Job | null, ((st: ScheduleState) => void) | "same"][] = [
  ["켤 때 있던 항목은 그때 값을 적기만 함", { runs: [] }, at(10, 1), { running: false, items: { a: 100, b: 0 } }, null, (st) => { assert.deepEqual(st.seen, { a: 100, b: 0 }); assert.deepEqual(st.last, {}); }],
  ["읽지 못한 확인은 켜지도 실행하지도 않음", { runs: [] }, at(10, 1), { running: false, items: null }, null, "same"],
  ["새 값을 처음 보면 적기만 함", wst({}), at(10, 2), { running: false, items: { a: 200, b: 100 } }, null, (st) => assert.deepEqual(st.last, { a: { m: 200, at: at(10, 2) }, b: { m: 100, at: at(10, 2) } })],
  ["이어진 두 확인에서 같으면 그 항목으로 실행", wst({ last: { a: { m: 200, at: at(10, 2) }, b: { m: 100, at: at(10, 2) } } }), at(10, 3), { running: false, items: { a: 200, b: 100 } }, { item: "a", mtime: 200 }, "same"],
  ["다른 관문이 몇 초 뒤에 본 같은 값은 아직 확인이 아님", wst({ last: { a: { m: 200, at: at(10, 2) } } }), at(10, 2, 5), { running: false, items: { a: 200 } }, null, "same"],
  ["쓰는 중이라 값이 또 바뀌면 다시 기다림", wst({ last: { a: { m: 200, at: at(10, 2) } } }), at(10, 3), { running: false, items: { a: 300 } }, null, (st) => assert.deepEqual(st.last!.a, { m: 300, at: at(10, 3) })],
  ["앞 실행이 돌고 있으면 기다림(건너뛰지 않음)", wst({ last: { a: { m: 200, at: at(10, 2) } } }), at(10, 3), { running: true, items: { a: 200 } }, null, "same"],
  ["함께 갱신된 항목은 하나씩: 이미 실행한 a 다음은 b", wst({ seen: { a: 200, b: 100 }, last: { a: { m: 200, at: at(10, 2) }, b: { m: 150, at: at(10, 2) } } }), at(10, 3), { running: false, items: { a: 200, b: 150 } }, { item: "b", mtime: 150 }, "same"],
  ["켠 뒤에 생긴 항목은 새것으로 실행", wst({ last: { c: { m: 50, at: at(10, 2) } } }), at(10, 3), { running: false, items: { a: 100, c: 50 } }, { item: "c", mtime: 50 }, (st) => assert.deepEqual(st.last!.a, { m: 100, at: at(10, 3) })],
  ["같은 항목은 10분에 한 번: 9분 전에 돈 a는 기다리고 다른 항목 b는 실행", wst({ ran: { a: at(9, 54) }, last: { a: { m: 200, at: at(10, 2) }, b: { m: 150, at: at(10, 2) } } }), at(10, 3), { running: false, items: { a: 200, b: 150 } }, { item: "b", mtime: 150 }, "same"],
  ["…10분이 지나면 기다린 a를 실행(버리지 않음)", wst({ ran: { a: at(9, 53) }, last: { a: { m: 200, at: at(10, 2) } } }), at(10, 3), { running: false, items: { a: 200, b: 100 } }, { item: "a", mtime: 200 }, (st) => assert.deepEqual(st.last!.b, { m: 100, at: at(10, 3) })],
];
for (const [name, st, now, o, run, check] of wikiCases) test(`due 위키: ${name}`, () => {
  const r = due(wikiS, st, now, o);
  assert.deepEqual(r.run, run);
  if (check === "same") assert.equal(r.state, st); else check(r.state);
});

test("begin: 이미 가진 차례·항목 판은 null, 아니면 실행 전에 가졌다고 적고 남은 표시는 중단으로", () => {
  assert.equal(begin(armed5(at(10, 5)), { slot: at(10, 5) }, "t", at(10, 6)), null);
  assert.equal(begin(wst({ seen: { a: 200 } }), { item: "a", mtime: 200 }, "t", at(10, 6)), null);
  const st = begin({ ...armed5(at(10, 0)), running: { token: "old", at: "x", slot: "y" } }, { slot: at(10, 5), missed: 1 }, "t", at(10, 5, 1))!;
  assert.equal(st.slot, at(10, 5));
  assert.deepEqual(st.running, { token: "t", at: new Date(at(10, 5, 1)).toISOString(), slot: new Date(at(10, 5)).toISOString(), missed: 1 });
  assert.deepEqual(st.runs, [{ at: "x", slot: "y", ok: false, error: "interrupted" }]);
  assert.deepEqual(begin(wst({}), { item: "a", mtime: 300 }, "t", 0)!.seen, { a: 300, b: 100 });
  assert.deepEqual(begin(wst({ ran: { b: 1 } }), { item: "a", mtime: 300 }, "t", 7)!.ran, { a: 7, b: 1 }); // the 10-minute floor counts from here
  assert.deepEqual(begin(wst({}), { manual: true, item: "b" }, "t", 8)!.ran, { b: 8 }); // a run-now of an item counts too
  const m = begin(armed5(at(10, 5)), { manual: true }, "t", 0)!;
  assert.equal(m.slot, at(10, 5)); // a manual run takes no slot
  assert.equal(m.running!.manual, true);
});

test("finish: 표시한 실행만 결과를 적고, 최근 20건만 남김", () => {
  const st: ScheduleState = { runs: Array.from({ length: KEEP_RUNS }, (_, i) => ({ at: String(i), ok: true })), running: { token: "t", at: "now", item: "a" } };
  assert.equal(finish(st, "other", { ok: true }), null);
  const done = finish(st, "t", { ok: true, session: "s1" })!;
  assert.equal(done.running, undefined);
  assert.equal(done.runs.length, KEEP_RUNS);
  assert.deepEqual(done.runs.at(-1), { at: "now", item: "a", ok: true, session: "s1" });
  assert.equal(done.runs[0]!.at, "1");
  // The item's wiki time at the end of the run becomes seen, never lower than what is there.
  const w: ScheduleState = { runs: [], seen: { a: 200 }, running: { token: "t", at: "now", item: "a" } };
  assert.deepEqual(finish(w, "t", { ok: true }, { item: "a", mtime: 260 })!.seen, { a: 260 });
  assert.deepEqual(finish(w, "t", { ok: true }, { item: "a", mtime: 100 })!.seen, { a: 200 });
});

test("저장소: 내용과 기록이 따로, 관리자 저장은 기록을 덮지 않음, 지우면 기록과 임대 파일도", async () => {
  const dir = tmp(), store = scheduleStore(dir), s = every5;
  await store.save(s);
  writeFileSync(path.join(dir, "README.json"), "{}");
  writeFileSync(path.join(dir, `${ID}.state.json.bak`), "{}");
  assert.deepEqual(await store.get(ID), s);
  assert.deepEqual((await store.list()).map((x) => x.id), [ID]);
  await store.change(ID, (st) => ({ ...st, slot: 1, runs: [{ at: "a", ok: true }] }));
  await store.save({ ...s, name: "바뀐 이름" });
  assert.deepEqual(await store.state(ID), { slot: 1, runs: [{ at: "a", ok: true }] });
  assert.equal((await store.get(ID))!.name, "바뀐 이름");
  writeFileSync(path.join(dir, `${ID}.lease.json.1`), "{}");
  assert.equal(await store.remove(ID), true);
  assert.deepEqual(readdirSync(dir).sort(), [`${ID}.state.json.bak`, "README.json"]);
  assert.equal(await store.change(ID, (st) => ({ ...st, slot: 2 })), null); // a run finishing after the delete writes nothing back
  assert.equal(existsSync(path.join(dir, `${ID}.state.json`)), false);
  assert.equal(await store.remove(ID), false);
});

test("저장소: 지운 예약을 고치면 null이고 되살리지 않음(잠금 안에서 읽음), 깨진 기록은 읽기 오류", async () => {
  const dir = tmp(), store = scheduleStore(dir);
  await store.save(every5);
  const [, raced] = await Promise.all([store.remove(ID), store.update(ID, (s) => ({ ...s, name: "늦은 저장" }))]);
  assert.equal(raced, null);
  assert.equal(existsSync(path.join(dir, `${ID}.json`)), false);
  await store.save(every5);
  assert.equal((await store.update(ID, (s) => ({ ...s, name: "고침" })))!.name, "고침");
  for (const bad of ["{not json", "[]", "3"]) {
    writeFileSync(path.join(dir, `${ID}.state.json`), bad);
    await assert.rejects(store.state(ID), SyntaxError);
  }
});

type Call = { ctx: { caller: Caller }; a: any };
function fakeOps(answer: (a: any) => Promise<{ status: number; body?: unknown }> = async () => ({ status: 200, body: { text: "답" } })) {
  const made: Call[] = [], sent: Call[] = [], aborted: string[] = [];
  return {
    made, sent, aborted,
    ops: {
      async createSession(ctx: any, a: any) { made.push({ ctx, a }); return { status: 200, body: { id: `s${made.length}` } }; },
      async sendMessage(ctx: any, a: any) { sent.push({ ctx, a }); return answer(a); },
      async abort(_ctx: any, a: any) { aborted.push(a.id); return { status: 200 }; },
    },
  };
}
const admin: Caller = { subject: "root", profiles: [], admin: true, chat: true };
// A long lease that renews (timers on, no ticks): a slow test machine never expires a running lease or makes taking one give up.
function mkScheduler(dir: string, o: { ops: any; resolve?: (s: string) => Promise<Caller | null>; now: () => number; send?: (c: string, t: string) => Promise<void>; audit?: any[]; items?: SchedulerDeps["items"]; lease?: SchedulerDeps["lease"] }) {
  const s = pushed(createScheduler({
    store: scheduleStore(dir), dir, ops: o.ops, users: { resolve: o.resolve ?? (async () => admin) }, items: o.items ?? (async () => null),
    audit: (e) => { o.audit?.push(e); }, ...(o.send ? { send: o.send } : {}), instance: "test", log: (m) => console.error(`scheduler: ${m}`), now: o.now, lease: { ttlMs: 60_000, ...o.lease },
  }));
  s.start(false);
  return s;
}
const pushed = (s: Scheduler) => { made.push(s); return s; };
// In memory: a run leaves busy only after its result is written. Polling the state file instead races its rename on Windows (EPERM).
const settled = (s: Scheduler) => waitFor(() => !s.running(ID), 15_000);

test("관문 둘이 한 폴더를 보아도 한 차례는 한 번만 실행(임대와 다시 읽기)", async () => {
  const dir = tmp(), store = scheduleStore(dir);
  await store.save(every5);
  await store.change(ID, () => armed5(at(10, 0)));
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const f = fakeOps(async () => { await gate; return { status: 200, body: { text: "답" } }; });
  const now = () => at(10, 5, 10);
  const a = mkScheduler(dir, { ops: f.ops, now }), b = mkScheduler(dir, { ops: f.ops, now });
  await Promise.all([a.tick("time"), b.tick("time"), a.tick("time")]);
  await b.tick("time"); // while the run goes on: the slot is taken and the lease held
  release();
  await waitFor(() => !a.running(ID) && !b.running(ID), 15_000);
  await Promise.all([a.tick("time"), b.tick("time")]);
  assert.equal(f.made.length, 1);
  const st = await store.state(ID);
  assert.deepEqual(st.runs.map((r) => [r.ok, r.slot, r.session]), [[true, new Date(at(10, 5)).toISOString(), "s1"]]);
  assert.equal(f.made[0]!.a.name, "아침 요약 2026-12-02 10:05");
  assert.equal(f.sent[0]!.a.message, "{category}/{item} 정리"); // no substitution outside a wiki wake
  await a.stop(); await b.stop();
});

test("주인이 정지됐거나 더는 관리자가 아니면 세션을 만들지 않고 실패로 적음", async () => {
  for (const [who, want] of [[null, "owner account missing or disabled"], [{ subject: "root", profiles: ["p1"], admin: false, chat: true }, "owner is no longer an admin"], [{ subject: "root", profiles: ["p1"], admin: false, chat: false }, "owner account missing or disabled"]] as const) {
    const dir = tmp(), store = scheduleStore(dir), f = fakeOps(), audit: any[] = [];
    await store.save(every5);
    const s = mkScheduler(dir, { ops: f.ops, resolve: async () => who as Caller | null, now: () => at(10, 5, 10), audit });
    await s.runNow(every5);
    await settled(s);
    assert.equal(f.made.length, 0);
    const [r] = (await store.state(ID)).runs;
    assert.deepEqual([r!.ok, r!.error, r!.manual], [false, want, true]);
    assert.deepEqual([audit[0].event, audit[0].status, audit[0].target, audit[0].subject], ["schedule_run", 403, ID, "root"]);
    await s.stop();
  }
});

test("실행은 ops를 거침: 한도 거절은 실패한 실행으로 적고 에이전트 서버에 가지 않음", async () => {
  const e = await mkEnv({ maxActive: [2] });
  const ops = createOps({ nfsRoot: e.nfsRoot, logRoot: e.logRoot, internalToken: TOKEN, keys: e.keys, users: e.users } as any, e.p, groupStore(e.p.sessionGroupsDir));
  const today = new Date().toISOString().slice(0, 10);
  const { mkdirSync } = await import("node:fs");
  mkdirSync(e.p.usageDir, { recursive: true });
  writeFileSync(path.join(e.p.usageDir, `${today.slice(0, 7)}-x.jsonl`), JSON.stringify({ at: `${today}T00:00:00Z`, profile: "p1", sessionId: "s", subject: "root", inputTokens: 5, outputTokens: 5, cost: 0, contextPct: null }) + "\n");
  await writeJson(path.join(e.p.authDir, "limits.json"), { users: { root: { tokens: 10 } } });
  const dir = e.p.schedulesDir, store = scheduleStore(dir);
  await store.save(every5);
  const s = mkScheduler(dir, { ops, now: Date.now });
  const before = e.hitCount();
  await s.runNow(every5);
  await settled(s);
  const [r] = (await store.state(ID)).runs;
  assert.equal(r!.ok, false);
  assert.equal(r!.error, "daily usage limit reached");
  assert.match(r!.session!, /./); // the session was made, the message refused
  assert.equal(e.hitCount() - before, 1); // only the session create reached the agent server
  await s.stop();
});

test("지금 실행: 같은 예약이 돌고 있으면 409, 끝나면 답을 메신저로; 보내기 실패는 sendError", async () => {
  const dir = tmp(), store = scheduleStore(dir);
  const s1 = { ...every5, conversation: "c1" };
  await store.save(s1);
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const f = fakeOps(async () => { await gate; return { status: 200, body: { text: "긴 답" } }; });
  const got: [string, string][] = [];
  let fail = false;
  const s = mkScheduler(dir, { ops: f.ops, now: Date.now, send: async (c, t) => { if (fail) throw new Error("messenger bridge answered 502"); got.push([c, t]); } });
  await s.runNow(s1);
  await assert.rejects(s.runNow(s1), (e: any) => e.statusCode === 409 && e.message === "schedule is running");
  release();
  await settled(s);
  assert.deepEqual(got, [["c1", "긴 답"]]);
  fail = true;
  await s.runNow(s1);
  await settled(s);
  const r = (await store.state(ID)).runs[1]!;
  assert.deepEqual([r.ok, r.sendError], [true, "messenger bridge answered 502"]);
  await s.stop();
});

test("멈춤: 타이머와 임대를 놓고, 끊긴 실행은 보내지도 적지도 않으며 다음 확인이 중단으로 적음", async () => {
  const dir = tmp(), store = scheduleStore(dir), s1 = { ...every5, conversation: "c1" };
  await store.save(s1);
  await store.change(ID, () => armed5(at(10, 0)));
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const f = fakeOps(async () => { await gate; return { status: 200, body: { text: "답" } }; });
  const sent: string[] = [];
  const a = mkScheduler(dir, { ops: f.ops, now: () => at(10, 5, 10), send: async (c) => { sent.push(c); } });
  await a.tick("time");
  assert.ok((await store.state(ID)).running);
  await a.stop();
  await assert.rejects(a.runNow(s1), (e: any) => e.statusCode === 503 && e.message === "gateway is stopping");
  const b = mkScheduler(dir, { ops: f.ops, now: () => at(10, 6) });
  await b.tick("time");
  const st = await store.state(ID);
  assert.equal(st.running, undefined);
  assert.deepEqual(st.runs.map((r) => [r.ok, r.error, r.slot]), [[false, "interrupted", new Date(at(10, 5)).toISOString()]]);
  release();
  await waitFor(() => !a.running(ID)); // the cut-off run ends here, after its lease went back
  assert.equal((await store.state(ID)).runs.length, 1);
  assert.deepEqual(sent, []); // its answer stays in the session
  assert.equal(f.made.length, 1); // the interrupted slot is not run again
  await b.stop();
});

const leaseFiles = (dir: string) => readdirSync(dir).filter((n) => n.startsWith(`${ID}.lease.json.`));
const removeLease = (dir: string) => { for (const n of leaseFiles(dir)) rmSync(path.join(dir, n)); };

// Gated answers, one per session; an abort lets that session's answer through. active: runs inside sendMessage right now.
function gatedOps() {
  const f = fakeOps(), open = new Map<string, () => void>(), count = { active: 0, max: 0 };
  const ops = {
    ...f.ops,
    async sendMessage(ctx: any, a: any) {
      f.sent.push({ ctx, a });
      count.max = Math.max(count.max, ++count.active);
      await new Promise<void>((r) => open.set(a.id, r));
      count.active--;
      return { status: 200, body: { text: `답 ${a.id}` } };
    },
    async abort(ctx: any, a: any) { const r = await f.ops.abort(ctx, a); open.get(a.id)?.(); return r; },
  };
  return { f, ops, open, count };
}

test("실행 중 임대를 잃고 다른 관문이 중단으로 적었으면: 되잡기에 실패하거나 표시가 남의 것이라 세션 차례를 멈추고 보내지도 적지도 않음", async () => {
  for (const other of ["released", "held"] as const) {
    const dir = tmp(), store = scheduleStore(dir), s1 = { ...every5, conversation: "c1" };
    await store.save(s1);
    await store.change(ID, () => armed5(at(10, 0)));
    const g = gatedOps(), sent: string[] = [];
    let renewOpen!: () => void;
    const renewGate = new Promise<void>((r) => { renewOpen = r; });
    // A's renewals wait until B has taken the lease, so the loss is noticed after it, as on a stalled host.
    const a = mkScheduler(dir, { ops: g.ops, now: () => at(10, 5, 10), send: async () => { sent.push("a"); }, lease: { renewMs: 50, renew: async (...x) => { await renewGate; return renewLease(...x); } } });
    const b = mkScheduler(dir, { ops: g.ops, now: () => at(10, 5, 20), send: async () => { sent.push("b"); } });
    await a.tick("time");
    await waitFor(() => g.count.active === 1);
    removeLease(dir); // the lease vanishes mid-run
    await b.tick("time"); // B finds the lease free and records A's tick as interrupted; the slot is taken, so B starts nothing
    assert.deepEqual((await store.state(ID)).runs.map((r) => [r.error, r.slot]), [["interrupted", new Date(at(10, 5)).toISOString()]]);
    if (other === "held") writeFileSync(path.join(dir, `${ID}.lease.json.${Math.max(...leaseFiles(dir).map((n) => Number(n.split(".").pop())))! + 1}`), JSON.stringify({ owner: "other", addr: "x", expiresAt: Date.now() + 60_000 }));
    renewOpen();
    await waitFor(() => !a.running(ID));
    assert.deepEqual(g.f.aborted, ["s1"], other); // the session's turn was stopped
    removeLease(dir);
    const late = mkScheduler(dir, { ops: g.ops, now: () => at(10, 10, 10), send: async () => { sent.push("b"); } });
    await late.tick("time"); // the next tick runs normally
    await waitFor(() => g.open.has("s2"));
    g.open.get("s2")!();
    await waitFor(async () => !late.running(ID) && (await store.state(ID)).runs.length === 2);
    assert.equal(g.count.max, 1, other); // never two runs at once
    assert.deepEqual(sent, ["b"], other); // nothing from the loser
    assert.deepEqual((await store.state(ID)).runs.map((r) => [r.ok, r.error, r.slot]), [[false, "interrupted", new Date(at(10, 5)).toISOString()], [true, undefined, new Date(at(10, 10)).toISOString()]], other);
    await Promise.all([a.stop(), b.stop(), late.stop()]);
  }
});

test("실행 중 임대가 사라졌어도 아무도 가져가지 않았으면 바로 되잡고 보통대로 끝냄", async () => {
  const dir = tmp(), store = scheduleStore(dir), s1 = { ...every5, conversation: "c1" };
  await store.save(s1);
  await store.change(ID, () => armed5(at(10, 0)));
  const g = gatedOps(), sent: string[] = [];
  const a = mkScheduler(dir, { ops: g.ops, now: () => at(10, 5, 10), send: async (_c, t) => { sent.push(t); }, lease: { renewMs: 50 } });
  await a.tick("time");
  await waitFor(() => g.count.active === 1);
  removeLease(dir);
  await waitFor(() => leaseFiles(dir).length > 0); // taken back
  g.open.get("s1")!();
  await waitFor(async () => !a.running(ID) && (await store.state(ID)).runs.length === 1);
  assert.deepEqual(g.f.aborted, []);
  assert.deepEqual(sent, ["답 s1"]);
  assert.deepEqual((await store.state(ID)).runs.map((r) => [r.ok, r.slot]), [[true, new Date(at(10, 5)).toISOString()]]);
  await a.stop();
});

test("실행 기록 파일을 지우면 다음 확인은 지금부터 셈: 방금 실행한 차례를 다시 실행하지 않음", async () => {
  const dir = tmp(), store = scheduleStore(dir), f = fakeOps();
  await store.save(every5);
  await store.change(ID, () => armed5(at(10, 0)));
  let clock = at(10, 5, 10);
  const s = mkScheduler(dir, { ops: f.ops, now: () => clock });
  await s.tick("time");
  await settled(s);
  rmSync(path.join(dir, `${ID}.state.json`)); // what runbook 24 says to do with a broken file
  clock = at(10, 6);
  await s.tick("time");
  assert.equal(f.made.length, 1);
  assert.deepEqual(await store.state(ID), { runs: [], armedAt: every5.armedAt, slot: at(10, 5) });
  clock = at(10, 10, 10);
  await s.tick("time");
  await settled(s);
  assert.equal(f.made.length, 2);
  assert.deepEqual((await store.state(ID)).runs.map((r) => [r.slot, r.missed]), [[new Date(at(10, 10)).toISOString(), undefined]]);
  await s.stop();
});

test("위키 깨움: 실행한 세션이 그 항목 위키를 고쳐도 그 시각을 본 것으로 적어 다시 깨우지 않음", async () => {
  const dir = tmp(), store = scheduleStore(dir), wiki = sched({ kind: "wiki", category: "docs" }, at(10, 0));
  await store.save(wiki);
  await store.change(ID, () => ({ armedAt: wiki.armedAt, seen: { a: 100 }, last: {}, runs: [] }));
  const items = { a: 100 };
  const f = fakeOps(async () => { items.a = 500; return { status: 200, body: { text: "답" } }; }); // the session writes item a's wiki
  let clock = at(10, 1);
  const s = mkScheduler(dir, { ops: f.ops, now: () => clock, items: async () => ({ ...items }) });
  items.a = 200; // the structurer updated item a
  await s.tick("wiki");
  clock = at(10, 2);
  await s.tick("wiki");
  await settled(s);
  assert.equal(f.made.length, 1);
  assert.equal((await store.state(ID)).seen!.a, 500);
  for (const t of [at(10, 3), at(10, 4), at(10, 2) + ITEM_GAP_MS + 60_000, at(10, 2) + ITEM_GAP_MS + 120_000]) { clock = t; await s.tick("wiki"); }
  assert.equal(f.made.length, 1); // past the 10-minute floor too: its own write is not a new version
  await s.stop();
});

test("위키 깨움: 주인이 관리자가 아니면 그 카테고리 목록을 읽지 않음", async () => {
  const dir = tmp(), store = scheduleStore(dir), wiki = sched({ kind: "wiki", category: "docs" }, at(10, 0));
  await store.save(wiki);
  let listed = 0, isAdmin = false;
  const s = mkScheduler(dir, { ops: fakeOps().ops, now: () => at(10, 1), resolve: async () => ({ ...admin, admin: isAdmin }), items: async () => { listed++; return { a: 1 }; } });
  await s.tick("wiki");
  assert.equal(listed, 0);
  await s.runNow(wiki, "a"); // fails on the owner check; its end reads no listing either
  await settled(s);
  assert.equal((await store.state(ID)).runs[0]!.error, "owner is no longer an admin");
  assert.equal(listed, 0);
  isAdmin = true;
  await s.tick("wiki");
  assert.equal(listed, 1);
  await s.stop();
});

test("due 위키: 일찍 정렬되는 항목이 늘 바뀌어도 모든 항목이 돌아가며 실행(이름순으로 첫 항목만 고르던 굶김)", () => {
  // a–h change every 3 minutes, a run takes 2 minutes, 3 hours, a check every minute (measured: a–d ran 15 times each, e–h never)
  const names = ["a", "b", "c", "d", "e", "f", "g", "h"], T = at(10, 0), MIN = 60_000;
  let st: ScheduleState = { armedAt: wikiS.armedAt, seen: {}, last: {}, runs: [] };
  let busyUntil = 0, token = 0, cur: { item: string; token: string } | null = null;
  const count: Record<string, number> = Object.fromEntries(names.map((n) => [n, 0]));
  for (let t = 1; t <= 180; t++) {
    const now = T + t * MIN, m = T + Math.floor(t / 3) * 3 * MIN, items = Object.fromEntries(names.map((n) => [n, m]));
    if (cur && now >= busyUntil) { st = finish(st, cur.token, { ok: true }, { item: cur.item, mtime: m })!; cur = null; }
    const r = due(wikiS, st, now, { running: !!cur, items });
    st = r.state;
    if (r.run && "mtime" in r.run) { const item = r.run.item, tk = String(++token); cur = { item, token: tk }; st = begin(st, r.run, tk, now)!; busyUntil = now + 2 * MIN; count[item]!++; }
  }
  assert.ok(names.every((n) => count[n]! > 0), JSON.stringify(count));
  const c = Object.values(count);
  assert.ok(Math.max(...c) - Math.min(...c) <= 1, JSON.stringify(count));
});

test("due 위키: 가장 오래 전에 실행한 항목을 먼저(실행한 적 없는 항목이 첫째, 같으면 이름순)", () => {
  const last = { a: { m: 200, at: at(10, 2) }, b: { m: 200, at: at(10, 2) }, c: { m: 200, at: at(10, 2) } }, items = { a: 200, b: 200, c: 200 };
  const run = (ran: Record<string, number>) => due(wikiS, wst({ seen: {}, ran, last }), at(10, 30), { running: false, items }).run;
  assert.deepEqual(run({ a: at(10, 1), b: at(10, 0) }), { item: "c", mtime: 200 }); // c never ran
  assert.deepEqual(run({ a: at(10, 1), b: at(10, 0), c: at(10, 2) }), { item: "b", mtime: 200 });
  assert.deepEqual(run({}), { item: "a", mtime: 200 });
});

test("지금 실행은 위키 시각을 본 것으로 적지 않음: 그 앞의 아직 가라앉지 않은 갱신이 뒤에 깨움", async () => {
  const dir = tmp(), store = scheduleStore(dir), wiki = sched({ kind: "wiki", category: "docs" }, at(10, 0));
  await store.save(wiki);
  await store.change(ID, () => ({ armedAt: wiki.armedAt, seen: { a: 100 }, last: {}, runs: [] }));
  const f = fakeOps();
  let clock = at(10, 1);
  const s = mkScheduler(dir, { ops: f.ops, now: () => clock, items: async () => ({ a: 200 }) });
  await s.tick("wiki"); // first sight of 200
  await s.runNow(wiki, "a");
  await settled(s);
  assert.equal(f.made.length, 1);
  const st = await store.state(ID);
  assert.equal(st.seen!.a, 100); // the manual run took no version
  assert.equal(st.runs[0]!.manual, true);
  clock = at(10, 1) + ITEM_GAP_MS + 60_000;
  await s.tick("wiki");
  await settled(s);
  assert.equal(f.made.length, 2);
  assert.equal((await store.state(ID)).seen!.a, 200);
  await s.stop();
});

test("멈춤이 시작되면 임대를 기다리던 차례는 표시도 세션도 만들지 않고 임대를 돌려줌", async () => {
  const dir = tmp(), store = scheduleStore(dir), s1 = every5;
  await store.save(s1);
  await store.change(ID, () => armed5(at(10, 0)));
  const f = fakeOps();
  const s = mkScheduler(dir, { ops: f.ops, now: () => at(10, 5, 10) });
  const started = s.runNow(s1).then(() => "started", (e) => e.statusCode); // awaiting the lease when stop() begins
  await s.stop();
  assert.equal(await started, 409);
  assert.equal(f.made.length, 0);
  const st = await store.state(ID);
  assert.deepEqual([st.running, st.slot, st.runs], [undefined, at(10, 0), []]);
  assert.equal(await readLease(path.join(dir, `${ID}.lease.json`)), null); // the lease went back
});
