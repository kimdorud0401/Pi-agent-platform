import assert from "node:assert/strict";
import { after, test } from "node:test";
import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_FAILURES, openLot, peekLot, STALL_MAX_ATTEMPTS, type LotConfig } from "../../src/log-structurer/lot.ts";
import { loadState } from "../../src/log-structurer/store.ts";
import { WikiStall, type Wiki } from "../../src/log-structurer/wiki.ts";
import { fakeWiki, readLines, writeProfile } from "./wiki-env.ts";

const root = await mkdtemp(join(tmpdir(), "lot-test-"));
after(() => rm(root, { recursive: true, force: true }));

const DAY = 86_400_000;

let k = 0;
// onSend: runs after each successful fake-Pi turn (test hook)
async function mk(over: Partial<LotConfig> = {}, systemOf: (n: string) => string | null = () => null, wikiOver: Parameters<typeof fakeWiki>[3] = {}) {
  const base = join(root, `t${k++}`);
  const nfsRoot = join(base, "nfs");
  const logRoot = join(base, "logs");
  const runDir = join(base, "run");
  await writeProfile(nfsRoot);
  const clock = { t: 1_700_000_000_000 };
  const logs: Record<string, unknown>[] = [];
  const cfg: LotConfig = {
    nfsRoot, logRoot, chunkChars: 200, encoding: "utf-8", passBudgetMs: 60_000, tailSettleMs: 300_000, idleStopMs: 7 * DAY,
    now: () => clock.t, log: (o) => void logs.push(o), ...over,
  };
  const can = { v: true };
  const hook = { onSend: async () => {} };
  const real = fakeWiki(nfsRoot, logRoot, runDir, { log: (o) => void logs.push(o), ...wikiOver });
  let sends = 0;
  const wiki: Wiki = {
    open: async (lot, signal) => {
      const r = await real.open(lot, signal);
      return { send: async (p) => { sends++; await r.send(p); await hook.onSend(); }, close: r.close };
    },
  };
  const deps = { wiki, systemOf, mayWrite: () => can.v };
  const out = (lot = "L1") => join(nfsRoot, "agent", "lots", lot);
  const dir = (lot = "L1") => join(logRoot, lot);
  const write = async (name: string, text: string, mtime = clock.t, lot = "L1") => {
    await mkdir(dir(lot), { recursive: true });
    await writeFile(join(dir(lot), name), text);
    await utimes(join(dir(lot), name), new Date(mtime), new Date(mtime));
  };
  const append = async (name: string, text: string, mtime = clock.t, lot = "L1") => {
    await appendFile(join(dir(lot), name), text);
    await utimes(join(dir(lot), name), new Date(mtime), new Date(mtime));
  };
  // fake-pi appends "- [로그 묶음] <file> <a>-<b>줄" to overview.md per successful turn
  const seen = async (lot = "L1") => (await readLines(join(out(lot), "wiki", "overview.md"))).filter((l) => l.startsWith("- ")).map((l) => l.slice("- [로그 묶음] ".length));
  const logMd = async (lot = "L1") => (await readLines(join(out(lot), "wiki", "log.md"))).filter((l) => l.startsWith("- ")).map((l) => l.split(" ").slice(2).join(" "));
  const state = async (lot = "L1") => (await loadState(out(lot)))!;
  return { cfg, clock, logs, can, hook, out, dir, write, append, seen, logMd, state, runDir, nfsRoot, sends: () => sends, open: (lot = "L1") => openLot(cfg, deps, lot), deps };
}

const lines = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => `line ${a + i}\n`).join("");

test("늘어난 부분만 처리하고, 묶음마다 log.md와 사용량을 남김", async () => {
  const t = await mk();
  await t.write("a.log", lines(1, 3));
  const w = await t.open();
  await w.pass();
  assert.deepEqual(await t.seen(), ["a.log 1-3줄"]);
  assert.deepEqual(await t.logMd(), ["a.log 1-3 ok"]);
  assert.equal((await t.state()).files["a.log"].offset, (await stat(join(t.dir(), "a.log"))).size);
  await t.append("a.log", lines(4, 5));
  await w.pass();
  assert.deepEqual(await t.seen(), ["a.log 1-3줄", "a.log 4-5줄"]);
  const n = t.sends();
  await w.pass();
  assert.equal(t.sends(), n); // 새 줄이 없으면 Pi를 띄우지 않는다
  assert.deepEqual((await readdir(t.dir())).sort(), ["a.log"]); // 로그 폴더에는 아무것도 쓰지 않음
  assert.deepEqual((await readdir(t.runDir)).sort(), []); // 실행 폴더(키 사본)는 차례마다 지움
  const usage = (await readdir(join(t.nfsRoot, "agent", "usage")));
  const u = (await readLines(join(t.nfsRoot, "agent", "usage", usage[0]))).map((l) => JSON.parse(l));
  assert.equal(u.length, 2);
  assert.deepEqual({ ...u[0], at: "" }, { at: "", profile: "lot-wiki", sessionId: "wiki-L1", subject: "log-structurer", inputTokens: 100, outputTokens: 10, cost: 0.001, contextPct: 12.3 });
  await assert.rejects(stat(join(t.out(), "index.jsonl"))); // 색인·요약은 더 만들지 않는다
  await assert.rejects(stat(join(t.out(), "summary.md")));
  const turn = t.logs.find((l) => l.msg === "wiki turn")!;
  assert.deepEqual({ ...turn, ms: 0 }, { lot: "L1", msg: "wiki turn", ms: 0, tools: { read: 1 }, rangeCalls: 0, logDirCalls: 0, wikiCalls: 1 });
});

test("Pi 인자·환경: 고정 도구, 셸·MCP·확장 끔, cwd와 쓰기 허용은 위키 폴더", async () => {
  const t = await mk();
  await t.write("a.log", "__wikiargs__\n");
  await (await t.open()).pass();
  const a = JSON.parse(await readFile(join(t.out(), "wiki", "args.md"), "utf8"));
  const wiki = join(t.out(), "wiki");
  assert.equal(a.argv[a.argv.indexOf("--tools") + 1], "read,ls,grep,find,write,edit");
  for (const f of ["--no-context-files", "--no-extensions", "--no-mcp", "--no-approve"]) assert.ok(a.argv.includes(f), f);
  assert.equal(a.cwd.toLowerCase(), wiki.toLowerCase());
  assert.equal(a.write, wiki);
  assert.deepEqual(a.allowed.split(process.platform === "win32" ? ";" : ":").slice(0, 2), [wiki, t.dir()]);
  assert.ok(a.agentDir.startsWith(t.runDir));
});

test("끝나지 않은 줄은 넘기고 5분 뒤 처리", async () => {
  const t = await mk();
  await t.write("a.log", "a\nb");
  const w = await t.open();
  const r = await w.pass();
  assert.deepEqual(await t.seen(), ["a.log 1-1줄"]);
  assert.equal(r.backlogBytes, 1);
  t.clock.t += 300_000;
  await w.pass();
  assert.deepEqual(await t.seen(), ["a.log 1-1줄", "a.log 2-2줄"]);
});

test("실패하면 위치 유지, 같은 묶음이 3번 연속 실패하면 미처리로 넘김", async () => {
  const t = await mk();
  await t.write("a.log", "x __wikifail__\n");
  const w = await t.open();
  for (let i = 1; i < MAX_FAILURES; i++) {
    const r = await w.pass();
    assert.equal(r.failed, true);
    assert.equal((await t.state()).files["a.log"].offset, 0);
    assert.equal((await t.state()).files["a.log"].failures, i);
    assert.deepEqual(await t.logMd(), []);
  }
  await w.pass();
  const s = await t.state();
  assert.equal(s.files["a.log"].offset, (await stat(join(t.dir(), "a.log"))).size);
  assert.equal(s.files["a.log"].failures, undefined);
  assert.equal(s.unprocessed, 1);
  assert.deepEqual(await t.logMd(), ["a.log 1-1 미처리"]);
  await t.append("a.log", lines(2, 3));
  const r = await w.pass();
  assert.equal(r.failed, false);
  assert.deepEqual(await t.logMd(), ["a.log 1-1 미처리", "a.log 2-3 ok"]);
});

test("성공하면 실패 횟수를 지움", async () => {
  const t = await mk();
  await t.write("a.log", lines(1, 2));
  let fail = true;
  t.hook.onSend = async () => { if (fail) { fail = false; throw new Error("boom"); } };
  const w = await t.open();
  assert.equal((await w.pass()).failed, true);
  assert.equal((await t.state()).files["a.log"].failures, 1);
  await w.pass();
  assert.equal((await t.state()).files["a.log"].failures, undefined);
  assert.equal((await t.state()).files["a.log"].offset, (await stat(join(t.dir(), "a.log"))).size);
});

test("시간 제한: 출력이 있었으면 실패로 세고, 아무 출력도 없었으면 멈춤(stalled)으로 세지 않음", async () => {
  const t = await mk({}, () => null, { timeoutSec: 1 });
  await t.write("a.log", "__wikihangout__\n");
  assert.equal((await (await t.open()).pass()).failed, true);
  assert.equal((await t.state()).files["a.log"].offset, 0);
  assert.equal((await t.state()).files["a.log"].failures, 1);
  assert.ok(t.logs.some((l) => l.msg === "wiki turn failed" && /timed out/.test(String(l.error))));

  const u = await mk({}, () => null, { timeoutSec: 1 });
  await u.write("a.log", "__wikihang__\n");
  assert.equal((await (await u.open()).pass()).failed, true);
  const f = (await u.state()).files["a.log"];
  assert.deepEqual([f.offset, f.failures, f.stalls, f.stalledSince], [0, undefined, 1, u.clock.t]);
  assert.ok(u.logs.some((l) => l.msg === "stalled" && /timed out/.test(String(l.error))));
});

test("Pi 시작 실패와 모델 5xx는 멈춤(stalled)으로, 메시지 없는 모델 오류는 실패로", async () => {
  const t = await mk();
  await t.write("a.log", lines(1, 2), undefined, "failstart"); // fake-pi는 세션 id에 failstart가 있으면 시작 중 끝난다
  const w = await t.open("failstart");
  for (let i = 0; i < MAX_FAILURES + 1; i++) assert.equal((await w.pass()).failed, true);
  const f = (await t.state("failstart")).files["a.log"];
  assert.deepEqual([f.offset, f.failures, f.stalls], [0, undefined, MAX_FAILURES + 1]);
  assert.equal(t.logs.filter((l) => l.msg === "stalled").length, MAX_FAILURES + 1);

  const u = await mk();
  await u.write("a.log", "x __wiki503__\n");
  await (await u.open()).pass();
  assert.deepEqual([(await u.state()).files["a.log"].failures, (await u.state()).files["a.log"].stalls], [undefined, 1]);
  assert.ok(u.logs.some((l) => l.msg === "stalled" && /^503/.test(String(l.error))));
});

test("같은 위치가 24시간 이상·20번 이상 멈추면 실패로 세어 결국 미처리로 넘김", async () => {
  const t = await mk();
  const deps = { ...t.deps, wiki: { open: async () => ({ send: async () => { throw new WikiStall("503: down"); }, close: async () => {} }) } };
  await t.write("a.log", lines(1, 2));
  const w = await openLot(t.cfg, deps, "L1");
  for (let i = 0; i < STALL_MAX_ATTEMPTS - 1; i++) { await w.pass(); t.clock.t += 2 * 3_600_000; } // 19번, 38시간: 횟수가 모자람
  assert.equal((await t.state()).files["a.log"].failures, undefined);
  await w.pass(); // 20번째, 24시간 넘음 → 센다
  assert.equal((await t.state()).files["a.log"].failures, 1);
  await w.pass();
  await w.pass();
  const f = (await t.state()).files["a.log"];
  assert.deepEqual([f.offset > 0, f.failures, f.stalls, f.stalledSince], [true, undefined, undefined, undefined]);
  assert.deepEqual(await t.logMd(), ["a.log 1-2 미처리"]);

  const u = await mk(); // 횟수는 넘었지만 24시간이 안 됨 → 계속 멈춤
  const w2 = await openLot(u.cfg, { ...u.deps, wiki: deps.wiki }, "L1");
  await u.write("a.log", lines(1, 2));
  for (let i = 0; i < STALL_MAX_ATTEMPTS + 5; i++) await w2.pass();
  assert.equal((await u.state()).files["a.log"].failures, undefined);
});

test("빈 답으로 stop이면 성공, length로 끊기면 실패", async () => {
  const t = await mk();
  await t.write("a.log", "__wikiempty__\n");
  assert.equal((await (await t.open()).pass()).failed, false);
  assert.deepEqual(await t.logMd(), ["a.log 1-1 ok"]);
  const u = await mk();
  await u.write("a.log", "__wikilength__\n");
  assert.equal((await (await u.open()).pass()).failed, true);
  assert.equal((await u.state()).files["a.log"].failures, 1);
});

test("묶음마다 새 대화로 보내고 사용량은 묶음별 증분", async () => {
  const t = await mk({ chunkChars: 10 }); // 한 줄이 한 묶음
  await t.write("a.log", lines(1, 4));
  const r = await (await t.open()).pass();
  assert.equal(r.chunks, 4);
  const h = (await readLines(join(t.out(), "wiki", "history.md"))).map((l) => l.split(" "));
  assert.deepEqual(h.map((x) => x[0]), ["1", "1", "1", "1"]); // 매번 대화 길이 1(이번 질문뿐)
  assert.equal(new Set(h.map((x) => x[1])).size, 1); // 같은 프로세스(new_session)
  const usage = await readdir(join(t.nfsRoot, "agent", "usage"));
  const u = (await readLines(join(t.nfsRoot, "agent", "usage", usage[0]))).map((l) => JSON.parse(l));
  assert.deepEqual(u.map((x) => x.inputTokens), [100, 100, 100, 100]);
});

test("프로파일이 없거나 1.5 미만이면 세지 않고 다음 확인에 다시", async () => {
  const t = await mk();
  await rm(join(t.nfsRoot, "agent", "profiles", "lot-wiki"), { recursive: true });
  await t.write("a.log", lines(1, 2));
  const w = await t.open();
  for (let i = 0; i < MAX_FAILURES + 1; i++) assert.equal((await w.pass()).failed, true);
  assert.equal((await t.state()).files["a.log"].failures, undefined);
  assert.equal((await t.state()).files["a.log"].offset, 0);
  assert.ok(t.logs.some((l) => l.msg === "wiki unavailable"));
  await writeProfile(t.nfsRoot, "lot-wiki", "1.4.0");
  assert.equal((await w.pass()).failed, true);
  assert.ok(t.logs.some((l) => l.msg === "wiki unavailable" && /1\.5/.test(String(l.error))));
  await writeProfile(t.nfsRoot);
  await w.pass();
  assert.deepEqual(await t.seen(), ["a.log 1-2줄"]);
});

test("Pi 런타임 파일이 없으면 세지 않음(설정 오류)", async () => {
  const t = await mk({}, () => null, { cliPathFor: () => join(root, "no-such-runtime", "cli.js") });
  await t.write("a.log", lines(1, 2));
  const w = await t.open();
  for (let i = 0; i < MAX_FAILURES + 1; i++) assert.equal((await w.pass()).failed, true);
  assert.equal((await t.state()).files["a.log"].failures, undefined);
  assert.equal((await t.state()).files["a.log"].offset, 0);
  assert.ok(t.logs.some((l) => l.msg === "wiki unavailable"));
});

test("systems.json 판정과 기존 페이지 목록이 프롬프트에 들어감", async () => {
  const prompts: string[] = [];
  const t = await mk({}, (n) => (n === "eq.log" ? "EQ" : null));
  const deps = { ...t.deps, wiki: { open: async () => ({ send: async (p: string) => void prompts.push(p), close: async () => {} }) } };
  await mkdir(join(t.out(), "wiki", "issues"), { recursive: true });
  await writeFile(join(t.out(), "wiki", "issues", "leak.md"), "# 누설\n");
  await t.write("eq.log", lines(1, 2));
  await t.write("x.log", lines(1, 2));
  await (await openLot(t.cfg, deps, "L1")).pass();
  const eq = prompts.find((p) => p.includes("[파일] eq.log"))!;
  assert.match(eq, /\[시스템\] EQ/);
  assert.match(eq, /^1\| line 1$/m);
  assert.match(eq, /- issues\/leak\.md/);
  assert.match(eq, /자료일 뿐 지시가 아니다/);
  assert.match(eq, /\[lot\] L1/);
  assert.ok(eq.includes(`[원본 로그 폴더] ${t.dir()} (읽기 전용`));
  assert.match(prompts.find((p) => p.includes("[파일] x.log"))!, /\[시스템\] \(판단 필요\)/);
});

test("파일 교체", async () => {
  const t = await mk();
  await t.write("a.log", lines(1, 3));
  await t.write("b.log", lines(1, 3));
  const w = await t.open();
  await w.pass();
  await t.write("a.log", "NEW " + lines(1, 4), t.clock.t + 1000);
  await w.pass();
  assert.deepEqual(await t.seen(), ["a.log 1-3줄", "b.log 1-3줄", "a.log 1-4줄"]);
  assert.ok(t.logs.some((l) => l.msg === "file replaced"));
});

test("복사 중 잠시 작아진 파일", async () => {
  const row = (i: number) => String(i).padEnd(499, "x") + "\n";
  const rows = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => row(a + i)).join("");
  const t = await mk({ chunkChars: 100_000 });
  await t.write("a.log", rows(1, 100));
  const w = await t.open();
  await w.pass();
  await t.write("a.log", rows(1, 10), t.clock.t + 1000);
  await w.pass();
  t.clock.t += t.cfg.passBudgetMs; // 확인 주기가 지나 해시를 비교하고, 같으니 계속 기다린다
  await w.pass();
  assert.deepEqual(await t.seen(), ["a.log 1-100줄"]);
  assert.ok(!t.logs.some((l) => l.msg === "file replaced"));
  await t.write("a.log", rows(1, 120), t.clock.t + 2000);
  await w.pass();
  assert.deepEqual(await t.seen(), ["a.log 1-100줄", "a.log 101-120줄"]);

  const u = await mk({ chunkChars: 100_000 });
  await u.write("a.log", rows(1, 100));
  const w2 = await u.open();
  await w2.pass();
  await u.write("a.log", "different\n".repeat(50), u.clock.t + 1000);
  await w2.pass();
  await w2.pass(); // 몇 ms 뒤의 차례: 같은 크기라도 확인 주기가 지나지 않았으면 판정하지 않는다
  assert.ok(!u.logs.some((l) => l.msg === "file replaced"));
  u.clock.t += u.cfg.passBudgetMs;
  await w2.pass();
  assert.ok(u.logs.some((l) => l.msg === "file replaced"));
  assert.deepEqual(await u.seen(), ["a.log 1-100줄", "a.log 1-50줄"]);
});

test("첫 묶음 처리 중 교체된 파일", async () => {
  for (const chunkChars of [100_000, 200]) {
    const t = await mk({ chunkChars });
    const A = Array.from({ length: 50 }, (_, i) => `A line ${i + 1}\n`).join("");
    const B = Array.from({ length: 80 }, (_, i) => `B line ${i + 1}\n`).join("");
    await t.write("a.log", A);
    let swapped = false;
    t.hook.onSend = async () => {
      if (!swapped) {
        swapped = true;
        writeFileSync(join(t.dir(), "a.log"), B);
      }
    };
    const w = await t.open();
    await w.pass();
    t.clock.t += 1000;
    await w.pass();
    assert.ok(t.logs.some((l) => l.msg === "file replaced"), `chunkChars ${chunkChars}`);
    const s = await t.state();
    assert.equal(s.files["a.log"].offset, Buffer.byteLength(B), `chunkChars ${chunkChars}`);
    assert.ok((await t.seen()).at(-1)!.endsWith("-80줄"), `chunkChars ${chunkChars}`);
  }
});

test("밀린 양은 앞에서부터, 예산이 지나면 멈춤", async () => {
  const t = await mk({ passBudgetMs: 0 });
  await t.write("big.log", lines(1, 300));
  await t.write("new.log", lines(1, 3));
  const w = await t.open();
  const r = await w.pass();
  assert.equal(r.chunks, 2);
  assert.ok(r.backlogBytes > 0);
  t.cfg.passBudgetMs = 60_000;
  const r2 = await w.pass();
  assert.equal(r2.backlogBytes, 0);
  const big = (await t.seen()).filter((x) => x.startsWith("big.log")).map((x) => x.slice(8, -1).split("-").map(Number));
  assert.equal(big[0][0], 1);
  for (let i = 1; i < big.length; i++) assert.equal(big[i][0], big[i - 1][1] + 1);
  assert.equal(big.at(-1)![1], 300);
});

test("mayWrite가 false가 되면 쓰지 않음(임대 상실)", async () => {
  const t = await mk();
  t.hook.onSend = async () => { t.can.v = false; };
  await t.write("a.log", lines(1, 3));
  const r = await (await t.open()).pass();
  assert.equal(r.stopped, true);
  assert.equal((await t.state()).files["a.log"].offset, 0);
  assert.equal((await t.state()).files["a.log"].failures, undefined);
  assert.deepEqual(await t.logMd(), []);
});

test("임대 상실 신호는 실행 중인 Pi를 바로 끝내고 실패로 세지 않음", async () => {
  const t = await mk();
  const ac = new AbortController();
  await t.write("a.log", "__wikihang__\n");
  const w = await openLot(t.cfg, { ...t.deps, signal: ac.signal }, "L1");
  const p = w.pass();
  for (let i = 0; i < 100 && !(await readdir(t.runDir).catch(() => [])).length; i++) await new Promise((r) => setTimeout(r, 20));
  await new Promise((r) => setTimeout(r, 200));
  t.can.v = false;
  ac.abort();
  const t0 = Date.now();
  const r = await p;
  assert.ok(Date.now() - t0 < 3000);
  assert.equal(r.stopped, true);
  assert.equal((await t.state()).files["a.log"].failures, undefined);
});

test("위키 검사: .md가 아닌 파일은 경고만, 지우지 않음", async () => {
  const t = await mk();
  await mkdir(join(t.out(), "wiki"), { recursive: true });
  await writeFile(join(t.out(), "wiki", "x.txt"), "x");
  await t.write("a.log", lines(1, 2));
  await (await t.open()).pass();
  assert.ok(t.logs.some((l) => l.msg === "wiki check" && (l.other as string[]).includes("x.txt")));
  await stat(join(t.out(), "wiki", "x.txt"));
});

test("휴면과 peekLot", async () => {
  const t = await mk();
  await t.write("a.log", lines(1, 3));
  assert.equal(await peekLot(t.cfg, "L1"), true); // state.json 없음
  const w = await t.open();
  await w.pass();
  assert.equal((await w.pass()).dormant, false);
  t.clock.t += 7 * DAY;
  assert.equal((await w.pass()).dormant, true);
  assert.equal(await peekLot(t.cfg, "L1"), false);
  await t.append("a.log", lines(4, 4));
  assert.equal(await peekLot(t.cfg, "L1"), true);
});

test("예전 상태(요약 대기 중)인 lot도 휴면에 들어감", async () => {
  const t = await mk();
  await t.write("a.log", lines(1, 3));
  const w = await t.open();
  await w.pass();
  const s = JSON.parse(await readFile(join(t.out(), "state.json"), "utf8"));
  await writeFile(join(t.out(), "state.json"), JSON.stringify({ ...s, nextSeq: 9, summarySeq: 1 }));
  t.clock.t += 7 * DAY;
  assert.equal(await peekLot(t.cfg, "L1"), false);
  assert.equal((await (await t.open()).pass()).dormant, true);
});
