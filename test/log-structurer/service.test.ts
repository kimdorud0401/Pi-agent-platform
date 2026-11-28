import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { after, test } from "node:test";
import { appendFile, copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Structurer, type ServiceConfig } from "../../src/log-structurer/service.ts";
import { loadState } from "../../src/log-structurer/store.ts";
import type { Wiki } from "../../src/log-structurer/wiki.ts";
import { createGeneration, readLease } from "../../src/shared/lease.ts";
import { FAKE_PI, fakeWiki, readLines, writeProfile } from "./wiki-env.ts";

const root = await mkdtemp(join(tmpdir(), "svc-test-"));
const svcs: Structurer[] = [];
after(async () => {
  await Promise.all(svcs.map((s) => s.stop()));
  await rm(root, { recursive: true, force: true });
});

const DAY = 86_400_000;
const until = async (f: () => boolean | Promise<boolean>, ms = 3000) => {
  const end = Date.now() + ms;
  while (!(await f())) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 20));
  }
};

let k = 0;
async function env() {
  const base = join(root, `t${k++}`);
  const nfsRoot = join(base, "nfs");
  const logRoot = join(base, "logs");
  await writeProfile(nfsRoot);
  const clock = { t: Date.now() };
  const logs: Record<string, unknown>[] = [];
  const out = (lot: string) => join(nfsRoot, "agent", "lots", lot);
  const systemsFile = join(nfsRoot, "agent", "systems.json");
  // Every send passes the gate first: a closed gate holds the turn like a slow model.
  const gate = { open: true, wait: Promise.resolve(), release: () => {} };
  const hold = () => { gate.open = false; gate.wait = new Promise<void>((r) => (gate.release = () => { gate.open = true; r(); })); };
  let sends = 0;
  let runs = 0;
  const wikiFor = (id: string, maxConcurrent = 4): Wiki => {
    const real = fakeWiki(nfsRoot, logRoot, join(base, `run-${id}`), { maxConcurrent, log: (o) => void logs.push(o) });
    return {
      open: async (lot, signal, _where, folder) => {
        const r = await real.open(lot, signal, undefined, folder);
        runs++;
        return { rangeDir: r.rangeDir, send: async (p, i) => { sends++; await gate.wait; return r.send(p, i); }, close: r.close };
      },
    };
  };
  const write = async (lot: string, name: string, text: string, mtime = clock.t) => {
    await mkdir(join(logRoot, lot), { recursive: true });
    await writeFile(join(logRoot, lot, name), text);
    await utimes(join(logRoot, lot, name), new Date(mtime), new Date(mtime));
  };
  const append = async (lot: string, name: string, text: string) => {
    await appendFile(join(logRoot, lot, name), text);
    await utimes(join(logRoot, lot, name), new Date(clock.t), new Date(clock.t));
  };
  const seen = async (lot: string) => (await readLines(join(out(lot), "wiki", "log.md"))).filter((l) => l.startsWith("- ")).map((l) => l.split(" ").slice(2).join(" "));
  const offset = async (lot: string, name = "a.log") => (await loadState(out(lot)))?.files[name]?.offset ?? 0;
  const mk = (id: string, o: Partial<ServiceConfig> = {}) => {
    const s = new Structurer({
      nfsRoot, logRoot, rangeBytes: 200, encodings: ["utf-8", "euc-kr"], passBudgetMs: 60_000, tailSettleMs: 300_000, idleStopMs: 7 * DAY,
      now: () => clock.t, log: (x) => void logs.push(x), instanceId: id, wiki: wikiFor(id), scanMs: 3_600_000, idleScanMs: 1000, leaseTtlMs: 600, renewMs: 200, maxLots: 100,
      ...o,
    });
    svcs.push(s);
    return s;
  };
  const svc = async (id: string, o: Partial<ServiceConfig> = {}) => {
    const s = mk(id, o);
    await s.start();
    return s;
  };
  const text = (n = 30) => Array.from({ length: n }, (_, i) => `line ${i + 1} xxxxxxxxxxxxxxxx`).join("\n") + "\n";
  return { base, nfsRoot, logRoot, clock, logs, out, systemsFile, write, append, seen, offset, mk, svc, text, wikiFor, hold, gate, sends: () => sends, runs: () => runs };
}

test("전체 흐름", async () => {
  const e = await env();
  await e.write("L1", "a.log", e.text(5));
  await e.write("L2", "b.log", e.text(5));
  const s = await e.svc("A");
  await s.tick();
  await s.idle();
  for (const lot of ["L1", "L2"]) {
    assert.ok((await e.seen(lot)).length > 0);
    assert.ok(await loadState(e.out(lot)));
    assert.match(await readFile(join(e.out(lot), "wiki", "overview.md"), "utf8"), /^# 개요/);
    assert.equal(JSON.parse(await readFile(join(e.out(lot), "lease.json.1"), "utf8")).owner, "A");
  }
});

test("서비스 두 대가 lot을 나눔", async () => {
  const e = await env();
  for (const l of ["L1", "L2", "L3", "L4"]) await e.write(l, "a.log", e.text(5));
  const a = await e.svc("A", { maxLots: 2 });
  const b = await e.svc("B", { maxLots: 2 });
  await a.tick();
  await b.tick();
  await a.idle();
  await b.idle();
  assert.equal(a.held.length, 2);
  assert.equal(b.held.length, 2);
  assert.deepEqual([...a.held, ...b.held].sort(), ["L1", "L2", "L3", "L4"]);
  for (const l of ["L1", "L2", "L3", "L4"]) {
    const s = await e.seen(l);
    assert.ok(s.length > 0);
    assert.equal(new Set(s).size, s.length); // 같은 묶음을 두 번 처리하지 않음
  }
  e.logs.length = 0;
  await a.tick();
  await b.tick();
  assert.equal(e.logs.filter((l) => /left/.test(String(l.msg))).length, 0);

  const e2 = await env();
  for (const l of ["L1", "L2", "L3", "L4"]) await e2.write(l, "a.log", e2.text(5));
  const solo = await e2.svc("A", { maxLots: 1 });
  await solo.tick();
  await solo.idle();
  assert.equal(e2.logs.find((l) => /left/.test(String(l.msg)))?.remaining, 3);
});

test("남이 맡은 lot은 건드리지 않음", async () => {
  const e = await env();
  await e.write("L1", "a.log", e.text(5));
  const a = await e.svc("A");
  const b = await e.svc("B");
  await a.tick();
  await a.idle();
  const n = e.sends();
  await b.tick();
  await b.idle();
  assert.deepEqual(b.held, []);
  assert.equal(e.sends(), n);
});

test("임대를 잃으면 쓰지 않고, 인수한 쪽이 이어서 처리", async () => {
  const e = await env();
  await e.write("L1", "a.log", e.text(30));
  e.hold();
  const a = await e.svc("A");
  await a.tick();
  await until(() => e.sends() > 0);
  const leaseFile = join(e.out("L1"), "lease.json");
  const gens = (await readdir(e.out("L1"))).filter((n) => /^lease\.json\.\d+$/.test(n)).map((n) => Number(n.split(".").pop()));
  const next = Math.max(...gens) + 1;
  assert.ok(await createGeneration(leaseFile, next, { owner: "B", addr: "B", expiresAt: Date.now() + 60_000 }));
  await until(() => !a.held.includes("L1"), 800);
  const snap = async () => [await readFile(join(e.out("L1"), "wiki", "log.md"), "utf8").catch(() => ""), await readFile(join(e.out("L1"), "state.json"), "utf8").catch(() => "")];
  const before = await snap();
  e.gate.release();
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(await snap(), before);
  await writeFile(`${leaseFile}.${next}`, JSON.stringify({ owner: "B", addr: "B", expiresAt: 0 }));
  const b = await e.svc("B");
  await b.tick();
  await b.idle();
  assert.equal(await e.offset("L1"), (await stat(join(e.logRoot, "L1", "a.log"))).size);
  const ranges = (await e.seen("L1")).map((x) => x.split(" ")[1].split("-").map(Number));
  assert.equal(ranges[0][0], 1);
  for (let i = 1; i < ranges.length; i++) assert.equal(ranges[i][0], ranges[i - 1][1] + 1);
  assert.equal(ranges.at(-1)![1], 30);
});

test("실패한 차례는 다음 확인까지 쉬어 3번이 한 번에 소진되지 않음", async () => {
  const e = await env();
  await e.write("L1", "a.log", "x __wikifail__\n" + e.text(5));
  const s = await e.svc("A");
  await s.idle();
  assert.equal((await loadState(e.out("L1")))!.files["a.log"].failures, 1);
  await s.tick();
  await s.idle();
  assert.equal((await loadState(e.out("L1")))!.files["a.log"].failures, 2);
});

test("끝나지 않은 줄만 남으면 헛돌지 않음", async () => {
  const e = await env();
  await e.write("L1", "a.log", "a\nb");
  const s = await e.svc("A");
  await s.tick();
  await s.idle();
  assert.ok(e.logs.filter((l) => l.lot === "L1" && "chunks" in l).length <= 2);
});

test("한 lot의 오류가 다른 lot을 막지 않음", async () => {
  const e = await env();
  await e.write("L1", "a.log", e.text(5));
  await e.write("L2", "a.log", e.text(5));
  await mkdir(e.out("L1"), { recursive: true });
  await writeFile(join(e.out("L1"), "state.json"), "{");
  const s = await e.svc("A");
  await s.tick();
  await s.idle();
  assert.ok((await e.seen("L2")).length > 0);
  assert.ok(e.logs.some((l) => l.lot === "L1" && l.error));
});

test("일시적 오류는 다음 확인에 다시 하고, openLot 실패만 미룸", async () => {
  const e = await env();
  await e.write("L1", "a.log", e.text(5));
  await e.write("L2", "a.log", e.text(5));
  await mkdir(e.out("L1"), { recursive: true });
  await writeFile(join(e.out("L1"), "state.json"), "{"); // peekLot에서 실패(임대 전)
  await mkdir(e.out("L2"), { recursive: true });
  await writeFile(join(e.out("L2"), "wiki"), "not a folder"); // openLot에서 실패(위키 폴더)
  const s = await e.svc("A");
  await s.idle();
  const gens = async () => (await readdir(e.out("L2"))).filter((n) => /^lease\.json\.\d+$/.test(n)).length;
  assert.equal(await gens(), 1);
  assert.equal(e.logs.filter((l) => l.msg === "lot failed").length, 2);
  await rm(join(e.out("L1"), "state.json"));
  await s.tick(); // 시계를 움직이지 않은 다음 확인
  await s.idle();
  assert.ok((await e.seen("L1")).length > 0);
  assert.equal(await gens(), 1);
  e.clock.t += 1000; // idleScanMs
  await s.tick();
  await s.idle();
  assert.equal(await gens(), 2);
});

test("잘못된 lot 이름은 건너뜀", async () => {
  const e = await env();
  await e.write("L1", "a.log", e.text(2));
  await mkdir(join(e.logRoot, "a..b"), { recursive: true });
  await writeFile(join(e.logRoot, "x.txt"), "x");
  const s = await e.svc("A");
  await s.tick();
  await s.tick();
  await s.idle();
  const lots = await readdir(join(e.nfsRoot, "agent", "lots"));
  assert.ok(!lots.includes("a..b") && !lots.includes("x.txt"));
  assert.equal(e.logs.filter((l) => l.lot === "a..b").length, 1);
});

test("휴면과 재개", async () => {
  const e = await env();
  await e.write("L1", "a.log", e.text(5));
  const s = await e.svc("A");
  await s.tick();
  await s.idle();
  e.clock.t += 7 * DAY;
  await s.tick();
  await s.idle();
  assert.deepEqual(s.held, []);
  assert.equal(await readLease(join(e.out("L1"), "lease.json")), null);
  const n = (await e.seen("L1")).length;
  const s2 = await e.svc("A2");
  await s2.tick();
  await s2.idle();
  assert.deepEqual(s2.held, []);
  e.clock.t += 1000;
  await e.append("L1", "a.log", "new line here\n");
  await s.tick();
  await s.idle();
  assert.ok((await e.seen("L1")).length > n);
});

test("stop은 임대를 반환", async () => {
  const e = await env();
  await e.write("L1", "a.log", e.text(5));
  const s = await e.svc("A");
  await s.tick();
  await s.idle();
  assert.ok(await readLease(join(e.out("L1"), "lease.json")));
  await s.stop();
  assert.equal(await readLease(join(e.out("L1"), "lease.json")), null);
});

test("stop은 진행 중인 Pi를 끝내고 임대를 반환, 실패로 세지 않음", async () => {
  const e = await env();
  await e.write("L1", "a.log", "__wikihang__\n");
  const s = await e.svc("A");
  await until(() => e.sends() > 0);
  await new Promise((r) => setTimeout(r, 200));
  const t0 = Date.now();
  await s.stop();
  assert.ok(Date.now() - t0 < 3000);
  assert.equal(await readLease(join(e.out("L1"), "lease.json")), null);
  assert.equal((await loadState(e.out("L1")))!.files["a.log"].failures, undefined);
});

test("systems.json이 깨지면 기동 실패, 실행 중이면 직전 목록 유지", async () => {
  const e = await env();
  await mkdir(join(e.nfsRoot, "agent"), { recursive: true });
  await writeFile(e.systemsFile, "{");
  await assert.rejects(e.mk("A").start());
  await writeFile(e.systemsFile, JSON.stringify([{ pattern: "a\\.log$", system: "S1" }]));
  const s = await e.svc("B");
  await writeFile(e.systemsFile, "{");
  await e.write("L1", "a.log", e.text(5));
  await s.tick();
  await s.idle();
  assert.ok((await e.seen("L1")).length > 0);
  assert.ok(e.logs.some((l) => /systems/.test(String(l.msg))));
});

test("임대 유효 시간이 지나 쓰기를 멈춘 일꾼은 버리고 다음에 새로 연다", async () => {
  const e = await env();
  await e.write("L1", "a.log", e.text(3));
  // 갱신이 없고 fence(1초)가 늦어, mayWrite만 먼저(400ms) false가 된다. 턴은 시작 후 700ms에 끝난다
  e.hold();
  const s = e.mk("A", { renewMs: 3_600_000 });
  const t0 = Date.now();
  setTimeout(() => e.gate.release(), 700).unref();
  await s.start();
  await until(async () => !s.held.includes("L1") && (await readLease(join(e.out("L1"), "lease.json"))) === null, 3000);
  assert.ok(Date.now() - t0 >= 600);
  assert.ok(!e.logs.some((l) => l.msg === "lease lost"));
  await s.tick();
  await s.idle();
  assert.ok(existsSync(join(e.out("L1"), "lease.json.2")));
  assert.ok((await e.seen("L1")).length > 0);
});

test("Pi 동시 실행 상한은 한 위키 실행기를 lot들이 함께 쓴다", async () => {
  const e = await env();
  await e.write("L1", "a.log", e.text(3));
  await e.write("L2", "a.log", e.text(3));
  e.hold();
  const s = e.mk("A", { wiki: e.wikiFor("A", 1) });
  await s.start();
  await until(() => e.sends() >= 1);
  await new Promise((r) => setTimeout(r, 200)); // 두 번째 Pi가 뜰 틈
  assert.equal(e.runs(), 1);
  e.gate.release();
  await until(() => e.runs() >= 2); // idle() can return between the two lots when the machine is loaded
  await s.idle();
  assert.equal(e.runs(), 2);
});

// main.ts: a fake Pi runtime on the test NFS (fake-pi copied to the runtime's cli.js path).
async function fakeRuntime(nfsRoot: string, version = "1.5.2") {
  const dir = join(nfsRoot, "agent", "runtime", "pi", version, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "bundle");
  await mkdir(dir, { recursive: true });
  await copyFile(FAKE_PI, join(dir, "cli.js"));
}

test("main.ts 환경변수와 프로파일 검사", async () => {
  const run = (env: Record<string, string>) => spawnSync(process.execPath, ["src/log-structurer/main.ts"], { env: { PATH: process.env.PATH!, ...env }, encoding: "utf8" });
  const r = run({});
  assert.equal(r.status, 1);
  assert.match(r.stderr, /NFS_ROOT, LOG_ROOT/);
  const nfs = join(root, "main-env", "nfs");
  const req = { NFS_ROOT: nfs, LOG_ROOT: join(root, "main-env", "logs"), WIKI_RUN_DIR: join(root, "main-env", "run") };
  for (const [k, v] of [["RANGE_BYTES", "abc"], ["RANGE_BYTES", "1000"], ["LOG_ENCODINGS", "utf-8,cp949"], ["LOG_ENCODING", "utf-16le"]]) {
    const r2 = run({ ...req, [k]: v });
    assert.equal(r2.status, 1, `${k}=${v}`);
    assert.match(r2.stderr, new RegExp(k), `${k}=${v}`);
  }
  const r3 = run({ ...req, WIKI_RUN_DIR: join(nfs, "run") }); // 키 사본이 NFS에 생기면 안 된다
  assert.equal(r3.status, 1);
  assert.match(r3.stderr, /WIKI_RUN_DIR must not be or lie inside NFS_ROOT/);
  // 프로파일·런타임 문제는 기동을 막지 않는다: wiki unavailable을 남기고 계속 돈다
  const live = async (want: RegExp) => {
    const child = spawn(process.execPath, ["src/log-structurer/main.ts"], { env: { PATH: process.env.PATH!, ...req }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout!.on("data", (d) => (out += d));
    child.stderr!.on("data", (d) => (out += d));
    try {
      await until(() => want.test(out), 8000);
      assert.equal(child.exitCode, null);
    } finally { child.kill("SIGKILL"); }
  };
  await live(/"msg":"wiki unavailable".*profile \\"lot-wiki\\" not found/);
  await writeProfile(nfs, "lot-wiki", "1.4.0");
  await live(/"msg":"wiki unavailable".*needs Pi 1\.5/);
  await writeProfile(nfs);
  await live(/"msg":"wiki unavailable".*Pi runtime not readable/);
  await writeProfile(nfs, "other");
  assert.equal(run({ ...req, WIKI_PROFILE: "other", WIKI_TIMEOUT_SEC: "0" }).status, 1);
  assert.equal(run({ ...req, WIKI_PROFILE: "other", LOG_ENCODING: "nope" }).status, 1);
});

test("main.ts는 SCRIPT_ROOT를 읽어 겹치는 카테고리를 정제하지 않고, 상대 경로나 LOG_ROOT와 겹치는 값이면 시작하지 않는다", async () => {
  const base = join(root, "main-script"), nfs = join(base, "nfs"), logs = join(base, "logs"), lib = join(base, "lib");
  const req = { NFS_ROOT: nfs, LOG_ROOT: logs, WIKI_RUN_DIR: join(base, "run") };
  const run = (env: Record<string, string>) => spawnSync(process.execPath, ["src/log-structurer/main.ts"], { env: { PATH: process.env.PATH!, ...req, ...env }, encoding: "utf8", timeout: 20_000 }); // a value it accepts would keep it running
  for (const [v, msg] of [["rel/dir", /SCRIPT_ROOT: "rel\/dir" is not an absolute path/], [join(logs, "scripts"), /SCRIPT_ROOT: ".*" overlaps LOG_ROOT/], [base, /SCRIPT_ROOT: ".*" overlaps LOG_ROOT/]] as const) {
    const r = run({ SCRIPT_ROOT: v });
    assert.equal(r.status, 1, v);
    assert.match(r.stderr, msg, v);
  }
  await mkdir(join(lib, "scripts", "b1"), { recursive: true });
  await mkdir(join(nfs, "agent", "registry"), { recursive: true });
  await writeFile(join(nfs, "agent", "registry", "library.json"), JSON.stringify([{ name: "s", source: join(lib, "scripts", "b1"), description: "d", wiki: true, guide: "g" }]));
  const child = spawn(process.execPath, ["src/log-structurer/main.ts"], { env: { PATH: process.env.PATH!, ...req, LIBRARY_ROOTS: lib, SCRIPT_ROOT: join(lib, "scripts") }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout!.on("data", (d) => (out += d));
  child.stderr!.on("data", (d) => (out += d));
  try {
    await until(() => out.includes('library category \\"s\\" left out: its source overlaps the script root (SCRIPT_ROOT)'), 8000);
  } finally { child.kill("SIGKILL"); }
});

test("main.ts는 스스로 끝나지 않고, 종료 신호에 임대를 반환", async () => {
  const e = await env();
  await fakeRuntime(e.nfsRoot);
  await e.write("L1", "a.log", e.text(5));
  const child = spawn(process.execPath, ["src/log-structurer/main.ts"], {
    env: { PATH: process.env.PATH!, NFS_ROOT: e.nfsRoot, LOG_ROOT: e.logRoot, WIKI_RUN_DIR: join(e.base, "run-main"), SCAN_INTERVAL_SEC: "1" },
    stdio: "ignore",
  });
  let code: number | null | undefined;
  child.on("exit", (c) => void (code = c));
  try {
    await until(async () => (await e.seen("L1")).length > 0, 8000); // 노드 기동 포함
    await e.append("L1", "a.log", "later line\n"); // 다음 확인이 이어서 처리해야 한다
    const n = (await e.seen("L1")).length;
    await until(async () => (await e.seen("L1")).length > n, 8000);
    assert.equal(code, undefined);
    child.kill("SIGTERM");
    await until(() => code !== undefined, 5000);
    // Windows의 kill은 신호 처리기를 거치지 않는다
    if (process.platform !== "win32") {
      assert.equal(code, 0);
      assert.equal(await readLease(join(e.out("L1"), "lease.json")), null);
    }
  } finally {
    child.kill("SIGKILL");
  }
});

test("collection: 원본·결과 위치를 설정으로 받고 lot 자리에는 아무것도 만들지 않음", async () => {
  const e = await env();
  const A = join(e.base, "srcA"), B = join(e.base, "outB");
  await mkdir(join(A, "item1"), { recursive: true });
  await writeFile(join(A, "item1", "x.log"), e.text(5));
  const wheres: unknown[] = [];
  const real = fakeWiki(e.nfsRoot, e.logRoot, join(e.base, "run-C"));
  const wiki: Wiki = { open: (item, signal, where) => (wheres.push(where), real.open(item, signal, where)) };
  const collection = { name: "server-check", sourceRoot: A, outRoot: B };
  const s = await e.svc("C", { collection, wiki });
  await s.tick();
  await s.idle();
  assert.ok(await loadState(join(B, "item1")));
  assert.ok(existsSync(join(B, "item1", "lease.json.1")));
  assert.deepEqual(wheres[0], collection);
  assert.ok(existsSync(join(B, "item1", "wiki", "log.md")));
  assert.equal(existsSync(e.logRoot), false);
  assert.equal(existsSync(join(e.nfsRoot, "agent", "lots")), false);
});

test("collection: 같은 이름의 항목이 lot과 따로 처리됨", async () => {
  const e = await env();
  const A = join(e.base, "srcA"), B = join(e.base, "outB");
  await e.write("X", "a.log", e.text(5));
  await mkdir(join(A, "X"), { recursive: true });
  await writeFile(join(A, "X", "a.log"), e.text(5));
  const lot = await e.svc("L");
  const col = await e.svc("K", { collection: { name: "c", sourceRoot: A, outRoot: B }, wiki: fakeWiki(e.nfsRoot, e.logRoot, join(e.base, "run-K")) });
  await lot.tick(); await col.tick(); await lot.idle(); await col.idle();
  for (const dir of [e.out("X"), join(B, "X")]) {
    assert.ok(await loadState(dir));
    assert.ok(existsSync(join(dir, "wiki", "log.md")));
    assert.ok(existsSync(join(dir, "lease.json.1")));
  }
  assert.notEqual(e.out("X"), join(B, "X"));
});

test("collection: 로그 줄에 collection 이름, 원본이 없으면 그 메시지, systems.json은 쓰지 않음", async () => {
  const e = await env();
  const A = join(e.base, "srcA"), B = join(e.base, "outB");
  await mkdir(join(A, "item1"), { recursive: true });
  await writeFile(join(A, "item1", "x.log"), e.text(5));
  await mkdir(join(e.nfsRoot, "agent"), { recursive: true });
  await writeFile(e.systemsFile, "{ broken"); // a lot structurer would fail to start on this
  const real = fakeWiki(e.nfsRoot, e.logRoot, join(e.base, "run-S"));
  const seen: string[] = [];
  const wiki: Wiki = { open: async (item, signal, where) => { const r = await real.open(item, signal, where); return { ...r, send: (p, i) => (seen.push(p), r.send(p, i)) }; } };
  const s = await e.svc("S", { collection: { name: "c1", sourceRoot: A, outRoot: B, guide: "g" }, wiki });
  await s.tick(); await s.idle();
  assert.ok(seen.length > 0 && seen.every((p) => !p.includes("[시스템]")));
  assert.ok(e.logs.filter((l) => l.lot === "item1").every((l) => l.collection === "c1"));
  const t = await e.svc("T", { collection: { name: "c2", sourceRoot: join(e.base, "nope"), outRoot: B } });
  await t.tick();
  const miss = e.logs.find((l) => l.msg === "collection source not found");
  assert.deepEqual(miss, { collection: "c2", msg: "collection source not found" });
  assert.ok(!e.logs.some((l) => l.msg === "LOG_ROOT not found"));
});

test("운영자가 guide를 적은 lot(collection 이름 lot)도 systems.json을 읽어 [시스템]을 붙임", async () => {
  const e = await env();
  await mkdir(join(e.nfsRoot, "agent"), { recursive: true });
  await writeFile(e.systemsFile, JSON.stringify([{ pattern: "a\\.log$", system: "S1" }]));
  await e.write("L1", "a.log", e.text(5));
  const real = fakeWiki(e.nfsRoot, e.logRoot, join(e.base, "run-G"));
  const seen: string[] = [];
  const wiki: Wiki = { open: async (item, signal, where) => { const r = await real.open(item, signal, where); return { ...r, send: (p, i) => (seen.push(p), r.send(p, i)) }; } };
  const s = await e.svc("G", { collection: { name: "lot", sourceRoot: e.logRoot, outRoot: join(e.nfsRoot, "agent", "lots"), guide: "이슈만 모은다." }, wiki });
  await s.tick(); await s.idle();
  assert.ok(seen.length > 0 && seen.every((p) => p.includes("[시스템]\n- a.log: S1\n") && p.includes("[정리 지침]\n이슈만 모은다.\n")), seen[0]);
});
