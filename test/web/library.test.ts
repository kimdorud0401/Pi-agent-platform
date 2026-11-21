import assert from "node:assert/strict";
import { test } from "node:test";
import { checkRows, deletedNames, newlyWikiOn, parseProfiles, rawBody, rowsOf, wikiTitle, wikiUrl } from "../../web/src/library.ts";

test("wikiUrl: lot도 새 라이브러리 주소를 쓴다", () => {
  assert.equal(wikiUrl("lot", "L1"), "/v1/library/lot/L1/wiki");
  assert.equal(wikiUrl("docs", "a b", "x/y z.md"), "/v1/library/docs/a%20b/wiki/x/y%20z.md");
});

test("wikiTitle: lot은 항목 이름만", () => {
  assert.equal(wikiTitle("lot", "L1"), "L1 위키");
  assert.equal(wikiTitle("docs", "m1"), "docs / m1 위키");
});

test("parseProfiles: 쉼표와 공백, 중복 제거", () => {
  assert.deepEqual(parseProfiles(" a, b ,,a"), ["a", "b"]);
  assert.deepEqual(parseProfiles(""), []);
});

test("rowsOf: lot 행이 항상 맨 앞에 있다", () => {
  const r = rowsOf([{ name: "docs", source: "/s", description: "d", wiki: true, guide: "g", profiles: ["p", "q"] }]);
  assert.deepEqual(r.map((x) => x.name), ["lot", "docs"]);
  assert.equal(r[0].wiki, true);
  assert.equal(r[1].profiles, "p, q");
  const l = rowsOf([{ name: "lot", description: "x", wiki: false }, { name: "a", source: "/a", description: "d" }]);
  assert.deepEqual(l.map((x) => x.name), ["lot", "a"]);
  assert.equal(l[0].wiki, false);
  assert.equal(l[1].wiki, false);
});

test("rawBody: 기본값 lot은 보내지 않는다", () => {
  assert.deepEqual(rawBody(rowsOf([])), []);
});

test("rawBody: 바뀐 lot은 설명·위키·지침만 보낸다", () => {
  const rows = rowsOf([]);
  rows[0].description = " 로그 ";
  rows[0].source = "/ignored";
  rows[0].profiles = "p";
  assert.deepEqual(rawBody(rows), [{ name: "lot", description: "로그" }]);
  rows[0].description = ""; rows[0].wiki = false;
  assert.deepEqual(rawBody(rows), [{ name: "lot", wiki: false }]);
  rows[0].wiki = true; rows[0].guide = "지침";
  assert.deepEqual(rawBody(rows), [{ name: "lot", guide: "지침" }]);
});

test("rawBody: 빈 guide와 profiles는 필드를 뺀다", () => {
  const rows = rowsOf([{ name: "a", source: "/a", description: "d" }, { name: "b", source: "/b", description: "e", wiki: true, guide: "g", profiles: ["p"] }]);
  assert.deepEqual(rawBody(rows), [
    { name: "a", source: "/a", description: "d", wiki: false },
    { name: "b", source: "/b", description: "e", wiki: true, guide: "g", profiles: ["p"] },
  ]);
});

test("checkRows: 이름 비었음, 중복, lot 중복", () => {
  const rows = rowsOf([{ name: "a", source: "/a", description: "d" }]);
  assert.equal(checkRows(rows), "");
  rows.push({ ...rows[1], name: " " });
  assert.match(checkRows(rows), /이름/);
  rows[2].name = "a";
  assert.match(checkRows(rows), /중복/);
  rows[2].name = "lot";
  assert.match(checkRows(rows), /중복/);
});

test("checkRows: 자료 위치와 설명이 비면 알린다", () => {
  const rows = rowsOf([{ name: "a", source: "/a", description: "d" }]);
  rows[1].source = "";
  assert.match(checkRows(rows), /자료 위치/);
  rows[1].source = "/a"; rows[1].description = "";
  assert.match(checkRows(rows), /설명/);
});

test("newlyWikiOn과 deletedNames", () => {
  const saved = [{ name: "a", source: "/a", description: "d" }, { name: "b", source: "/b", description: "d", wiki: true, guide: "g" }];
  const rows = rowsOf(saved);
  assert.deepEqual(newlyWikiOn(saved, rows), []);
  rows[1].wiki = true; rows[1].guide = "g"; // a: off -> on
  rows.push({ ...rows[1], name: "c" }); // new, on
  rows[0].wiki = false; // lot on -> off: not newly on
  assert.deepEqual(newlyWikiOn(saved, rows), ["a", "c"]);
  assert.deepEqual(deletedNames(saved, rows.filter((r) => r.name !== "b")), ["b"]);
});

test("newlyWikiOn: 저장된 lot에 항목이 없으면 기본 켜짐으로 본다", () => {
  const rows = rowsOf([]);
  assert.deepEqual(newlyWikiOn([], rows), []);
  rows[0].wiki = false;
  assert.deepEqual(newlyWikiOn([], rows), []);
  const saved = [{ name: "lot", wiki: false }];
  const r2 = rowsOf(saved); r2[0].wiki = true;
  assert.deepEqual(newlyWikiOn(saved, r2), ["lot"]);
});
