import assert from "node:assert/strict";
import { after, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createLibrary, MAX_CATEGORIES, parseLibrary, visibleTo, type Category } from "../../src/shared/library.ts";

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "library-")));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const nfs = path.join(tmp, "nfs"), logRoot = path.join(tmp, "logs"), R = path.join(tmp, "R");
const file = path.join(nfs, "agent", "registry", "library.json");
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.mkdirSync(logRoot, { recursive: true });
for (const d of ["a", "b"]) fs.mkdirSync(path.join(R, d), { recursive: true });
fs.mkdirSync(path.join(tmp, "outside"), { recursive: true });
const src = (n: string) => path.join(R, n);
const item = (o: object = {}) => ({ name: "x", source: src("a"), description: "설명", ...o });
const J = (v: unknown) => JSON.stringify(v);
const write = (v: unknown) => fs.writeFileSync(file, typeof v === "string" ? v : J(v));
const make = (roots = [R], forbidden = [path.join(nfs, "agent"), logRoot]) => {
  const logs: string[] = [];
  return { logs, lib: createLibrary({ nfsRoot: nfs, logRoot, roots, forbidden, log: (m) => logs.push(m) }) };
};

test("파일이 없으면 내장 lot 하나", async () => {
  fs.rmSync(file, { force: true });
  const { lib } = make();
  assert.deepEqual(await lib.categories(), [{ name: "lot", description: "생산 lot 로그", wiki: true, guide: undefined, profiles: [], builtin: true, sourceRoot: logRoot, outRoot: path.join(nfs, "agent", "lots") }]);
  assert.deepEqual(await lib.sources(), []);
});

test("올바른 파일: lot 다음에 카테고리, 기본값 채움", async () => {
  write([item({ name: "one", wiki: true, guide: "지침" }), item({ name: "two", source: src("b") })]);
  const cs = await make().lib.categories();
  assert.deepEqual(cs.map((c) => c.name), ["lot", "one", "two"]);
  assert.equal(cs[1].outRoot, path.join(nfs, "agent", "library", "one"));
  assert.deepEqual([cs[1].wiki, cs[1].guide, cs[2].wiki, cs[2].profiles, cs[2].builtin, cs[2].sourceRoot], [true, "지침", false, [], false, src("b")]);
});

const ch = (...c: number[]) => String.fromCharCode(...c);
test("모양 오류는 library.json:으로 시작하고 규칙을 말하며 경로 값을 싣지 않는다", () => {
  const bads: [string, unknown, string][] = [
    ["배열 아님", {}, "must be an array"],
    ["51개", Array.from({ length: MAX_CATEGORIES + 1 }, (_, i) => item({ name: `n${i}`, source: path.join(R, `s${i}`) })), "at most 50 categories"],
    ["이름 규칙", [item({ name: "a b" })], "invalid category name"],
    ["code", [item({ name: "code" })], "reserved"], ["CODE 대소문자", [item({ name: "CODE" })], "reserved"],
    ["Lot 대소문자", [{ name: "Lot", wiki: false }], "reserved"], ["LOT 대소문자", [item({ name: "LOT" })], "reserved"],
    ["장치 이름", [item({ name: "nul" })], "folder name"], ["장치 이름 확장자", [item({ name: "con.txt" })], "folder name"], ["점으로 끝남", [item({ name: "a." })], "folder name"],
    ["중복", [item(), item({ source: src("b") })], "duplicate name"], ["대소문자만 다른 중복", [item({ name: "Foo" }), item({ name: "foo", source: src("b") })], "duplicate name"],
    ["상대 경로", [item({ source: "rel/x" })], "source must be an absolute path"],
    ["구분자", [item({ source: src("a") + path.delimiter + "q" })], "source must be an absolute path"], ["NUL", [item({ source: src("a") + "\0" })], "source must be an absolute path"],
    ["서로 포함", [item(), item({ name: "y", source: path.join(src("a"), "in") })], "must not contain one another"], ["같은 경로", [item(), item({ name: "y" })], "must not contain one another"],
    ["설명 없음", [{ name: "x", source: src("a") }], "description is required"],
    ["여러 줄", [item({ description: "a\nb" })], "description must be one line"], ["탭", [item({ description: "a\tb" })], "description must be one line"],
    ["DEL", [item({ description: "a" + ch(127) })], "description must be one line"], ["NEL", [item({ description: "a" + ch(0x85) })], "description must be one line"],
    ["LS", [item({ description: "a" + ch(0x2028) })], "description must be one line"], ["PS", [item({ description: "a" + ch(0x2029) })], "description must be one line"],
    ["공백뿐인 설명", [item({ description: "   " })], "description must be one line"], ["201자", [item({ description: "가".repeat(201) })], "description must be one line"],
    ["guide 4001자", [item({ wiki: true, guide: "g".repeat(4001) })], "guide must be a string"], ["guide 제어 문자", [item({ wiki: true, guide: "a" + ch(7) })], "guide must not contain control"],
    ["lot의 빈 guide", [{ name: "lot", guide: "  " }], "guide must not be empty"],
    ["profiles 문자열", [item({ profiles: "p" })], "profiles must be an array"], ["profiles 숫자", [item({ profiles: [1] })], "profiles must be an array"],
    ["profiles 51개", [item({ profiles: Array.from({ length: 51 }, (_, i) => `p${i}`) })], "at most 50"], ["profiles 이름 규칙", [item({ profiles: ["a b"] })], "invalid profile name"],
    ["profiles 중복", [item({ profiles: ["p", "p"] })], "duplicate"],
    ["wikiProfile 이름 규칙", [item({ wikiProfile: "a b" })], "wikiProfile is not a valid profile name"], ["wikiProfile 문자열 아님", [item({ wikiProfile: 1 })], "wikiProfile must be a string"],
    ["wikiProfile 경로", [item({ wikiProfile: "../x" })], "wikiProfile is not a valid"], ["lot의 wikiProfile 이름 규칙", [{ name: "lot", wikiProfile: "a b" }], "wikiProfile is not a valid"],
    ["wikiMaxConcurrent 0", [item({ wikiMaxConcurrent: 0 })], "wikiMaxConcurrent must be an integer from 1 to 100"], ["wikiMaxConcurrent 101", [item({ wikiMaxConcurrent: 101 })], "from 1 to 100"],
    ["wikiMaxConcurrent 소수", [item({ wikiMaxConcurrent: 1.5 })], "from 1 to 100"], ["wikiMaxConcurrent 문자열", [item({ wikiMaxConcurrent: "2" })], "from 1 to 100"],
    ["lot의 wikiMaxConcurrent 범위", [{ name: "lot", wikiMaxConcurrent: 101 }], "from 1 to 100"],
    ["모르는 키", [item({ extra: 1 })], "unknown key"], ["lot의 source", [{ name: "lot", source: src("a") }], "only set description"], ["lot의 profiles", [{ name: "lot", profiles: [] }], "only set description"],
  ];
  for (const [why, v, part] of bads) {
    assert.throws(() => parseLibrary(J(v)), (e: any) => e.message.startsWith("library.json:") && e.message.includes(part) && !e.message.includes(R) && !e.message.includes("rel/x"), why);
  }
  assert.throws(() => parseLibrary("{"), /^Error: library\.json: not valid JSON/);
  assert.throws(() => parseLibrary(" ".repeat((1 << 20) + 1)), /larger than 1 MiB/);
  assert.equal(parseLibrary(ch(0xfeff) + J([item()])).length, 1); // BOM
  assert.equal(parseLibrary(J([item({ wiki: true, guide: "a\tb\r\nc" })])).length, 1); // tab and line breaks are fine in a guide
  assert.equal(parseLibrary(J([item({ wiki: true })])).length, 1); // no guide: the default guide
  assert.equal(parseLibrary(J([item({ wiki: true, guide: " \n " })])).length, 1);
});

test("파일 읽기: 1 MiB 초과, 디렉터리는 코드만 기록, BOM", async () => {
  fs.writeFileSync(file, " ".repeat((1 << 20) + 1));
  let m = make();
  assert.deepEqual((await m.lib.categories()).map((c) => c.name), ["lot"]);
  assert.match(m.logs[0], /larger than 1 MiB/);
  fs.rmSync(file);
  fs.mkdirSync(file);
  m = make();
  await m.lib.categories();
  assert.match(m.logs[0], /EISDIR/);
  assert.ok(!m.logs[0].includes(tmp));
  fs.rmdirSync(file);
  write(ch(0xfeff) + J([item({ name: "bom" })]));
  assert.deepEqual((await make().lib.categories()).map((c) => c.name), ["lot", "bom"]);
});

test("다른 오류는 앞서 한 번 기록했어도 다시 기록", async () => {
  write("{ a");
  const { lib, logs } = make();
  await lib.categories();
  write("[1]");
  await lib.categories();
  await lib.categories();
  assert.equal(logs.length, 2);
  assert.notEqual(logs[0], logs[1]);
});

// Holds the call of seq ${seq} at `at` until release() is called; `reached` settles once it is there.
const hold = (at: "read" | "build", seq: number) => {
  let release!: () => void, reached!: () => void;
  const gate = new Promise<void>((r) => (release = r)), arrived = new Promise<void>((r) => (reached = r));
  return { release, arrived, pause: async (a: string, s: number) => { if (a === at && s === seq) { reached(); await gate; } } };
};
const names = (r: Category[]) => r.map((c) => c.name).join();

test("동시에 부른 categories()는 모두 같은 최신 결과", async () => {
  write([item({ name: "one" })]);
  const { lib } = make();
  const rs = await Promise.all([lib.categories(), lib.categories(), lib.categories()]);
  assert.ok(rs.every((r) => names(r) === "lot,one"));
});

test("done.seq 보호: 먼저 부른 호출이 늦게 끝나도 더 나중 호출의 결과를 돌려준다", async () => {
  write([item({ name: "one" })]);
  const h = hold("build", 1);
  const lib = createLibrary({ nfsRoot: nfs, logRoot, roots: [R], forbidden: [], log: () => {}, _pause: h.pause });
  const a = lib.categories(); // seq 1: built from the old file, held before the result is kept
  await h.arrived;
  write([item({ name: "two" })]);
  assert.equal(names(await lib.categories()), "lot,two"); // seq 2
  h.release();
  assert.equal(names(await a), "lot,two");
});

test("readSeq 보호: 먼저 부른 읽기가 늦게 끝나도 마지막 정상 내용을 되돌리지 않는다", async () => {
  write([item({ name: "one" })]);
  const h = hold("read", 1);
  const lib = createLibrary({ nfsRoot: nfs, logRoot, roots: [R], forbidden: [], log: () => {}, _pause: h.pause });
  const a = lib.categories(); // seq 1: parsed the old content, held before it can become the last good one
  await h.arrived;
  write([item({ name: "two" })]);
  assert.equal(names(await lib.categories()), "lot,two"); // seq 2
  h.release();
  await a;
  write("[1]"); // a bad read now falls back to the last good content
  assert.equal(names(await lib.categories()), "lot,two");
});

test("심볼릭 링크로 같은 폴더가 되면 파일 순서상 뒤의 것을 뺀다", async () => {
  const link = path.join(R, "alias");
  fs.rmSync(link, { force: true });
  fs.symlinkSync(src("a"), link, "junction");
  write([item({ name: "first" }), item({ name: "second", source: link })]);
  const { lib, logs } = make();
  assert.deepEqual((await lib.categories()).map((c) => c.name), ["lot", "first"]);
  assert.equal(logs.length, 1);
  assert.ok(logs[0].includes('"second"') && !logs[0].includes(tmp));
});

test("wikiProfile·wikiMaxConcurrent: 올바른 값(1과 100 포함)은 카테고리와 lot 항목 모두 받아 Category에 싣는다", async () => {
  assert.equal(parseLibrary(J([item({ wikiProfile: "p-1", wikiMaxConcurrent: 100 }), { name: "lot", wikiProfile: "q", wikiMaxConcurrent: 1 }])).length, 2);
  write([{ name: "lot", wikiProfile: "q", wikiMaxConcurrent: 1 }, item({ wikiProfile: "p-1", wikiMaxConcurrent: 100 })]);
  const [lot, c] = await make().lib.categories();
  assert.deepEqual([lot.wikiProfile, lot.wikiMaxConcurrent, c.wikiProfile, c.wikiMaxConcurrent], ["q", 1, "p-1", 100]);
  assert.deepEqual((await make().lib.registry()).map((x) => x.wikiProfile), ["q", "p-1"]);
});

test("lot 항목은 description, wiki, guide를 바꾼다", async () => {
  write([{ name: "lot", wiki: false, description: "다른 설명", guide: "g" }]);
  const [lot] = await make().lib.categories();
  assert.deepEqual([lot.wiki, lot.description, lot.guide, lot.builtin], [false, "다른 설명", "g", true]);
});

test("위치 검사: 밖, 없음, 금지 구역과 겹치는 카테고리만 빠지고 기록", async () => {
  write([item({ name: "ok" }), item({ name: "out", source: path.join(tmp, "outside") }), item({ name: "gone", source: src("zz") }),
    item({ name: "agentdir", source: path.join(nfs, "agent") }), item({ name: "logs", source: logRoot })]);
  const { lib, logs } = make();
  assert.deepEqual((await lib.categories()).map((c) => c.name), ["lot", "ok"]);
  assert.equal(logs.length, 4);
  for (const n of ["out", "gone", "agentdir", "logs"]) assert.ok(logs.some((l) => l.includes(`"${n}"`)));
  assert.ok(logs.every((l) => !l.includes(tmp)));
  assert.deepEqual((await lib.sources()).length, 5); // shape-valid sources, whatever the location check says
  assert.deepEqual((await make([]).lib.categories()).map((c) => c.name), ["lot"]);
});

test("스크립트 뿌리와 겹치는 원본(안, 같음, 감쌈, 링크)은 빠지고, 카테고리마다 한 번만 기록", async (t) => {
  const S = path.join(R, "w", "scripts");
  fs.mkdirSync(path.join(S, "sub"), { recursive: true });
  const link = path.join(R, "slink");
  fs.rmSync(link, { force: true });
  try { fs.symlinkSync(S, link, "junction"); } catch { return t.skip("symlink를 만들 수 없는 환경"); }
  for (const s of [S, path.join(S, "sub"), path.join(R, "w"), link]) {
    write([item({ name: "ok" }), item({ name: "s", source: s })]);
    const logs: string[] = [];
    const lib = createLibrary({ nfsRoot: nfs, logRoot, roots: [R], forbidden: [path.join(nfs, "agent"), logRoot], scriptRoot: S, log: (m) => logs.push(m) });
    for (let i = 0; i < 3; i++) assert.deepEqual((await lib.categories()).map((c) => c.name), ["lot", "ok"], s);
    assert.deepEqual(logs, ['library category "s" left out: its source overlaps the script root (SCRIPT_ROOT)'], s);
  }
  write([item({ name: "ok" }), item({ name: "s", source: path.join(R, "w") })]);
  assert.deepEqual((await make().lib.categories()).map((c) => c.name), ["lot", "ok", "s"]); // without scriptRoot nothing changes
});

test("틀린 JSON으로 바뀌면 직전 목록을 유지하고 한 번만 기록", async () => {
  write([item({ name: "ok" })]);
  const { lib, logs } = make();
  assert.equal((await lib.categories()).length, 2);
  write("{ nope");
  assert.equal((await lib.categories()).length, 2);
  assert.equal((await lib.categories()).length, 2);
  assert.equal(logs.length, 1);
  assert.equal((await lib.sources()).length, 1);
});

test("시작부터 틀리면 내장만, 기록 한 줄, sources()는 503으로 거절, 고치면 둘 다 동작, 다시 깨지면 직전 내용", async () => {
  write("{ nope");
  const { lib, logs } = make();
  assert.deepEqual((await lib.categories()).map((c) => c.name), ["lot"]);
  assert.equal(logs.length, 1);
  await assert.rejects(lib.sources(), (e: any) => e.statusCode === 503 && e.message === "library registry is not readable");
  write([item({ name: "ok" })]);
  assert.deepEqual((await lib.categories()).map((c) => c.name), ["lot", "ok"]);
  assert.deepEqual(await lib.sources(), [src("a")]);
  write("{ nope");
  assert.deepEqual(await lib.sources(), [src("a")]);
  assert.equal((await lib.categories()).length, 2);
});

test("visibleTo", () => {
  const c = (profiles: string[]) => ({ profiles }) as Category;
  assert.ok(visibleTo(c([]), "p"));
  assert.ok(visibleTo(c(["p"]), "p"));
  assert.ok(!visibleTo(c(["q"]), "p"));
});

test("registry: roots가 비어도 파일의 카테고리가 모두 나오고 위치 검사는 하지 않는다", async () => {
  write([item({ name: "one", wiki: true, guide: "지침", profiles: ["p"] }), item({ name: "far", source: path.join(tmp, "nowhere") })]);
  const { lib } = make([], []);
  assert.deepEqual((await lib.categories()).map((c) => c.name), ["lot"]);
  const cs = await lib.registry();
  assert.deepEqual(cs.map((c) => c.name), ["lot", "one", "far"]);
  assert.deepEqual([cs[1].wiki, cs[1].profiles, cs[1].sourceRoot, cs[1].outRoot, cs[1].builtin], [true, ["p"], src("a"), path.join(nfs, "agent", "library", "one"), false]);
  write("{broken"); // a bad file keeps the last good content, like categories()
  assert.deepEqual((await lib.registry()).map((c) => c.name), ["lot", "one", "far"]);
  fs.rmSync(file, { force: true });
});

const NOROOTS = (n: number) => `library: ${n} registered categories are not used on this server because LIBRARY_ROOTS is not set`;
test("roots가 비었고 파일에 카테고리 둘이면 categories()를 여러 번 불러도 알림은 한 줄", async () => {
  write([item({ name: "one" }), item({ name: "two", source: src("b") })]);
  const { lib, logs } = make([], []);
  await lib.categories(); await lib.categories(); await lib.categories();
  assert.deepEqual(logs, [NOROOTS(2)]);
  fs.rmSync(file, { force: true });
});

test("roots가 비어도 파일이 없거나 빈 배열이거나 lot만 있으면 알림이 없다", async () => {
  fs.rmSync(file, { force: true });
  const a = make([], []);
  await a.lib.categories();
  write([]);
  const b = make([], []);
  await b.lib.categories();
  write([{ name: "lot", description: "로트" }]);
  const c = make([], []);
  await c.lib.categories();
  assert.deepEqual([...a.logs, ...b.logs, ...c.logs], []);
  fs.rmSync(file, { force: true });
});

test("roots가 있으면 roots 없음 알림이 없다", async () => {
  write([item({ name: "one" })]);
  const { lib, logs } = make();
  await lib.categories();
  assert.equal(logs.some((m) => m.includes("LIBRARY_ROOTS")), false);
  fs.rmSync(file, { force: true });
});

test("anySource: roots 없이 어디 있는 폴더든 쓰고, 비공개 폴더·스크립트 뿌리와 겹치면 빼며, roots 없음 알림은 없다", async () => {
  const priv = path.join(nfs, "agent", "secret"), S = path.join(tmp, "scripts");
  fs.mkdirSync(priv, { recursive: true }); fs.mkdirSync(S, { recursive: true });
  write([item({ name: "far", source: path.join(tmp, "outside") }), item({ name: "priv", source: priv }), item({ name: "s", source: S }), item({ name: "gone", source: path.join(tmp, "nowhere") })]);
  const logs: string[] = [];
  const lib = createLibrary({ nfsRoot: nfs, logRoot, roots: [], forbidden: [path.join(nfs, "agent"), logRoot, S], scriptRoot: S, anySource: true, log: (m) => logs.push(m) });
  const cs = await lib.categories();
  assert.deepEqual(cs.map((c) => c.name), ["lot", "far"]);
  assert.equal(cs[1].sourceRoot, path.join(tmp, "outside"));
  assert.deepEqual(logs.sort(), [
    'library category "gone" left out: its source is not an existing folder, or overlaps a private folder',
    'library category "priv" left out: its source is not an existing folder, or overlaps a private folder',
    'library category "s" left out: its source overlaps the script root (SCRIPT_ROOT)',
  ]);
  // Off (the default) keeps today's behaviour: no roots, nothing used.
  const off = make([], [path.join(nfs, "agent"), logRoot]);
  assert.deepEqual((await off.lib.categories()).map((c) => c.name), ["lot"]);
  assert.deepEqual(off.logs, [NOROOTS(4)]);
  // Off with roots: a source outside them is still left out, with today's text.
  write([item({ name: "ok" }), item({ name: "far", source: path.join(tmp, "outside") })]);
  const withRoots = make();
  assert.deepEqual((await withRoots.lib.categories()).map((c) => c.name), ["lot", "ok"]);
  assert.deepEqual(withRoots.logs, ['library category "far" left out: its source is not an existing folder inside the library roots, or overlaps a private folder']);
  fs.rmSync(file, { force: true });
});

test("registry()만 부르면 roots가 비어도 알림이 없다", async () => {
  write([item({ name: "one" })]);
  const { lib, logs } = make([], []);
  await lib.registry(); await lib.registry();
  assert.deepEqual(logs, []);
  fs.rmSync(file, { force: true });
});

test("예전 위치 agent/library.json만 있으면 한 번만 알리고 내장 lot만 돌려주며 읽지 않는다", async () => {
  fs.rmSync(file, { force: true });
  const old = path.join(nfs, "agent", "library.json");
  fs.writeFileSync(old, J([item({ name: "old" })]));
  try {
    const { lib, logs } = make();
    assert.deepEqual((await lib.categories()).map((c) => c.name), ["lot"]);
    await lib.categories();
    assert.deepEqual(logs, ["library.json found at the old location agent/library.json; move it to agent/registry/library.json"]);
  } finally { fs.rmSync(old, { force: true }); }
});
