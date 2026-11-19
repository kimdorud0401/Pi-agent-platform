import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareRunDir } from "../../src/log-structurer/wiki.ts";
import { fakeWiki, writeProfile } from "./wiki-env.ts";

const root = await mkdtemp(join(tmpdir(), "wiki-test-"));
after(() => rm(root, { recursive: true, force: true }));

test("동시 Pi 수 상한: 넘치면 기다리고, 기다리다 취소되면 빠짐", async () => {
  const nfs = join(root, "c", "nfs");
  await writeProfile(nfs);
  const w = fakeWiki(nfs, join(root, "c", "logs"), join(root, "c", "run"), { maxConcurrent: 1 });
  const a = await w.open("L1");
  const ac = new AbortController();
  const b = w.open("L2", ac.signal);
  let cDone = false;
  const c = w.open("L3").then((r) => { cDone = true; return r; });
  ac.abort();
  await assert.rejects(b, /aborted/);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(cDone, false);
  await a.close();
  await (await c).close();
  assert.equal(cDone, true);
});

test("실행 폴더: 표시 없는 비지 않은 폴더는 비우지 않음, 표시가 있으면 비움", async () => {
  const d = join(root, "rd");
  await mkdir(d, { recursive: true });
  await writeFile(join(d, "keep.txt"), "x");
  await assert.rejects(prepareRunDir(d), /marker/);
  await rm(join(d, "keep.txt"));
  await prepareRunDir(d);
  await mkdir(join(d, "L1", "agent"), { recursive: true });
  await prepareRunDir(d);
  assert.deepEqual(await readdir(d), [".lot-wiki-run-dir"]);
  await assert.rejects(prepareRunDir("relative/dir"), /absolute/);
});
