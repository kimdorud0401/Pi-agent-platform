import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  appendEntries,
  loadState,
  loadSystems,
  newFile,
  newState,
  readSummaryBody,
  repairIndex,
  saveState,
  writeSummary,
  type Entry,
} from "../../src/log-structurer/store.ts";

const root = await mkdtemp(join(tmpdir(), "store-test-"));
after(() => rm(root, { recursive: true, force: true }));

let n = 0;
const fresh = async () => {
  const d = join(root, `d${n++}`);
  await mkdir(d, { recursive: true });
  return d;
};

const entry = (seq: number, file: string, chunk: [number, number]): Entry => ({
  seq,
  time: null,
  system: "S",
  kind: "info",
  text: "t",
  file,
  lines: [1, 1],
  chunk,
});

test("상태 왕복", async () => {
  const dir = await fresh();
  assert.equal(await loadState(dir), null);
  const s = { ...newState(1000), nextSeq: 5, files: { "a.log": { ...newFile(), offset: 10, lines: 2 } } };
  await saveState(dir, s);
  assert.deepEqual(await loadState(dir), s);

  const bad = await fresh();
  await writeFile(join(bad, "state.json"), JSON.stringify({ version: 2 }));
  await assert.rejects(loadState(bad));
});

test("repairIndex는 상태에 없는 묶음과 깨진 줄을 지움", async () => {
  const dir = await fresh();
  const a = join(dir, "L1", "a.log");
  const b = join(dir, "L1", "b.log");
  const s = { ...newState(0), nextSeq: 3, summarySeq: 1, files: { "a.log": { ...newFile(), offset: 100 } } };
  const rows = [
    entry(1, a, [0, 50]),
    entry(2, a, [50, 100]),
    entry(3, a, [100, 150]),
    entry(2, b, [0, 10]),
  ].map((e) => JSON.stringify(e));
  await writeFile(join(dir, "index.jsonl"), rows.join("\n") + '\n{"seq":4,"ti');

  const kept = await repairIndex(dir, s);
  assert.deepEqual(kept, [entry(2, a, [50, 100])]);
  const text = await readFile(join(dir, "index.jsonl"), "utf8");
  assert.equal(text, rows.slice(0, 2).join("\n") + "\n");

  // 지울 것이 없으면 다시 쓰지 않는다
  await utimes(join(dir, "index.jsonl"), new Date("2020-01-01"), new Date("2020-01-01"));
  const before = (await stat(join(dir, "index.jsonl"))).mtimeMs;
  assert.deepEqual(await repairIndex(dir, s), [entry(2, a, [50, 100])]);
  assert.equal((await stat(join(dir, "index.jsonl"))).mtimeMs, before);

  assert.deepEqual(await repairIndex(await fresh(), s), []);
});

test("appendEntries는 줄 단위", async () => {
  const dir = await fresh();
  const a = join(dir, "L1", "a.log");
  await appendEntries(dir, [entry(1, a, [0, 5]), entry(2, a, [5, 9])]);
  await appendEntries(dir, []);
  await appendEntries(dir, [entry(3, a, [9, 12])]);
  const lines = (await readFile(join(dir, "index.jsonl"), "utf8")).split("\n").filter((l) => l !== "");
  assert.equal(lines.length, 3);
  assert.deepEqual(lines.map((l) => JSON.parse(l).seq), [1, 2, 3]);
});

test("writeSummary", async () => {
  const dir = await fresh();
  assert.equal(await writeSummary(dir, "반영 시각: a=1", "본문", 4096), false);
  assert.equal(await readFile(join(dir, "summary.md"), "utf8"), "반영 시각: a=1\n\n본문\n");
  assert.equal(await readSummaryBody(dir), "본문");

  const big = await fresh();
  const lines = Array.from({ length: 80 }, (_, i) => `${String(i).padStart(3, "0")} ${"가".repeat(20)}`);
  const body = lines.join("\n");
  assert.ok(Buffer.byteLength(body) > 5000);
  assert.equal(await writeSummary(big, "반영 시각: a=1", body, 4096), true);
  const got = await readSummaryBody(big);
  assert.ok(Buffer.byteLength(got) <= 4096);
  assert.ok(!got.includes("�"));
  assert.ok(got.length > 0);
  assert.deepEqual(got.split("\n"), lines.slice(0, got.split("\n").length));
  assert.equal(await readSummaryBody(await fresh()), "");

  assert.deepEqual((await readdir(big)).filter((f) => f.endsWith(".tmp")), []);
  assert.deepEqual((await readdir(dir)).filter((f) => f.endsWith(".tmp")), []);
});

test("loadSystems", async () => {
  const dir = await fresh();
  const missing = await loadSystems(join(dir, "systems.json"));
  assert.equal(missing("eq-1.log"), null);

  const file = join(dir, "systems.json");
  await writeFile(file, JSON.stringify([
    { pattern: "^eq-.*\\.log$", system: "EQ" },
    { pattern: "log", system: "ETC" },
  ]));
  const systemOf = await loadSystems(file);
  assert.equal(systemOf("eq-1.log"), "EQ");
  assert.equal(systemOf("x.log"), "ETC");
  assert.equal(systemOf("y.txt"), null);

  for (const bad of ['[{"pattern":"(","system":"x"}]', "{}", '[{"pattern":1}]']) {
    const f = join(await fresh(), "systems.json");
    await writeFile(f, bad);
    await assert.rejects(loadSystems(f), bad);
  }
});
