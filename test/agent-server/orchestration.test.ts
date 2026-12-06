import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { AgentAdapter, StartSpec } from "../../src/agent-server/adapter.ts";
import { DELEGATE_TOOL_PATH, piAdapter } from "../../src/agent-server/pi-adapter.ts";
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

test("답이 30,000자를 넘으면 잘라서 그렇다고 적는다", async () => {
  const { mk, specs } = setup();
  const m = mk({ orchestration: ORCH });
  await m.start();
  const { delegate } = await parent(m, specs);
  const [x] = result(await delegate([{ title: "long", prompt: "y".repeat(30_100) }]));
  assert.equal(x!.text, `echo: ${"y".repeat(29_994)}\n[잘림: 전체 30106자 중 앞 30000자]`);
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
