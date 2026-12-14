import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { AgentAdapter, AgentHandle, StartSpec, TurnUsage } from "../../src/agent-server/adapter.ts";
import { ModelError } from "../../src/agent-server/pi-adapter.ts";
import { AgentCrashedError, ResponseFormatError, SessionRunner, SUMMARY_MAX_BYTES, TimeoutError, _internals } from "../../src/agent-server/session-runner.ts";
import type { Profile } from "../../src/shared/profile.ts";
import type { AgentEvent } from "../../src/shared/types.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// session-runner unrefs its timers and hang() never settles, so on Linux the event loop would empty mid-test; a real server keeps it alive.
let keepAlive: NodeJS.Timeout;
before(() => { keepAlive = setInterval(() => {}, 1000); });
after(() => clearInterval(keepAlive));

class FakeHandle implements AgentHandle {
  agent: FakeAgent;
  exitCbs: Array<() => void> = [];
  stopped = false;
  exitDetail?: string;
  aborts = 0;
  abortFails = false;
  abortKeepsHanging = false;
  emit: (e: AgentEvent) => void = () => {}; // the running send's event sink
  private hangReject?: (e: Error) => void;
  constructor(agent: FakeAgent) { this.agent = agent; }
  async send(message: string, onEvent: (e: AgentEvent) => void): Promise<string> {
    const a = this.agent;
    a.messages.push(message);
    this.emit = onEvent;
    a.running++;
    a.maxRunning = Math.max(a.maxRunning, a.running);
    try {
      onEvent({ type: "text", delta: "x" });
      return await a.script(message, this);
    } finally {
      a.running--;
    }
  }
  hang(): Promise<string> { return new Promise((_, rej) => (this.hangReject = rej)); }
  async abort() {
    this.aborts++;
    if (this.abortFails) throw new Error("abort failed");
    if (!this.abortKeepsHanging) this.hangReject?.(new ModelError("run aborted"));
  }
  async history() { return [{ role: "user" }]; }
  grace: number | undefined = -1;
  async stop(graceMs?: number) { this.grace = graceMs; this.stopped = true; this.crash(); } // killing the process fires onExit and fails the in-flight send
  onExit(cb: () => void) { this.exitCbs.push(cb); }
  crash() {
    this.exitCbs.forEach((cb) => cb());
    this.hangReject?.(new Error("agent process exited (code 1)"));
  }
}
class FakeAgent implements AgentAdapter {
  starts = 0;
  messages: string[] = [];
  running = 0;
  maxRunning = 0;
  handles: FakeHandle[] = [];
  script: (message: string, h: FakeHandle) => Promise<string> | string = () => "ok";
  startDelay = 0;
  failNextStart = false;
  usage?: () => Promise<TurnUsage | null>; // when set, handles get a usage() method
  async start(_spec: StartSpec) {
    this.starts++;
    if (this.startDelay) await sleep(this.startDelay);
    if (this.failNextStart) { this.failNextStart = false; throw new Error("spawn failed"); }
    const h = new FakeHandle(this);
    if (this.usage) (h as AgentHandle).usage = this.usage;
    this.handles.push(h);
    return h;
  }
  async fork() {}
}

const mkProfile = (over: Partial<Profile> = {}): Profile => ({
  name: "p", agent: "pi", runtimeVersion: "1", model: "m", tools: ["read"], isolation: "account",
  allowShellWithoutContainer: false, attachLotSummary: true, piContextFiles: true, piMcp: true, piExtensions: true, mcpTools: [], extraPaths: [], allowSessionPaths: false, codePullRequests: false, sessionWorkspace: false, codeRepos: [], scripts: [], extensions: [], skills: [], free: false, confirmCards: true, orchestrate: false, subscriptionRefs: [], env: {}, pathDirs: [], idleTimeoutSec: 600, agentDir: "a", ...over,
});
const spec = (profile: Profile): StartSpec => ({
  profile, cliPath: "c", agentDir: "a", sessionDir: "s", sessionId: "s1", cwd: ".", allowedRoots: [], guardPath: "g",
});
function setup(over: Partial<Profile> = {}) {
  const agent = new FakeAgent();
  const calls = { idle: 0, active: 0, log: [] as string[] };
  // like the real session manager, reload the profile (fresh schema object) on every start
  const runner = new SessionRunner(agent, async () => spec(mkProfile({ ...over, ...(over.responseSchema ? { responseSchema: structuredClone(over.responseSchema) } : {}) })), {
    onIdle: () => { calls.idle++; calls.log.push("idle"); },
    onActive: () => { calls.active++; calls.log.push("active"); },
  });
  return { agent, runner, calls };
}
const schema = { type: "object", properties: { n: { type: "number" } }, required: ["n"] };

test("동시에 보낸 세 요청이 순서대로 하나씩 처리됨", async () => {
  const { agent, runner } = setup();
  agent.script = async (m) => { await sleep(10); return "re:" + m; };
  const rs = await Promise.all(["a", "b", "c"].map((m) => runner.send(m)));
  assert.deepEqual(rs.map((r) => r.text), ["re:a", "re:b", "re:c"]);
  assert.deepEqual(agent.messages, ["a", "b", "c"]);
  assert.equal(agent.maxRunning, 1);
  assert.equal(agent.starts, 1);
  await runner.stop();
});

test("noWait: 일이 있는 세션은 줄을 서지 않고 바로 409, 쉬는 세션은 그대로 처리", async () => {
  const { agent, runner } = setup();
  agent.script = async (m) => { await sleep(30); return "re:" + m; };
  const first = runner.send("a");
  await assert.rejects(runner.send("b", { noWait: true }), (e: any) => e.statusCode === 409 && /session is busy/.test(e.message));
  await assert.rejects(runner.history(true), (e: any) => e.statusCode === 409);
  assert.equal((await first).text, "re:a");
  assert.equal((await runner.send("c", { noWait: true })).text, "re:c");
  assert.deepEqual(await runner.history(true), [{ role: "user" }]);
  assert.deepEqual(agent.messages, ["a", "c"]);
  await runner.stop();
});

test("쉬면 프로세스를 내리고 onIdle 호출", async () => {
  const { agent, runner, calls } = setup({ idleTimeoutSec: 0.05 });
  await runner.send("hi");
  assert.equal(runner.active, true);
  assert.equal(calls.active, 1);
  await sleep(150);
  assert.equal(runner.active, false);
  assert.equal(agent.handles[0].stopped, true);
  assert.equal(calls.idle, 1);
});

test("내려간 뒤 다음 요청에 다시 뜸", async () => {
  const { agent, runner } = setup({ idleTimeoutSec: 0.05 });
  await runner.send("1");
  await sleep(150);
  await runner.send("2");
  assert.equal(agent.starts, 2);
  await runner.stop();
});

test("새 요청이 오면 쉬는 타이머가 취소됨", async () => {
  const { runner, calls } = setup({ idleTimeoutSec: 0.1 });
  await runner.send("1");
  await sleep(60);
  await runner.send("2");
  await sleep(60);
  assert.equal(calls.idle, 0);
  assert.equal(runner.active, true);
  await runner.stop();
});

test("요약 파일이 있으면 앞에 붙임", async () => {
  const { agent, runner } = setup();
  const f = path.join(mkdtempSync(path.join(tmpdir(), "sr-")), "summary.md");
  writeFileSync(f, "S");
  await runner.send("hi", { summaryFile: f });
  assert.equal(agent.messages[0], "[lot 현황 요약]\nS\n\n[요청]\nhi");
  await runner.stop();
});

test("요약 파일은 앞 SUMMARY_MAX_BYTES만 붙임", async () => {
  const { agent, runner } = setup();
  const f = path.join(mkdtempSync(path.join(tmpdir(), "sr-")), "overview.md");
  writeFileSync(f, "a".repeat(SUMMARY_MAX_BYTES) + "TAIL");
  await runner.send("hi", { summaryFile: f });
  assert.equal(agent.messages[0], "[lot 현황 요약]\n" + "a".repeat(SUMMARY_MAX_BYTES) + "\n\n[요청]\nhi");
  await runner.stop();
});

test("요약 파일이 없으면 메시지만", async () => {
  const { agent, runner } = setup();
  await runner.send("hi", { summaryFile: path.join(tmpdir(), "no-such-dir-xyz", "summary.md") });
  assert.equal(agent.messages[0], "hi");
  await runner.stop();
});

test("요약 파일 읽기 오류가 ENOENT가 아니면 전파됨", async () => {
  const { agent, runner } = setup();
  // a directory path gives EISDIR, not ENOENT
  await assert.rejects(runner.send("hi", { summaryFile: tmpdir() }), (e: any) => e.code === "EISDIR");
  assert.equal(agent.messages.length, 0);
  await runner.stop();
});

test("형식이 맞으면 structured 반환", async () => {
  const { agent, runner } = setup({ responseSchema: schema });
  agent.script = () => '{"n": 3}';
  assert.deepEqual(await runner.send("q"), { text: '{"n": 3}', structured: { n: 3 } });
  agent.script = () => 'here:\n```json\n{"n": 4}\n```\n';
  assert.deepEqual((await runner.send("q")).structured, { n: 4 });
  await runner.stop();
});

test("형식이 틀리면 한 번 다시 시키고, 맞으면 성공", async () => {
  const { agent, runner } = setup({ responseSchema: schema });
  let n = 0;
  agent.script = () => (n++ === 0 ? "not json" : '{"n": 1}');
  const r = await runner.send("q");
  assert.deepEqual(r.structured, { n: 1 });
  assert.equal(agent.messages.length, 2);
  assert.equal(agent.messages[1], "응답이 정해진 형식에 맞지 않습니다. 다음 JSON Schema에 맞는 JSON만 다시 답하세요: " + JSON.stringify(schema));
  await runner.stop();
});

test("두 번 틀리면 502와 raw", async () => {
  const { agent, runner } = setup({ responseSchema: schema });
  let n = 0;
  agent.script = () => (n++ === 0 ? '{"n": "x"}' : '{"m": 1}');
  await assert.rejects(runner.send("q"), (e: any) => e instanceof ResponseFormatError && e.statusCode === 502 && e.raw === '{"m": 1}');
  assert.equal(agent.messages.length, 2);
  await runner.stop();
});

test("시간 초과면 abort 후 504, 다음 요청은 처리됨", async () => {
  const { agent, runner } = setup();
  agent.script = (m, h) => (m === "slow" ? h.hang() : "ok:" + m);
  const slow = runner.send("slow", { timeoutSec: 0.05 });
  const next = runner.send("next");
  // adapter rejects with ModelError after abort; the caller must still see TimeoutError
  await assert.rejects(slow, (e: any) => e instanceof TimeoutError && e.statusCode === 504);
  assert.equal(agent.handles[0].aborts, 1);
  assert.equal((await next).text, "ok:next");
  assert.equal(agent.starts, 1);
  await runner.stop();
});

test("시간은 대기열 대기 시간을 포함하지 않음", async () => {
  const { agent, runner } = setup();
  agent.script = async (m) => { await sleep(80); return m; };
  const first = runner.send("a");
  const second = runner.send("b", { timeoutSec: 0.12 });
  assert.equal((await first).text, "a");
  assert.equal((await second).text, "b");
  await runner.stop();
});

test("abort가 실패하면 프로세스를 내리고 다음 요청은 새로 뜸", async () => {
  const { agent, runner } = setup();
  agent.script = (m, h) => {
    if (m === "slow") { h.abortFails = true; return h.hang(); }
    return "ok";
  };
  await assert.rejects(runner.send("slow", { timeoutSec: 0.05 }), TimeoutError);
  assert.equal(agent.handles[0].stopped, true);
  assert.equal(runner.active, false);
  assert.equal((await runner.send("next")).text, "ok");
  assert.equal(agent.starts, 2);
  await runner.stop();
});

test("프로세스가 죽으면 502, 다음 요청은 다시 떠서 성공", async () => {
  const { agent, runner } = setup();
  agent.script = (m, h) => {
    if (m === "die") { setTimeout(() => { h.exitDetail = "exit code 9"; h.crash(); }, 10); return h.hang(); }
    return "ok";
  };
  await assert.rejects(runner.send("die"), (e: any) => e instanceof AgentCrashedError && e.statusCode === 502 && (e as any).internalDetail === "exit code 9" && !JSON.stringify(e).includes("exit code 9") && !Object.keys(e).includes("internalDetail")); // not an own enumerable property: the logger writes it once, beside err
  assert.equal(runner.active, false);
  assert.equal((await runner.send("again")).text, "ok");
  assert.equal(agent.starts, 2);
  await runner.stop();
});

test("onEvent가 던져도 요청이 끝까지 처리됨", async () => {
  const { runner } = setup();
  let seen = 0;
  const r = await runner.send("hi", { onEvent: () => { seen++; throw new Error("client gone"); } });
  assert.equal(r.text, "ok");
  assert.ok(seen > 0);
  assert.equal((await runner.send("next")).text, "ok");
  await runner.stop();
});

test("runBetweenTurns는 진행 중 요청이 끝난 뒤 실행됨", async () => {
  const { agent, runner } = setup();
  const order: string[] = [];
  agent.script = async () => { await sleep(30); order.push("send-done"); return "ok"; };
  const s = runner.send("a");
  const b = runner.runBetweenTurns(async () => { order.push("between"); assert.equal(agent.running, 0); return 42; });
  const s2 = runner.send("c");
  assert.equal(await b, 42);
  await Promise.all([s, s2]);
  assert.deepEqual(order, ["send-done", "between", "send-done"]);
  await runner.stop();
});

test("runBetweenTurns 오류는 호출자에게 전달되고 대기열은 계속됨", async () => {
  const { agent, runner } = setup();
  await assert.rejects(runner.runBetweenTurns(async () => { throw new Error("copy failed"); }), /copy failed/);
  assert.equal(agent.starts, 0);
  assert.equal(runner.active, false);
  assert.equal((await runner.send("hi")).text, "ok");
  await runner.stop();
});

test("history는 프로세스를 띄워 읽음", async () => {
  const { agent, runner } = setup();
  assert.deepEqual(await runner.history(), [{ role: "user" }]);
  assert.equal(agent.starts, 1);
  await runner.stop();
});

test("abort는 진행 중 요청을 중단하고, 없으면 바로 끝남", async () => {
  const { agent, runner } = setup();
  await runner.abort();
  agent.script = (_m, h) => h.hang();
  const p = runner.send("slow");
  await sleep(20);
  await runner.abort();
  await assert.rejects(p, ModelError);
  await runner.stop();
});

// Holds every start of `agent` until open(); started resolves when the first start begins.
function gateStart(agent: FakeAgent) {
  let open!: () => void, began!: () => void;
  const gate = new Promise<void>((r) => (open = r)), started = new Promise<void>((r) => (began = r));
  const start = agent.start.bind(agent);
  agent.start = async (s) => { began(); await gate; return start(s); };
  return { open, started };
}

test("프로세스가 뜨는 중에 누른 abort: 다 뜬 뒤 메시지를 보내지 않고 run aborted, 줄 선 메시지와 다음 메시지는 그대로", async () => {
  const { agent, runner } = setup();
  agent.usage = async () => ({ inputTokens: 1, outputTokens: 1, cost: 0, contextPct: null });
  const { open, started } = gateStart(agent);
  const usages: string[] = [], events: AgentEvent[] = [];
  const first = runner.send("first", { onUsage: () => usages.push("first"), onEvent: (e) => events.push(e) });
  first.catch(() => {});
  const queued = runner.send("second", { onUsage: () => usages.push("second") });
  await started;
  await runner.abort();
  open();
  await assert.rejects(first, (e: any) => e instanceof ModelError && e.message === "run aborted" && e.statusCode === 502);
  assert.deepEqual(events, [{ type: "error", message: "run aborted" }]); // what the adapter emits for an abort while running
  assert.equal((await queued).text, "ok");
  assert.deepEqual(agent.messages, ["second"]);
  assert.deepEqual(usages, ["second"]); // nothing reached the model: no usage line for the aborted turn
  assert.equal(agent.starts, 1); // the process that started for it stays and serves the next turns
  assert.equal((await runner.send("third")).text, "ok"); // the abort does not leak into a later turn
  await runner.stop();
});

test("send와 같은 틱에 누른 abort도 그 턴을 멈춘다", async () => {
  const { agent, runner } = setup();
  const p = runner.send("x");
  p.catch(() => {});
  await runner.abort();
  await assert.rejects(p, (e: any) => e instanceof ModelError && e.message === "run aborted");
  assert.deepEqual(agent.messages, []);
  assert.equal((await runner.send("y")).text, "ok");
  await runner.stop();
});

test("signal: 실행 중에 끊으면 그 턴만 run aborted, 뜨는 중에 끊어도 메시지를 보내지 않는다", async () => {
  const { agent, runner } = setup();
  agent.script = (m, h) => (m === "slow" ? h.hang() : "ok");
  const c1 = new AbortController();
  const p = runner.send("slow", { signal: c1.signal });
  await sleep(20);
  c1.abort();
  await assert.rejects(p, (e: any) => e instanceof ModelError && e.message === "run aborted");
  assert.equal(agent.handles[0]!.aborts, 1);
  await runner.stop();

  const s2 = setup();
  const { open, started } = gateStart(s2.agent);
  const c2 = new AbortController();
  const q = s2.runner.send("x", { signal: c2.signal });
  q.catch(() => {});
  await started;
  c2.abort();
  open();
  await assert.rejects(q, (e: any) => e instanceof ModelError && e.message === "run aborted");
  assert.deepEqual(s2.agent.messages, []);
  await s2.runner.stop();
});

test("signal: 이미 끊긴 신호의 턴은 보내지 않고, 줄 선 턴의 신호는 앞 턴을 멈추지 않는다", async () => {
  const { agent, runner } = setup();
  const done = new AbortController();
  done.abort();
  await assert.rejects(runner.send("never", { signal: done.signal }), (e: any) => e.message === "run aborted");
  agent.script = async (m) => { await sleep(40); return "re:" + m; };
  const first = runner.send("first");
  const c = new AbortController();
  const queued = runner.send("queued", { signal: c.signal });
  queued.catch(() => {});
  await sleep(10);
  c.abort();
  assert.equal((await first).text, "re:first");
  await assert.rejects(queued, (e: any) => e.message === "run aborted");
  assert.deepEqual(agent.messages, ["first"]);
  await runner.stop();
});

test("뜨는 중에 abort했는데 시작이 실패하면 시작 실패가 그 턴의 오류", async () => {
  const { agent, runner } = setup();
  agent.failNextStart = true;
  const { open, started } = gateStart(agent);
  const p = runner.send("x");
  p.catch(() => {});
  await started;
  await runner.abort();
  open();
  await assert.rejects(p, /spawn failed/);
  assert.equal((await runner.send("y")).text, "ok");
  assert.deepEqual(agent.messages, ["y"]);
  await runner.stop();
});

test("실행 중 abort는 지금처럼 사용량을 그 턴에 남기고, 쉬는 세션의 abort는 다음 턴에 번지지 않는다", async () => {
  const { agent, runner } = setup();
  agent.usage = async () => ({ inputTokens: 1, outputTokens: 1, cost: 0, contextPct: null });
  await runner.abort();
  assert.equal((await runner.send("a")).text, "ok");
  let reached!: () => void;
  const atAgent = new Promise<void>((r) => (reached = r));
  agent.script = (m, h) => { if (m !== "slow") return "ok"; reached(); return h.hang(); };
  let used = 0;
  const p = runner.send("slow", { onUsage: () => used++ });
  await atAgent;
  await runner.abort();
  await assert.rejects(p, ModelError);
  assert.equal(used, 1);
  assert.equal((await runner.send("b")).text, "ok");
  await runner.stop();
});

test("stop하면 대기 중 요청은 503, 프로세스는 내려감", async () => {
  const { agent, runner } = setup();
  agent.script = (_m, h) => h.hang();
  const first = runner.send("a");
  first.catch(() => {});
  const queued = runner.send("b");
  const queued2 = runner.runBetweenTurns(async () => 1);
  await sleep(20);
  await runner.stop();
  await assert.rejects(queued, (e: any) => e.statusCode === 503 && e.message === "session stopped");
  await assert.rejects(queued2, (e: any) => e.statusCode === 503);
  await assert.rejects(first, (e: any) => e.statusCode === 503 && e.message === "session stopped");
  assert.equal(agent.handles[0].stopped, true);
  assert.equal(runner.active, false);
  assert.deepEqual(agent.messages, ["a"]);
});

test("ModelError는 그대로 전달됨", async () => {
  const { agent, runner } = setup();
  agent.script = () => { throw new ModelError("model returned no answer"); };
  await assert.rejects(runner.send("x"), ModelError);
  await runner.stop();
});

test("요청 중 프로세스가 죽으면 onIdle이 한 번 호출됨", async () => {
  const { agent, runner, calls } = setup();
  agent.script = (_m, h) => { setTimeout(() => h.crash(), 10); return h.hang(); };
  await assert.rejects(runner.send("die"), AgentCrashedError);
  assert.equal(calls.idle, 1);
  assert.equal(calls.active, 1);
});

test("쉬는 중 프로세스가 죽으면 쉬는 시간을 기다리지 않고 onIdle", async () => {
  const { agent, runner, calls } = setup({ idleTimeoutSec: 600 });
  await runner.send("hi");
  agent.handles[0].crash();
  assert.equal(runner.active, false);
  assert.equal(calls.idle, 1);
  await runner.send("again"); // restart; the old idle timer must not fire later
  assert.equal(agent.starts, 2);
  await runner.stop();
});

test("onActive와 onIdle이 번갈아 호출됨", async () => {
  const { agent, runner, calls } = setup({ idleTimeoutSec: 0.05 });
  await runner.send("1");
  agent.handles[0].crash();
  await runner.send("2");
  await sleep(150);
  await runner.send("3");
  await runner.stop();
  assert.deepEqual(calls.log, ["active", "idle", "active", "idle", "active", "idle"]);
});

test("abort 실패로 프로세스를 놓아도 onIdle", async () => {
  const { agent, runner, calls } = setup();
  agent.script = (_m, h) => { h.abortFails = true; return h.hang(); };
  await assert.rejects(runner.send("slow", { timeoutSec: 0.03 }), TimeoutError);
  assert.equal(calls.idle, 1);
});

test("같은 $id의 같은 스키마는 프로세스를 다시 띄워도 한 번만 컴파일됨", async () => {
  const s = { $id: "https://example.test/dup-schema", type: "object", properties: { z: { type: "number" } }, required: ["z"] };
  const { agent, runner } = setup({ responseSchema: s, idleTimeoutSec: 0.03 });
  agent.script = () => '{"z": 1}';
  const before = _internals.compiles;
  assert.deepEqual((await runner.send("a")).structured, { z: 1 });
  await sleep(100);
  assert.deepEqual((await runner.send("b")).structured, { z: 1 });
  assert.equal(agent.starts, 2);
  assert.equal(_internals.compiles - before, 1);
  await runner.stop();
});

test("시작 중 stop하면 늦게 뜬 프로세스도 내리고 요청은 503", async () => {
  const { agent, runner, calls } = setup();
  agent.startDelay = 50;
  const p = runner.send("hi");
  p.catch(() => {});
  await sleep(10);
  await runner.stop();
  await assert.rejects(p, (e: any) => e.statusCode === 503 && e.message === "session stopped");
  assert.equal(agent.handles[0].stopped, true);
  assert.equal(runner.active, false);
  assert.deepEqual(agent.messages, []);
  assert.equal(calls.active, 0);
});

test("stop 뒤의 요청은 모두 503이고 프로세스를 띄우지 않음", async () => {
  const { agent, runner } = setup();
  await runner.stop();
  const is503 = (e: any) => e.statusCode === 503 && e.message === "session stopped";
  await assert.rejects(runner.send("x"), is503);
  await assert.rejects(runner.history(), is503);
  await assert.rejects(runner.runBetweenTurns(async () => 1), is503);
  assert.equal(agent.starts, 0);
});

test("start가 실패해도 다음 요청이 다시 시도해 성공", async () => {
  const { agent, runner } = setup();
  agent.failNextStart = true;
  await assert.rejects(runner.send("a"), /spawn failed/);
  assert.equal(runner.active, false);
  assert.equal((await runner.send("b")).text, "ok");
  assert.equal(agent.starts, 2);
  await runner.stop();
});

test("abort 뒤에도 send가 안 끝나면 프로세스를 놓고 다음 요청은 새로 뜸", async () => {
  _internals.settleWaitMs = 40;
  try {
    const { agent, runner } = setup();
    agent.script = (m, h) => { if (m === "slow") { h.abortKeepsHanging = true; return h.hang(); } return "ok"; };
    await assert.rejects(runner.send("slow", { timeoutSec: 0.03 }), TimeoutError);
    assert.equal(agent.handles[0].stopped, true);
    assert.equal((await runner.send("next")).text, "ok");
    assert.equal(agent.starts, 2);
    await runner.stop();
  } finally {
    _internals.settleWaitMs = 2000;
  }
});

test("시작이 느려 시간 초과돼도 늦게 뜬 프로세스는 쉬면 내려감", async () => {
  const { agent, runner, calls } = setup({ idleTimeoutSec: 0.05 });
  agent.startDelay = 80;
  await assert.rejects(runner.send("x", { timeoutSec: 0.02 }), TimeoutError);
  await sleep(400);
  assert.equal(calls.idle, 1);
  assert.equal(runner.active, false);
  assert.equal(agent.handles[0].stopped, true);
});

test("onIdle/onActive가 던져도 다음 요청이 막히지 않음", async () => {
  const agent = new FakeAgent();
  const runner = new SessionRunner(agent, async () => spec(mkProfile()), {
    onIdle: () => { throw new Error("idle hook"); },
    onActive: () => { throw new Error("active hook"); },
  });
  assert.equal((await runner.send("a")).text, "ok");
  agent.handles[0].crash();
  assert.equal((await runner.send("b")).text, "ok");
  await runner.stop();
});

test("makeSpec 대기 중 stop하면 adapter.start를 부르지 않고 503", async () => {
  const agent = new FakeAgent();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const runner = new SessionRunner(agent, async () => { await gate; return spec(mkProfile()); }, { onIdle() {} });
  const p = runner.send("hi");
  p.catch(() => {});
  await sleep(10);
  const stopping = runner.stop();
  release();
  await stopping;
  await assert.rejects(p, (e: any) => e.statusCode === 503 && e.message === "session stopped");
  assert.equal(agent.starts, 0);
});

test("start 전 단계에서 stop하면 makeSpec도 부르지 않고 503", async () => {
  const agent = new FakeAgent();
  let specs = 0;
  const runner = new SessionRunner(agent, async () => { specs++; return spec(mkProfile()); }, { onIdle() {} });
  const f = path.join(mkdtempSync(path.join(tmpdir(), "sr-")), "s.md");
  writeFileSync(f, "S");
  const p = runner.send("hi", { summaryFile: f });
  p.catch(() => {});
  await new Promise((r) => setImmediate(r)); // the job has left the queue and is awaiting the summary read when stop() runs
  await runner.stop();
  await assert.rejects(p, (e: any) => e.statusCode === 503);
  await sleep(100); // the job finishes its summary read and reaches the start step
  assert.equal(specs, 0);
  assert.equal(agent.starts, 0);
});

test("M8: stop({ graceMs: 0 })는 핸들에 유예 0을 넘기고, 그냥 stop()은 넘기지 않음", async () => {
  const a = setup();
  await a.runner.send("x");
  await a.runner.stop({ graceMs: 0 });
  assert.equal(a.agent.handles[0].grace, 0);
  const b = setup();
  await b.runner.send("x");
  await b.runner.stop();
  assert.equal(b.agent.handles[0].grace, undefined);
});

test("setModel은 진행 중인 send 뒤에 실행되고 프로세스가 없으면 아무것도 띄우지 않음", async () => {
  const { agent, runner } = setup();
  const log: string[] = [];
  const patch = (h: FakeHandle) => Object.assign(h, { setModel: async (p: string, m: string) => { log.push(`set ${p}/${m}`); } });
  const no = async () => false;
  assert.equal(await runner.setModel("x", "y", async () => "committed", no), "committed");
  assert.equal(agent.starts, 0);
  assert.equal(runner.active, false);
  agent.script = async (m) => { await sleep(30); log.push(`sent ${m}`); return "ok"; };
  await runner.send("a");
  patch(agent.handles[0]);
  await Promise.all([runner.send("b"), runner.setModel("x", "z", async () => { log.push("commit"); }, no), runner.send("c")]);
  assert.deepEqual(log, ["sent a", "sent b", "set x/z", "commit", "sent c"]); // RPC and commit form one job: a later send sees the commit
  assert.equal(agent.starts, 1);
  await runner.stop();
});

test("setModel: RPC 실패는 canRestart가 참이면 프로세스를 내리고 commit, 거짓이면 오류; commit 실패도 프로세스를 내림", async () => {
  const { agent, runner } = setup();
  await runner.send("a");
  const h = agent.handles[0];
  Object.assign(h, { setModel: async () => { throw new Error("Model not found"); } });
  await assert.rejects(runner.setModel("x", "y", async () => "c", async () => false), /Model not found/);
  assert.equal(h.stopped, false);
  assert.equal(await runner.setModel("x", "y", async () => "c", async () => true), "c");
  assert.equal(h.stopped, true);
  await runner.send("b");
  const h2 = agent.handles[1];
  Object.assign(h2, { setModel: async () => {} });
  await assert.rejects(runner.setModel("x", "y", async () => { throw new Error("disk"); }, async () => false), /disk/);
  assert.equal(h2.stopped, true);
  assert.equal(agent.starts, 2);
  await runner.stop();
});

test("send 결과에 usage, 모델 오류·시간 초과(프로세스가 살아남음)로 끝난 턴도 onUsage 호출, 프로세스 종료는 호출 없음", async () => {
  const { agent, runner } = setup();
  let n = 0;
  agent.usage = async () => ({ inputTokens: ++n, outputTokens: 1, cost: 0, contextPct: 5 });
  agent.script = (m, h) => {
    if (m === "bad") throw new ModelError("model returned no answer");
    if (m === "slow") return h.hang();
    if (m === "die") { setTimeout(() => h.crash(), 10); return h.hang(); }
    return "ok";
  };
  const got: number[] = [];
  const onUsage = (u: TurnUsage) => got.push(u.inputTokens);
  const r = await runner.send("hi", { onUsage });
  assert.deepEqual(r.usage, { inputTokens: 1, outputTokens: 1, cost: 0, contextPct: 5 });
  await assert.rejects(runner.send("bad", { onUsage }), ModelError);
  await assert.rejects(runner.send("slow", { timeoutSec: 0.05, onUsage }), TimeoutError);
  await assert.rejects(runner.send("die", { onUsage }), AgentCrashedError);
  assert.deepEqual(got, [1, 2, 3]); // the timed-out turn is charged to itself (M2), the crashed one is not recorded
  // a throwing onUsage and a failing usage() never fail the turn
  assert.equal((await runner.send("hi", { onUsage: () => { throw new Error("x"); } })).text, "ok");
  agent.usage = async () => { throw new Error("stats down"); };
  agent.handles.forEach((h) => ((h as AgentHandle).usage = agent.usage));
  const r2 = await runner.send("hi", { onUsage });
  assert.equal(r2.text, "ok");
  assert.equal(r2.usage, undefined);
  await runner.stop();
});

test("usage 메서드가 없는 핸들은 그대로 동작", async () => {
  const { runner } = setup();
  let called = false;
  const r = await runner.send("hi", { onUsage: () => { called = true; } });
  assert.deepEqual(r, { text: "ok" });
  assert.equal(called, false);
  await runner.stop();
});

test("history(live): 턴이 프로세스에서 도는 중이면 줄 서지 않고 바로 묻고, live가 없으면 턴 뒤에 답한다", async () => {
  const { agent, runner } = setup();
  agent.script = (_m, h) => h.hang();
  const run = runner.send("q");
  run.catch(() => {});
  while (agent.running === 0) await sleep(5);
  assert.deepEqual(await runner.history(false, true), [{ role: "user" }]);
  let plain = false;
  const queued = runner.history().then((m) => { plain = true; return m; });
  await sleep(50);
  assert.equal(plain, false); // waits for the turn as before
  await assert.rejects(runner.history(true, true), (e: any) => e.statusCode === 409); // an agent's call still never queues
  await runner.abort();
  await run.catch(() => {});
  assert.deepEqual(await queued, [{ role: "user" }]);
  await runner.stop();
});

test("history(live): 답이 시간 안에 오지 않거나 실패하면 줄을 선다", async () => {
  const { agent, runner } = setup();
  const was = _internals.liveHistoryMs;
  _internals.liveHistoryMs = 30;
  try {
    agent.script = (_m, h) => h.hang();
    const run = runner.send("q");
    run.catch(() => {});
    while (agent.running === 0) await sleep(5);
    const h = agent.handles[0]!;
    for (const slow of [() => new Promise<unknown[]>(() => {}), () => Promise.reject(new Error("get_messages failed"))]) {
      let asked = 0;
      h.history = async () => (asked++ === 0 ? (slow() as Promise<{ role: string }[]>) : [{ role: "user" }]);
      let done = false;
      const r = runner.history(false, true).then((m) => { done = true; return m; });
      await sleep(80);
      assert.equal(done, false); // now queued behind the turn
      assert.equal(asked, 1);
      agent.script = (_m, x) => x.hang();
      await runner.abort();
      assert.deepEqual(await r, [{ role: "user" }]);
      assert.equal(asked, 2);
      const again = runner.send("q2"); // the next case needs a running turn again
      again.catch(() => {});
      while (agent.running === 0) await sleep(5);
    }
    await runner.abort();
  } finally { _internals.liveHistoryMs = was; await runner.stop(); }
});

test("history(live): 프로세스가 없으면 지금처럼 띄워 읽는다", async () => {
  const { agent, runner } = setup();
  assert.deepEqual(await runner.history(false, true), [{ role: "user" }]);
  assert.equal(agent.starts, 1);
  await runner.stop();
});

test("history(live): 프로세스가 뜨는 중에 물으면 턴 끝이 아니라 프로세스가 뜨자마자 바로 묻는다", async () => {
  const { agent, runner } = setup();
  agent.startDelay = 80;
  agent.script = (_m, h) => h.hang();
  const run = runner.send("q");
  run.catch(() => {});
  const asked = runner.history(false, true); // before the process exists
  assert.deepEqual(await asked, [{ role: "user" }]);
  assert.equal(agent.running, 1); // answered while the turn still runs
  await runner.abort();
  await run.catch(() => {});
  await runner.stop();
});

test("history(live): 프로세스에 닿기 전에 끝난 턴(중단, 뜨기 실패)이어도 기다리던 읽기는 답한다", async () => {
  const { agent, runner } = setup();
  agent.startDelay = 50;
  const run = runner.send("q");
  run.catch(() => {});
  const asked = runner.history(false, true);
  await runner.abort(); // before the process is up: the turn ends without reaching it
  await assert.rejects(run, /run aborted/);
  assert.deepEqual(await asked, [{ role: "user" }]);

  await runner.stop();

  const b = setup();
  b.agent.startDelay = 50;
  b.agent.failNextStart = true;
  const run2 = b.runner.send("q2");
  run2.catch(() => {});
  const asked2 = b.runner.history(false, true);
  await assert.rejects(run2, /spawn failed/);
  assert.deepEqual(await asked2, [{ role: "user" }]); // queued: starts a process of its own
  await b.runner.stop();
});

test("history(live): 프로세스가 뜨는 중에 서버가 멈추면 기다리던 읽기도 멈춘 오류로 끝난다", async () => {
  const { agent, runner } = setup();
  agent.startDelay = 50;
  const run = runner.send("q");
  run.catch(() => {});
  const asked = runner.history(false, true);
  await runner.stop();
  await assert.rejects(asked, /session stopped/);
});

const cardOpen: AgentEvent = { type: "card", id: "c1", state: "open", kind: "approval", expiresAt: "t", title: "x", rows: [] };
const cardClosed: AgentEvent = { type: "card", id: "c1", state: "approved" };

test("확인 카드: 열려 있는 동안 시간 제한이 멈추고, 닫히면 남은 시간으로 이어진다(턴 시계로 잰 남은 시간)", async () => {
  const { agent, runner } = setup();
  const was = _internals.now;
  let clock = 0;
  _internals.now = () => clock; // the turn clock: 2.95 s of the 3 s limit pass before the card opens, however long the real wait
  try {
    const events: AgentEvent[] = [];
    agent.script = async (m, h) => {
      clock = 2950;
      h.emit(cardOpen);
      await sleep(100); // real time with the card open: not counted
      clock = 1e9; // the clock while the card waited does not matter either
      h.emit(cardClosed);
      if (m === "ends") return "answered";
      return h.hang(); // 50 ms of the limit are left
    };
    assert.equal((await runner.send("ends", { timeoutSec: 3, onEvent: (e) => events.push(e) })).text, "answered");
    assert.deepEqual(events.filter((e) => e.type === "card"), [cardOpen, cardClosed]); // the events still reach the caller
    clock = 0;
    const t0 = Date.now();
    await assert.rejects(runner.send("hangs", { timeoutSec: 3 }), TimeoutError);
    const took = Date.now() - t0;
    assert.ok(took >= 100 && took < 1500, `${took} ms`); // 100 ms open + the 50 ms left; a fresh full limit after the card would be 3 s more
  } finally { _internals.now = was; await runner.stop(); }
});

test("확인 카드: 남은 시간이 없을 때 열린 카드는 시계를 멈추지 않고, 턴은 시간 제한으로 끝난다(답한 뒤 바로 끝나지 않게)", async () => {
  const { agent, runner } = setup();
  const was = _internals.now;
  let clock = 0;
  _internals.now = () => clock;
  try {
    agent.script = async (_m, h) => {
      clock = 500; // past the 0.2 s limit on the turn clock; its timer has not fired yet
      h.emit(cardOpen);
      return h.hang();
    };
    const guard = sleep(3000).then(() => { throw new Error("the card stopped the clock"); });
    await assert.rejects(Promise.race([runner.send("wait", { timeoutSec: 0.2 }), guard]), TimeoutError);
  } finally { _internals.now = was; await runner.stop(); }
});

test("확인 카드: 열린 채로 중단하면 run aborted로 끝나고 다음 턴의 시간 제한은 새로 시작한다", async () => {
  const { agent, runner } = setup();
  agent.script = async (m, h) => {
    if (m === "next") return "ok";
    h.emit(cardOpen);
    return h.hang();
  };
  const p = runner.send("wait", { timeoutSec: 0.05 });
  await sleep(150); // the limit would have passed
  await runner.abort();
  await assert.rejects(p, { message: "run aborted" });
  assert.equal((await runner.send("next", { timeoutSec: 0.05 })).text, "ok");
  await runner.stop();
});
