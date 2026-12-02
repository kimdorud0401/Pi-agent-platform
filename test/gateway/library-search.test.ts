import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createWiki, SEARCH } from "../../src/gateway/wiki.ts";
import type { Category } from "../../src/shared/library.ts";
import { paths } from "../../src/shared/paths.ts";
import { scanWiki } from "../../src/shared/wiki.ts";
import { addProfile, dirs, mkEnv } from "./env.ts";

type Env = Awaited<ReturnType<typeof mkEnv>>;
const lib = (e: Env, cats: unknown) => { mkdirSync(path.dirname(e.p.libraryFile), { recursive: true }); writeFileSync(e.p.libraryFile, JSON.stringify(cats)); };
const cat = (e: Env, name: string, extra: object = {}) => ({ name, source: path.join(e.root, "src", name), description: `${name} 설명`, ...extra });
const page = (dir: string, rel: string, text: string) => { mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); writeFileSync(path.join(dir, rel), text); };
const wikiOf = (e: Env, c: string, item: string) => path.join(c === "lot" ? e.p.lotOut(item) : path.join(e.p.libraryRoot, c, item), "wiki");
const find = async (e: Env, query: string, key = e.k.alice) => (await e.call("GET", `/v1/library/search?${query}`, key));
const q = (s: string) => "q=" + encodeURIComponent(s);

test("검색: 글자 그대로(정규식 아님), 대소문자 무시, 한글, 줄 번호와 200자 줄", async () => {
  const e = await mkEnv();
  lib(e, [cat(e, "one", { wiki: true })]);
  const w = wikiOf(e, "one", "a");
  page(w, "index.md", "# 목차\nfoo a.*b bar\naxxb\r\nHello 세계\n" + "가".repeat(250) + "Zq\n");
  page(w, "sub/x.md", "---\ntitle: 하위\n---\nhello again");
  page(path.join(wikiOf(e, "lot", "L1")), "index.md", "# L1\n세계 lot");
  assert.deepEqual((await find(e, q("a.*b"))).json, { results: [{ category: "one", item: "a", path: "index.md", title: "목차", line: 2, text: "foo a.*b bar" }], truncated: false });
  assert.deepEqual((await find(e, q("hELLO"))).json.results.map((r: any) => [r.path, r.title, r.line, r.text]), [["index.md", "목차", 4, "Hello 세계"], ["sub/x.md", "하위", 4, "hello again"]]);
  assert.deepEqual((await find(e, q("세계"))).json.results.map((r: any) => [r.category, r.item, r.line]), [["lot", "L1", 2], ["one", "a", 4]]); // lot first, as the library lists it
  const long = (await find(e, q("zQ"))).json.results[0];
  assert.equal(long.text, "가".repeat(200));
  assert.equal((await find(e, q("세계") + "&category=one")).json.results.length, 1);
  assert.equal((await find(e, q("세계") + "&category=lot&item=L1")).json.results.length, 1);
  assert.deepEqual((await find(e, q("세계") + "&item=zz")).json, { results: [], truncated: false });
  for (const bad of ["q=x", q("x".repeat(101)), "", q("ab") + "&other=1", q("ab") + "&item=..", q("ab") + "&category="]) assert.equal((await find(e, bad)).status, 400, bad);
  assert.equal((await find(e, q("ab"), null as any)).status, 401);
  lib(e, [cat(e, "one", { wiki: true }), cat(e, "search", { wiki: true })]); // a category named search keeps its routes
  page(wikiOf(e, "search", "s1"), "index.md", "# S");
  assert.deepEqual((await e.call("GET", "/v1/library/search/items", e.k.alice)).json.items.map((i: any) => i.name), ["s1"]);
  assert.equal((await e.call("GET", "/v1/library/search/s1/wiki/index.md", e.k.alice)).json.content, "# S");
});

test("검색 대상: log.md, 1 MiB 넘는 페이지, 위키를 끈 카테고리, code는 빼고 안 보이는 카테고리는 없는 것과 같음", async () => {
  const e = await mkEnv();
  lib(e, [cat(e, "one", { wiki: true }), cat(e, "off"), cat(e, "hide", { wiki: true, profiles: ["p2"] })]);
  addProfile(e, "p1", { codeRepos: ["repoA"] });
  page(wikiOf(e, "one", "a"), "log.md", "needle in log");
  page(wikiOf(e, "one", "a"), "big.md", "needle\n" + "x".repeat(1024 * 1024));
  page(wikiOf(e, "one", "a"), "ok.md", "needle ok");
  page(wikiOf(e, "off", "a"), "index.md", "needle from when the wiki was on");
  page(wikiOf(e, "hide", "a"), "index.md", "needle hidden");
  const r = await find(e, q("needle"));
  assert.deepEqual(r.json, { results: [{ category: "one", item: "a", path: "ok.md", title: "ok", line: 1, text: "needle ok" }], truncated: false });
  assert.ok(!r.text.includes("hidden"));
  assert.deepEqual((await find(e, q("needle"), e.k.admin)).json.results.map((x: any) => x.category), ["one", "hide"]);
  assert.deepEqual((await find(e, q("needle") + "&category=off")).json, { results: [], truncated: false });
  for (const c of ["hide", "nope", "code", "a..b"]) {
    const x = await find(e, q("needle") + "&category=" + c);
    assert.deepEqual([x.status, x.json], [404, { error: "category not found" }], c);
  }
});

test("검색 한도: 한 페이지 5건, 모두 50건, 페이지 2,000개에서 멈추고 truncated", async () => {
  const e = await mkEnv();
  lib(e, [cat(e, "one", { wiki: true }), cat(e, "two", { wiki: true })]);
  page(wikiOf(e, "one", "a"), "p.md", "hit\n".repeat(6));
  assert.deepEqual((await find(e, q("hit"))).json.results.map((r: any) => r.line), [1, 2, 3, 4, 5]);
  assert.equal((await find(e, q("hit"))).json.truncated, true);
  page(wikiOf(e, "one", "a"), "p.md", "hit\n".repeat(5)); // exactly the cap, nothing left out
  assert.equal((await find(e, q("hit"))).json.truncated, false);
  for (let i = 0; i < 9; i++) page(wikiOf(e, "one", "a"), `q${i}.md`, "hit\n".repeat(5));
  let r = (await find(e, q("hit"))).json;
  assert.deepEqual([r.results.length, r.truncated], [50, false]); // 10 pages of 5: all of it fits
  page(wikiOf(e, "two", "a"), "more.md", "hit");
  r = (await find(e, q("hit"))).json;
  assert.deepEqual([r.results.length, r.truncated, r.results.some((x: any) => x.category === "two")], [50, true, false]);
  // 2,001 pages over two items (one wiki lists at most 2,000 entries): the last page is never read.
  const w = wikiOf(e, "two", "b"), w2 = wikiOf(e, "two", "c");
  for (let i = 0; i < 1999; i++) page(w, `p${String(i).padStart(4, "0")}.md`, "-");
  page(w2, "z.md", "late");
  r = (await find(e, q("late") + "&category=two")).json;
  assert.deepEqual(r, { results: [], truncated: true }, "a and b already hold 2,000 pages");
  assert.equal(SEARCH.pages, 2000);
});

// A wiki of one category on disk with a registry and clock the test controls.
function unit(o: { now?: () => number; hold?: Promise<void>; scan?: typeof scanWiki; registry?: () => Promise<Category[]>; log?: (m: string) => void } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "gw-search-"));
  dirs.push(root);
  const out = path.join(root, "out", "one");
  for (const item of ["a", "b", "c"]) page(path.join(out, item, "wiki"), "index.md", "needle");
  const one: Category = { name: "one", description: "d", wiki: true, profiles: [], builtin: false, sourceRoot: path.join(root, "src"), outRoot: out };
  const w = createWiki(paths(path.join(root, "nfs"), path.join(root, "logs")), { registry: o.registry ?? (async () => { await o.hold; return [one]; }) }, { now: o.now, scan: o.scan, log: o.log });
  const ctx = (signal?: AbortSignal) => ({ caller: { subject: "u", profiles: ["p1"], admin: false }, audit: () => {}, signal });
  return { w, ctx, root, one };
}

test("검색: 읽을 수 없는 항목·카테고리는 페이지가 없는 것으로 보고 다른 항목의 결과는 그대로", async (t) => {
  const denied = Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
  // item b's wiki cannot be read (or a sub-folder vanished mid-scan): scanWiki throws for it alone
  const { w, ctx } = unit({ scan: (d) => (d.includes(`${path.sep}b${path.sep}`) ? Promise.reject(denied) : scanWiki(d)) });
  assert.deepEqual(((await w.searchWiki(ctx(), { q: "needle" })).body as any).results.map((x: any) => x.item), ["a", "c"]);
  // a whole category whose output folder cannot be listed: the other category still answers (POSIX permissions only)
  if (process.platform === "win32" || process.getuid?.() === 0) return t.diagnostic("chmod cannot deny a folder here: the category case was not run");
  const u = unit();
  const two: Category = { ...u.one, name: "two", outRoot: path.join(u.root, "out", "two") };
  page(path.join(two.outRoot, "x", "wiki"), "index.md", "needle");
  chmodSync(u.one.outRoot, 0);
  t.after(() => chmodSync(u.one.outRoot, 0o755));
  const w2 = createWiki(paths(path.join(u.root, "nfs"), path.join(u.root, "logs")), { registry: async () => [u.one, two] });
  assert.deepEqual(((await w2.searchWiki(u.ctx(), { q: "needle" })).body as any).results.map((x: any) => [x.category, x.item]), [["two", "x"]]);
});

test("검색: 읽을 수 없는 폴더는 카테고리마다 한 번만 기록하고 코드와 카테고리 이름만(검색어·경로 없음)", async () => {
  const lines: string[] = [];
  const { w, ctx, root } = unit({ log: (m) => lines.push(m), scan: (d) => (d.includes(`${path.sep}b${path.sep}`) || d.includes(`${path.sep}c${path.sep}`) ? Promise.reject(Object.assign(new Error(`EACCES: permission denied, scandir '${d}'`), { code: "EACCES" })) : scanWiki(d)) });
  assert.deepEqual(((await w.searchWiki(ctx(), { q: "needle" })).body as any).results.map((x: any) => x.item), ["a"]);
  assert.equal(lines.length, 1); // b and c both fail: once for the category
  assert.match(lines[0]!, /"one"/);
  assert.match(lines[0]!, /EACCES/);
  assert.ok(!lines[0]!.includes("needle") && !lines[0]!.includes(root) && !lines[0]!.includes("scandir"), lines[0]);
});

test("검색: 실패한 검색도 자리를 돌려주므로 다섯 번 연달아 실패해도 503이 아님", async () => {
  let fail = true;
  const { w, ctx, one } = unit({ registry: async () => { if (fail) throw new Error("registry unreadable"); return [one]; } });
  for (let i = 0; i < 5; i++) await assert.rejects(w.searchWiki(ctx(), { q: "needle" }), /registry unreadable/);
  fail = false;
  for (let i = 0; i < 5; i++) await assert.rejects(w.searchWiki(ctx(), { q: "needle", category: "nope" }), (e: any) => e.statusCode === 404);
  assert.equal(((await w.searchWiki(ctx(), { q: "needle" })).body as any).results.length, 3);
});

test("검색 한도: 3초가 지나면(주입한 시계) 멈추고 truncated, 끊긴 호출도 읽기를 멈춤", async () => {
  let t = 0;
  const { w, ctx } = unit({ now: () => t });
  assert.deepEqual((await w.searchWiki(ctx(), { q: "needle" })).body, { results: ["a", "b", "c"].map((item) => ({ category: "one", item, path: "index.md", title: "index", line: 1, text: "needle" })), truncated: false });
  let calls = 0;
  const late = unit({ now: () => (++calls > 4 ? SEARCH.ms : 0) }); // the deadline passes while item a is read
  const r: any = (await late.w.searchWiki(late.ctx(), { q: "needle" })).body;
  assert.deepEqual([r.results.map((x: any) => x.item), r.truncated], [["a"], true]);
  const ac = new AbortController();
  ac.abort();
  assert.deepEqual((await w.searchWiki(ctx(ac.signal), { q: "needle" })).body, { results: [], truncated: true });
});

test("검색: 관문 하나에서 동시에 4건까지, 다섯째는 503", async () => {
  let release!: () => void;
  const { w, ctx } = unit({ hold: new Promise<void>((r) => { release = r; }) });
  const running = [1, 2, 3, 4].map(() => w.searchWiki(ctx(), { q: "needle" }));
  await assert.rejects(w.searchWiki(ctx(), { q: "needle" }), (e: any) => e.statusCode === 503 && e.message === "search is busy, try again");
  release();
  for (const r of await Promise.all(running)) assert.equal((r.body as any).results.length, 3);
  assert.equal(((await w.searchWiki(ctx(), { q: "needle" })).body as any).results.length, 3); // slots are given back
});
