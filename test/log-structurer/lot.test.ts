import assert from "node:assert/strict";
import { after, test } from "node:test";
import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModel } from "../../src/log-structurer/model.ts";
import { openLot, peekLot, type LotConfig } from "../../src/log-structurer/lot.ts";
import { loadState, type Entry } from "../../src/log-structurer/store.ts";
import { fakeModel, type FakeModel } from "./fake-model.ts";

const root = await mkdtemp(join(tmpdir(), "lot-test-"));
const models: FakeModel[] = [];
after(async () => {
  await Promise.all(models.map((m) => m.close()));
  await rm(root, { recursive: true, force: true });
});

const DAY = 86_400_000;
const dflt: Parameters<FakeModel["reply"]>[0] = ({ kind, n, lines }) =>
  kind === "index" ? { entries: [{ time: null, kind: "info", text: `lines ${lines![0]}-${lines![1]}`, lines, system: "guess" }] } : { text: "요약 " + n };

let k = 0;
async function mk(over: Partial<LotConfig> = {}, systemOf: (n: string) => string | null = () => null) {
  const base = join(root, `t${k++}`);
  const nfsRoot = join(base, "nfs");
  const logRoot = join(base, "logs");
  const fm = await fakeModel();
  models.push(fm);
  const model = createModel({ baseUrl: fm.url, model: "m", timeoutMs: 5000, maxConcurrent: 2 });
  const clock = { t: 1_700_000_000_000 };
  const logs: Record<string, unknown>[] = [];
  const cfg: LotConfig = {
    nfsRoot, logRoot, chunkChars: 200, encoding: "utf-8", summaryCapBytes: 4096, passBudgetMs: 60_000, tailSettleMs: 300_000, idleStopMs: 7 * DAY,
    now: () => clock.t, log: (o) => void logs.push(o), ...over,
  };
  const can = { v: true };
  const deps = { model, systemOf, mayWrite: () => can.v };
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
  const index = async (lot = "L1"): Promise<Entry[]> => {
    let t: string;
    try {
      t = await readFile(join(out(lot), "index.jsonl"), "utf8");
    } catch {
      return [];
    }
    return t.split("\n").filter(Boolean).map((l) => JSON.parse(l));
  };
  const reqs = (kind: "index" | "summary") => fm.requests.filter((r) => r.kind === kind);
  const lastUser = (kind: "index" | "summary"): string => { const r = reqs(kind); const m = r[r.length - 1].body.messages; return m[m.length - 1].content; };
  return { cfg, clock, logs, fm, can, out, dir, write, append, index, reqs, lastUser, open: (lot = "L1") => openLot(cfg, deps, lot), deps };
}

// 같은 chunk를 하나로 본 구간 목록
const covered = (entries: Entry[], file: string) => {
  const seen = new Map<string, [number, number]>();
  for (const e of entries) if (e.file.endsWith(file)) seen.set(e.chunk.join(","), e.chunk);
  return [...seen.values()].sort((a, b) => a[0] - b[0]);
};
const contiguous = (c: [number, number][], size: number) => {
  assert.ok(c.length > 0);
  assert.equal(c[0][0], 0);
  for (let i = 1; i < c.length; i++) assert.equal(c[i][0], c[i - 1][1]);
  assert.equal(c[c.length - 1][1], size);
};
const lines = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => `line ${a + i}\n`).join("");

test("늘어난 부분만 처리", async () => {
  const t = await mk();
  await t.write("a.log", lines(1, 3));
  const w = await t.open();
  await w.pass();
  const e = await t.index();
  assert.equal(e.length, 1);
  assert.equal(e[0].file, join(t.cfg.logRoot, "L1", "a.log"));
  assert.deepEqual(e[0].lines, [1, 3]);
  assert.deepEqual(e[0].chunk, [0, (await stat(join(t.dir(), "a.log"))).size]);
  assert.equal(e[0].seq, 1);
  assert.equal(e[0].system, "guess");
  assert.equal(e[0].systemGuessed, true);
  await t.append("a.log", lines(4, 5));
  await w.pass();
  assert.ok(t.lastUser("index").split("[로그]")[1].trim().startsWith("4| "));
  assert.ok(!t.lastUser("index").split("[로그]")[1].includes("1| "));
  assert.deepEqual((await t.index())[1].lines, [4, 5]);
  const n = t.reqs("index").length;
  await w.pass();
  assert.equal(t.reqs("index").length, n);
  assert.deepEqual((await readdir(t.dir())).sort(), ["a.log"]); // 로그 폴더에는 아무것도 쓰지 않음
});

test("끝나지 않은 줄은 넘기고 5분 뒤 처리", async () => {
  const t = await mk();
  await t.write("a.log", "a\nb");
  const w = await t.open();
  const r = await w.pass();
  assert.deepEqual((await t.index()).map((e) => e.lines), [[1, 1]]);
  assert.equal(r.backlogBytes, 1);
  t.clock.t += 300_000;
  await w.pass();
  assert.deepEqual((await t.index()).map((e) => e.lines), [[1, 1], [2, 2]]);
});

test("systems.json 규칙", async () => {
  const t = await mk({}, (n) => (n === "eq.log" ? "EQ" : null));
  await t.write("eq.log", lines(1, 2));
  await t.write("x.log", lines(1, 2));
  await (await t.open()).pass();
  const e = await t.index();
  const eq = e.find((x) => x.file.endsWith("eq.log"))!;
  assert.equal(eq.system, "EQ");
  assert.ok(!("systemGuessed" in eq));
  assert.equal(e.find((x) => x.file.endsWith("x.log"))!.systemGuessed, true);
});

test("형식 오류는 미처리 구간", async () => {
  const t = await mk();
  t.fm.reply(() => ({ raw: "x" }));
  await t.write("a.log", lines(1, 3));
  const w = await t.open();
  await w.pass();
  const e = await t.index();
  assert.equal(e.length, 1);
  assert.equal(e[0].kind, "unprocessed");
  assert.deepEqual(e[0].lines, [1, 3]);
  assert.equal((await loadState(t.out()))!.files["a.log"].offset, (await stat(join(t.dir(), "a.log"))).size);
  const n = t.reqs("index").length;
  await w.pass();
  assert.equal(t.reqs("index").length, n);
});

test("모델이 응답하지 않으면 위치 유지", async () => {
  for (const status of [401, 500]) {
    const t = await mk();
    t.fm.reply(() => ({ status }));
    await t.write("a.log", lines(1, 3));
    const w = await t.open();
    const r = await w.pass();
    assert.equal(r.modelDown, true);
    assert.deepEqual(await t.index(), []);
    assert.equal((await loadState(t.out()))!.files["a.log"].offset, 0);
    await assert.rejects(stat(join(t.out(), "summary.md")));
    t.fm.reply(dflt);
    await w.pass();
    assert.deepEqual((await t.index()).map((e) => e.lines), [[1, 3]]);
  }
});

test("요약", async () => {
  const t = await mk();
  await t.write("a.log", lines(1, 3));
  const w = await t.open();
  await w.pass();
  const md = await readFile(join(t.out(), "summary.md"), "utf8");
  assert.match(md.split("\n")[0], /^반영 시각: a\.log=/);
  assert.equal(md.split("\n\n")[1].trim(), "요약 1");
  const st = (await loadState(t.out()))!;
  assert.equal(st.summarySeq, st.nextSeq - 1);
  assert.ok(t.lastUser("summary").startsWith("[이전 요약]\n(없음)"));
  await t.append("a.log", lines(4, 5));
  await w.pass();
  const u = t.lastUser("summary");
  assert.ok(u.includes("요약 1"));
  assert.equal(u.split("[새 항목]\n")[1].split("\n").length, 1);
  assert.ok(u.includes('"seq":2'));
  const before = (await stat(join(t.out(), "summary.md"))).mtimeMs;
  const n = t.reqs("summary").length;
  await w.pass();
  assert.equal(t.reqs("summary").length, n);
  assert.equal((await stat(join(t.out(), "summary.md"))).mtimeMs, before);
});

test("요약 전에 죽어도 빠지지 않음", async () => {
  const t = await mk();
  t.fm.reply((r) => (r.kind === "summary" ? { status: 500 } : dflt(r)));
  await t.write("a.log", lines(1, 3));
  await (await t.open()).pass();
  await assert.rejects(stat(join(t.out(), "summary.md")));
  assert.equal((await loadState(t.out()))!.summarySeq, 0);
  t.fm.reply(dflt);
  await (await t.open()).pass();
  assert.ok(t.lastUser("summary").split("[새 항목]\n")[1].includes('"seq":1'));
});

test("색인 추가 뒤 상태 기록 전에 죽음", async () => {
  const t = await mk();
  await t.write("a.log", lines(1, 3));
  const w = await t.open();
  await w.pass();
  const saved = await readFile(join(t.out(), "state.json"), "utf8");
  await t.append("a.log", lines(4, 6));
  await w.pass();
  await writeFile(join(t.out(), "state.json"), saved);
  await appendFile(join(t.out(), "index.jsonl"), '{"seq":99,"ti');
  await (await t.open()).pass(); // 열 때 repairIndex
  const e = await t.index(); // 파싱 실패 없음
  contiguous(covered(e, "a.log"), (await stat(join(t.dir(), "a.log"))).size);
  assert.equal(new Set(e.map((x) => x.seq)).size, e.length);
});

test("파일 교체", async () => {
  const t = await mk();
  await t.write("a.log", lines(1, 3));
  await t.write("b.log", lines(1, 3));
  const w = await t.open();
  await w.pass();
  const old = await t.index();
  const oldA = old.filter((e) => e.file.endsWith("a.log"));
  await t.write("a.log", "NEW " + lines(1, 4), t.clock.t + 1000);
  await w.pass();
  const e = await t.index();
  const a = e.filter((x) => x.file.endsWith("a.log"));
  assert.ok(a.length > 0);
  assert.ok(a.every((x) => !oldA.some((o) => o.seq === x.seq)));
  assert.equal(a[0].lines[0], 1);
  assert.deepEqual(e.filter((x) => x.file.endsWith("b.log")), old.filter((x) => x.file.endsWith("b.log")));
  assert.ok(t.logs.some((l) => l.msg === "file replaced"));
});

test("복사 중 잠시 작아진 파일", async () => {
  const row = (i: number) => String(i).padEnd(499, "x") + "\n";
  const rows = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => row(a + i)).join("");
  const t = await mk({ chunkChars: 100_000 });
  await t.write("a.log", rows(1, 100));
  const w = await t.open();
  await w.pass();
  const e0 = await t.index();
  await t.write("a.log", rows(1, 10), t.clock.t + 1000);
  await w.pass();
  t.clock.t += t.cfg.passBudgetMs; // 확인 주기가 지나 해시를 비교하고, 같으니 계속 기다린다
  await w.pass();
  assert.deepEqual(await t.index(), e0);
  assert.ok(!t.logs.some((l) => l.msg === "file replaced"));
  await t.write("a.log", rows(1, 120), t.clock.t + 2000);
  await w.pass();
  const e1 = await t.index();
  assert.equal(e1.length, e0.length + 1);
  assert.deepEqual(e1[e1.length - 1].lines, [101, 120]);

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
  const e2 = await u.index();
  assert.ok(e2.length > 0 && e2.every((x) => x.seq > 1)); // 예전 항목은 색인에서 지워짐
  assert.equal(e2[0].lines[0], 1);
});

test("첫 묶음의 모델 호출 중 교체된 파일", async () => {
  for (const chunkChars of [100_000, 200]) {
    const t = await mk({ chunkChars });
    const A = Array.from({ length: 50 }, (_, i) => `A line ${i + 1}\n`).join("");
    const B = Array.from({ length: 80 }, (_, i) => `B line ${i + 1}\n`).join("");
    await t.write("a.log", A);
    let swapped = false;
    t.fm.reply((r) => {
      if (r.kind === "index" && !swapped) {
        swapped = true;
        writeFileSync(join(t.dir(), "a.log"), B);
      }
      return dflt(r);
    });
    const w = await t.open();
    await w.pass();
    t.clock.t += 1000;
    await w.pass();
    assert.ok(t.logs.some((l) => l.msg === "file replaced"), `chunkChars ${chunkChars}`);
    assert.ok(t.reqs("index").some((r) => /^1\| B line 1$/m.test(r.body.messages.at(-1).content)), `chunkChars ${chunkChars}`);
    const e = await t.index();
    contiguous(covered(e, "a.log"), Buffer.byteLength(B));
    assert.equal(Math.min(...e.map((x) => x.lines[0])), 1);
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
  await stat(join(t.out(), "summary.md"));
  t.cfg.passBudgetMs = 60_000;
  const r2 = await w.pass();
  assert.equal(r2.backlogBytes, 0);
  const big = (await t.index()).filter((e) => e.file.endsWith("big.log"));
  for (let i = 1; i < big.length; i++) assert.ok(big[i].lines[0] > big[i - 1].lines[0]);
  contiguous(covered(big, "big.log"), (await stat(join(t.dir(), "big.log"))).size);
});

test("mayWrite가 false면 쓰지 않음", async () => {
  const t = await mk();
  t.fm.reply((r) => (t.can.v = false, dflt(r)));
  await t.write("a.log", lines(1, 3));
  const r = await (await t.open()).pass();
  assert.equal(r.stopped, true);
  assert.deepEqual(await t.index(), []);
  assert.equal((await loadState(t.out()))!.files["a.log"].offset, 0);
  await assert.rejects(stat(join(t.out(), "summary.md")));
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
