import assert from "node:assert/strict";
import { after, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createLibrary, MAX_CATEGORIES, parseLibrary, visibleTo, type Category } from "../../src/shared/library.ts";

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "library-")));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const nfs = path.join(tmp, "nfs"), logRoot = path.join(tmp, "logs"), R = path.join(tmp, "R");
const file = path.join(nfs, "agent", "library.json");
fs.mkdirSync(path.join(nfs, "agent"), { recursive: true });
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

test("모양 오류는 library.json:으로 시작하고 경로 값을 싣지 않는다", () => {
  const bads: Record<string, unknown> = {
    "배열 아님": {}, "51개": Array.from({ length: MAX_CATEGORIES + 1 }, (_, i) => item({ name: `n${i}`, source: path.join(R, `s${i}`) })),
    "이름 규칙": [item({ name: "a b" })], code: [item({ name: "code" })], 중복: [item(), item({ source: src("b") })],
    "상대 경로": [item({ source: "rel/x" })], "구분자": [item({ source: src("a") + path.delimiter + "q" })], NUL: [item({ source: src("a") + "\0" })],
    "서로 포함": [item(), item({ name: "y", source: path.join(src("a"), "in") })], "같은 경로": [item(), item({ name: "y" })],
    "설명 없음": [{ name: "x", source: src("a") }], "여러 줄": [item({ description: "a\nb" })], "201자": [item({ description: "가".repeat(201) })],
    "wiki인데 guide 없음": [item({ wiki: true })], "guide 4001자": [item({ wiki: true, guide: "g".repeat(4001) })],
    "profiles 형식": [item({ profiles: [1] })], "모르는 키": [item({ extra: 1 })], "lot의 source": [{ name: "lot", source: src("a") }], "lot의 profiles": [{ name: "lot", profiles: [] }],
  };
  for (const [why, v] of Object.entries(bads)) {
    assert.throws(() => parseLibrary(J(v)), (e: any) => e.message.startsWith("library.json:") && !e.message.includes(R) && !e.message.includes("rel/x"), why);
  }
  assert.throws(() => parseLibrary("{"), /^Error: library\.json:/);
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

test("시작부터 틀리면 내장만, 기록 한 줄", async () => {
  write("{ nope");
  const { lib, logs } = make();
  assert.deepEqual((await lib.categories()).map((c) => c.name), ["lot"]);
  assert.equal(logs.length, 1);
});

test("visibleTo", () => {
  const c = (profiles: string[]) => ({ profiles }) as Category;
  assert.ok(visibleTo(c([]), "p"));
  assert.ok(visibleTo(c(["p"]), "p"));
  assert.ok(!visibleTo(c(["q"]), "p"));
});
