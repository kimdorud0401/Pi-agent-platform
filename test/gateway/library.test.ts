import assert from "node:assert/strict";
import { mkdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { addProfile, mkEnv } from "./env.ts";

type Env = Awaited<ReturnType<typeof mkEnv>>;
const lib = (e: Env, cats: unknown) => { mkdirSync(path.dirname(e.p.libraryFile), { recursive: true }); writeFileSync(e.p.libraryFile, JSON.stringify(cats)); };
const cat = (e: Env, name: string, extra: object = {}) => ({ name, source: path.join(e.root, "src", name), description: `${name} 설명`, ...extra });
const wikiOf = (e: Env, c: string, item: string) => path.join(c === "lot" ? e.p.lotOut(item) : path.join(e.p.libraryRoot, c, item), "wiki");

test("GET /v1/library: lot, 파일 순서의 카테고리, 마지막에 code. 볼 수 없는 카테고리는 숨김", async () => {
  const e = await mkEnv();
  const names = async (key: string) => (await e.call("GET", "/v1/library", key)).json.categories.map((c: any) => c.name);
  assert.deepEqual((await e.call("GET", "/v1/library", e.k.alice)).json, { categories: [{ name: "lot", description: "생산 lot 로그", kind: "lot", wiki: true }] });
  assert.equal((await e.call("GET", "/v1/library")).status, 401);
  lib(e, [cat(e, "one", { wiki: true, guide: "g" }), cat(e, "two", { profiles: ["p2"] })]);
  const r = await e.call("GET", "/v1/library", e.k.alice);
  assert.deepEqual(r.json.categories.map((c: any) => [c.name, c.kind, c.wiki]), [["lot", "lot", true], ["one", "library", true]]);
  assert.ok(!r.text.includes("src")); // no source path leaves
  assert.deepEqual(await names(e.k.admin), ["lot", "one", "two"]);
  addProfile(e, "p1", { codeRepos: ["repoA"] });
  assert.deepEqual(await names(e.k.alice), ["lot", "one", "code"]);
  assert.deepEqual((await e.call("GET", "/v1/library", e.k.alice)).json.categories.at(-1), { name: "code", description: "git 저장소 코드. 세션에서 code_at 도구로 읽는다.", kind: "code", wiki: false });
  assert.deepEqual(await names(e.k.admin), ["lot", "one", "two", "code"]);
});

test("GET /v1/library/:category/items: 하위 폴더만, 이름순, 위키 있으면 pages와 wikiUpdatedAt", async () => {
  const e = await mkEnv();
  lib(e, [cat(e, "one", { wiki: true, guide: "g" }), cat(e, "two", { profiles: ["p2"] })]);
  const out = path.join(e.p.libraryRoot, "one");
  mkdirSync(path.join(out, "b"), { recursive: true });
  mkdirSync(path.join(out, "a", "wiki"), { recursive: true });
  writeFileSync(path.join(out, "stray.txt"), "x");
  writeFileSync(path.join(out, "a", "wiki", "index.md"), "# A");
  writeFileSync(path.join(out, "a", "wiki", "log.md"), "log");
  utimesSync(path.join(out, "a", "wiki", "index.md"), new Date("2026-01-02T03:04:05Z"), new Date("2026-01-02T03:04:05Z"));
  assert.deepEqual((await e.call("GET", "/v1/library/one/items", e.k.alice)).json, { items: [
    { name: "a", pages: 1, wikiUpdatedAt: "2026-01-02T03:04:05.000Z" },
    { name: "b", pages: 0, wikiUpdatedAt: null },
  ] });
  mkdirSync(path.join(e.p.lotOut("L1"), "wiki"), { recursive: true });
  assert.deepEqual((await e.call("GET", "/v1/library/lot/items", e.k.alice)).json.items.map((i: any) => i.name), ["L1"]);
  assert.deepEqual((await e.call("GET", "/v1/library/one/items", e.k.alice)).headers["content-type"]?.startsWith("application/json"), true);
  // empty output folder
  assert.deepEqual((await e.call("GET", "/v1/library/two/items", e.k.admin)).json, { items: [] });
  for (const [url, key] of [["/v1/library/two/items", e.k.alice], ["/v1/library/nope/items", e.k.alice], ["/v1/library/a..b/items", e.k.alice], ["/v1/library/..%2fx/items", e.k.alice], ["/v1/library/code/items", e.k.alice]] as const) {
    const r = await e.call("GET", url, key);
    assert.deepEqual([r.status, r.json], [404, { error: "category not found" }], url); // code without repos is not there either
  }
});

test("items: 501개는 500개로 자르고, code는 프로파일들의 저장소 이름 합집합", async () => {
  const e = await mkEnv();
  lib(e, [cat(e, "one")]);
  for (let i = 0; i < 501; i++) mkdirSync(path.join(e.p.libraryRoot, "one", `i${String(i).padStart(3, "0")}`), { recursive: true });
  const r = await e.call("GET", "/v1/library/one/items", e.k.alice);
  assert.equal(r.json.items.length, 500);
  assert.equal(r.json.items[0].name, "i000");
  addProfile(e, "p1", { codeRepos: ["zeta", "alpha"] });
  addProfile(e, "p2", { codeRepos: ["alpha", "mid"] });
  addProfile(e, "bad", { codeRepos: "nope" }); // a profile that fails to load is skipped
  assert.deepEqual((await e.call("GET", "/v1/library/code/items", e.k.alice)).json, { items: [{ name: "alpha", pages: null, wikiUpdatedAt: null }, { name: "zeta", pages: null, wikiUpdatedAt: null }] });
  assert.deepEqual((await e.call("GET", "/v1/library/code/items", e.k.admin)).json.items.map((i: any) => i.name), ["alpha", "mid", "zeta"]);
  assert.equal((await e.call("GET", "/v1/library/code/x/wiki", e.k.admin)).status, 404);
});

test("위키 목록·본문: lot 위키와 같은 응답과 안전 규칙", async () => {
  const e = await mkEnv();
  lib(e, [cat(e, "one", { wiki: true, guide: "g" }), cat(e, "two", { profiles: ["p2"] })]);
  const w = wikiOf(e, "one", "a");
  mkdirSync(path.join(w, "issues"), { recursive: true });
  writeFileSync(path.join(w, "index.md"), "# 목차\n본문");
  writeFileSync(path.join(w, "issues", "x.md"), "제목 없음");
  const r = await e.call("GET", "/v1/library/one/a/wiki", e.k.alice);
  assert.deepEqual(r.json.pages.map((p: any) => [p.path, p.title]), [["index.md", "목차"], ["issues/x.md", "x"]]);
  assert.deepEqual((await e.call("GET", "/v1/library/one/a/wiki/issues/x.md", e.k.alice)).json, { path: "issues/x.md", content: "제목 없음" });
  assert.deepEqual((await e.call("GET", "/v1/library/one/zz/wiki", e.k.alice)).json, { pages: [] });
  assert.equal((await e.call("GET", "/v1/library/one/zz/wiki/index.md", e.k.alice)).status, 404);
  assert.equal((await e.call("GET", "/v1/library/one/a..b/wiki", e.k.alice)).status, 400);
  assert.equal((await e.call("GET", "/v1/library/one/a/wiki/..%2fx.md", e.k.alice)).status, 400);
  assert.equal((await e.call("GET", "/v1/library/one/a/wiki/x.txt", e.k.alice)).status, 400);
  assert.equal((await e.call("GET", "/v1/library/one/a/wiki/none.md", e.k.alice)).status, 404);
  writeFileSync(path.join(w, "big.md"), "x".repeat(1024 * 1024 + 1));
  assert.equal((await e.call("GET", "/v1/library/one/a/wiki/big.md", e.k.alice)).status, 413);
  for (const url of ["/v1/library/two/a/wiki", "/v1/library/two/a/wiki/index.md", "/v1/library/nope/a/wiki", "/v1/library/code/a/wiki", "/v1/library/a..b/a/wiki"]) {
    const x = await e.call("GET", url, e.k.alice);
    assert.deepEqual([x.status, x.json], [404, { error: "category not found" }], url);
  }
  assert.equal((await e.call("GET", "/v1/library/one/a/wiki", null as any)).status, 401);
});

test("위키: 심볼릭 링크 항목·폴더는 따라가지 않음", async (t) => {
  const e = await mkEnv();
  lib(e, [cat(e, "one", { wiki: true, guide: "g" })]);
  const outside = path.join(e.root, "outside");
  mkdirSync(outside);
  writeFileSync(path.join(outside, "secret.md"), "SECRET");
  mkdirSync(path.join(wikiOf(e, "one", "a")), { recursive: true });
  try {
    symlinkSync(outside, path.join(wikiOf(e, "one", "a"), "linkdir"), process.platform === "win32" ? "junction" : "dir");
    symlinkSync(outside, path.join(e.p.libraryRoot, "one", "linkitem"), process.platform === "win32" ? "junction" : "dir");
  } catch { return t.skip("symlink를 만들 수 없는 환경"); }
  assert.equal((await e.call("GET", "/v1/library/one/a/wiki/linkdir/secret.md", e.k.alice)).status, 404);
  assert.deepEqual((await e.call("GET", "/v1/library/one/linkitem/wiki", e.k.alice)).json, { pages: [] });
  assert.equal((await e.call("GET", "/v1/library/one/linkitem/wiki/secret.md", e.k.alice)).status, 404);
  assert.ok(!(await e.call("GET", "/v1/library/one/items", e.k.alice)).text.includes("linkitem"));
});

test("lot 카테고리의 위키는 /v1/lots/:lot/wiki와 같은 결과", async () => {
  const e = await mkEnv();
  const w = wikiOf(e, "lot", "L1");
  mkdirSync(w, { recursive: true });
  writeFileSync(path.join(w, "index.md"), "# L1\n본문");
  const a = await e.call("GET", "/v1/library/lot/L1/wiki", e.k.alice), b = await e.call("GET", "/v1/lots/L1/wiki", e.k.alice);
  assert.deepEqual(a.json, b.json);
  assert.deepEqual((await e.call("GET", "/v1/library/lot/L1/wiki/index.md", e.k.alice)).json, (await e.call("GET", "/v1/lots/L1/wiki/index.md", e.k.alice)).json);
  assert.equal(readFileSync(path.join(w, "index.md"), "utf8").length > 0, true);
});
