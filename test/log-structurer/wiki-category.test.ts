import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { SubscriptionProfileError } from "../../src/log-structurer/wiki.ts";
import { fakeWiki, writeProfile } from "./wiki-env.ts";

const root = await mkdtemp(join(tmpdir(), "wiki-cat-test-"));
after(() => rm(root, { recursive: true, force: true }));

const colOf = (base: string, name: string, extra: object = {}) => ({ name, sourceRoot: join(base, "A"), outRoot: join(base, "B"), ...extra });
const settled = async (p: Promise<unknown>) => { let done = false; void p.then(() => { done = true; }, () => { done = true; }); await new Promise((r) => setTimeout(r, 40)); return done; };

test("카테고리 상한: 자기 상한에서 기다리는 동안 다른 카테고리가 빈 자리를 쓰고, 전체 상한은 그대로 지킨다", async () => {
  const nfs = join(root, "cap", "nfs");
  await writeProfile(nfs);
  const w = fakeWiki(nfs, join(root, "cap", "logs"), join(root, "cap", "run"), { maxConcurrent: 3 });
  const A = colOf(join(root, "cap"), "a", { wikiMaxConcurrent: 1 }), B = colOf(join(root, "cap"), "b");
  const a1 = await w.open("i1", undefined, A);
  const a2 = w.open("i2", undefined, A);
  assert.equal(await settled(a2), false, "a2 waits at its category cap while the instance has free slots");
  const b1 = await w.open("i1", undefined, B); // not blocked by a2 ahead of it
  const b2 = await w.open("i2", undefined, B);
  const b3 = w.open("i3", undefined, B);
  assert.equal(await settled(b3), false, "instance limit 3 holds across categories (a1, b1, b2)");
  await a1.close(); // frees an instance slot; a2 is first in line and fits again
  const a2r = await a2;
  assert.equal(await settled(b3), false, "a2 took the slot");
  await b1.close();
  await (await b3).close();
  await a2r.close(); await b2.close();
});

test("카테고리 상한: 기다리다 취소돼도 쥐고 있지 않던 자리는 내놓지 않는다", async () => {
  const nfs = join(root, "capab", "nfs");
  await writeProfile(nfs);
  const w = fakeWiki(nfs, join(root, "capab", "logs"), join(root, "capab", "run"), { maxConcurrent: 3 });
  const A = colOf(join(root, "capab"), "a", { wikiMaxConcurrent: 1 });
  const a1 = await w.open("i1", undefined, A);
  const ac = new AbortController();
  const a2 = w.open("i2", ac.signal, A);
  ac.abort();
  await assert.rejects(a2, /aborted/);
  const a3 = w.open("i3", undefined, A);
  assert.equal(await settled(a3), false, "the cap is still held by a1");
  await a1.close();
  await (await a3).close();
  await (await w.open("i4", undefined, A)).close(); // counts are back to zero, not negative
});

test("카테고리 프로파일이 틀리면 그 카테고리만 실패하고 자리를 돌려준다", async () => {
  const nfs = join(root, "bp", "nfs");
  await writeProfile(nfs);
  await writeProfile(nfs, "old", "1.4.0");
  const w = fakeWiki(nfs, join(root, "bp", "logs"), join(root, "bp", "run"), { maxConcurrent: 1 });
  const base = join(root, "bp");
  await assert.rejects(w.open("i", undefined, colOf(base, "gone", { wikiProfile: "nope" })), /nope/);
  await assert.rejects(w.open("i", undefined, colOf(base, "old", { wikiProfile: "old" })), /Pi 1\.5/);
  await (await w.open("i", undefined, colOf(base, "fine"))).close(); // the default profile still runs, and the slot was released
});

test("사용량 줄의 profile은 실제로 쓴 프로파일: 카테고리 것, 없으면 WIKI_PROFILE", async () => {
  const nfs = join(root, "pf", "nfs");
  await writeProfile(nfs);
  await writeProfile(nfs, "alt");
  const w = fakeWiki(nfs, join(root, "pf", "logs"), join(root, "pf", "run"));
  for (const where of [colOf(join(root, "pf"), "x", { wikiProfile: "alt" }), colOf(join(root, "pf"), "y")]) {
    const r = await w.open("X", undefined, where);
    await r.send("hi", {}).catch(() => {}); // no range read: the turn fails, usage is still written
    await r.close();
  }
  const dir = join(nfs, "agent", "usage");
  const lines = (await Promise.all((await readdir(dir)).map((n) => readFile(join(dir, n), "utf8")))).join("").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((l) => [l.collection, l.profile]).sort(), [["x", "alt"], ["y", "lot-wiki"]]);
});

test("구독 모델이 든 프로파일은 열리지 않는다: 실행 폴더도 Pi도 없다 (기본 프로파일과 wikiProfile 둘 다)", async () => {
  const nfs = join(root, "sub", "nfs"), run = join(root, "sub", "run"), base = join(root, "sub");
  await writeProfile(nfs, "lot-wiki", "1.5.2", ["anthropic/claude-x"]);
  await writeProfile(nfs, "alt", "1.5.2", ["openai-codex/gpt-x"]);
  await writeProfile(nfs, "plain");
  let starts = 0;
  const adapter = { start: async () => { starts++; throw new Error("must not start"); } } as unknown as import("../../src/agent-server/adapter.ts").AgentAdapter;
  const w = fakeWiki(nfs, join(base, "logs"), run, { maxConcurrent: 1, adapter });
  await assert.rejects(w.open("i"), SubscriptionProfileError);
  await assert.rejects(w.open("i", undefined, colOf(base, "c", { wikiProfile: "alt" })), SubscriptionProfileError);
  assert.equal(starts, 0);
  assert.equal(existsSync(run), false, "no run folder was made");
  await (await w.open("i", undefined, colOf(base, "d", { wikiProfile: "plain" }))).close(); // the slot was released
});
