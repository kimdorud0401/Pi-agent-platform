import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { AgentAdapter, AgentHandle, StartSpec } from "../../src/agent-server/adapter.ts";
import { buildAgentServer } from "../../src/agent-server/http.ts";
import { ModelError } from "../../src/agent-server/pi-adapter.ts";
import { ATTACH_MAX, SessionManager, type AttachEvent } from "../../src/agent-server/session-manager.ts";
import { paths } from "../../src/shared/paths.ts";
import type { AgentEvent } from "../../src/shared/types.ts";

// A scripted agent: every send waits for the test, which emits events and ends it (finish, fail, or the process dies).
type Turn = { emit: (e: AgentEvent) => void; finish: (text: string) => void; fail: (e: Error) => void };
const turns: Turn[] = [];
class Scripted implements AgentHandle {
  private exitCbs: (() => void)[] = [];
  private reject?: (e: Error) => void;
  send(_m: string, onEvent: (e: AgentEvent) => void): Promise<string> {
    return new Promise((finish, fail) => { this.reject = fail; turns.push({ emit: onEvent, finish, fail }); });
  }
  async abort() { this.reject?.(new ModelError("run aborted")); }
  async history() { return []; }
  async stop() { this.die(); }
  onExit(cb: () => void) { this.exitCbs.push(cb); }
  die() { for (const cb of this.exitCbs.splice(0)) cb(); this.reject?.(new Error("agent process exited")); }
}
const handles: Scripted[] = [];
let gate: Promise<void> | undefined; // a process start waits for it
const specs: StartSpec[] = []; // every start's spec, for the session tools it carries (ask_user)
const adapter: AgentAdapter = { start: async (s) => { specs.push(s); await gate; const h = new Scripted(); handles.push(h); return h; } };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(get: () => T | undefined, ms = 5000): Promise<T> {
  for (const end = Date.now() + ms; ; await sleep(5)) {
    const v = get();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error("timeout");
  }
}
const reached = (n: number) => until(() => turns[n - 1]); // the n-th send since the file started reached the agent

const root = mkdtempSync(path.join(tmpdir(), "turn-log-test-"));
const p = paths(path.join(root, "nfs"), path.join(root, "logs"));
mkdirSync(path.join(p.profileDir("p1"), "agent"), { recursive: true });
writeFileSync(path.join(p.profileDir("p1"), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1", model: "internal/fake" }));
const managers: SessionManager[] = [];
const mk = async (serverId: string) => {
  const m = new SessionManager({
    nfsRoot: path.join(root, "nfs"), logRoot: path.join(root, "logs"), serverId, addr: `${serverId}:1`, maxActive: 50, extraPathRoots: [],
    localRunDir: path.join(root, `local-${serverId}`), adapters: { pi: adapter }, cliPathFor: () => "unused", leaseTtlMs: 3000, renewMs: 300,
  });
  managers.push(m);
  await m.start();
  return m;
};
const m = await mk("s1");
after(async () => { for (const x of managers) await x.stop().catch(() => {}); rmSync(root, { recursive: true, force: true }); });
const session = async (mgr = m) => (await mgr.create({ profile: "p1", owner: "u" })).id;
// Attaches and collects; `ended` resolves on end with whether the session still ran at that moment.
function watch(mgr: SessionManager, id: string) {
  const got: AttachEvent[] = [];
  let fire!: (running: boolean) => void;
  const ended = new Promise<boolean>((r) => (fire = r));
  const off = mgr.attach("p1", id, (e) => { got.push(e); if (e.type === "end") fire(mgr.running("p1", id)); });
  return { got, ended, off };
}

test("턴 기록: 턴이 없으면 null, 연속 글은 합쳐 다시 보내고 그 뒤는 오는 대로, 끝나면 end(이미 running false)", async () => {
  const id = await session();
  assert.equal(m.attach("p1", id, () => {}), null);
  const live: AgentEvent[] = [];
  const run = m.send("p1", id, "q", { onEvent: (e) => live.push(e) });
  const t = await reached(turns.length + 1);
  t.emit({ type: "text", delta: "a" });
  t.emit({ type: "text", delta: "b" });
  t.emit({ type: "tool_start", name: "read", args: { path: "x" } });
  t.emit({ type: "tool_end", name: "read", ok: false, error: "boom" });
  t.emit({ type: "text", delta: "c" });
  const w = watch(m, id), quiet = watch(m, id);
  quiet.off!();
  assert.deepEqual(w.got, [{ type: "text", delta: "ab" }, { type: "tool_start", name: "read", args: { path: "x" } }, { type: "tool_end", name: "read", ok: false, error: "boom" }, { type: "text", delta: "c" }]);
  t.emit({ type: "text", delta: "d" });
  t.emit({ type: "done", text: "abcd" }); // never on this stream
  t.finish("abcd");
  await run;
  assert.equal(await w.ended, false);
  assert.deepEqual(w.got.slice(4), [{ type: "text", delta: "d" }, { type: "end" }]);
  assert.equal(quiet.got.length, 4); // unsubscribed after the replay
  assert.deepEqual(live.filter((e) => e.type === "text").map((e) => (e as { delta: string }).delta), ["a", "b", "c", "d"]); // the caller's events stay as sent
  assert.equal(m.attach("p1", id, () => {}), null);
});

test("턴 기록: 긴 도구 인자는 기록에서만 2만 자로 자르고, 2 MiB를 넘으면 앞을 버리고 gap", async () => {
  const id = await session();
  const run = m.send("p1", id, "q");
  const t = await reached(turns.length + 1);
  const first = watch(m, id);
  const big = { s: "x".repeat(30_000) };
  t.emit({ type: "tool_start", name: "t0", args: big });
  assert.deepEqual(first.got, [{ type: "tool_start", name: "t0", args: big }]); // live: unchanged
  const cut = watch(m, id).got[0] as { args: string };
  assert.equal(typeof cut.args, "string");
  assert.equal(cut.args.length, 20_001);
  assert.ok(cut.args.startsWith('{"s":"xxx') && cut.args.endsWith("…"));
  for (let i = 1; i < 120; i++) t.emit({ type: "tool_start", name: `t${i}`, args: big });
  const after = watch(m, id).got;
  assert.deepEqual(after[0], { type: "gap" });
  assert.equal((after.at(-1) as { name: string }).name, "t119");
  assert.ok(after.slice(1).reduce((n, e) => n + Buffer.byteLength(JSON.stringify(e)), 0) <= 2 * 1024 * 1024);
  const long = "y".repeat(3 * 1024 * 1024 - 1) + "z";
  t.emit({ type: "text", delta: long }); // one answer longer than the cap: only its tail stays
  const tail = watch(m, id).got;
  assert.deepEqual(tail[0], { type: "gap" });
  assert.equal(tail.length, 2);
  const d = (tail[1] as { delta: string }).delta;
  assert.ok(d.endsWith("z") && d.length < long.length && d.length > 0);
  t.finish("x");
  await run;
});

test("턴 기록: 실패, 중단, 프로세스 종료, 세션 삭제 모두 end를 보내고 기록을 지운다", async () => {
  const id = await session();
  for (const [name, end] of [
    ["fail", (t: Turn) => t.fail(new ModelError("model returned no answer"))],
    ["abort", () => void m.abort("p1", id)],
    ["exit", () => handles.at(-1)!.die()],
  ] as const) {
    const run = m.send("p1", id, name);
    const t = await reached(turns.length + 1);
    t.emit({ type: "text", delta: name });
    const w = watch(m, id);
    assert.deepEqual(w.got, [{ type: "text", delta: name }], name);
    end(t);
    await run.catch(() => {});
    assert.equal(await w.ended, false, name);
    assert.equal(m.attach("p1", id, () => {}), null, name);
  }
  const run = m.send("p1", id, "del");
  run.catch(() => {}); // it fails while remove() is awaited
  await reached(turns.length + 1);
  const w = watch(m, id);
  await m.remove("p1", id);
  await run.catch(() => {});
  assert.equal(await w.ended, false);
  assert.equal((m as any).turns.size, 0); // the log is freed (attach alone would be null for a stopped session)
});

test("턴 기록: 사건이 없는 턴(프로세스가 뜨는 중)에도 붙고, 시작하면 그 턴의 사건이 이어 온다", async () => {
  let open!: () => void;
  gate = new Promise((r) => (open = r));
  try {
    const fresh = await session();
    const run = m.send("p1", fresh, "q");
    const w = watch(m, fresh);
    assert.ok(w.off);
    assert.deepEqual(w.got, []);
    const n = turns.length;
    open();
    const t = await reached(n + 1);
    t.emit({ type: "text", delta: "hi" });
    assert.deepEqual(w.got, [{ type: "text", delta: "hi" }]);
    t.finish("hi");
    await run;
    assert.equal(await w.ended, false);
  } finally { open(); gate = undefined; }
});

test("턴 기록: 줄 선 다음 턴은 앞 턴의 end 뒤에 다시 붙어 받는다. 시작하지 못한 send도 end", async () => {
  const id = await session();
  const a = m.send("p1", id, "a");
  const ta = await reached(turns.length + 1);
  const b = m.send("p1", id, "b");
  ta.emit({ type: "text", delta: "A" });
  const w = watch(m, id);
  const n = turns.length;
  ta.finish("A");
  assert.equal(await w.ended, true); // b still queued or running
  await a;
  const tb = await reached(n + 1);
  const w2 = watch(m, id);
  tb.emit({ type: "text", delta: "B" });
  assert.deepEqual(w2.got, [{ type: "text", delta: "B" }]);
  tb.finish("B");
  await b;
  assert.equal(await w2.ended, false);
  assert.deepEqual(w.got, [{ type: "text", delta: "A" }, { type: "end" }]);

  const missing = m.send("p1", "missing", "x");
  const w3 = watch(m, "missing");
  await missing.catch(() => {});
  assert.equal(await w3.ended, false);
});

test("턴 기록: 서버를 멈추면 붙은 클라이언트가 end를 받는다", async () => {
  const m2 = await mk("s2");
  const id = await session(m2);
  const run = m2.send("p1", id, "q");
  run.catch(() => {});
  await reached(turns.length + 1);
  const w = watch(m2, id);
  await m2.stop();
  await run.catch(() => {});
  assert.equal(await w.ended, false);
});

test("턴 기록: 한 턴에 붙는 클라이언트는 32개까지, 하나 더는 null(204), 하나가 떠나면 다시 자리가 난다", async () => {
  assert.equal(ATTACH_MAX, 32);
  const id = await session();
  const run = m.send("p1", id, "q");
  const t = await reached(turns.length + 1);
  t.emit({ type: "text", delta: "a" });
  const ws = Array.from({ length: ATTACH_MAX }, () => watch(m, id));
  assert.ok(ws.every((w) => w.off));
  let replayed = 0;
  assert.equal(m.attach("p1", id, () => { replayed++; }), null);
  assert.equal(replayed, 0); // refused before any replay
  ws[0]!.off!();
  const again = watch(m, id);
  assert.ok(again.off);
  assert.deepEqual(again.got, [{ type: "text", delta: "a" }]);
  t.finish("a");
  await run;
  assert.equal(await again.ended, false);
  assert.ok(ws.slice(1).every((w) => w.got.at(-1)?.type === "end"));
});

// The ask_user handler of the process that runs session `id` (its last start), bound to a turn's event sink.
const askOf = (id: string, t: { emit: (e: AgentEvent) => void }) => {
  const a = specs.findLast((s) => s.sessionId === id)!.askUser!;
  return { offered: a.offered, ask: (args: object, signal = new AbortController().signal) => a.handle(args as Record<string, unknown>, signal, t.emit) };
};
const APPROVAL = { kind: "approval", title: "지웁니다", rows: [{ name: "폴더", value: "/tmp" }] };

test("확인 카드: cards를 밝힌 턴의 카드는 사건 기록·붙는 스트림·상태에 실리고, 답 경로가 닫는다", async () => {
  const id = await session();
  const app = buildAgentServer(m, "tok");
  const H = { "x-internal-token": "tok" };
  try {
    const live: AgentEvent[] = [];
    const run = m.send("p1", id, "q", { cards: true, onEvent: (e) => live.push(e) });
    const t = await reached(turns.length + 1);
    const { offered, ask } = askOf(id, t);
    assert.equal(offered(), true);
    t.emit({ type: "tool_start", name: "ask_user", args: APPROVAL });
    const result = ask(APPROVAL);
    const open = live.at(-1) as Extract<AgentEvent, { type: "card" }> & { state: "open" };
    assert.equal(open.state, "open");
    assert.deepEqual(watch(m, id).got, [{ type: "tool_start", name: "ask_user", args: APPROVAL }, open]); // a client attaching later gets it
    const status = (await app.inject({ method: "GET", url: `/internal/sessions/p1/${id}`, headers: H })).json();
    assert.deepEqual([status.running, status.card], [true, open]);
    const w = watch(m, id);
    const ans = await app.inject({ method: "POST", url: `/internal/sessions/p1/${id}/card`, headers: H, payload: { id: open.id, approve: true } });
    assert.equal(ans.statusCode, 204);
    assert.equal(await result, '{"outcome":"approved"}');
    assert.deepEqual(w.got.at(-1), { type: "card", id: open.id, state: "approved" }); // the closing went out before the 204
    const again = await app.inject({ method: "POST", url: `/internal/sessions/p1/${id}/card`, headers: H, payload: { id: open.id, approve: true } });
    assert.deepEqual([again.statusCode, again.json()], [409, { error: "card already answered" }]);
    assert.equal("card" in (await app.inject({ method: "GET", url: `/internal/sessions/p1/${id}`, headers: H })).json(), false);
    t.finish("done");
    await run;
    const late = await app.inject({ method: "POST", url: `/internal/sessions/p1/${id}/card`, headers: H, payload: { id: open.id, approve: true } });
    assert.deepEqual([late.statusCode, late.json()], [404, { error: "card not found" }]); // the turn is over
  } finally { await app.close(); }
});

test("확인 카드: 밝히지 않은 턴은 도구를 끄고, 그래도 부르면 오류 결과; 다음 턴의 밝힘은 그 턴의 것", async () => {
  const id = await session();
  const run = m.send("p1", id, "plain");
  const t = await reached(turns.length + 1);
  const { offered, ask } = askOf(id, t);
  assert.equal(offered(), false);
  await assert.rejects(ask(APPROVAL), { message: "confirmation cards are not available in this conversation" });
  const k = turns.length;
  const next = m.send("p1", id, "with cards", { cards: true }); // queued behind the plain turn
  t.finish("x");
  await run;
  const t2 = await reached(k + 1);
  assert.equal(offered(), true);
  t2.finish("y");
  await next;
  assert.equal(offered(), false); // no turn: nothing offered
});

test("확인 카드: 기다리는 동안 중단하면 카드는 cancelled로 닫히고 기록에 남는다", async () => {
  const id = await session();
  const live: AgentEvent[] = [];
  const run = m.send("p1", id, "q", { cards: true, onEvent: (e) => live.push(e) });
  const t = await reached(turns.length + 1);
  const ctl = new AbortController();
  const result = askOf(id, t).ask(APPROVAL, ctl.signal);
  const w = watch(m, id);
  ctl.abort(); // what the adapter does on abort, process exit, deletion or server stop
  await assert.rejects(result, { message: "cancelled" });
  assert.deepEqual((w.got.at(-1) as { state: string }).state, "cancelled");
  assert.equal(m.pendingCard("p1", id), undefined);
  t.finish("x");
  await run;
  assert.deepEqual(live.filter((e) => e.type === "card").map((e) => (e as { state: string }).state), ["open", "cancelled"]);
});
