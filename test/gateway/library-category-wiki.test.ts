import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { mkEnv } from "./env.ts";

type Env = Awaited<ReturnType<typeof mkEnv>>;
const cat = (e: Env, name: string, extra: object = {}) => ({ name, source: path.join(e.root, "src", name), description: `${name} 설명`, ...extra });

test("admin library: wikiProfile과 wikiMaxConcurrent는 저장되어 그대로 돌아오고, 공개 /v1/library 응답은 그대로", async () => {
  const e = await mkEnv();
  const cats = [{ name: "lot", wikiProfile: "p-lot", wikiMaxConcurrent: 3 }, cat(e, "one", { wiki: true, wikiProfile: "p-one", wikiMaxConcurrent: 1 })];
  assert.equal((await e.call("PUT", "/v1/admin/library", e.k.admin, { categories: cats })).status, 200);
  assert.deepEqual((await e.call("GET", "/v1/admin/library", e.k.admin)).json.categories, cats);
  const pub = await e.call("GET", "/v1/library", e.k.alice);
  assert.deepEqual(pub.json, { categories: [{ name: "lot", description: "생산 lot 로그", kind: "lot", wiki: true }, { name: "one", description: "one 설명", kind: "library", wiki: true }] });
  assert.ok(!pub.text.includes("wikiProfile") && !pub.text.includes("wikiMaxConcurrent") && !pub.text.includes("backlogBytes"));
  for (const bad of [{ wikiProfile: "a b" }, { wikiMaxConcurrent: 0 }, { wikiMaxConcurrent: 101 }, { wikiMaxConcurrent: 1.5 }]) {
    assert.equal((await e.call("PUT", "/v1/admin/library", e.k.admin, { categories: [cat(e, "x", bad)] })).status, 400, JSON.stringify(bad));
  }
});

test("admin library: backlogBytes는 state.json의 size-offset 합(음수는 0), 상태가 하나도 없으면 null", async () => {
  const e = await mkEnv();
  writeFileSync((mkdirSync(path.dirname(e.p.libraryFile), { recursive: true }), e.p.libraryFile), JSON.stringify([cat(e, "one"), cat(e, "two")]));
  const out = (c: string, item: string) => path.join(e.p.libraryRoot, c, item);
  mkdirSync(out("one", "a"), { recursive: true });
  mkdirSync(out("one", "b"), { recursive: true });
  writeFileSync(path.join(out("one", "a"), "state.json"), JSON.stringify({ version: 1, files: { "x.log": { size: 100, offset: 40 }, "y.log": { size: 5, offset: 9 } } }));
  writeFileSync(path.join(out("one", "b"), "state.json"), JSON.stringify({ version: 1, files: {} }));
  mkdirSync(out("two", "c"), { recursive: true }); // an item the structurer has not scanned yet
  const st = (await e.call("GET", "/v1/admin/library", e.k.admin)).json.status;
  assert.deepEqual(st.map((s: any) => [s.category, s.backlogBytes]), [["lot", 0], ["one", 60], ["two", null]]);
});

test("admin library: backlogBytes는 state.json의 NaN·1e400을 0으로 세고 지운 파일의 항목도 그대로 센다", async () => {
  const e = await mkEnv();
  writeFileSync((mkdirSync(path.dirname(e.p.libraryFile), { recursive: true }), e.p.libraryFile), JSON.stringify([cat(e, "one")]));
  const dir = path.join(e.p.libraryRoot, "one", "a");
  mkdirSync(dir, { recursive: true });
  // negative offset counts as is (105), "NaN" and 1e400 size count 0, 1e400 offset counts 0, a deleted-source entry (50-10) still counts 40
  writeFileSync(path.join(dir, "state.json"), '{"version":1,"files":{"neg.log":{"size":100,"offset":-5},"nan.log":{"size":"NaN","offset":0},"big.log":{"size":1e400,"offset":0},"off.log":{"size":100,"offset":1e400},"gone.log":{"size":50,"offset":10}}}');
  const st = (await e.call("GET", "/v1/admin/library", e.k.admin)).json.status;
  assert.equal(st.find((s: any) => s.category === "one").backlogBytes, 145);
});
