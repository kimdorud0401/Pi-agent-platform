import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { after, test } from "node:test";
import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModel } from "../../src/log-structurer/model.ts";
import { Structurer, type ServiceConfig } from "../../src/log-structurer/service.ts";
import { loadState, type Entry } from "../../src/log-structurer/store.ts";
import { createGeneration, readLease } from "../../src/shared/lease.ts";
import { fakeModel, type FakeModel } from "./fake-model.ts";

const root = await mkdtemp(join(tmpdir(), "svc-test-"));
const models: FakeModel[] = [];
const svcs: Structurer[] = [];
after(async () => {
  await Promise.all(svcs.map((s) => s.stop()));
  await Promise.all(models.map((m) => m.close()));
  await rm(root, { recursive: true, force: true });
});

const DAY = 86_400_000;
const dflt: Parameters<FakeModel["reply"]>[0] = ({ kind, n, lines }) =>
  kind === "index" ? { entries: [{ time: null, kind: "info", text: `lines ${lines![0]}-${lines![1]}`, lines, system: "guess" }] } : { text: "요약 " + n };
const until = async (f: () => boolean | Promise<boolean>, ms = 3000) => {
  const end = Date.now() + ms;
  while (!(await f())) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 20));
  }
};

let k = 0;
async function env(over: Partial<ServiceConfig> = {}) {
  const base = join(root, `t${k++}`);
  const nfsRoot = join(base, "nfs");
  const logRoot = join(base, "logs");
  const fm = await fakeModel();
  models.push(fm);
  const model = createModel({ baseUrl: fm.url, model: "m", timeoutMs: 5000, maxConcurrent: 4 });
  const clock = { t: Date.now() };
  const logs: Record<string, unknown>[] = [];
  const out = (lot: string) => join(nfsRoot, "agent", "lots", lot);
  const systemsFile = join(nfsRoot, "agent", "systems.json");
  const write = async (lot: string, name: string, text: string, mtime = clock.t) => {
    await mkdir(join(logRoot, lot), { recursive: true });
    await writeFile(join(logRoot, lot, name), text);
    await utimes(join(logRoot, lot, name), new Date(mtime), new Date(mtime));
  };
  const append = async (lot: string, name: string, text: string) => {
    await appendFile(join(logRoot, lot, name), text);
    await utimes(join(logRoot, lot, name), new Date(clock.t), new Date(clock.t));
  };
  const index = async (lot: string): Promise<Entry[]> => {
    try {
      return (await readFile(join(out(lot), "index.jsonl"), "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l));
    } catch {
      return [];
    }
  };
  const mk = (id: string, o: Partial<ServiceConfig> = {}) => {
    const s = new Structurer({
      nfsRoot, logRoot, chunkChars: 200, encoding: "utf-8", summaryCapBytes: 4096, passBudgetMs: 60_000, tailSettleMs: 300_000, idleStopMs: 7 * DAY,
      now: () => clock.t, log: (x) => void logs.push(x), instanceId: id, model, scanMs: 3_600_000, idleScanMs: 1000, leaseTtlMs: 600, renewMs: 200, maxLots: 100,
      ...over, ...o,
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
  return { nfsRoot, logRoot, fm, clock, logs, out, systemsFile, write, append, index, mk, svc, text };
}

test("전체 흐름", async () => {
  const e = await env();
  await e.write("L1", "a.log", e.text(5));
  await e.write("L2", "b.log", e.text(5));
  const s = await e.svc("A");
  await s.tick();
  await s.idle();
  for (const lot of ["L1", "L2"]) {
    assert.ok((await e.index(lot)).length > 0);
    assert.ok(await loadState(e.out(lot)));
    assert.match(await readFile(join(e.out(lot), "summary.md"), "utf8"), /^반영 시각: /);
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
    const idx = await e.index(l);
    assert.ok(idx.length > 0);
    assert.equal(new Set(idx.map((x) => x.seq)).size, idx.length);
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
  const n = e.fm.requests.length;
  await b.tick();
  await b.idle();
  assert.deepEqual(b.held, []);
  assert.equal(e.fm.requests.length, n);
});

test("임대를 잃으면 쓰지 않고, 인수한 쪽이 이어서 처리", async () => {
  const e = await env();
  await e.write("L1", "a.log", e.text(30));
  e.fm.reply(() => "hang");
  const a = await e.svc("A");
  await a.tick();
  await until(() => e.fm.requests.length > 0);
  const leaseFile = join(e.out("L1"), "lease.json");
  const gens = (await readdir(e.out("L1"))).filter((n) => /^lease\.json\.\d+$/.test(n)).map((n) => Number(n.split(".").pop()));
  const next = Math.max(...gens) + 1;
  assert.ok(await createGeneration(leaseFile, next, { owner: "B", addr: "B", expiresAt: Date.now() + 60_000 }));
  await until(() => !a.held.includes("L1"), 800);
  const snap = async () => [await readFile(join(e.out("L1"), "index.jsonl"), "utf8").catch(() => ""), await readFile(join(e.out("L1"), "state.json"), "utf8").catch(() => "")];
  const before = await snap();
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(await snap(), before);
  e.fm.reply(dflt);
  await writeFile(`${leaseFile}.${next}`, JSON.stringify({ owner: "B", addr: "B", expiresAt: 0 }));
  const b = await e.svc("B");
  await b.tick();
  await b.idle();
  const size = (await stat(join(e.logRoot, "L1", "a.log"))).size;
  const chunks = (await e.index("L1")).map((x) => x.chunk).sort((x, y) => x[0] - y[0]);
  let pos = 0;
  for (const [s, t] of chunks.filter((c, i, arr) => i === 0 || c[0] !== arr[i - 1][0])) {
    assert.equal(s, pos);
    pos = t;
  }
  assert.equal(pos, size);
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
  assert.ok((await e.index("L2")).length > 0);
  assert.ok(e.logs.some((l) => l.lot === "L1" && l.error));
});

test("일시적 오류는 다음 확인에 다시 하고, openLot 실패만 미룸", async () => {
  const e = await env();
  await e.write("L1", "a.log", e.text(5));
  await e.write("L2", "a.log", e.text(5));
  await mkdir(e.out("L1"), { recursive: true });
  await writeFile(join(e.out("L1"), "state.json"), "{"); // peekLot에서 실패(임대 전)
  await mkdir(join(e.out("L2"), "index.jsonl"), { recursive: true }); // openLot에서 실패(repairIndex)
  const s = await e.svc("A");
  await s.idle();
  const gens = async () => (await readdir(e.out("L2"))).filter((n) => /^lease\.json\.\d+$/.test(n)).length;
  assert.equal(await gens(), 1);
  assert.equal(e.logs.filter((l) => l.msg === "lot failed").length, 2);
  await rm(join(e.out("L1"), "state.json"));
  await s.tick(); // 시계를 움직이지 않은 다음 확인
  await s.idle();
  assert.ok((await e.index("L1")).length > 0);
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
  const n = (await e.index("L1")).length;
  const s2 = await e.svc("A2");
  await s2.tick();
  await s2.idle();
  assert.deepEqual(s2.held, []);
  e.clock.t += 1000;
  await e.append("L1", "a.log", "new line here\n");
  await s.tick();
  await s.idle();
  assert.ok((await e.index("L1")).length > n);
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

test("stop은 진행 중인 요청을 취소하고 임대를 반환", async () => {
  const e = await env();
  await e.write("L1", "a.log", e.text(5));
  e.fm.reply(() => "hang");
  const s = await e.svc("A");
  await s.tick();
  await until(() => e.fm.requests.length > 0);
  await s.stop();
  assert.equal(await readLease(join(e.out("L1"), "lease.json")), null);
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
  const idx = await e.index("L1");
  assert.ok(idx.length > 0 && idx.every((x) => x.system === "S1"));
  assert.ok(e.logs.some((l) => /systems/.test(String(l.msg))));
});

test("main.ts 환경변수", () => {
  const run = (env: Record<string, string>) => spawnSync(process.execPath, ["src/log-structurer/main.ts"], { env: { PATH: process.env.PATH!, ...env }, encoding: "utf8" });
  const r = run({});
  assert.equal(r.status, 1);
  assert.match(r.stderr, /NFS_ROOT, LOG_ROOT, MODEL_BASE_URL, MODEL_ID/);
  const req = { NFS_ROOT: join(root, "n"), LOG_ROOT: join(root, "l"), MODEL_BASE_URL: "http://127.0.0.1:1/v1", MODEL_ID: "m" };
  const r2 = run({ ...req, CHUNK_CHARS: "abc" });
  assert.equal(r2.status, 1);
  assert.match(r2.stderr, /CHUNK_CHARS/);
  assert.equal(run({ ...req, LOG_ENCODING: "nope" }).status, 1);
});

test("main.ts는 스스로 끝나지 않고, 종료 신호에 임대를 반환", async () => {
  const e = await env();
  await e.write("L1", "a.log", e.text(5));
  const child = spawn(process.execPath, ["src/log-structurer/main.ts"], {
    env: { PATH: process.env.PATH!, NFS_ROOT: e.nfsRoot, LOG_ROOT: e.logRoot, MODEL_BASE_URL: e.fm.url, MODEL_ID: "m", SCAN_INTERVAL_SEC: "1" },
    stdio: "ignore",
  });
  let code: number | null | undefined;
  child.on("exit", (c) => void (code = c));
  try {
    await until(async () => (await e.index("L1")).length > 0, 5000); // 노드 기동 포함
    await e.append("L1", "a.log", "later line\n"); // 다음 확인이 이어서 처리해야 한다
    const n = (await e.index("L1")).length;
    await until(async () => (await e.index("L1")).length > n, 5000);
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

test("임대 유효 시간이 지나 쓰기를 멈춘 일꾼은 버리고 다음에 새로 연다", async () => {
  const e = await env();
  await e.write("L1", "a.log", e.text(3));
  const real = createModel({ baseUrl: e.fm.url, model: "m", timeoutMs: 5000, maxConcurrent: 4 });
  let hold = true;
  let t0 = 0;
  // 요청 시간과 상관없이 시작 후 700ms에 돌려준다: 임대 뒤 400ms(mayWrite false)와 첫 fence(시작 후 1초) 사이
  const slow = { ...real, index: async (a: any, sig?: AbortSignal) => { const r = await real.index(a, sig); if (hold) await new Promise((x) => setTimeout(x, Math.max(0, t0 + 700 - Date.now()))); return r; } };
  // 갱신이 없고 fence(1초)가 늦어, mayWrite만 먼저(400ms) false가 된다
  const s = e.mk("A", { model: slow, renewMs: 3_600_000 });
  t0 = Date.now();
  await s.start();
  await until(async () => !s.held.includes("L1") && (await readLease(join(e.out("L1"), "lease.json"))) === null, 3000);
  assert.ok(!e.logs.some((l) => l.msg === "lease lost"));
  assert.equal(await readLease(join(e.out("L1"), "lease.json")), null);
  hold = false;
  await s.tick();
  await s.idle();
  assert.ok(existsSync(join(e.out("L1"), "lease.json.2")));
  assert.ok((await e.index("L1")).length > 0);
});

test("모델 동시 요청 상한은 주입된 한 클라이언트를 lot들이 함께 쓴다", async () => {
  const e = await env();
  await e.write("L1", "a.log", e.text(3));
  await e.write("L2", "a.log", e.text(3));
  e.fm.reply(() => "hang");
  const s = e.mk("A", { model: createModel({ baseUrl: e.fm.url, model: "m", timeoutMs: 5000, maxConcurrent: 1 }) });
  await s.start();
  await until(() => e.fm.requests.length >= 1);
  await new Promise((r) => setTimeout(r, 200)); // 두 번째 요청이 나갈 틈
  assert.equal(e.fm.requests.length, 1);
});
