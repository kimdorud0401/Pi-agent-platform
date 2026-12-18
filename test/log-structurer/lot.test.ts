import assert from "node:assert/strict";
import { after, test } from "node:test";
import { appendFile, chmod, link, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { MAX_FAILURES, openLot, peekLot, report, STALL_MAX_ATTEMPTS, stripWarnBlock, warnBlock, type LotConfig } from "../../src/log-structurer/lot.ts";
import { SUMMARY_MAX_BYTES } from "../../src/agent-server/session-runner.ts";
import { isPagePath } from "../../src/shared/wiki.ts";
import { loadState } from "../../src/log-structurer/store.ts";
import { folderSeg, WikiStall, type Wiki } from "../../src/log-structurer/wiki.ts";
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
    nfsRoot, logRoot, rangeBytes: 200, encodings: ["utf-8", "euc-kr"], passBudgetMs: 60_000, tailSettleMs: 300_000, idleStopMs: 7 * DAY,
    now: () => clock.t, log: (o) => void logs.push(o), ...over,
  };
  const can = { v: true };
  const hook = { onSend: async () => {}, before: async (_p: string) => {} }; // before: runs ahead of each fake-Pi turn and may throw
  const prompts: string[] = []; // every wiki prompt, in order
  const real = fakeWiki(nfsRoot, logRoot, runDir, { log: (o) => void logs.push(o), ...wikiOver });
  let sends = 0;
  const wiki: Wiki = {
    open: async (lot, signal, where, folder) => {
      const r = await real.open(lot, signal, where, folder);
      return { rangeDir: r.rangeDir, send: async (p, i) => { sends++; prompts.push(p); await hook.before(p); const a = await r.send(p, i); await hook.onSend(); return a; }, close: r.close };
    },
  };
  const deps = { wiki, systemOf, mayWrite: () => can.v };
  const out = (lot = "L1") => join(nfsRoot, "agent", "lots", lot);
  const dir = (lot = "L1") => join(logRoot, lot);
  const write = async (name: string, text: string, mtime = clock.t, lot = "L1") => {
    await mkdir(dirname(join(dir(lot), name)), { recursive: true }); // name may be "sub/a.log"
    await writeFile(join(dir(lot), name), text);
    await utimes(join(dir(lot), name), new Date(mtime), new Date(mtime));
  };
  const append = async (name: string, text: string, mtime = clock.t, lot = "L1") => {
    await appendFile(join(dir(lot), name), text);
    await utimes(join(dir(lot), name), new Date(mtime), new Date(mtime));
  };
  // fake-pi appends "- <file> <a>-<b>줄 (원본 인코딩 <enc>)" to overview.md per range of a successful turn
  const seen = async (lot = "L1") => (await readLines(join(out(lot), "wiki", "overview.md"))).filter((l) => l.startsWith("- ")).map((l) => l.slice(2).replace(/ \(원본 인코딩 [^)]*\)$/, ""));
  const logMd = async (lot = "L1") => (await readLines(join(out(lot), "wiki", "log.md"))).filter((l) => l.startsWith("- ")).map((l) => l.split(" ").slice(2).join(" "));
  // log.md without the time: every line, report lines included
  const logAll = async (lot = "L1") => (await readLines(join(out(lot), "wiki", "log.md"))).slice(1).map((l) => (l.startsWith("- ") ? l.split(" ").slice(2).join(" ") : l));
  const state = async (lot = "L1") => (await loadState(out(lot)))!;
  return { cfg, clock, logs, can, hook, prompts, out, dir, write, append, seen, logMd, logAll, state, runDir, nfsRoot, sends: () => sends, open: (lot = "L1") => openLot(cfg, deps, lot), deps };
}

const lines = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => `line ${a + i}\n`).join("");

test("__proto__, constructor라는 이름의 로그도 보통 파일로 처리", async () => {
  const t = await mk();
  await t.write("__proto__", lines(1, 2));
  await t.write("constructor", lines(1, 3));
  const w = await t.open();
  await w.pass();
  assert.deepEqual((await t.seen()).sort(), ["__proto__ 1-2줄", "constructor 1-3줄"]);
  const again = (await t.state()).files;
  assert.equal(again["__proto__"].offset, (await stat(join(t.dir(), "__proto__"))).size);
  await w.pass(); // reloaded state: nothing new
  assert.equal((await t.seen()).length, 2);
});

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
  assert.deepEqual({ ...u[0], at: "" }, { at: "", profile: "lot-wiki", sessionId: "wiki-L1", subject: "log-structurer", inputTokens: 100, outputTokens: 10, cost: 0.001, contextPct: 12.3, prompts: "wiki@1" });
  await assert.rejects(stat(join(t.out(), "index.jsonl"))); // 색인·요약은 더 만들지 않는다
  await assert.rejects(stat(join(t.out(), "summary.md")));
  const turn = t.logs.find((l) => l.msg === "wiki turn")!;
  assert.deepEqual({ ...turn, ms: 0 }, { lot: "L1", msg: "wiki turn", ms: 0, tools: { read: 1 }, rangeCalls: 1, logDirCalls: 0, wikiCalls: 0, ranges: ["a.log 1-3"], fallback: 0, escaped: 0 });
});

test("Pi 인자·환경: 고정 도구, 셸·MCP·확장 끔, cwd와 쓰기 허용은 위키 폴더, 범위 폴더는 읽기 허용 맨 뒤", async () => {
  const t = await mk();
  await t.write("a.log", "__wikiargs__\n");
  await (await t.open()).pass();
  const a = JSON.parse(await readFile(join(t.out(), "wiki", "args.md"), "utf8"));
  const wiki = join(t.out(), "wiki");
  assert.equal(a.argv[a.argv.indexOf("--tools") + 1], "read,ls,grep,find,write,edit");
  for (const f of ["--no-context-files", "--no-extensions", "--no-mcp", "--no-approve"]) assert.ok(a.argv.includes(f), f);
  assert.equal(a.cwd.toLowerCase(), wiki.toLowerCase());
  assert.equal(a.write, wiki);
  const allowed = a.allowed.split(process.platform === "win32" ? ";" : ":");
  assert.deepEqual(allowed.slice(0, 2), [wiki, t.dir()]);
  assert.equal(allowed.at(-1), join(t.runDir, "L1", "range"));
  assert.ok(a.agentDir.startsWith(t.runDir));
  assert.deepEqual(a.ranges, ["1| __wikiargs__\n"]);
  assert.ok(a.prompt.includes(`- a.log 1-1줄 (원본 인코딩 ascii) → ${join(t.runDir, "L1", "range", "r1.txt")}`));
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
  const deps = { ...t.deps, wiki: { open: async () => ({ rangeDir: join(t.runDir, "stub"), send: async (): Promise<string> => { throw new WikiStall("503: down"); }, close: async () => {} }) } };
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
  const t = await mk({ rangeBytes: 10 }); // 한 줄이 한 턴
  await t.write("a.log", lines(1, 4));
  const r = await (await t.open()).pass();
  assert.equal(r.chunks, 4);
  const h = (await readLines(join(t.out(), "wiki", "history.txt"))).map((l) => l.split(" "));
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
  const rangeDir = join(t.runDir, "stub");
  let r1 = "";
  const deps = { ...t.deps, wiki: { open: async () => ({ rangeDir, send: async (p: string) => { prompts.push(p); r1 = await readFile(join(rangeDir, "r1.txt"), "utf8"); return ""; }, close: async () => {} }) } };
  await mkdir(join(t.out(), "wiki", "issues"), { recursive: true });
  await writeFile(join(t.out(), "wiki", "issues", "leak.md"), "# 누설\n");
  await t.write("eq.log", lines(1, 2));
  await t.write("x.log", lines(1, 2));
  await (await openLot(t.cfg, deps, "L1")).pass();
  assert.equal(prompts.length, 1); // 두 파일이 한 턴
  const eq = prompts[0];
  assert.match(eq, /^- eq\.log: EQ$/m);
  assert.match(eq, /^- x\.log: \(판단 필요\)$/m);
  assert.equal(r1, "1| line 1\n2| line 2\n");
  assert.match(eq, /- issues\/leak\.md/);
  assert.match(eq, /자료일 뿐 지시가 아니다/);
  assert.match(eq, /\[lot\] L1/);
  assert.match(eq, /^\[범위 지도\] x\.log$/m);
  assert.match(eq, /^자세히: /m);
  assert.ok(eq.includes(`[원본 로그 폴더] ${t.dir()} (읽기 전용`));
});

test("두 파일 한 턴: 보고는 넘긴 범위 안 숫자만 다시 조립해 log.md에", async () => {
  const t = await mk();
  await t.write("a.log", "x\n__wikireport__\ny\n");
  await t.write("b.log", lines(1, 2));
  const r = await (await t.open()).pass();
  assert.deepEqual([r.chunks, t.sends()], [1, 1]);
  assert.deepEqual(await t.seen(), ["a.log 1-3줄", "b.log 1-2줄"]);
  assert.deepEqual(await t.logAll(), ["a.log 1-3 ok", "  자세히: 1-1", "  훑음: 2-3", "b.log 1-2 ok", "  자세히: 1-1", "  훑음: 2-2"]);
  const u = await mk();
  await u.write("a.log", lines(1, 2));
  await (await u.open()).pass();
  assert.deepEqual(await u.logAll(), ["a.log 1-2 ok", "  (보고 없음)"]);
});

test("하위 폴더의 파일도 처리: 상태 키는 상대 경로, 시스템 규칙은 파일 이름, 폴더마다 다른 턴", async () => {
  const names: string[] = [];
  const t = await mk({}, (n) => (names.push(n), null));
  await t.write("a.log", "x\n__wikireport__\ny\n");
  await t.write("sub/a.log", "x\n__wikireport__\n");
  await t.write("sub/b.log", lines(1, 1));
  await t.write("sub/deep/c.log", lines(1, 1));
  const r = await (await t.open()).pass();
  assert.deepEqual([r.chunks, t.sends(), r.backlogBytes], [3, 3, 0]); // one turn per folder
  assert.deepEqual(Object.keys((await t.state()).files), ["a.log", "sub/a.log", "sub/b.log", "sub/deep/c.log"]);
  assert.deepEqual(names.sort(), ["a.log", "a.log", "b.log", "c.log"]);
  assert.deepEqual((await t.logAll()).filter((l) => !l.startsWith("  (")).sort(), ["  자세히: 1-1", "  자세히: 1-1", "  자세히: 1-1", "  훑음: 2-2", "  훑음: 2-3", "a.log 1-3 ok", "sub/a.log 1-2 ok", "sub/b.log 1-1 ok", "sub/deep/c.log 1-1 ok"]);
  t.clock.t += 7 * DAY;
  assert.equal(await peekLot(t.cfg, "L1"), false);
  await t.write("sub/new.log", lines(1, 1));
  assert.equal(await peekLot(t.cfg, "L1"), true);
});

test("폴더별 위키: 하위 폴더의 턴은 wiki/folders/<seg>/만 쓰고 그 폴더의 로그만 읽으며, 페이지가 섞이지 않음", async () => {
  const t = await mk();
  const ko = "장비1/로그"; // no space: fake-pi parses names as \S+
  await t.write("a.log", lines(1, 1));
  await t.write("sub/a.log", "__wikiargs__\n");
  await t.write(ko + "/b.log", lines(1, 2));
  const w = await t.open();
  await w.pass();
  const wiki = join(t.out(), "wiki"), sub = join(wiki, "folders", "sub"), koDir = join(wiki, "folders", folderSeg(ko));
  const over = async (d: string) => (await readLines(join(d, "overview.md"))).filter((l) => l.startsWith("- ")).map((l) => l.split(" ")[1]);
  assert.deepEqual([await over(wiki), await over(sub), await over(koDir)], [["a.log"], ["a.log"], ["b.log"]]); // names are relative to the turn's folder
  const a = JSON.parse(await readFile(join(sub, "args.md"), "utf8"));
  assert.equal(a.cwd.toLowerCase(), sub.toLowerCase());
  assert.equal(a.write, sub);
  assert.deepEqual(a.allowed.split(process.platform === "win32" ? ";" : ":").slice(0, 2), [sub, join(t.dir(), "sub")]);
  assert.ok(a.prompt.includes("[원본 로그 폴더] " + join(t.dir(), "sub") + " (읽기 전용"));
  const listed = /^- (\S+) 1-1줄/m.exec(a.prompt)![1];
  assert.ok((await stat(join(t.dir(), "sub", listed))).isFile()); // source folder + listed name is the file
  assert.deepEqual((await t.logMd()).sort(), ["a.log 1-1 ok", "sub/a.log 1-1 ok", ko + "/b.log 1-2 ok"].sort()); // log.md keeps item-relative names
  assert.ok(a.prompt.includes("[현재 위키 페이지]\n(없음)")); // the item folder's pages are not shown to a subfolder turn
  assert.deepEqual((await readLines(join(wiki, "folders.md"))).slice(1), ["- [sub](folders/sub/index.md)", "- [" + ko + "](folders/" + folderSeg(ko) + "/index.md)"]);
  // the next turn of the item folder does not list the folders' pages
  const prompts: string[] = [];
  await t.append("a.log", lines(2, 2));
  const stub = join(t.runDir, "stub");
  await (await openLot(t.cfg, { ...t.deps, wiki: { open: async () => ({ rangeDir: stub, send: async (p: string) => { prompts.push(p); return ""; }, close: async () => {} }) } }, "L1")).pass();
  assert.match(prompts[0], /^- overview\.md$/m);
  assert.ok(!prompts[0].includes("- folders/"));
});

test("folderSeg: 안전한 이름은 그대로, 나머지는 해시를 붙여 서로 다르고 페이지 경로로 쓸 수 있음", () => {
  assert.equal(folderSeg("sub"), "sub");
  const dirs = ["sub", "a/b", "a_b", "a b", "장비", "설비", "a--b", "..", "x".repeat(200), "a/b/c/d/e/f/g/h"];
  const segs = dirs.map(folderSeg);
  assert.equal(new Set(segs).size, dirs.length);
  for (const s of segs) assert.ok(isPagePath("folders/" + s + "/issues/x.md"), s);
  assert.equal(folderSeg("장비"), folderSeg("장비")); // stable
});

test("report: a.log는 sub/a.log 뒤의 범위를 가져가지 않음", () => {
  const answer = "자세히: a.log 1-1; sub/a.log 2-2\n훑음: sub/a.log 3-3";
  assert.equal(report(answer, "a.log", ["a.log", "sub/a.log"], 1, 9), "  자세히: 1-1");
  assert.equal(report(answer, "sub/a.log", ["a.log", "sub/a.log"], 1, 9), "  자세히: 2-2\n  훑음: 3-3");
});

test("한 턴은 16개 파일까지, 넘으면 돌아가며", async () => {
  const t = await mk({ rangeBytes: 16, passBudgetMs: 0 }); // 파일마다 1바이트 몫: 첫 줄만
  const names = Array.from({ length: 17 }, (_, i) => `f${String(i).padStart(2, "0")}.log`);
  for (const n of names) await t.write(n, "x\ny\n");
  const w = await t.open();
  await w.pass();
  assert.equal((await t.seen()).length, 16);
  assert.ok(!(await t.seen()).some((x) => x.startsWith("f16.log")));
  await w.pass();
  assert.ok((await t.seen()).includes("f16.log 1-1줄"));
});

test("범위 파일을 읽지 않은 턴은 실패, 위치 유지", async () => {
  const t = await mk();
  await t.write("a.log", "__wikinoread__\n");
  assert.equal((await (await t.open()).pass()).failed, true);
  const f = (await t.state()).files["a.log"];
  assert.deepEqual([f.offset, f.failures], [0, 1]);
  assert.ok(t.logs.some((l) => l.msg === "wiki turn failed" && l.error === "range not read"));
});

test("도구 이벤트에 인자가 없으면 읽었는지 판단하지 않고 성공, 경고만", async () => {
  const t = await mk();
  await t.write("a.log", "__wikinoargs__\n");
  assert.equal((await (await t.open()).pass()).failed, false);
  assert.equal((await t.state()).files["a.log"].offset, "__wikinoargs__\n".length);
  assert.ok(t.logs.some((l) => l.msg === "range reads not checked: tool events carry no arguments"));
});

test("격리와 절반: 함께 실패하면 실패한 파일만 혼자, 몫을 반씩 줄이고, 혼자 3번이면 그 범위만 미처리", async () => {
  const t = await mk();
  await t.write("a.log", "__wikifail__\n" + lines(2, 40));
  await t.write("b.log", lines(1, 3));
  const w = await t.open();
  const failedRanges = () => t.logs.filter((l) => l.msg === "wiki turn failed").map((l) => l.ranges as string[]);
  for (let i = 0; i < MAX_FAILURES; i++) assert.equal((await w.pass()).failed, true);
  const f = failedRanges();
  assert.deepEqual(f.map((x) => x.length), [2, 1, 1]);
  assert.equal(f[0][1], "b.log 1-3");
  const end = (x: string) => Number(x.split("-")[1]);
  assert.ok(end(f[1][0]) <= end(f[0][0]) && end(f[2][0]) < end(f[1][0]), JSON.stringify(f)); // 200/2, 200>>1, 200>>2 바이트
  assert.deepEqual(await t.logMd(), [`a.log 1-${end(f[2][0])} 미처리`]);
  const s = await t.state();
  assert.deepEqual([s.unprocessed, s.files["a.log"].failures, s.files["b.log"].failures, s.files["b.log"].offset], [1, undefined, 1, 0]);
  await w.pass();
  await w.pass();
  assert.deepEqual((await t.state()).files["b.log"].failures, undefined);
  assert.ok((await t.logMd()).includes("b.log 1-3 ok"));
});

test("인코딩 감지: 저장하고 다시 쓰며, 교체된 파일은 다시 감지", async () => {
  const t = await mk();
  const kr = Buffer.from([0xc7, 0xd1, 0x8c, 0x63, 0x0a]); // 한똠(CP949)
  await mkdir(t.dir(), { recursive: true });
  await writeFile(join(t.dir(), "a.log"), Buffer.concat([Buffer.from("__wikiargs__\n"), kr]));
  await utimes(join(t.dir(), "a.log"), new Date(t.clock.t), new Date(t.clock.t));
  const w = await t.open();
  await w.pass();
  let f = (await t.state()).files["a.log"];
  assert.deepEqual([f.enc, f.encAt], ["euc-kr", t.clock.t]);
  const args = () => readFile(join(t.out(), "wiki", "args.md"), "utf8").then((x) => JSON.parse(x));
  assert.deepEqual((await args()).ranges, ["1| __wikiargs__\n2| 한똠\n"]);
  assert.equal(t.logs.filter((l) => l.msg === "encoding detected").length, 1);
  await appendFile(join(t.dir(), "a.log"), Buffer.concat([Buffer.from("__wikiargs__ "), kr]));
  await utimes(join(t.dir(), "a.log"), new Date(t.clock.t), new Date(t.clock.t));
  await w.pass();
  assert.deepEqual((await args()).ranges, ["3| __wikiargs__ 한똠\n"]);
  assert.equal(t.logs.filter((l) => l.msg === "encoding detected").length, 1); // 저장된 값을 씀
  await t.write("a.log", "__wikiargs__ 한글 utf-8 파일, 교체됨\n", t.clock.t + 1000);
  t.clock.t += 1000;
  await w.pass();
  f = (await t.state()).files["a.log"];
  assert.ok(t.logs.some((l) => l.msg === "file replaced"));
  assert.equal(f.enc, "utf-8");
  assert.deepEqual(t.logs.filter((l) => l.msg === "encoding detected").map((l) => l.enc), ["euc-kr", "utf-8"]);
});

test("대체 수: 다른 인코딩 줄과 \\xNN 줄은 범위 파일 태그, log.md 끝에 수", async () => {
  const t = await mk();
  await mkdir(t.dir(), { recursive: true });
  await writeFile(join(t.dir(), "a.log"), Buffer.concat([Buffer.from("__wikiargs__ 한글\n"), Buffer.from([0xc7, 0xd1, 0x0a, 0x61, 0xff, 0x0a])]));
  await utimes(join(t.dir(), "a.log"), new Date(t.clock.t), new Date(t.clock.t));
  await (await t.open()).pass();
  const a = JSON.parse(await readFile(join(t.out(), "wiki", "args.md"), "utf8"));
  assert.deepEqual(a.ranges, ["1| __wikiargs__ 한글\n2|[enc:euc-kr] 한\n3|[bytes] a\\xFF\n"]);
  assert.match(a.prompt, /\[enc:…\] 다른 인코딩으로 읽은 줄 1개/);
  assert.deepEqual(await t.logMd(), ["a.log 1-3 ok (대체 1줄, 바이트 1줄)"]);
  assert.deepEqual([t.logs.find((l) => l.msg === "wiki turn")!.fallback, t.logs.find((l) => l.msg === "wiki turn")!.escaped], [1, 1]);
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
  const t = await mk({ rangeBytes: 100_000 });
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

  const u = await mk({ rangeBytes: 100_000 });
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
  for (const rangeBytes of [100_000, 200]) {
    const t = await mk({ rangeBytes });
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
    assert.ok(t.logs.some((l) => l.msg === "file replaced"), `rangeBytes ${rangeBytes}`);
    const s = await t.state();
    assert.equal(s.files["a.log"].offset, Buffer.byteLength(B), `rangeBytes ${rangeBytes}`);
    assert.ok((await t.seen()).at(-1)!.endsWith("-80줄"), `rangeBytes ${rangeBytes}`);
  }
});

test("밀린 양은 앞에서부터, 예산이 지나면 멈춤", async () => {
  const t = await mk({ passBudgetMs: 0 });
  await t.write("big.log", lines(1, 300));
  await t.write("new.log", lines(1, 3));
  const w = await t.open();
  const r = await w.pass();
  assert.equal(r.chunks, 1); // 두 파일이 한 턴에, 그 뒤 예산이 지남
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

test("index.md: 서비스가 턴마다 씀. 맨 위 페이지 먼저, 첫 폴더별 묶음, 제목은 머리·첫 제목·파일 이름, 설명은 한 줄로 잘라 괄호를 막음", async () => {
  const t = await mk();
  const wiki = join(t.out(), "wiki");
  await t.write("a.log", lines(1, 3));
  const tab = String.fromCharCode(9);
  t.hook.onSend = async () => {
    await mkdir(join(wiki, "issues", "old"), { recursive: true });
    await mkdir(join(wiki, "systems"), { recursive: true });
    await writeFile(join(wiki, "timeline.md"), "---\ntype: timeline\ntitle: 시각순 사건\ndescription: 주요 사건\n---\n# 다른 제목\n");
    await writeFile(join(wiki, "zz.md"), "# 맨 위 페이지\n");
    await writeFile(join(wiki, "issues", "b.md"), "---\ntype: issue\ntitle: [가짜](http://x) \\ 링크" + tab + "끝\ndescription: " + "가".repeat(250) + "\n---\n# b\n");
    await writeFile(join(wiki, "issues", "a.md"), "앞줄\n# 머리 없는 이슈\n");
    await writeFile(join(wiki, "issues", "old", "c.md"), "본문만\n");
    await writeFile(join(wiki, "systems", "eq1.md"), "---\ntype: system\ndescription: \"EQ1 상태\"\n---\n# EQ1\n");
    await writeFile(join(wiki, "index.md"), "# 에이전트가 쓴 목차\n"); // overwritten by the service
  };
  await (await t.open()).pass();
  assert.equal(await readFile(join(wiki, "index.md"), "utf8"), [
    "# 목차",
    "",
    "- [개요](overview.md)",
    "- [시각순 사건](timeline.md) — 주요 사건",
    "- [맨 위 페이지](zz.md)",
    "",
    "## issues",
    "",
    "- [머리 없는 이슈](issues/a.md)",
    "- [\\[가짜\\](http://x) \\\\ 링크 끝](issues/b.md) — " + "가".repeat(199) + "…",
    "- [c](issues/old/c.md)",
    "",
    "## systems",
    "",
    "- [EQ1](systems/eq1.md) — EQ1 상태",
    "",
    "- [처리 기록](log.md)",
    "",
  ].join("\n"));
});

test("근거 확인: 이번 턴에 바뀐 페이지의 파일:N과 N-M을 정제한 줄 수와 비교, 이름 경계, 교체 줄이 있는 페이지와 바뀌지 않은 페이지는 건너뜀", async () => {
  const t = await mk();
  const wiki = join(t.out(), "wiki");
  await t.write("a.log", lines(1, 5));
  await mkdir(wiki, { recursive: true });
  await writeFile(join(wiki, "old.md"), "a.log:999\n"); // not changed by the turn
  t.hook.onSend = async () => {
    await writeFile(join(wiki, "x.md"), "a.log:3, a.log:2-5, a.log:0, (a.log:6) a.log:4-9 sub/a.log:99 ba.log:99 a.log:99999999999999999999999 a.log: 7\n");
    await writeFile(join(wiki, "y.md"), "> 원본 로그 a.log는 교체되어 남아 있지 않다 (교체 2026-11-28 14:05)\na.log:999\n");
    await writeFile(join(wiki, "index.md"), "a.log:999\n");
  };
  const w = await t.open();
  await w.pass();
  assert.deepEqual(t.logs.filter((l) => l.msg === "wiki cites"), [{ lot: "L1", msg: "wiki cites", cites: 6, bad: 4 }]);
  assert.deepEqual((await t.logAll()).slice(-1), ["  근거 확인: 범위 밖 4개 (a.log:0, a.log:6, a.log:4-9, a.log:1e+23)"]);
  t.hook.onSend = async () => {};
  await t.append("a.log", lines(6, 7));
  await w.pass();
  assert.deepEqual(t.logs.filter((l) => l.msg === "wiki cites").at(-1), { lot: "L1", msg: "wiki cites", cites: 0, bad: 0 });
  assert.deepEqual((await t.logAll()).slice(-2), ["a.log 6-7 ok", "  (보고 없음)"]); // no 근거 확인 line when nothing is out of range
});

test("근거 확인: 하위 폴더의 턴은 그 폴더의 파일 이름(보이는 이름)으로 보고 log.md에는 항목 기준 이름, 실패한 턴은 보지 않음", async () => {
  const t = await mk();
  const sub = join(t.out(), "wiki", "folders", "sub");
  await t.write("sub/a.log", lines(1, 2));
  t.hook.onSend = async () => { await writeFile(join(sub, "p.md"), "a.log:2 a.log:3\n"); };
  await (await t.open()).pass();
  assert.deepEqual(t.logs.filter((l) => l.msg === "wiki cites"), [{ lot: "L1", msg: "wiki cites", cites: 2, bad: 1 }]);
  assert.deepEqual((await t.logAll()).slice(-1), ["  근거 확인: 범위 밖 1개 (sub/a.log:3)"]);
  const u = await mk();
  await u.write("a.log", "x __wikifail__\n");
  await (await u.open()).pass();
  assert.ok(!u.logs.some((l) => l.msg === "wiki cites"));
});

test("index.md: 실패한 턴 뒤에도 쓰고, 하위 폴더 위키는 그 폴더에, 폴더별 위키 줄은 맨 위 위키에 그 파일이 있을 때만", async () => {
  const t = await mk();
  const wiki = join(t.out(), "wiki");
  await t.write("a.log", "x __wikifail__\n");
  t.hook.before = async () => { await mkdir(wiki, { recursive: true }); await writeFile(join(wiki, "p.md"), "# 페이지\n"); };
  const r = await (await t.open()).pass();
  assert.equal(r.failed, true);
  assert.equal(await readFile(join(wiki, "index.md"), "utf8"), "# 목차\n\n- [페이지](p.md)\n"); // no log.md yet: no line for it
  const u = await mk();
  await u.write("sub/a.log", lines(1, 2));
  const w = await u.open();
  await w.pass();
  const uw = join(u.out(), "wiki");
  assert.equal(await readFile(join(uw, "folders", "sub", "index.md"), "utf8"), "# 목차\n\n- [개요](overview.md)\n");
  await u.write("b.log", lines(1, 1));
  await w.pass();
  assert.equal(await readFile(join(uw, "index.md"), "utf8"), "# 목차\n\n- [개요](overview.md)\n\n- [폴더별 위키](folders.md)\n- [처리 기록](log.md)\n");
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

// ---- 교체된 로그: 이전 로그의 페이지는 두고, 새 로그는 따로, 바뀌면 교체 경고 ----
const page = (t: Awaited<ReturnType<typeof mk>>, p: string) => join(t.out(), "wiki", ...p.split("/"));
const minuteOf = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");
// Wiki pages from the 이전 로그 (as an agent would have left them), then a.log replaced by a longer file with another head.
async function replacedWorld(over: Partial<LotConfig> = {}) {
  const t = await mk(over);
  await t.write("a.log", lines(1, 3));
  await t.write("b.log", lines(1, 3));
  const w = await t.open();
  await w.pass();
  await mkdir(join(t.out(), "wiki", "issues"), { recursive: true });
  for (const p of ["issues/x.md", "timeline.md", "index.md"]) await writeFile(page(t, p), `# ${p}\n근거 a.log:2\n`);
  t.clock.t += 1000;
  await t.write("a.log", "NEW " + lines(1, 4));
  await t.append("b.log", lines(4, 5));
  return { t, w, at: t.clock.t };
}

test("교체된 로그: 그 파일의 턴은 혼자, 지시에 교체 구역, log.md에 교체 시각, 붙일 줄만 더하면 교체 경고 없음", async () => {
  const { t, w, at } = await replacedWorld();
  const note = `> 원본 로그 a.log는 교체되어 남아 있지 않다 (교체 ${minuteOf(at)})`;
  t.hook.onSend = async () => {
    if (t.prompts.at(-1)!.includes("[교체된 로그]")) await appendFile(page(t, "issues/x.md"), note + "\n"); // the obedient agent: the note line only
  };
  await w.pass();
  assert.equal(t.prompts.length, 3);
  const rep = t.prompts.find((p) => p.includes("[교체된 로그]"))!, next = t.prompts.slice(1).find((p) => p !== rep)!;
  assert.ok(rep.includes("[교체된 로그]\n- a.log: ") && rep.includes(`구분 표시: a.log (교체 ${minuteOf(at)})`), rep);
  assert.ok(rep.includes("- a.log 1-4줄") && !rep.includes("- b.log "), "the replaced file goes alone");
  assert.ok(!next.includes("[교체된 로그]") && !next.includes("교체 경고 시작") && next.includes("- b.log 4-5줄"), "a turn without a replaced file: today's prompt");
  assert.ok((await t.logAll()).includes(`a.log 교체됨 (구분 표시: a.log (교체 ${minuteOf(at)}))`), (await t.logAll()).join("\n"));
  assert.ok((await readFile(join(t.out(), "wiki", "log.md"), "utf8")).includes(`- ${new Date(at).toISOString()} a.log 교체됨`));
  const s = await t.state();
  assert.equal(s.replaceWarnings, undefined);
  assert.equal(s.files["a.log"].replaced, undefined, "the new content was processed once: the event is over");
  assert.ok(!(await readFile(page(t, "overview.md"), "utf8")).includes("교체 경고"));
  assert.ok(!t.logs.some((l) => l.msg === "replaced log changed old pages"));
});

test("교체 경고: 바뀌거나 없어진 기존 페이지 한 건, 서비스 로그 한 줄, overview.md 맨 위 구역, index·overview·log는 세지 않음", async () => {
  const { t, w, at } = await replacedWorld();
  const overviewBefore = await readFile(page(t, "overview.md"), "utf8");
  t.hook.onSend = async () => {
    if (!t.prompts.at(-1)!.includes("[교체된 로그]")) return;
    await appendFile(page(t, "issues/x.md"), "새 로그 내용을 여기에 덧붙임\n");
    await rm(page(t, "timeline.md"));
    await writeFile(page(t, "index.md"), "# 목차 새로\n");
    await writeFile(page(t, "issues/new.md"), `# a.log (교체 ${minuteOf(at)})\n`);
  };
  await w.pass();
  const s = await t.state();
  assert.deepEqual(s.replaceWarnings, [{ at: new Date(at).toISOString(), file: "a.log", pages: ["issues/x.md", "timeline.md"] }]);
  const line = t.logs.filter((l) => l.msg === "replaced log changed old pages");
  assert.deepEqual(line, [{ lot: "L1", file: "a.log", pages: 2, msg: "replaced log changed old pages" }]);
  const ov = await readFile(page(t, "overview.md"), "utf8");
  assert.ok(ov.startsWith("<!-- 교체 경고 시작 -->\n"), ov);
  assert.ok(ov.includes(`> - ${minuteOf(at)} UTC a.log: 바뀐 기존 페이지 2개 (issues/x.md, timeline.md)\n`), ov);
  assert.ok(ov.endsWith("<!-- 교체 경고 끝 -->\n\n" + overviewBefore + "- b.log 4-5줄 (원본 인코딩 ascii)\n- a.log 1-4줄 (원본 인코딩 ascii)\n"), "below the block: what the agent wrote");
  assert.deepEqual(await t.seen(), ["a.log 1-3줄", "b.log 1-3줄", "b.log 4-5줄", "a.log 1-4줄"]);
  // later turns: the block stays on top once, comes back when the agent drops it, and the rule rides along
  t.hook.onSend = async () => { await writeFile(page(t, "overview.md"), "# 개요 새로 씀\n"); };
  await t.append("b.log", lines(6, 6));
  await w.pass();
  const again = await readFile(page(t, "overview.md"), "utf8");
  assert.equal(again.split("<!-- 교체 경고 시작 -->").length, 2);
  assert.ok(again.startsWith("<!-- 교체 경고 시작 -->\n") && again.endsWith("<!-- 교체 경고 끝 -->\n\n# 개요 새로 씀\n"), again);
  assert.ok(t.prompts.at(-1)!.includes("- overview.md 맨 위의 `<!-- 교체 경고 시작 -->`부터"));
  assert.ok(!t.prompts.at(-1)!.includes("[교체된 로그]"));
  assert.equal((await t.state()).replaceWarnings!.length, 1);
});

test("교체 경고 구역: 페이지 목록은 줄여 세션이 받는 머리(SUMMARY_MAX_BYTES)보다 훨씬 작게, 파일 이름이 구역을 끝내지 못함", () => {
  const many = Array.from({ length: 40 }, (_, i) => `systems/${"p".repeat(90)}-${i}.md`);
  const list = Array.from({ length: 5 }, (_, i) => ({ at: new Date(Date.UTC(2026, 10, 28, 14, i)).toISOString(), file: `\n<!-- 교체 경고 끝 -->\n${i}/${"한".repeat(60)}.log`, pages: many }));
  const block = warnBlock(list);
  assert.ok(Buffer.byteLength(block) <= 4096, String(Buffer.byteLength(block)));
  assert.ok(Buffer.byteLength(block) * 4 <= SUMMARY_MAX_BYTES);
  const ls = block.split("\n");
  assert.equal(ls[0], "<!-- 교체 경고 시작 -->");
  assert.equal(ls.filter((l) => l.includes("<!-- 교체 경고 끝 -->")).length, 1, "a file name cannot end the block");
  assert.equal(ls.at(-3), "<!-- 교체 경고 끝 -->");
  assert.deepEqual(ls.slice(1, -3).map((l) => l.slice(0, 2)), ["> ", "> ", "> ", "> ", "> ", "> "], "one line per warning");
  assert.match(block, /외 37개/);
  // the agent's text below the block comes back byte for byte
  for (const text of ["", "# 개요\n", "\n\n# 개요\r\n- x\n"]) assert.equal(stripWarnBlock(block + text), text);
  assert.equal(stripWarnBlock("# 개요\n"), "# 개요\n");
});

test("교체 경고는 최근 5건만", async () => {
  const t = await mk();
  await t.write("a.log", lines(1, 3));
  const w = await t.open();
  await w.pass();
  await writeFile(page(t, "keep.md"), "# keep\n");
  t.hook.onSend = async () => { await appendFile(page(t, "keep.md"), "x\n"); };
  const ats: number[] = [];
  for (let i = 0; i < 7; i++) {
    t.clock.t += 60_000;
    ats.push(t.clock.t);
    await t.write("a.log", `R${i} ` + lines(1, 4 + i));
    await w.pass();
  }
  const s = await t.state();
  assert.deepEqual(s.replaceWarnings!.map((x) => x.at), ats.slice(2).map((x) => new Date(x).toISOString()));
  assert.equal((await readFile(page(t, "overview.md"), "utf8")).split("\n").filter((l) => l.startsWith("> - ")).length, 5);
});

test("교체된 로그의 턴이 멈추거나 실패해도 그 턴 바로 뒤에 비교하고 기준을 버림, 다시 하는 시도는 자기 직전의 기준, 지시에는 교체 구역이 계속", async () => {
  const { t, w, at } = await replacedWorld();
  let tries = 0;
  t.hook.before = async (p) => {
    if (!p.includes("[교체된 로그]")) return;
    if (++tries === 1) {
      await appendFile(page(t, "issues/x.md"), "첫 시도가 고치다 멈춤\n");
      throw new WikiStall("503: overloaded");
    }
    if (tries === 2) {
      await appendFile(page(t, "timeline.md"), "둘째 시도가 고치다 실패\n");
      throw new Error("boom"); // an ordinary failure
    }
  };
  await w.pass(); // stalled
  let s = await t.state();
  assert.equal(s.files["a.log"].replaced!.pages, undefined, "no window is left open between turns");
  assert.deepEqual(s.replaceWarnings, [{ at: new Date(at).toISOString(), file: "a.log", pages: ["issues/x.md"] }]);
  // a restarted worker (crash, lease taken over) carries on from state.json
  const w2 = await t.open();
  await w2.pass(); // failed
  assert.deepEqual((await t.state()).replaceWarnings!.map((x) => x.pages), [["issues/x.md", "timeline.md"]], "the same warning grows");
  await w2.pass(); // ok
  assert.equal(tries, 3);
  const rep = t.prompts.filter((p) => p.includes("[교체된 로그]"));
  assert.equal(rep.length, 3);
  assert.ok(rep.every((p) => !p.includes("- b.log ")));
  s = await t.state();
  assert.deepEqual([s.files["a.log"].failures, s.files["a.log"].replaced], [undefined, undefined]);
  assert.deepEqual(s.replaceWarnings!.map((x) => x.pages), [["issues/x.md", "timeline.md"]]);
});

test("교체된 로그가 다 처리되기 전에 또 교체되면: 새 교체가 앞 교체를 대신하고 자기 시각·자기 기준, 앞 교체의 경고는 그 턴 때 이미 남음", async () => {
  const t = await mk({ rangeBytes: 20, passBudgetMs: 0 }); // one line per turn, one turn per pass
  await t.write("a.log", lines(1, 2));
  const w = await t.open();
  await w.pass();
  await w.pass();
  await writeFile(page(t, "old.md"), "# old\n");
  t.clock.t += 60_000;
  const at1 = t.clock.t;
  await t.write("a.log", "FIRST " + lines(1, 30));
  await w.pass();
  assert.ok((await t.state()).files["a.log"].replaced, "still open: the 새 로그 is not processed to its end");
  // the next range: an attempt that changes old.md and stalls; the comparison right after it reports it
  t.hook.before = async () => { t.hook.before = async () => {}; await appendFile(page(t, "old.md"), "x\n"); throw new WikiStall("503"); };
  await w.pass();
  assert.ok(t.prompts.at(-1)!.includes(`구분 표시: a.log (교체 ${minuteOf(at1)})`), "later ranges of the 새 로그 keep the block");
  assert.deepEqual((await t.state()).replaceWarnings, [{ at: new Date(at1).toISOString(), file: "a.log", pages: ["old.md"] }]);
  t.clock.t += 60_000;
  const at2 = t.clock.t;
  await writeFile(page(t, "first-new.md"), "# a.log (교체 ...)\n"); // a page of the first 새 로그, which is now an 이전 로그
  await t.write("a.log", "SECOND " + lines(1, 40));
  t.hook.onSend = async () => { await appendFile(page(t, "first-new.md"), "y\n"); };
  await w.pass();
  const s = await t.state();
  assert.deepEqual(s.replaceWarnings, [
    { at: new Date(at1).toISOString(), file: "a.log", pages: ["old.md"] },
    { at: new Date(at2).toISOString(), file: "a.log", pages: ["first-new.md"] },
  ]);
  assert.ok(t.prompts.at(-1)!.includes(`구분 표시: a.log (교체 ${minuteOf(at2)})`));
});

test("교체된 로그의 끝나지 않은 줄만 남아도 다른 파일을 막지 않고, 그동안 다른 파일의 턴이 고친 페이지는 교체 경고가 아님, 그 줄까지 처리하면 닫힘", async () => {
  const { t, w } = await replacedWorld();
  await t.write("a.log", "NEW line 1 is long enough\nunfinished");
  t.hook.onSend = async () => {
    if (t.prompts.at(-1)!.includes("- b.log ")) await appendFile(page(t, "issues/x.md"), "b.log의 증분이 고침\n"); // a legitimate edit by another file
  };
  await w.pass();
  assert.ok(t.prompts.some((p) => p.includes("- b.log 4-5줄")));
  assert.ok((await t.state()).files["a.log"].replaced, "open: the unfinished line is inside the size noticed");
  t.clock.t += t.cfg.tailSettleMs; // the tail settles and goes, still as the 새 로그
  await w.pass();
  assert.ok(t.prompts.at(-1)!.includes("- a.log 2-2줄") && t.prompts.at(-1)!.includes("[교체된 로그]"));
  assert.equal((await t.state()).files["a.log"].replaced, undefined);
  assert.equal((await t.state()).replaceWarnings, undefined);

  // replaced by a file that is one unfinished line: no turn yet, the event waits and the other files go on
  const u = await replacedWorld();
  await u.t.write("a.log", "NEWNEWNEWNEWNEWNEWNEWNEW");
  await u.w.pass();
  assert.ok(u.t.prompts.some((p) => p.includes("- b.log 4-5줄")));
  const f = (await u.t.state()).files["a.log"];
  assert.ok(f.replaced && !f.replaced.pages, JSON.stringify(f));
});

test("교체된 로그의 턴 중에 임대를 잃으면 state.json에 남은 그 턴 직전의 기준으로 이어받은 쪽이 먼저 비교", async () => {
  const { t, w } = await replacedWorld();
  t.hook.before = async (p) => {
    if (!p.includes("[교체된 로그]")) return;
    t.hook.before = async () => {}; // once
    await appendFile(page(t, "issues/x.md"), "임대를 잃기 전에 고침\n");
    t.can.v = false;
  };
  assert.equal((await w.pass()).stopped, true);
  assert.deepEqual(Object.keys((await t.state()).files["a.log"].replaced!.pages!).sort(), ["issues/x.md", "timeline.md"]);
  t.can.v = true;
  await (await t.open()).pass();
  assert.deepEqual((await t.state()).replaceWarnings!.map((x) => x.pages), [["issues/x.md"]]);
  assert.ok((await readFile(page(t, "overview.md"), "utf8")).startsWith("<!-- 교체 경고 시작 -->"));
});

test("교체된 로그가 여러 턴이면 앞 턴이 만든 새 페이지에 이어 써도 교체 경고 없음", async () => {
  const { t, w, at } = await replacedWorld({ rangeBytes: 20 });
  t.hook.onSend = async () => {
    if (t.prompts.at(-1)!.includes("[교체된 로그]")) await appendFile(page(t, "issues/a-new.md"), `# a.log (교체 ${minuteOf(at)})\n`);
  };
  await w.pass();
  assert.ok(t.prompts.filter((p) => p.includes("[교체된 로그]")).length >= 2, "several turns");
  assert.equal((await t.state()).files["a.log"].replaced, undefined);
  assert.equal((await t.state()).replaceWarnings, undefined);
});

test("교체된 로그: 하위 폴더 파일은 그 폴더 위키만 기준, 라이브러리 카테고리도 같다", async () => {
  const t = await mk();
  await t.write("sub/a.log", lines(1, 3));
  const w = await t.open();
  await w.pass();
  const fw = join(t.out(), "wiki", "folders", folderSeg("sub"));
  await writeFile(join(fw, "p.md"), "# p\n");
  await writeFile(page(t, "top.md"), "# top\n");
  t.clock.t += 1000;
  await t.write("sub/a.log", "NEW " + lines(1, 4));
  t.hook.onSend = async () => { await appendFile(join(fw, "p.md"), "x\n"); await appendFile(join(fw, "index.md"), "x\n"); };
  await w.pass();
  assert.ok(t.prompts.at(-1)!.includes("[교체된 로그]\n- a.log: ") && t.prompts.at(-1)!.includes("구분 표시: a.log (교체 "), "the agent sees the name inside its folder");
  assert.deepEqual((await t.state()).replaceWarnings!.map((x) => [x.file, x.pages]), [["sub/a.log", [`folders/${folderSeg("sub")}/p.md`]]]);
  await assert.rejects(stat(page(t, "overview.md")), "no overview.md is created: it would hide summary.md");
  await writeFile(page(t, "overview.md"), "# 개요\n"); // the block lives in the item's overview.md, the one sessions get
  await t.append("sub/a.log", lines(5, 5));
  await w.pass();
  assert.ok((await readFile(page(t, "overview.md"), "utf8")).startsWith("<!-- 교체 경고 시작 -->"));

  // a library category: same code with a collection, the guide wording
  const c = await mk();
  const A = join(c.nfsRoot, "..", "src"), B = join(c.nfsRoot, "agent", "library", "cat");
  const collection = { name: "cat", sourceRoot: A, outRoot: B, guide: "지침" };
  const cfg = { ...c.cfg, collection };
  await mkdir(join(A, "it"), { recursive: true });
  await writeFile(join(A, "it", "a.log"), lines(1, 3));
  const wc = await openLot(cfg, c.deps, "it");
  await wc.pass();
  await writeFile(join(B, "it", "wiki", "old.md"), "# old\n");
  c.clock.t += 1000;
  await writeFile(join(A, "it", "a.log"), "NEW " + lines(1, 4));
  c.hook.onSend = async () => { await appendFile(join(B, "it", "wiki", "old.md"), "x\n"); };
  await wc.pass();
  assert.ok(c.prompts.at(-1)!.includes("[교체된 자료]\n- a.log: "), c.prompts.at(-1)!);
  assert.deepEqual((await loadState(join(B, "it")))!.replaceWarnings!.map((x) => x.pages), [["old.md"]]);
  assert.ok((await readFile(join(B, "it", "wiki", "overview.md"), "utf8")).startsWith("<!-- 교체 경고 시작 -->"));
});

// ---- 검토에서 재현한 것: 교체가 열린 동안 다른 파일이 굶거나 거짓 교체 경고가 나지 않는다 ----
test("A2 굶음: 교체된 로그가 처리보다 빨리 늘어도 다른 파일의 턴이 돌고, 교체는 알아챈 크기까지 처리하면 닫힘", async () => {
  const { t, w } = await replacedWorld({ rangeBytes: 20, passBudgetMs: 0 }); // one line per turn, one turn per pass
  for (let i = 0; i < 40; i++) {
    await t.append("a.log", lines(100 + 2 * i, 101 + 2 * i));
    await w.pass();
  }
  assert.ok(t.prompts.filter((p) => p.includes("- b.log ")).length > 0, "b.log got turns");
  assert.equal((await t.state()).files["b.log"].offset, (await stat(join(t.dir(), "b.log"))).size, "b.log processed to its end");
  assert.equal((await t.state()).files["a.log"].replaced, undefined, "closed at the size it had when noticed, though it keeps growing");
});

test("A2 굶음: 교체된 로그의 턴이 계속 실패해도 다른 파일의 턴이 돌고, 실패는 늘 하던 대로 세어 미처리로 넘김", async () => {
  const { t, w } = await replacedWorld();
  await t.write("a.log", "NEW " + lines(1, 200)); // many ranges
  t.hook.before = async (p) => { if (p.includes("[교체된 로그]")) throw new Error("boom"); };
  for (let i = 0; i < 20; i++) await w.pass();
  assert.ok((await t.seen()).includes("b.log 4-5줄"), "b.log got its turn");
  const s = await t.state();
  assert.ok((s.unprocessed ?? 0) >= 1 && s.files["a.log"].offset > 0, JSON.stringify(s.files["a.log"]));
});

test("A1 거짓 교체 경고: 교체가 열린 동안 파일이 처리 위치보다 작아지면(copytruncate) 다른 파일이 기존 페이지를 고쳐도 교체 경고 없음", async () => {
  const { t, w } = await replacedWorld({ rangeBytes: 20, passBudgetMs: 0 });
  for (let i = 0; i < 6; i++) { const f = (await t.state()).files["a.log"]; if (f.replaced && f.offset > 0) break; await w.pass(); }
  assert.ok((await t.state()).files["a.log"].replaced, "the replacement is still open");
  t.hook.onSend = async () => { if (t.prompts.at(-1)!.includes("- b.log ")) await appendFile(page(t, "issues/x.md"), "b.log의 증분이 고침\n"); };
  await t.write("a.log", "x\n"); // copytruncate: below the offset
  await t.append("b.log", lines(6, 9));
  for (let i = 0; i < 6; i++) { t.clock.t += 1; await w.pass(); }
  assert.ok(t.prompts.some((p) => p.includes("- b.log 6-")), "b.log went on");
  assert.equal((await t.state()).replaceWarnings, undefined);
});

test("A1 거짓 교체 경고: 교체가 열린 동안 파일이 잠시 사라지면 다른 파일이 기존 페이지를 고쳐도 교체 경고 없음, 사라진 파일의 교체는 닫음", async () => {
  const { t, w } = await replacedWorld({ rangeBytes: 20, passBudgetMs: 0 });
  for (let i = 0; i < 6; i++) { const f = (await t.state()).files["a.log"]; if (f.replaced && f.offset > 0) break; await w.pass(); }
  assert.ok((await t.state()).files["a.log"].replaced, "the replacement is still open");
  const text = await readFile(join(t.dir(), "a.log"), "utf8");
  await rm(join(t.dir(), "a.log"));
  t.hook.onSend = async () => { if (t.prompts.at(-1)!.includes("- b.log ")) await appendFile(page(t, "issues/x.md"), "b.log의 증분이 고침\n"); };
  await t.append("b.log", lines(6, 9));
  for (let i = 0; i < 6; i++) await w.pass();
  assert.equal((await t.state()).files["a.log"].replaced, undefined, "a vanished file does not keep replaced");
  await t.write("a.log", text); // back, same content
  for (let i = 0; i < 6; i++) await w.pass();
  assert.equal((await t.state()).files["a.log"].offset, Buffer.byteLength(text));
  assert.equal((await t.state()).replaceWarnings, undefined);
});

test("같은 교체의 여러 턴이 같은 기존 페이지를 고치면 교체 경고는 한 건, 서비스 로그도 한 줄", async () => {
  const { t, w, at } = await replacedWorld({ rangeBytes: 20 });
  t.hook.onSend = async () => { if (t.prompts.at(-1)!.includes("[교체된 로그]")) await appendFile(page(t, "issues/x.md"), "또 고침\n"); };
  await w.pass();
  assert.ok(t.prompts.filter((p) => p.includes("[교체된 로그]")).length >= 2, "several turns");
  assert.deepEqual((await t.state()).replaceWarnings, [{ at: new Date(at).toISOString(), file: "a.log", pages: ["issues/x.md"] }]);
  assert.equal(t.logs.filter((l) => l.msg === "replaced log changed old pages").length, 1);
});

test("state.json에서 replaceWarnings를 지우면 다음 턴에 서비스가 overview.md의 자기 구역을 지움, 배열이 아닌 값은 빈 목록으로", async () => {
  const { t, w } = await replacedWorld();
  t.hook.onSend = async () => { if (t.prompts.at(-1)!.includes("[교체된 로그]")) await appendFile(page(t, "issues/x.md"), "고침\n"); };
  await w.pass();
  assert.ok((await readFile(page(t, "overview.md"), "utf8")).startsWith("<!-- 교체 경고 시작 -->"));
  t.hook.onSend = async () => {};
  // the runbook: stop the service, delete replaceWarnings, start again
  const raw = JSON.parse(await readFile(join(t.out(), "state.json"), "utf8"));
  delete raw.replaceWarnings;
  await writeFile(join(t.out(), "state.json"), JSON.stringify(raw));
  await t.append("b.log", lines(6, 6));
  await (await t.open()).pass();
  const ov = await readFile(page(t, "overview.md"), "utf8");
  assert.ok(!ov.includes("교체 경고"), ov);
  assert.ok(ov.startsWith("# 개요"), ov);
  // a hand-edited value that is not an array: no warnings, no throw, and a new warning still lands
  for (const bad of [{ x: 1 }, "x", 3]) {
    await writeFile(join(t.out(), "state.json"), JSON.stringify({ ...raw, replaceWarnings: bad }));
    const w2 = await t.open();
    await t.append("b.log", lines(7, 7));
    const r = await w2.pass();
    assert.equal(r.failed, false);
    assert.ok(!t.prompts.at(-1)!.includes("교체 경고 시작"), "no block rule: there is no warning");
    assert.equal((await t.state()).replaceWarnings, undefined);
  }
});

test("붙일 줄을 빈 줄로 감싸 페이지 중간에 넣거나 빈 줄·줄 끝 공백·줄바꿈만 달라지면 교체 경고 없음, 빈 줄이 아닌 줄이 바뀌면 경고", async () => {
  const { t, w, at } = await replacedWorld();
  const note = `> 원본 로그 a.log는 교체되어 남아 있지 않다 (교체 ${minuteOf(at)})`;
  await writeFile(page(t, "issues/x.md"), "# issues/x.md\n\n근거 a.log:2\n조치 대기\n");
  t.hook.onSend = async () => {
    if (!t.prompts.at(-1)!.includes("[교체된 로그]")) return;
    await writeFile(page(t, "issues/x.md"), `# issues/x.md  \r\n\r\n\r\n${note}\r\n\r\n근거 a.log:2\r\n조치 대기\r\n\r\n`); // a markdown quote in the middle, CRLF
    await writeFile(page(t, "timeline.md"), "# timeline.md\n근거 a.log:2 고침\n");
  };
  await w.pass();
  assert.deepEqual((await t.state()).replaceWarnings!.map((x) => x.pages), [["timeline.md"]]);
});

test("옛 페이지에 머리만 붙이면 교체 경고 없음, 본문 줄이 바뀌면 경고", async () => {
  const { t, w } = await replacedWorld();
  t.hook.onSend = async () => {
    if (!t.prompts.at(-1)!.includes("[교체된 로그]")) return;
    await writeFile(page(t, "issues/x.md"), "---\ntype: issue\ntitle: x\ndescription: 근거 하나\n---\n# issues/x.md\n근거 a.log:2\n");
    await writeFile(page(t, "timeline.md"), "---\ntitle: t\n---\n# timeline.md\n근거 a.log:3\n");
  };
  await w.pass();
  assert.deepEqual((await t.state()).replaceWarnings!.map((x) => x.pages), [["timeline.md"]]);
});

test("라이브러리 카테고리(지침 문구): 붙일 줄은 '원본 자료'이고 그 줄만 더하면 교체 경고 없음", async () => {
  const c = await mk();
  const A = join(c.nfsRoot, "..", "src"), B = join(c.nfsRoot, "agent", "library", "cat");
  const cfg = { ...c.cfg, collection: { name: "cat", sourceRoot: A, outRoot: B, guide: "지침" } };
  await mkdir(join(A, "it"), { recursive: true });
  await writeFile(join(A, "it", "a.log"), lines(1, 3));
  const wc = await openLot(cfg, c.deps, "it");
  await wc.pass();
  await writeFile(join(B, "it", "wiki", "old.md"), "# old\n근거 a.log:2\n");
  c.clock.t += 1000;
  const at = c.clock.t;
  await writeFile(join(A, "it", "a.log"), "NEW " + lines(1, 4));
  const note = `> 원본 자료 a.log는 교체되어 남아 있지 않다 (교체 ${minuteOf(at)})`;
  c.hook.onSend = async () => { await appendFile(join(B, "it", "wiki", "old.md"), "\n" + note + "\n"); };
  await wc.pass();
  assert.ok(c.prompts.at(-1)!.includes(`이전 페이지에 붙일 줄: ${note}`), c.prompts.at(-1)!);
  assert.equal((await loadState(join(B, "it")))!.replaceWarnings, undefined);
});

test("overview.md 구역을 읽거나 쓰다 오류가 나도 턴의 결과는 그대로(처리 위치 저장, 실패로 세지 않음), 오류 코드를 한 줄 로그", { skip: process.getuid?.() === 0 && "root ignores folder permissions" }, async () => {
  const t = await mk();
  await t.write("a.log", lines(1, 3));
  // overview.md is a regular file with a stale block (so the service must rewrite it), and that rewrite fails: Windows refuses to rename
  // over a read-only file (EPERM), elsewhere the wiki folder is made read-only (log.md exists, so the turn's own appends still work).
  const ro = process.platform === "win32" ? page(t, "overview.md") : join(t.out(), "wiki");
  t.hook.onSend = async () => {
    await writeFile(page(t, "overview.md"), warnBlock([{ at: "2026-11-28T14:05:00.000Z", file: "a.log", pages: ["x.md"] }]) + "# 개요\n");
    await writeFile(page(t, "log.md"), "# 처리 기록\n");
    await chmod(ro, process.platform === "win32" ? 0o444 : 0o555);
  };
  let r;
  try { r = await (await t.open()).pass(); } finally { await chmod(ro, process.platform === "win32" ? 0o666 : 0o755).catch(() => {}); }
  assert.equal(r.failed, false);
  const f = (await t.state()).files["a.log"];
  assert.deepEqual([f.offset, f.failures], [Buffer.byteLength(lines(1, 3)), undefined]);
  const bad = t.logs.filter((l) => l.msg === "overview block failed");
  assert.equal(bad.length, 1);
  assert.equal(typeof bad[0].code, "string");
});

test("overview.md 구역은 임시 파일과 이름 바꾸기로 쓰고 링크를 따라 쓰지 않음, 보통 파일이 아니면 구역을 건너뛰고 한 번만 로그", async () => {
  const { t, w } = await replacedWorld();
  t.hook.onSend = async () => { if (t.prompts.at(-1)!.includes("[교체된 로그]")) await appendFile(page(t, "issues/x.md"), "고침\n"); };
  await w.pass();
  assert.equal((await t.state()).replaceWarnings!.length, 1);
  const outside = join(t.out(), "outside.md");
  // a hard link (no privilege needed): the block replaces the link and the other file stays as it was
  await writeFile(outside, "# 밖의 파일\n");
  t.hook.onSend = async () => { await rm(page(t, "overview.md")); await link(outside, page(t, "overview.md")); };
  await t.append("b.log", lines(6, 6));
  await w.pass();
  assert.equal(await readFile(outside, "utf8"), "# 밖의 파일\n");
  assert.ok((await readFile(page(t, "overview.md"), "utf8")).startsWith("<!-- 교체 경고 시작 -->\n"));
  // a symbolic link where the platform lets us make one: skipped, the target untouched
  let sym = true;
  t.hook.onSend = async () => { await rm(page(t, "overview.md")); await symlink(outside, page(t, "overview.md"), "file").catch(() => { sym = false; }); };
  await t.append("b.log", lines(7, 7));
  await w.pass();
  if (sym) assert.equal(await readFile(outside, "utf8"), "# 밖의 파일\n");
  await rm(page(t, "overview.md"), { force: true });
  // not a regular file: skipped, logged once however many turns
  t.hook.onSend = async () => { await rm(page(t, "overview.md"), { force: true, recursive: true }); await mkdir(page(t, "overview.md")); };
  for (const n of [8, 9]) { await t.append("b.log", lines(n, n)); await w.pass(); }
  assert.equal(t.logs.filter((l) => l.msg === "overview.md is not a regular file, block skipped").length, 1);
  assert.ok(!t.logs.some((l) => l.msg === "overview block failed"));
});

test("교체 경고 구역의 이름: C1 제어 문자와 U+2028·U+2029는 바꾸고, 자를 때 서로게이트 쌍을 가르지 않음", () => {
  const block = warnBlock([{ at: "2026-11-28T14:05:00.000Z", file: "a\u0085b\u2028c\u2029d\u009f.log", pages: ["x" + "😀".repeat(70) + ".md"] }]);
  assert.ok(!/[\u0080-\u009f\u2028\u2029]/.test(block), JSON.stringify(block));
  assert.ok(block.includes("a_b_c_d_.log"));
  assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(block), "no lone surrogate");
  assert.ok(block.includes("😀…"));
});

test("replaceWarnings를 지운 뒤 새 줄이 없는 차례에도 서비스가 overview.md의 자기 구역을 지움", async () => {
  const { t, w } = await replacedWorld();
  t.hook.onSend = async () => { if (t.prompts.at(-1)!.includes("[교체된 로그]")) await appendFile(page(t, "issues/x.md"), "고침\n"); };
  await w.pass();
  assert.ok((await readFile(page(t, "overview.md"), "utf8")).startsWith("<!-- 교체 경고 시작 -->"));
  const raw = JSON.parse(await readFile(join(t.out(), "state.json"), "utf8"));
  delete raw.replaceWarnings;
  await writeFile(join(t.out(), "state.json"), JSON.stringify(raw));
  const sends = t.sends();
  const r = await (await t.open()).pass();
  assert.deepEqual([r.chunks, t.sends()], [0, sends], "no turn");
  assert.ok(!(await readFile(page(t, "overview.md"), "utf8")).includes("교체 경고"));
});

// ---- 구독 모델이 있는 프로파일은 위키 정제에 쓰지 않는다: 읽은 자리와 모든 횟수가 그대로 ----
const SUB_LINE = "구독 모델은 위키 정제에 쓸 수 없습니다";
const subWorld = async () => {
  let t!: Awaited<ReturnType<typeof mk>>;
  t = await mk({}, () => null, { now: () => t.clock.t });
  await writeProfile(t.nfsRoot, "lot-wiki", "1.5.2", ["anthropic/claude-x"]);
  await t.write("a.log", lines(1, 2));
  return t;
};
const untouched = async (t: Awaited<ReturnType<typeof mk>>) => {
  const st = await t.state();
  const f = st.files["a.log"];
  assert.deepEqual([f.offset, f.stalls, f.stalledSince, f.failures, st.unprocessed], [0, undefined, undefined, undefined, undefined]);
  assert.ok(!(await t.logAll()).some((l) => l.includes("미처리")));
  assert.equal(t.sends(), 0);
  assert.deepEqual(await readdir(t.runDir).catch(() => []), []); // never made, or empty
};

test("구독 프로파일: STALL_MAX_ATTEMPTS보다 많이 돌려도 읽은 자리·멈춤·실패 횟수가 그대로, 로그는 한 시간에 한 줄", async () => {
  const t = await subWorld();
  const w = await t.open();
  for (let i = 0; i < STALL_MAX_ATTEMPTS + 5; i++) assert.equal((await w.pass()).failed, true);
  await untouched(t);
  assert.equal(t.logs.filter((l) => l.msg === SUB_LINE).length, 1);
  assert.equal(t.logs.filter((l) => l.msg === "wiki unavailable").length, 0);
  t.clock.t += 3_600_000;
  await w.pass();
  assert.equal(t.logs.filter((l) => l.msg === SUB_LINE).length, 2);
  // the stall clock: far past STALL_MAX_MS, still no failure and no 미처리
  for (let i = 0; i < 3; i++) { t.clock.t += 25 * 3_600_000; await w.pass(); }
  await untouched(t);
  // the admin removes the subscription models: the next pass runs from the same offset
  await writeProfile(t.nfsRoot);
  assert.equal((await w.pass()).failed, false);
  assert.deepEqual(await t.seen(), ["a.log 1-2줄"]);
});

test("구독 프로파일 한 카테고리가 있어도 다른 카테고리는 같은 차례에 돈다", async () => {
  const t = await mk();
  await writeProfile(t.nfsRoot, "subp", "1.5.2", ["openai-codex/gpt-x"]);
  const A = join(t.nfsRoot, "..", "src"), out = (n: string) => join(t.nfsRoot, "agent", "library", n);
  const col = (name: string, extra: object = {}) => ({ name, sourceRoot: A, outRoot: out(name), guide: "지침", ...extra });
  await mkdir(join(A, "it"), { recursive: true });
  await writeFile(join(A, "it", "a.log"), lines(1, 3));
  const bad = await openLot({ ...t.cfg, collection: col("bad", { wikiProfile: "subp" }) }, t.deps, "it");
  const good = await openLot({ ...t.cfg, collection: col("good") }, t.deps, "it");
  assert.equal((await bad.pass()).failed, true);
  assert.equal((await good.pass()).failed, false);
  assert.equal((await loadState(join(out("bad"), "it")))?.files["a.log"].offset, 0);
  assert.ok((await loadState(join(out("good"), "it")))!.files["a.log"].offset > 0);
  assert.equal(t.logs.filter((l) => l.msg === SUB_LINE && l.profile === "subp").length, 1);
});
