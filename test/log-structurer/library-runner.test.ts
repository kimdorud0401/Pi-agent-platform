import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLibraryRunner } from "../../src/log-structurer/library-runner.ts";
import { Structurer } from "../../src/log-structurer/service.ts";
import { loadState } from "../../src/log-structurer/store.ts";
import type { Wiki } from "../../src/log-structurer/wiki.ts";
import type { Category, Library } from "../../src/shared/library.ts";
import { fakeWiki, writeProfile } from "./wiki-env.ts";

const root = await mkdtemp(join(tmpdir(), "runner-test-"));
after(() => rm(root, { recursive: true, force: true }));

const cat = (name: string, o: Partial<Category> = {}): Category => ({ name, description: "d", wiki: true, guide: "g", profiles: [], builtin: name === "lot", sourceRoot: `/s/${name}`, outRoot: `/o/${name}`, ...o });
const until = async (f: () => boolean | Promise<boolean>, ms = 5000) => {
  const end = Date.now() + ms;
  while (!(await f())) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 10));
  }
};

// A registry the test swaps and structurers that only record calls; the scan interval is short so changes show up fast.
function rig(first: Category[]) {
  const set = { cats: first as Category[] | Error };
  const calls: string[] = [];
  const logs: Record<string, unknown>[] = [];
  const failStart = new Set<string>();
  const library: Library = { categories: async () => { if (set.cats instanceof Error) throw set.cats; return set.cats; }, sources: async () => [] };
  const failMake = new Set<string>();
  const make = (c: Category) => {
    if (failMake.has(c.name)) throw new Error("make boom");
    return {
    start: async () => { calls.push(`start ${c.name}:${c.guide ?? ""}`); if (failStart.has(c.name)) throw new Error("boom"); },
    stop: async () => void calls.push(`stop ${c.name}`),
    };
  };
  const runner = createLibraryRunner({ library, make, scanMs: 20, log: (o) => void logs.push(o) });
  return { set, calls, logs, failStart, failMake, runner };
}

test("시작: wiki 켠 카테고리마다 한 번, 끈 것은 안 부름, 등록부 없으면 lot만", async () => {
  const t = rig([cat("lot"), cat("a"), cat("b", { wiki: false })]);
  await t.runner.start();
  assert.deepEqual(t.calls, ["start lot:g", "start a:g"]);
  assert.deepEqual(t.runner.running(), ["lot", "a"]);
  await t.runner.stop();
  assert.deepEqual(t.calls.slice(2).sort(), ["stop a", "stop lot"]);
  const solo = rig([cat("lot")]);
  await solo.runner.start();
  assert.deepEqual(solo.calls, ["start lot:g"]);
  await solo.runner.stop();
});

test("확인 때 바뀐 등록부: 켜짐 시작, 꺼짐·없어짐 정지, 그대로면 다시 안 만듦, 값이 바뀌면 재시작", async () => {
  const t = rig([cat("lot"), cat("a"), cat("b")]);
  await t.runner.start();
  t.calls.length = 0;
  t.set.cats = [cat("lot"), cat("a", { wiki: false }), cat("c"), cat("b", { guide: "new" })];
  await until(() => t.runner.running().sort().join() === "b,c,lot");
  assert.deepEqual([...t.calls].sort(), ["start b:new", "start c:g", "stop a", "stop b"]);
  t.calls.length = 0;
  t.set.cats = [cat("lot", { wiki: false }), cat("c"), cat("b", { guide: "new" })]; // lot off: stops, nothing else is rebuilt
  await until(() => t.runner.running().sort().join() === "b,c");
  await new Promise((r) => setTimeout(r, 80));
  assert.deepEqual(t.calls, ["stop lot"]);
  t.calls.length = 0;
  t.set.cats = [cat("lot"), cat("c", { description: "x" }), cat("b", { guide: "new" })]; // lot on again, c's description changed
  await until(() => t.calls.includes("start c:g") && t.calls.includes("start lot:g"));
  assert.deepEqual([...t.calls].sort(), ["start c:g", "start lot:g", "stop c"]);
  await t.runner.stop();
});

test("한 카테고리의 start 실패는 다른 것을 막지 않고 다음 확인에 다시 시도, categories 실패에도 살아 있음", async () => {
  const t = rig([cat("lot"), cat("a"), cat("b")]);
  t.failStart.add("a");
  await t.runner.start();
  assert.deepEqual(t.runner.running(), ["lot", "b"]);
  assert.ok(t.logs.some((l) => l.category === "a" && l.msg === "category start failed, will retry"));
  t.failStart.clear();
  await until(() => t.runner.running().includes("a"));
  t.set.cats = new Error("nope");
  const n = t.calls.length;
  await until(() => t.logs.some((l) => String(l.msg).startsWith("library unreadable")));
  assert.equal(t.calls.length, n);
  assert.deepEqual(t.runner.running().sort(), ["a", "b", "lot"]);
  await t.runner.stop();
  assert.deepEqual(t.runner.running(), []);
});

test("처음 시작에서 lot이 던지면 start()가 거부되고 남는 것이 없음, 다른 카테고리가 던지면 lot은 돎", async () => {
  const t = rig([cat("lot"), cat("a")]);
  t.failStart.add("lot");
  await assert.rejects(t.runner.start(), /boom/);
  assert.deepEqual(t.runner.running(), []);
  const u = rig([cat("a"), cat("lot")]); // an already started category is stopped again
  u.failStart.add("lot");
  await assert.rejects(u.runner.start(), /boom/);
  assert.deepEqual(u.runner.running(), []);
  assert.ok(u.calls.includes("stop a"));
  const v = rig([cat("lot"), cat("a")]);
  v.failStart.add("a");
  await v.runner.start();
  assert.deepEqual(v.runner.running(), ["lot"]);
  await v.runner.stop();
});

test("나중 확인에서 lot이 던지면 기록하고 다시 시도, 죽지 않음", async () => {
  const t = rig([cat("lot"), cat("a")]);
  await t.runner.start();
  t.set.cats = [cat("lot", { wiki: false }), cat("a")];
  await until(() => !t.runner.running().includes("lot"));
  t.failStart.add("lot");
  t.set.cats = [cat("lot"), cat("a")];
  await until(() => t.logs.some((l) => l.category === "lot" && l.msg === "category start failed, will retry"));
  t.failStart.clear();
  await until(() => t.runner.running().includes("lot"));
  await t.runner.stop();
});

// One scripted answer per check; the last one repeats. Resolves checks() once the script has been consumed.
function scripted(answers: Category[][], opts: { startGate?: Promise<void> } = {}) {
  let n = 0;
  const calls: string[] = [];
  const library: Library = { categories: async () => answers[Math.min(n++, answers.length - 1)], sources: async () => [] };
  const make = (c: Category) => ({
    start: async () => { calls.push(`start ${c.name}`); await opts.startGate; },
    stop: async () => void calls.push(`stop ${c.name}`),
  });
  const runner = createLibraryRunner({ library, make, scanMs: 10, log: () => {} });
  return { runner, calls, checks: () => n };
}

test("한 번만 빠졌다 돌아오면 멈추지도 다시 만들지도 않고, 두 번 연속 빠지면 한 번 멈춤", async () => {
  const lot = cat("lot"), a = cat("a");
  const flap = scripted([[lot, a], [lot], [lot, a], [lot, a]]);
  await flap.runner.start();
  await until(() => flap.checks() >= 6);
  assert.deepEqual(flap.calls, ["start lot", "start a"]);
  await flap.runner.stop();
  const gone = scripted([[lot, a], [lot], [lot]]);
  await gone.runner.start();
  await until(() => !gone.runner.running().includes("a"));
  await until(() => gone.checks() >= 6);
  assert.deepEqual(gone.calls.filter((c) => c.endsWith(" a")), ["start a", "stop a"]);
  await gone.runner.stop();
  const off = scripted([[lot, a], [lot, { ...a, wiki: false }], [lot, a]]); // wiki off for one check only
  await off.runner.start();
  await until(() => off.checks() >= 6);
  assert.deepEqual(off.calls, ["start lot", "start a"]);
  await off.runner.stop();
});

test("lot의 description만 바뀌면 재시작하지 않고, guide가 있으면 재시작", async () => {
  const t = scripted([[cat("lot", { guide: undefined })], [cat("lot", { guide: undefined, description: "new" })]]);
  await t.runner.start();
  await until(() => t.checks() >= 5);
  assert.deepEqual(t.calls, ["start lot"]);
  await t.runner.stop();
  const g = scripted([[cat("lot")], [cat("lot", { description: "new" })]]);
  await g.runner.start();
  await until(() => g.calls.length >= 3);
  assert.deepEqual(g.calls.slice(0, 3), ["start lot", "stop lot", "start lot"]);
  await g.runner.stop();
});

test("wikiProfile이나 wikiMaxConcurrent가 바뀌면 그 카테고리를 재시작하고, lot도 마찬가지", async () => {
  for (const [a, b] of [[cat("a"), cat("a", { wikiProfile: "p" })], [cat("a", { wikiProfile: "p" }), cat("a", { wikiProfile: "p", wikiMaxConcurrent: 2 })], [cat("lot", { guide: undefined }), cat("lot", { guide: undefined, wikiMaxConcurrent: 1 })]]) {
    const t = scripted([[a], [b]]);
    await t.runner.start();
    await until(() => t.calls.length >= 3);
    await t.runner.stop();
    assert.equal(t.calls.slice(0, 3).join(","), `start ${a.name},stop ${a.name},start ${a.name}`);
  }
});

test("make가 던지면 start 실패처럼 기록하고 다시 시도, 처음 시작에서는 lot만 치명적", async () => {
  const t = rig([cat("lot"), cat("a")]);
  t.failMake.add("a");
  await t.runner.start();
  assert.deepEqual(t.runner.running(), ["lot"]);
  assert.ok(t.logs.some((l) => l.category === "a" && l.msg === "category start failed, will retry" && l.error === "make boom"));
  t.failMake.clear();
  await until(() => t.runner.running().includes("a"));
  await t.runner.stop();
  const u = rig([cat("lot")]);
  u.failMake.add("lot");
  await assert.rejects(u.runner.start(), /make boom/);
  assert.deepEqual(u.runner.running(), []);
});

test("등록부에서 없어진 카테고리는 멈춤", async () => {
  const t = rig([cat("lot"), cat("a")]);
  await t.runner.start();
  t.set.cats = [cat("lot")];
  await until(() => t.calls.includes("stop a"));
  assert.deepEqual(t.runner.running(), ["lot"]);
  await t.runner.stop();
});

test("확인이 진행 중일 때 stop()을 부르면 아무것도 남지 않음", async (tc) => {
  // A fake setInterval: a scan timer started after stop() shows up as more checks below instead of keeping the test process alive.
  tc.mock.timers.enable({ apis: ["setInterval"] });
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  const t = scripted([[cat("lot"), cat("a")]], { startGate: gate });
  const started = t.runner.start();
  await until(() => t.calls.length === 1); // first start is blocked on the gate
  const stopped = t.runner.stop();
  open();
  await Promise.allSettled([started, stopped]);
  await stopped;
  assert.deepEqual(t.runner.running(), []);
  assert.equal(t.calls.filter((c) => c.startsWith("start")).length, t.calls.filter((c) => c.startsWith("stop")).length);
  const checks = t.checks();
  tc.mock.timers.tick(100); // ten scan intervals
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(t.checks(), checks, "no scan runs after stop()");
});

test("통합: 카테고리 sc의 출력이 outRoot에 생기고, wiki를 껐다 켜도 이어서 처리", async () => {
  const base = join(root, "int"), nfsRoot = join(base, "nfs"), logRoot = join(base, "logs"), src = join(base, "source");
  await writeProfile(nfsRoot);
  await mkdir(join(src, "item1"), { recursive: true });
  const lines = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => `line ${a + i} xxxxxxxxxxxxxxxx`).join("\n") + "\n";
  await writeFile(join(src, "item1", "x.log"), lines(1, 5));
  const outRoot = join(nfsRoot, "agent", "library", "sc");
  const sc = (wiki: boolean): Category => cat("sc", { wiki, sourceRoot: src, outRoot });
  const set = { cats: [cat("lot", { wiki: false }), sc(true)] };
  const library: Library = { categories: async () => set.cats, sources: async () => [] };
  const real = fakeWiki(nfsRoot, logRoot, join(base, "run"));
  const sent: string[] = [];
  const wiki: Wiki = { open: async (i, s, w) => { const r = await real.open(i, s, w); return { ...r, send: (p, info) => (sent.push(p), r.send(p, info)) }; } };
  const make = (c: Category) => new Structurer({
    nfsRoot, logRoot, rangeBytes: 200, encodings: ["utf-8"], passBudgetMs: 60_000, tailSettleMs: 0, idleStopMs: 7 * 86_400_000, now: Date.now, log: () => {},
    instanceId: "R", wiki, scanMs: 3_600_000, idleScanMs: 1000, leaseTtlMs: 5000, renewMs: 1000, maxLots: 10,
    collection: { name: c.name, sourceRoot: c.sourceRoot, outRoot: c.outRoot, description: c.description, guide: c.guide },
  });
  const runner = createLibraryRunner({ library, make, scanMs: 50, log: () => {} });
  await runner.start();
  const offset = async () => (await loadState(join(outRoot, "item1")))?.files["x.log"]?.offset ?? 0;
  await until(async () => (await offset()) > 0);
  assert.ok(existsSync(join(outRoot, "item1", "state.json")));
  assert.equal(existsSync(join(nfsRoot, "agent", "lots")), false);
  const first = await offset();
  set.cats = [cat("lot", { wiki: false }), sc(false)];
  await until(() => !runner.running().includes("sc"));
  const before = sent.length;
  await writeFile(join(src, "item1", "x.log"), lines(1, 5) + lines(6, 10));
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(sent.length, before, "nothing is processed while the wiki is off");
  assert.equal(await offset(), first);
  set.cats = [cat("lot", { wiki: false }), sc(true)];
  await until(async () => (await offset()) > first);
  const resumed = sent.slice(before).join("\n");
  await runner.stop();
  assert.ok(resumed.includes("x.log 6-") && !resumed.includes("x.log 1-"), "resumes at the saved offset");
});
