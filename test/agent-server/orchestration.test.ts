import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { AgentAdapter, StartSpec } from "../../src/agent-server/adapter.ts";
import { DELEGATE_TOOL_PATH, piAdapter } from "../../src/agent-server/pi-adapter.ts";
import { capOf, head, tail } from "../../src/agent-server/orchestration.ts";
import { SessionManager } from "../../src/agent-server/session-manager.ts";
import type { ManagerConfig } from "../../src/agent-server/session-manager.ts";
import { paths } from "../../src/shared/paths.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const FAKE_PI = path.resolve(import.meta.dirname, "../fixtures/fake-pi.mjs");
async function until(cond: () => boolean | Promise<boolean>, ms = 5000) {
  for (const end = Date.now() + ms; !(await cond()); await sleep(20)) if (Date.now() > end) throw new Error("timeout waiting for condition");
}

const managers: SessionManager[] = [];
const dirs: string[] = [];
after(async () => {
  await Promise.all(managers.map((m) => m.stop().catch(() => {})));
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const ORCH = { maxParallel: 4, maxChildren: 20, taskTimeoutSec: 1800 };
// A free profile "p1" (orchestrate unless said otherwise) on a server that allows free profiles.
function setup(pj: object = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "orch-test-"));
  dirs.push(root);
  const nfsRoot = path.join(root, "nfs"), logRoot = path.join(root, "logs"), localRunDir = path.join(root, "local");
  const p = paths(nfsRoot, logRoot);
  mkdirSync(path.join(p.profileDir("p1"), "agent"), { recursive: true });
  writeFileSync(path.join(p.profileDir("p1"), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.5.2", model: "internal/fake", free: true, orchestrate: true, ...pj }));
  const specs: StartSpec[] = [];
  const ctl: { hold?: Promise<void> } = {}; // test hook: a start waits for this before the process is spawned
  const adapter: AgentAdapter = { start: async (s) => { specs.push(s); await ctl.hold; return piAdapter.start(s); } };
  const mk = (over: Partial<ManagerConfig> = {}) => {
    const m = new SessionManager({
      nfsRoot, logRoot, serverId: "s1", addr: "s1:1", maxActive: 50, extraPathRoots: [], localRunDir, allowFreeProfiles: true,
      adapters: { pi: adapter }, cliPathFor: () => FAKE_PI, leaseTtlMs: 3000, renewMs: 300, ...over,
    });
    managers.push(m);
    return m;
  };
  return { p, mk, specs, localRunDir, root, ctl };
}
// Starts the parent's process with one turn and returns its delegate handle (from the spec that process started with).
async function parent(m: SessionManager, specs: StartSpec[], input: { group?: string; workspace?: string } = {}) {
  const s = await m.create({ profile: "p1", owner: "u1", ...input });
  await m.send("p1", s.id, "hi");
  const spec = specs.findLast((x) => x.sessionId === s.id)!;
  return { s, spec, delegate: (tasks: unknown, signal = new AbortController().signal) => spec.delegate!.handle({ tasks }, signal) };
}
const result = (text: string) => JSON.parse(text).tasks as { title: string; state: string; session?: string; text: string }[];
const promptFile = (localRunDir: string, id: string) => readFileSync(path.join(localRunDir, "p1", id, "agent", "APPEND_SYSTEM.md"), "utf8");

test("도구가 실리는 조건: 설정, 자유 프로파일, orchestrate, 부모 없음; 안내는 시스템 지시 끝에 붙는다", async () => {
  const { mk, specs, localRunDir } = setup();
  const m = mk({ orchestration: ORCH });
  await m.start();
  const { s, spec } = await parent(m, specs);
  assert.equal(spec.delegate?.toolPath, DELEGATE_TOOL_PATH);
  const sys = promptFile(localRunDir, s.id);
  assert.ok(sys.trimEnd().endsWith("맡은 세션은 다시 나눠 맡기지 못한다."), sys);
  assert.ok(sys.includes("[일 나눠 맡기기]") && sys.includes("한 번에 4개까지") && sys.includes("30분까지") && sys.includes("모두 20개까지"), sys);
  assert.deepEqual(await m.extraPathInfo("p1"), { roots: [], sessionPaths: false, workspace: true, free: true, container: false, orchestration: true, orchestrate: true });

  // A child session (meta.parent) never gets the tool or the block.
  const r = result(await spec.delegate!.handle({ tasks: [{ title: "자식", prompt: "c" }] }, new AbortController().signal));
  await m.send("p1", r[0]!.session!, "again");
  const child = specs.findLast((x) => x.sessionId === r[0]!.session)!;
  assert.equal(child.delegate, undefined);
  assert.ok(!promptFile(localRunDir, child.sessionId).includes("[일 나눠 맡기기]"));
});

test("ALLOW_ORCHESTRATION이 없으면 spec, 시스템 지시, 세션 정보가 orchestrate가 없는 프로파일과 같다", async () => {
  const strip = (s: StartSpec, root: string) => JSON.stringify({ ...s, profile: { ...s.profile, orchestrate: undefined }, log: undefined }).replaceAll(JSON.stringify(root).slice(1, -1), "<root>");
  const runs = [];
  for (const [over, pj] of [[{}, {}], [{}, { orchestrate: false }], [{ orchestration: ORCH }, { orchestrate: false }]] as const) {
    const { mk, specs, localRunDir, root } = setup(pj);
    const m = mk(over);
    await m.start();
    const s = await m.create({ profile: "p1", owner: "u1", id: "fixed" });
    await m.send("p1", s.id, "hi");
    assert.equal(specs[0]!.delegate, undefined);
    if (!("orchestration" in over)) assert.deepEqual(Object.keys(await m.extraPathInfo("p1")).sort(), ["container", "free", "roots", "sessionPaths", "workspace"]);
    runs.push({ spec: strip(specs[0]!, root), sys: promptFile(localRunDir, s.id).replaceAll(root, "<root>"), meta: Object.keys(await m.get("p1", s.id)).sort(), tasks: await m.tasks("p1", s.id) });
    await m.stop();
  }
  assert.deepEqual(runs[1], runs[0]);
  assert.deepEqual(runs[2], runs[0]);
  assert.deepEqual(runs[0]!.tasks, []);
});

test("자식 세션은 부모의 소유자·묶음·작업 폴더로 만들어지고, 답이 모이고, 답한 자식의 프로세스는 내려가며 사용량은 소유자 앞으로", async () => {
  const { mk, specs, p } = setup();
  const m = mk({ orchestration: ORCH });
  await m.start();
  const ws = mkdtempSync(path.join(tmpdir(), "orch-ws-"));
  dirs.push(ws);
  const { s, delegate } = await parent(m, specs, { group: "g1", workspace: ws });
  const r = result(await delegate([{ title: "첫째", prompt: "one" }, { title: "둘째", prompt: "two" }]));
  assert.deepEqual(r.map((x) => [x.title, x.state, x.text]), [["첫째", "done", "echo: one"], ["둘째", "done", "echo: two"]]);
  for (const x of r) {
    const meta = await m.get("p1", x.session!);
    assert.deepEqual([meta.owner, meta.group, meta.workspace, meta.parent, meta.task, meta.name], ["u1", "g1", ws, s.id, x.title, x.title]);
    assert.equal(specs.findLast((y) => y.sessionId === x.session)!.cwd, realpathSync(ws));
  }
  assert.equal(m.activeCount, 1); // only the parent: each child's process went down after its answer
  const tasks = await m.tasks("p1", s.id);
  assert.deepEqual(tasks.map((t) => [t.title, t.state, t.session]), r.map((x) => [x.title, "done", x.session]));
  assert.ok(tasks.every((t) => t.startedAt && t.endedAt && t.createdAt && t.id && t.now === undefined));
  // A parent without a workspace: its children work in the parent's session folder (the parent's cwd).
  const plain = await parent(m, specs);
  const r2 = result(await plain.delegate([{ title: "t", prompt: "x" }]));
  assert.equal(specs.findLast((y) => y.sessionId === r2[0]!.session)!.cwd, specs.findLast((y) => y.sessionId === plain.s.id)!.cwd);
  await m._usageFlush();
  const lines = readdirSync(p.usageDir).flatMap((f) => readFileSync(path.join(p.usageDir, f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)));
  for (const x of r) assert.equal(lines.find((l) => l.sessionId === x.session)?.subject, "u1");
});

test("인자 검사와 합계 한도: 넘으면 아무것도 만들지 않고 오류", async () => {
  const { mk, specs } = setup();
  const m = mk({ orchestration: { ...ORCH, maxChildren: 3 } });
  await m.start();
  const { s, delegate } = await parent(m, specs);
  for (const bad of [undefined, [], [{ title: "", prompt: "x" }], [{ title: "t", prompt: "  " }], [{ title: "t" }], "x"]) await assert.rejects(delegate(bad), /tasks must be/);
  assert.equal(result(await delegate([{ title: "a", prompt: "1" }, { title: "b", prompt: "2" }])).length, 2);
  await assert.rejects(delegate([{ title: "c", prompt: "3" }, { title: "d", prompt: "4" }]), /^Error: at most 3 tasks per session; 2 already delegated$/);
  assert.equal((await m.list("p1")).length, 3); // parent and two children
  assert.equal((await m.tasks("p1", s.id)).length, 2);
});

test("동시 실행 한도: 부모당 maxParallel개만 돌고 나머지는 queued로 기다린다", async () => {
  const { mk, specs } = setup();
  const m = mk({ orchestration: { ...ORCH, maxParallel: 2 } });
  await m.start();
  const { s, delegate } = await parent(m, specs);
  const seen: number[] = [];
  let stop = false;
  const watch = (async () => { while (!stop) { seen.push((await m.tasks("p1", s.id)).filter((t) => t.state === "running").length); await sleep(10); } })();
  const r = result(await delegate([1, 2, 3, 4].map((n) => ({ title: `t${n}`, prompt: "__slowtext__" }))));
  stop = true;
  await watch;
  assert.deepEqual(r.map((x) => x.state), ["done", "done", "done", "done"]);
  assert.equal(Math.max(...seen), 2);
});

test("답이 30,000자를 넘으면 잘라서 그렇다고 적고, 여러 태스크는 모두 합쳐 120,000자 안에서 나눈다(들여쓰기 없음)", async () => {
  const { mk, specs } = setup();
  const m = mk({ orchestration: ORCH });
  await m.start();
  const { delegate } = await parent(m, specs);
  const one = await delegate([{ title: "long", prompt: "y".repeat(30_100) }]);
  assert.equal(result(one)[0]!.text, `echo: ${"y".repeat(29_994)}\n[잘림: 전체 30106자 중 앞 30000자. 전체는 그 세션에서 읽을 수 있다]`);
  assert.ok(!one.includes("\n  "), "no indentation");
  const five = await delegate([1, 2, 3, 4, 5].map((n) => ({ title: `t${n}`, prompt: "y".repeat(30_100) })));
  for (const x of result(five)) assert.ok(x.text.endsWith("\n[잘림: 전체 30106자 중 앞 24000자. 전체는 그 세션에서 읽을 수 있다]"), x.text.slice(-80));
  assert.ok(five.length < 121_000, String(five.length));
  assert.deepEqual([capOf(1), capOf(4), capOf(5), capOf(20)], [30_000, 30_000, 24_000, 6_000]);
});

test("자르기와 진행 중 표시(끝 200자)는 서로게이트 쌍을 가르지 않는다", () => {
  const s = "a".repeat(9) + "😀" + "b"; // the emoji is code units 9 and 10
  assert.equal(head(s, 10), "a".repeat(9));
  assert.equal(head(s, 11), "a".repeat(9) + "😀");
  assert.equal(tail("😀" + "c".repeat(9), 10), "c".repeat(9));
  assert.equal(tail("x😀" + "c".repeat(8), 10), "😀" + "c".repeat(8));
  for (const t of [head(s, 10), tail("😀" + "c".repeat(9), 10)]) assert.ok(t.isWellFormed());
});

test("부모가 멈추면(신호) 도는 자식은 멈추고 시작 전 태스크는 시작하지 않는다", async () => {
  const { mk, specs } = setup();
  const m = mk({ orchestration: { ...ORCH, maxParallel: 2 } });
  await m.start();
  const { s, delegate } = await parent(m, specs);
  const ctl = new AbortController();
  const p = delegate([{ title: "a", prompt: "__hang__" }, { title: "b", prompt: "__hang__" }, { title: "c", prompt: "x" }], ctl.signal);
  await until(async () => (await m.tasks("p1", s.id)).filter((t) => t.state === "running").length === 2);
  await sleep(200); // both prompts reached fake Pi
  ctl.abort();
  const r = result(await p);
  assert.deepEqual(r.map((x) => x.state), ["stopped", "stopped", "stopped"]);
  assert.equal(r[2]!.session, undefined);
  for (const x of r.slice(0, 2)) assert.equal(m.running("p1", x.session!), false);
  assert.equal(m.activeCount, 1);
});

test("부모가 멈춘 때 자식 프로세스가 아직 뜨는 중이어도 그 자식은 메시지를 받지 않는다", async () => {
  const { mk, specs, ctl: gate } = setup();
  const m = mk({ orchestration: ORCH });
  await m.start();
  const { delegate } = await parent(m, specs);
  const ctl = new AbortController();
  const n = specs.length;
  let open!: () => void;
  gate.hold = new Promise((r) => (open = r));
  const p = delegate([{ title: "a", prompt: "never" }], ctl.signal);
  await until(() => specs.length > n); // the child's process is starting (held until the abort)
  ctl.abort();
  open();
  const [x] = result(await p);
  assert.equal(x!.state, "stopped");
  const dir = specs.at(-1)!.sessionDir;
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".jsonl")) : [];
  assert.ok(files.every((f) => !readFileSync(path.join(dir, f), "utf8").includes("never")));
});

test("태스크 시간 제한은 timeout, 자식 하나만 멈추면 그것만 stopped이고 나머지는 계속된다", async () => {
  const { mk, specs } = setup();
  const m = mk({ orchestration: { ...ORCH, taskTimeoutSec: 1 } });
  await m.start();
  const { delegate } = await parent(m, specs);
  const [t] = result(await delegate([{ title: "slow", prompt: "__hang__" }]));
  assert.equal(t!.state, "timeout");

  const runDir = mkdtempSync(path.join(tmpdir(), "orch-run-"));
  dirs.push(runDir);
  const m2 = mk({ orchestration: ORCH, serverId: "s2", addr: "s2:1", localRunDir: path.join(runDir, "r") });
  await m.stop();
  await m2.start();
  const p2 = await parent(m2, specs);
  const run = p2.delegate([{ title: "hang", prompt: "__hang__" }, { title: "ok", prompt: "__slowtext__" }]);
  await until(async () => (await m2.tasks("p1", p2.s.id)).every((x) => x.state === "running"));
  await sleep(200);
  const hang = (await m2.tasks("p1", p2.s.id))[0]!;
  await m2.abort("p1", hang.session!);
  const r = result(await run);
  assert.deepEqual(r.map((x) => [x.title, x.state]), [["hang", "stopped"], ["ok", "done"]]);
});

test("동시 실행 자리가 없으면 그 태스크는 failed와 까닭", async () => {
  const { mk, specs } = setup();
  const m = mk({ orchestration: ORCH, maxActive: 1 });
  await m.start();
  const { s, delegate } = await parent(m, specs); // the parent's process holds the one slot
  const [x] = result(await delegate([{ title: "a", prompt: "x" }]));
  assert.deepEqual([x!.state, x!.text], ["failed", "server is at its active process limit"]);
  assert.equal((await m.tasks("p1", s.id))[0]!.reason, "server is at its active process limit");
});

test("기록 파일: 서버가 다시 뜬 뒤에도 남고, 돌던 것은 failed(agent server restarted)로 보이며 합계에 든다", async () => {
  const { mk, specs, p } = setup();
  const m = mk({ orchestration: { ...ORCH, maxChildren: 3 } });
  await m.start();
  const { s } = await parent(m, specs);
  const file = path.join(p.sessionDir("p1", s.id), "tasks.json");
  const at = new Date().toISOString();
  writeFileSync(file, JSON.stringify({ tasks: [
    { id: "a", title: "끝남", session: "c1", state: "done", createdAt: at, startedAt: at, endedAt: at },
    { id: "b", title: "돌던", session: "c2", state: "running", createdAt: at, startedAt: at, now: "tool: bash" },
    { id: "c", title: "기다리던", state: "queued", createdAt: at },
  ] }));
  const t = await m.tasks("p1", s.id);
  assert.deepEqual(t.map((x) => [x.state, x.reason, x.now]), [["done", undefined, undefined], ["failed", "agent server restarted", undefined], ["failed", "agent server restarted", undefined]]);
  assert.match(readFileSync(file, "utf8"), /"running"/); // a read never writes
  const h = specs.findLast((x) => x.sessionId === s.id)!.delegate!.handle;
  await assert.rejects(h({ tasks: [{ title: "d", prompt: "x" }] }, new AbortController().signal), /at most 3 tasks per session; 3 already delegated/);
});

test("부모 세션을 지우면 기록도 잊는다", async () => {
  const { mk, specs } = setup();
  const m = mk({ orchestration: ORCH });
  await m.start();
  const { s, delegate } = await parent(m, specs);
  await delegate([{ title: "a", prompt: "x" }]);
  await m.remove("p1", s.id);
  await assert.rejects(m.tasks("p1", s.id), (e: any) => e.statusCode === 404);
});

test("기록 파일의 모양이 틀린 항목은 걸러지고, 진행 중 표시(now)는 파일에 쓰지 않는다", async () => {
  const { mk, specs, p } = setup();
  const m = mk({ orchestration: ORCH });
  await m.start();
  const { s, delegate } = await parent(m, specs);
  const file = path.join(p.sessionDir("p1", s.id), "tasks.json");
  const at = new Date().toISOString();
  writeFileSync(file, JSON.stringify({ tasks: [null, 3, "x", [], { id: "a" }, { id: "b", title: "t", state: "odd", createdAt: at }, { id: "c", title: "좋음", state: "done", createdAt: at, now: "남은 글" }] }));
  assert.deepEqual((await m.tasks("p1", s.id)).map((t) => [t.id, t.now]), [["c", undefined]]);
  const run = delegate([{ title: "slow", prompt: "__slowtext__" }]);
  await until(async () => !!(await m.tasks("p1", s.id)).find((t) => t.title === "slow")?.now);
  assert.ok(!readFileSync(file, "utf8").includes('"now"'));
  await run;
  assert.ok(!readFileSync(file, "utf8").includes('"now"'));
});

test("메시지를 받지 못한 자식 세션(자리 없음, 서버가 내려가는 중)은 지워지고 기록에 session이 없다", async () => {
  const { mk, specs } = setup();
  const m = mk({ orchestration: ORCH, maxActive: 1 });
  await m.start();
  const { s, delegate } = await parent(m, specs); // the parent's process holds the one slot
  const [x] = result(await delegate([{ title: "a", prompt: "x" }]));
  assert.deepEqual([x!.state, x!.session, x!.text], ["failed", undefined, "server is at its active process limit"]);
  assert.deepEqual((await m.list("p1")).map((y) => y.id), [s.id]);
  assert.equal((await m.tasks("p1", s.id))[0]!.session, undefined);

  const { mk: mk2, specs: specs2 } = setup();
  const m2 = mk2({ orchestration: ORCH });
  await m2.start();
  const p2 = await parent(m2, specs2);
  const drained = m2.drain(5000);
  const [y] = result(await p2.delegate([{ title: "b", prompt: "x" }]));
  assert.deepEqual([y!.state, y!.session, y!.text], ["failed", undefined, "server is draining"]);
  assert.deepEqual((await m2.list("p1")).map((z) => z.id), [p2.s.id]);
  await drained;
});

test("부모가 멈춘 때 자식 프로세스가 뜨는 중이면 그 자식 세션은 남지 않는다", async () => {
  const { mk, specs, ctl: gate } = setup();
  const m = mk({ orchestration: ORCH });
  await m.start();
  const { s, delegate } = await parent(m, specs);
  const ctl = new AbortController();
  const n = specs.length;
  let open!: () => void;
  gate.hold = new Promise((r) => (open = r));
  const p = delegate([{ title: "a", prompt: "never" }], ctl.signal);
  await until(() => specs.length > n);
  ctl.abort();
  open();
  const [x] = result(await p);
  assert.deepEqual([x!.state, x!.session, x!.text], ["stopped", undefined, "stopped before it started"]);
  assert.deepEqual((await m.list("p1")).map((y) => y.id), [s.id]);
  assert.equal(existsSync(specs.at(-1)!.sessionDir), false);
});

// A parent without a workspace: its children's cwd is the parent's session folder.
test("부모를 지우면 맡긴 일 세션도 함께 지워진다: 자식 프로세스가 살아 있어도(Windows EBUSY 없이), 자식 하나만 지우면 그것만", async () => {
  const { mk, specs, p } = setup();
  const m = mk({ orchestration: ORCH });
  await m.start();
  const { s, delegate } = await parent(m, specs);
  const r = result(await delegate([{ title: "a", prompt: "1" }, { title: "b", prompt: "2" }, { title: "c", prompt: "3" }]));
  const [a, b, c] = r.map((x) => x.session!);
  await m.history("p1", a!); // the child's process is up again (as when the user opens it), its cwd the parent's folder
  assert.equal(specs.findLast((x) => x.sessionId === a)!.cwd, specs.findLast((x) => x.sessionId === s.id)!.cwd);
  await m.remove("p1", c!); // one child alone: only it
  assert.deepEqual((await m.list("p1")).map((x) => x.id).sort(), [s.id, a!, b!].sort());
  await m.remove("p1", s.id);
  assert.deepEqual(await m.list("p1"), []);
  assert.equal(existsSync(p.sessionDir("p1", s.id)), false);
  assert.equal(m.activeCount, 0);
});

test("도는 중인 부모를 지우면 도는 자식이 멈추고 모두 지워진다", async () => {
  const { mk, specs, p } = setup();
  const m = mk({ orchestration: { ...ORCH, maxParallel: 2 } });
  await m.start();
  const { s, delegate } = await parent(m, specs);
  const run = delegate([{ title: "a", prompt: "__hang__" }, { title: "b", prompt: "__hang__" }, { title: "c", prompt: "x" }]); // the test's signal never aborts
  await until(async () => (await m.tasks("p1", s.id)).filter((t) => t.state === "running").length === 2);
  await sleep(200);
  await m.remove("p1", s.id);
  assert.deepEqual(result(await run).map((x) => x.state), ["stopped", "stopped", "stopped"]);
  assert.deepEqual(await m.list("p1"), []);
  assert.equal(existsSync(p.sessionDir("p1", s.id)), false);
  assert.equal(m.activeCount, 0);
});

test("오래된 세션 정리: 부모와 자식은 한 묶음(가장 최근 것이 기간 안이면 모두 남김), 부모 없는 자식은 따로", async () => {
  const { mk, specs, p, root } = setup();
  const m = mk({ orchestration: ORCH });
  await m.start();
  const DAY = 86_400_000, now = Date.now();
  const age = (id: string, days: number) => {
    const f = path.join(p.sessionDir("p1", id), "meta.json");
    writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, "utf8")), lastUsedAt: new Date(now - days * DAY).toISOString() }));
  };
  const fam = async () => {
    const { s, delegate } = await parent(m, specs);
    const [c] = result(await delegate([{ title: "c", prompt: "x" }]));
    return { parent: s.id, child: c!.session! };
  };
  const kept1 = await fam(), kept2 = await fam(), gone = await fam(), orphan = await m.create({ profile: "p1", owner: "u1", parent: "no-such-parent", task: "t" });
  const fresh = await m.create({ profile: "p1", owner: "u1" });
  for (const [d, x] of [[40, kept1.parent], [1, kept1.child], [1, kept2.parent], [40, kept2.child], [40, gone.parent], [35, gone.child], [40, orphan.id]] as const) age(x, d);
  await m.stop();
  const m2 = mk({ orchestration: ORCH, serverId: "s2", addr: "s2:1", localRunDir: path.join(root, "run2") });
  await m2.start();
  assert.equal(await m2.pruneSessions(30, now), 3);
  assert.deepEqual((await m2.list("p1")).map((x) => x.id).sort(), [kept1.parent, kept1.child, kept2.parent, kept2.child, fresh.id].sort());
});

test("ALLOW_ORCHESTRATION 없는 서버: 자식(meta.parent)이 없는 세션의 삭제와 정리는 그 세션만", async () => {
  const { mk, p } = setup({ orchestrate: false });
  const m = mk();
  await m.start();
  const now = Date.now();
  const [a, b, c] = [await m.create({ profile: "p1", owner: "u1" }), await m.create({ profile: "p1", owner: "u1" }), await m.create({ profile: "p1", owner: "u1" })];
  await m.remove("p1", a.id);
  assert.deepEqual((await m.list("p1")).map((x) => x.id), [b.id, c.id]);
  const f = path.join(p.sessionDir("p1", b.id), "meta.json");
  writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, "utf8")), lastUsedAt: new Date(now - 40 * 86_400_000).toISOString() }));
  assert.equal(await m.pruneSessions(30, now), 1);
  assert.deepEqual((await m.list("p1")).map((x) => x.id), [c.id]);
});

test("/v1/extra-paths의 orchestrate는 도구가 실제로 실릴 때만: 자유 프로파일 설정이 꺼진 서버, Pi 1.5 미만(SYSTEM.md 없으면 꺼짐)", async () => {
  const noFree = setup();
  const m1 = noFree.mk({ orchestration: ORCH, allowFreeProfiles: false });
  await m1.start();
  assert.equal("orchestration" in (await m1.extraPathInfo("p1")), false);

  const old = setup({ runtimeVersion: "1.4.0" });
  const m2 = old.mk({ orchestration: ORCH });
  await m2.start();
  assert.deepEqual([(await m2.extraPathInfo("p1")).orchestration, (await m2.extraPathInfo("p1")).orchestrate], [true, false]);
  writeFileSync(path.join(old.p.profileDir("p1"), "agent", "SYSTEM.md"), "sys");
  assert.equal((await m2.extraPathInfo("p1")).orchestrate, true);
  const s = await m2.create({ profile: "p1", owner: "u1" });
  await m2.send("p1", s.id, "hi");
  assert.equal(old.specs.findLast((x) => x.sessionId === s.id)!.delegate?.toolPath, DELEGATE_TOOL_PATH);
});

const metaOf = (p: ReturnType<typeof paths>, id: string) => path.join(p.sessionDir("p1", id), "meta.json");
const ageTo = (p: ReturnType<typeof paths>, id: string, at: number) => {
  const f = metaOf(p, id);
  writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, "utf8")), lastUsedAt: new Date(at).toISOString() }));
};

test("부모를 지울 때 자식은 폴더 이름·parent·owner가 맞는 세션만: 꾸며진 meta로 남의 세션이 지워지지 않고, 읽지 못하는 meta가 삭제를 막지 않는다", async () => {
  const { mk, p } = setup();
  const m = mk({ orchestration: ORCH });
  await m.start();
  const par = await m.create({ profile: "p1", owner: "u1" });
  const victim = await m.create({ profile: "p1", owner: "u2" });
  const otherOwner = await m.create({ profile: "p1", owner: "u2", parent: par.id, task: "t" }); // claims the parent, another user's
  const kid = await m.create({ profile: "p1", owner: "u1", parent: par.id, task: "t" });
  const forged = path.join(p.sessionsRoot("p1"), "forged"); // a folder whose meta names the victim's id
  mkdirSync(forged);
  writeFileSync(path.join(forged, "meta.json"), JSON.stringify({ ...(await m.get("p1", victim.id)), owner: "u1", parent: par.id }));
  const broken = path.join(p.sessionsRoot("p1"), "broken");
  mkdirSync(broken);
  writeFileSync(path.join(broken, "meta.json"), "{");
  await m.remove("p1", par.id);
  assert.deepEqual([par.id, kid.id].map((id) => existsSync(p.sessionDir("p1", id))), [false, false]);
  assert.deepEqual([victim.id, otherOwner.id].map((id) => existsSync(metaOf(p, id))), [true, true]);
  assert.deepEqual([existsSync(forged), existsSync(broken)], [true, true]);
});

test("지우는 중인 세션은 새 턴·새 자식을 거절하고(409), 삭제가 실패로 끝나면 풀린다", async () => {
  const { mk, specs, root } = setup();
  const m = mk({ orchestration: ORCH });
  await m.start();
  const { s, delegate } = await parent(m, specs);
  const [c] = result(await delegate([{ title: "a", prompt: "x" }]));
  const m2 = mk({ orchestration: ORCH, serverId: "s2", addr: "s2:1", localRunDir: path.join(root, "run2") });
  await m2.start();
  await m2.send("p1", c!.session!, "held elsewhere"); // the other server holds the child: the delete fails at it
  const del = m.remove("p1", s.id);
  const deleting = (e: any) => e.statusCode === 409 && e.message === "session is being deleted";
  await assert.rejects(m.send("p1", s.id, "late"), deleting);
  await assert.rejects(m.create({ profile: "p1", owner: "u1", parent: s.id, task: "t" }), deleting);
  await assert.rejects(del, (e: any) => e.statusCode === 409 && e.message === "session is owned by another server");
  assert.equal((await m.send("p1", s.id, "again")).text, "echo: again");
});

test("오래된 세션 정리: 정리가 도는 사이에 쓰인 세션은 남는다(설정 없는 서버, 자식 없는 세션)", async () => {
  const { mk, p } = setup({ orchestrate: false });
  const m = mk();
  await m.start();
  const now = Date.now();
  const a = await m.create({ profile: "p1", owner: "u1" });
  await sleep(20);
  const b = await m.create({ profile: "p1", owner: "u1" });
  await m.create({ profile: "p1", owner: "u1" });
  for (const s of [a, b]) ageTo(p, s.id, now - 40 * 86_400_000);
  // While the pass removes its first session, the other one gets a message (the answer comes back, the process stays up).
  const remove = m.remove.bind(m);
  let first = true;
  (m as any).remove = async (profile: string, id: string, ...rest: any[]) => {
    if (first) { first = false; await m.send("p1", id === a.id ? b.id : a.id, "hi"); }
    return (remove as any)(profile, id, ...rest);
  };
  assert.equal(await m.pruneSessions(30, now), 1);
  assert.equal([a, b].filter((s) => existsSync(metaOf(p, s.id))).length, 1);
});

test("오래된 세션 정리: 기간 안의 세션은 어떤 묶음으로도 지워지지 않는다(손으로 고친 사슬, 다른 소유자, 정리 중에 생긴 자식)", async () => {
  const { mk, p } = setup({ orchestrate: false });
  const m = mk();
  await m.start();
  const DAY = 86_400_000, now = Date.now(), OLD = now - 40 * DAY;
  const mkS = (owner: string, parentId?: string) => m.create({ profile: "p1", owner, ...(parentId ? { parent: parentId, task: "t" } : {}) });
  const A = await mkS("u1"), B = await mkS("u1", A.id), C = await mkS("u1", B.id); // A old, B fresh, C old
  const A2 = await mkS("u1"), B2 = await mkS("u1", A2.id), C2 = await mkS("u1", B2.id); // A2, B2 old, C2 fresh
  const P = await mkS("u1"), Q = await mkS("u2", P.id); // P old, Q fresh and another owner's: not P's child
  const P2 = await mkS("u1"), Q2 = await mkS("u2", P2.id); // P2 fresh, Q2 old
  const R = await mkS("u1"); // old; a child of it appears while the pass runs
  const F = await mkS("u1");
  for (const s of [A, C, A2, B2, P, Q2, R]) ageTo(p, s.id, OLD);
  const remove = m.remove.bind(m);
  let first = true, late = "";
  const calls: string[] = [];
  (m as any).remove = async (profile: string, id: string, ...rest: any[]) => {
    calls.push(id);
    if (first && id !== R.id) { first = false; late = (await mkS("u1", R.id)).id; }
    return (remove as any)(profile, id, ...rest);
  };
  const removed = await m.pruneSessions(30, now);
  const left = new Set((await m.list("p1")).map((x) => x.id));
  for (const s of [B, C2, Q, P2, F]) assert.ok(left.has(s.id), `fresh ${s.id} kept`);
  assert.ok(late && left.has(late), "the child made during the pass is kept");
  // R went first (its child came after, an orphan), or its group grew meanwhile and was skipped.
  if (calls[0] !== R.id) assert.ok(left.has(R.id) && !calls.includes(R.id), "a group that grew is skipped");
  for (const s of [A2, B2, P, Q2]) assert.ok(!left.has(s.id), `old ${s.id} removed`);
  assert.ok(removed >= 4);
});

test("메시지를 받지 못한 자식이라도 다른 서버가 쥐었으면 지우지 않고 기록에 session을 남긴다", async () => {
  const { mk, specs, root, p } = setup();
  const m = mk({ orchestration: ORCH });
  await m.start();
  const m2 = mk({ orchestration: ORCH, serverId: "s2", addr: "s2:1", localRunDir: path.join(root, "run2") });
  await m2.start();
  const { s, delegate } = await parent(m, specs);
  const create = m.create.bind(m);
  (m as any).create = async (input: any) => { const c = await create(input); if (input.parent) await m2.send("p1", c.id, "taken"); return c; };
  const [x] = result(await delegate([{ title: "a", prompt: "x" }]));
  assert.deepEqual([x!.state, x!.text], ["failed", "session is owned by another server"]);
  assert.ok(x!.session && existsSync(metaOf(p, x!.session)));
  assert.equal((await m.tasks("p1", s.id))[0]!.session, x!.session);
});

test("메시지를 받지 못한 자식이라도 사람이 보낸 턴이 걸려 있으면 지우지 않는다", async () => {
  const { mk, specs, p } = setup();
  const m = mk({ orchestration: ORCH });
  await m.start();
  const { s, delegate } = await parent(m, specs);
  const create = m.create.bind(m);
  let human: Promise<{ text: string }> | undefined;
  (m as any).create = async (input: any) => {
    const c = await create(input);
    if (input.parent) { human = m.send("p1", c.id, "__slowtext__"); await until(() => specs.some((x) => x.sessionId === c.id)); await sleep(300); }
    return c;
  };
  const ctl = new AbortController();
  const run = delegate([{ title: "a", prompt: "never" }], ctl.signal);
  await until(() => !!human);
  await sleep(500); // the delegate's message waits behind the person's turn
  ctl.abort();
  const [x] = result(await run);
  assert.deepEqual([x!.state, x!.text], ["stopped", "stopped before it started"]);
  assert.ok(x!.session && existsSync(metaOf(p, x!.session)));
  assert.equal((await human!).text, "echo: __slowtext__");
  assert.equal((await m.tasks("p1", s.id))[0]!.session, x!.session);
});
