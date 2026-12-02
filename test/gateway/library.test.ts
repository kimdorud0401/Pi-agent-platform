import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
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
  assert.deepEqual(a.json.pages.map((x: any) => [x.path, x.title]), [["index.md", "L1"]]); // not two equally empty answers
  assert.deepEqual(a.json, b.json);
  const pa = await e.call("GET", "/v1/library/lot/L1/wiki/index.md", e.k.alice);
  assert.deepEqual(pa.json, { path: "index.md", content: "# L1\n본문" });
  assert.deepEqual(pa.json, (await e.call("GET", "/v1/lots/L1/wiki/index.md", e.k.alice)).json);
});

const raw = (e: Env) => readFileSync(e.p.libraryFile, "utf8");

test("GET /v1/admin/library: 파일 없음, 올바른 파일, 틀린 파일, 관리자 아님", async () => {
  const e = await mkEnv();
  const lotRow = { category: "lot", kind: "lot", wiki: true, items: 0, pages: 0, unprocessed: null, backlogBytes: null, replaceWarnings: null, wikiUpdatedAt: null, overlapsScriptRoot: false };
  assert.deepEqual((await e.call("GET", "/v1/admin/library", e.k.admin)).json, { categories: [], error: null, status: [{ ...lotRow, items: 0, unprocessed: 0, backlogBytes: 0, replaceWarnings: 0 }] });
  for (const m of ["GET", "PUT"]) assert.deepEqual([(await e.call(m, "/v1/admin/library", e.k.alice, m === "PUT" ? { categories: [] } : undefined)).status, (await e.call(m, "/v1/admin/library")).status], [403, 401]);
  const cats = [cat(e, "one", { wiki: true, guide: "g", profiles: ["p1"] }), cat(e, "two")];
  lib(e, cats);
  // lot: two items, one with state and a wiki; the category "one": items a (2 pages + log.md) and b (state only)
  mkdirSync(path.join(wikiOf(e, "lot", "L1")), { recursive: true });
  writeFileSync(path.join(wikiOf(e, "lot", "L1"), "index.md"), "# x");
  writeFileSync(path.join(e.p.lotOut("L1"), "state.json"), JSON.stringify({ unprocessed: 2, files: { "a.log": { size: 100, offset: 30 }, "b.log": { size: 5, offset: 9 } } }));
  mkdirSync(path.join(e.p.lotOut("L2")), { recursive: true });
  const w = wikiOf(e, "one", "a");
  mkdirSync(w, { recursive: true });
  for (const n of ["index.md", "p.md", "log.md"]) writeFileSync(path.join(w, n), "# t");
  utimesSync(path.join(w, "p.md"), new Date("2026-03-04T05:06:07Z"), new Date("2026-03-04T05:06:07Z"));
  utimesSync(path.join(w, "index.md"), new Date("2026-01-01T00:00:00Z"), new Date("2026-01-01T00:00:00Z"));
  mkdirSync(path.join(e.p.libraryRoot, "one", "b"), { recursive: true });
  writeFileSync(path.join(e.p.libraryRoot, "one", "b", "state.json"), JSON.stringify({ unprocessed: 3, files: { "x.log": { size: 10, offset: 4 }, "y.log": { size: 3, offset: 3 } }, replaceWarnings: [{ at: "2026-11-28T14:05:00.000Z", file: "x.log", pages: ["p.md"] }, { at: "2026-11-28T15:00:00.000Z", file: "y.log", pages: [] }] }));
  const r = (await e.call("GET", "/v1/admin/library", e.k.admin)).json;
  assert.deepEqual(r.categories, cats); // as written, source included
  assert.equal(r.error, null);
  assert.deepEqual(r.status.map((s: any) => s.category), ["lot", "one", "two"]);
  assert.deepEqual(r.status[0], { category: "lot", kind: "lot", wiki: true, items: 2, pages: 1, unprocessed: 2, backlogBytes: 70, replaceWarnings: 0, wikiUpdatedAt: r.status[0].wikiUpdatedAt, overlapsScriptRoot: false });
  assert.deepEqual(r.status[1], { category: "one", kind: "library", wiki: true, items: 2, pages: 2, unprocessed: 3, backlogBytes: 6, replaceWarnings: 2, wikiUpdatedAt: "2026-03-04T05:06:07.000Z", overlapsScriptRoot: false });
  assert.deepEqual(r.status[2], { category: "two", kind: "library", wiki: false, items: 0, pages: 0, unprocessed: 0, backlogBytes: 0, replaceWarnings: 0, wikiUpdatedAt: null, overlapsScriptRoot: false });
  writeFileSync(e.p.libraryFile, "{broken");
  const bad = (await e.call("GET", "/v1/admin/library", e.k.admin)).json;
  assert.deepEqual([bad.categories, bad.error, bad.status.length], [[], "library.json: not valid JSON", 1]);
  writeFileSync(e.p.libraryFile, JSON.stringify([{ name: "x" }]));
  assert.ok((await e.call("GET", "/v1/admin/library", e.k.admin)).json.error.startsWith("library.json:"));
});

test("PUT /v1/admin/library: 저장하면 다음 GET에 보이고, 모양 오류는 400이며 파일은 그대로", async () => {
  const e = await mkEnv();
  const good = [cat(e, "one", { wiki: true, guide: "g" })];
  const r = await e.call("PUT", "/v1/admin/library", e.k.admin, { categories: good });
  assert.deepEqual([r.status, r.json], [200, { categories: good }]);
  assert.deepEqual(JSON.parse(raw(e)), good);
  assert.deepEqual((await e.call("GET", "/v1/admin/library", e.k.admin)).json.categories, good);
  assert.deepEqual((await e.call("GET", "/v1/library", e.k.alice)).json.categories.map((c: any) => c.name), ["lot", "one"]);
  const before = raw(e);
  const bads: [string, unknown][] = [
    ["중복 이름", [cat(e, "a"), cat(e, "a")]],
    ["상대 경로", [cat(e, "a", { source: "rel/dir" })]],
    ["201자 설명", [cat(e, "a", { description: "x".repeat(201) })]],
    ["lot의 빈 guide", [{ name: "lot", guide: "  " }]],
    ["lot의 source", [{ name: "lot", source: path.join(e.root, "x") }]],
  ];
  for (const [why, categories] of bads) {
    const x = await e.call("PUT", "/v1/admin/library", e.k.admin, { categories });
    assert.equal(x.status, 400, why);
    assert.ok(x.json.error.startsWith("library.json:"), why);
    assert.ok(!x.text.includes(e.root), why); // no path in the message
    assert.equal(raw(e), before, why);
  }
  for (const body of [{}, { categories: {} }, { categories: "x" }, { categories: [], extra: 1 }, [] as unknown as object, { categories: [1] }]) {
    assert.equal((await e.call("PUT", "/v1/admin/library", e.k.admin, body)).status, 400, JSON.stringify(body));
    assert.equal(raw(e), before);
  }
  const bare = [cat(e, "two", { wiki: true })]; // a wiki without a guide runs on the default guide
  assert.deepEqual((await e.call("PUT", "/v1/admin/library", e.k.admin, { categories: bare })).json, { categories: bare });
});

test("PUT /v1/admin/library: 스크립트 뿌리와 겹치는 원본(안, 같음, 감쌈, 링크)은 422이고 경로를 싣지 않으며 파일은 그대로", async (t) => {
  const own = mkdtempSync(path.join(tmpdir(), "gw-scripts-"));
  after(() => rmSync(own, { recursive: true, force: true }));
  for (const explicit of [false, true]) {
    const e = explicit ? await mkEnv({ gatewayScriptRoot: path.join(own, "scripts") }) : await mkEnv();
    const Sx = explicit ? path.join(own, "scripts") : path.join(e.root, "nfs", "agent", "run_script"); // default: <NFS_ROOT>/agent/run_script
    mkdirSync(path.join(Sx, "b1"), { recursive: true });
    const good = [cat(e, "one")];
    assert.equal((await e.call("PUT", "/v1/admin/library", e.k.admin, { categories: good })).status, 200);
    const before = raw(e);
    const link = path.join(e.root, "slink");
    try { symlinkSync(Sx, link, process.platform === "win32" ? "junction" : "dir"); } catch { return t.skip("symlink를 만들 수 없는 환경"); }
    for (const source of [Sx, path.join(Sx, "b1"), path.dirname(Sx), path.join(link, "b1")]) {
      const x = await e.call("PUT", "/v1/admin/library", e.k.admin, { categories: [...good, cat(e, "s", { source })] });
      assert.deepEqual([x.status, x.json], [422, { error: "library.json: item 1 (s): source overlaps the script root (SCRIPT_ROOT)" }], source);
      assert.ok(!x.text.includes(e.root), source);
      assert.equal(raw(e), before, source);
    }
  }
});

test("GET /v1/admin/library: 이미 등록된 겹치는 카테고리는 status에 overlapsScriptRoot: true", async () => {
  const e = await mkEnv();
  lib(e, [cat(e, "one"), cat(e, "s", { source: path.join(e.root, "nfs", "agent", "run_script", "b1") })]);
  const r = (await e.call("GET", "/v1/admin/library", e.k.admin)).json;
  assert.deepEqual(r.status.map((s: any) => [s.category, s.overlapsScriptRoot]), [["lot", false], ["one", false], ["s", true]]);
  assert.ok(!JSON.stringify(r.status).includes(e.root));
});

test("PUT: agent 폴더가 없어도 만들고, 감사 기록에는 카테고리 이름 목록만", async () => {
  const e = await mkEnv();
  const categories = [cat(e, "one", { wiki: true, guide: "비밀 지침 문장" }), cat(e, "two")];
  assert.equal((await e.call("PUT", "/v1/admin/library", e.k.admin, { categories })).status, 200);
  assert.equal((await e.call("PUT", "/v1/admin/library", e.k.admin, { categories: [cat(e, "a", { source: "rel" })] })).status, 400);
  const lines = (await e.auditLines()).filter((l: any) => l.route === "/v1/admin/library");
  assert.deepEqual(lines.map((l: any) => [l.event, l.method, l.status, l.target]), [["admin", "PUT", 200, "one,two"], ["admin", "PUT", 400, undefined]]);
  const text = JSON.stringify(lines);
  assert.ok(!text.includes("비밀") && !text.includes(e.root));
});

test("카테고리 출력 폴더가 심볼릭 링크면 항목 [], 위키 목록 [], 본문 404", async (t) => {
  const e = await mkEnv();
  lib(e, [cat(e, "one", { wiki: true, guide: "g" })]);
  const outside = path.join(e.root, "outside");
  mkdirSync(path.join(outside, "a", "wiki"), { recursive: true });
  writeFileSync(path.join(outside, "a", "wiki", "index.md"), "# SECRET");
  mkdirSync(e.p.libraryRoot, { recursive: true });
  try { symlinkSync(outside, path.join(e.p.libraryRoot, "one"), process.platform === "win32" ? "junction" : "dir"); } catch { return t.skip("symlink를 만들 수 없는 환경"); }
  assert.deepEqual((await e.call("GET", "/v1/library/one/items", e.k.alice)).json, { items: [] });
  assert.deepEqual((await e.call("GET", "/v1/library/one/a/wiki", e.k.alice)).json, { pages: [] });
  const r = await e.call("GET", "/v1/library/one/a/wiki/index.md", e.k.alice);
  assert.deepEqual([r.status, r.json], [404, { error: "page not found" }]);
  assert.deepEqual((await e.call("GET", "/v1/admin/library", e.k.admin)).json.status[1].items, 0);
});

test("GET /v1/admin/library: 1 MiB 넘는 파일은 읽지 않고 같은 모양 오류", async () => {
  const e = await mkEnv();
  mkdirSync(path.dirname(e.p.libraryFile), { recursive: true });
  writeFileSync(e.p.libraryFile, " ".repeat(1024 * 1024 + 1));
  const r = (await e.call("GET", "/v1/admin/library", e.k.admin)).json;
  assert.deepEqual([r.categories, r.error], [[], "library.json: file is larger than 1 MiB"]);
});

test("PUT /v1/admin/library: 동시에 두 번 저장해도 둘 다 200이고 파일은 둘 중 하나", async () => {
  const e = await mkEnv();
  const a = [cat(e, "aa")], b = [cat(e, "bb"), cat(e, "cc")];
  const rs = await Promise.all([a, b, a, b].map((categories) => e.call("PUT", "/v1/admin/library", e.k.admin, { categories })));
  assert.deepEqual(rs.map((r) => r.status), [200, 200, 200, 200]);
  const saved = JSON.parse(raw(e));
  assert.ok([a, b].some((x) => JSON.stringify(x) === JSON.stringify(saved)));
});

test("PUT /v1/admin/library: 비관리자는 403이고 파일은 그대로", async () => {
  const e = await mkEnv();
  const good = [cat(e, "one")];
  lib(e, good);
  const before = raw(e);
  const r = await e.call("PUT", "/v1/admin/library", e.k.alice, { categories: [cat(e, "evil")] });
  assert.deepEqual([r.status, r.json], [403, { error: "admin only" }]);
  assert.equal(raw(e), before);
});

test("상태의 items는 공개 /items와 같은 폴더만 센다: 이름 검사, 폴더만", async () => {
  const e = await mkEnv();
  lib(e, [cat(e, "one", { wiki: true, guide: "g" })]);
  const out = path.join(e.p.libraryRoot, "one");
  mkdirSync(path.join(out, "good"), { recursive: true });
  mkdirSync(path.join(out, "bad name"), { recursive: true }); // space: fails the name check
  writeFileSync(path.join(out, "file"), "x");
  const pub = (await e.call("GET", "/v1/library/one/items", e.k.alice)).json.items;
  const st = (await e.call("GET", "/v1/admin/library", e.k.admin)).json.status.find((s: any) => s.category === "one");
  assert.deepEqual(pub.map((i: any) => i.name), ["good"]);
  assert.equal(st.items, 1);
});

test("PUT /v1/admin/library: registry 폴더가 없으면 만들고, 쓸 수 없으면 500 'library registry is not writable'", { skip: process.platform === "win32" || process.getuid?.() === 0 ? "읽기 전용 폴더를 이 환경에서 믿고 만들 수 없다(win32 또는 root)" : false }, async () => {
  const e = await mkEnv();
  const body = { categories: [cat(e, "one")] };
  assert.equal((await e.call("PUT", "/v1/admin/library", e.k.admin, body)).status, 200); // folder made by the save
  chmodSync(e.p.registryDir, 0o555);
  try {
    const r = await e.call("PUT", "/v1/admin/library", e.k.admin, body);
    assert.deepEqual([r.status, r.json.error], [500, "library registry is not writable"]);
    assert.ok(!r.text.includes(e.p.registryDir));
  } finally { chmodSync(e.p.registryDir, 0o755); }
});

test("PUT /v1/admin/library: registry 폴더가 없던 환경에서도 저장된다", async () => {
  const e = await mkEnv();
  assert.equal(existsSync(e.p.registryDir), false);
  assert.equal((await e.call("PUT", "/v1/admin/library", e.k.admin, { categories: [cat(e, "one")] })).status, 200);
  assert.equal(existsSync(e.p.libraryFile), true);
});

test("PUT /v1/admin/library: Windows에서 library.json 자리가 폴더라 바꿔치기가 EPERM이면 같은 500 문구", { skip: process.platform !== "win32" ? "EPERM 재현은 Windows 전용" : false }, async () => {
  const e = await mkEnv();
  mkdirSync(e.p.libraryFile, { recursive: true });
  const r = await e.call("PUT", "/v1/admin/library", e.k.admin, { categories: [cat(e, "one")] });
  assert.deepEqual([r.status, r.json.error], [500, "library registry is not writable"]);
  assert.ok(!r.text.includes(e.p.registryDir));
});
