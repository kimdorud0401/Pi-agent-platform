import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadState, loadSystems, newFile, newState, saveState } from "../../src/log-structurer/store.ts";

const root = await mkdtemp(join(tmpdir(), "store-test-"));
after(() => rm(root, { recursive: true, force: true }));

let n = 0;
const fresh = async () => {
  const d = join(root, `d${n++}`);
  await mkdir(d, { recursive: true });
  return d;
};

test("상태 왕복", async () => {
  const dir = await fresh();
  assert.equal(await loadState(dir), null);
  const s = { ...newState(1000), unprocessed: 2, files: { "a.log": { ...newFile(), offset: 10, lines: 2, failures: 1, enc: "euc-kr", encAt: 5 } } };
  await saveState(dir, s);
  const back = (await loadState(dir))!;
  assert.deepEqual({ ...back, files: { ...back.files } }, s); // files comes back without a prototype

  const bad = await fresh();
  await writeFile(join(bad, "state.json"), JSON.stringify({ version: 2 }));
  await assert.rejects(loadState(bad));
});

test("예전 상태 파일(색인 시절 필드)도 그대로 읽음", async () => {
  const dir = await fresh();
  const old = { version: 1, nextSeq: 9, summarySeq: 3, lastChangeAt: 5, files: { "a.log": { ...newFile(), offset: 7, through: null } } };
  await writeFile(join(dir, "state.json"), JSON.stringify(old));
  assert.equal((await loadState(dir))!.files["a.log"].offset, 7);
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
