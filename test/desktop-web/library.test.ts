import assert from "node:assert/strict";
import { test } from "node:test";
import { checkRows, filesUrl, newlyWikiOn, parseProfiles, rawBody, rowsOf, saveBody, searchable, searchUrl, showMenu, sourceError, visibleCategories, wikiTitle, wikiUrl } from "../../desktop/web/src/library.ts";
import type { Row } from "../../desktop/web/src/library.ts";

test("filesUrl·sourceError: 원본 주소는 조각마다 인코딩, 415와 꺼진 원본 보기는 사람 말로", () => {
  assert.equal(filesUrl("docs", "a b"), "/v1/library/docs/a%20b/files");
  assert.equal(filesUrl("docs", "a b", "로그/x y#.txt"), "/v1/library/docs/a%20b/files/%EB%A1%9C%EA%B7%B8/x%20y%23.txt");
  assert.equal(sourceError({ status: 415, message: "not a text file" }), "글 파일이 아니라 보여 줄 수 없습니다.");
  assert.match(sourceError({ status: 404, message: "source view is off" })!, /원본 보기가 꺼져/);
  assert.equal(sourceError({ status: 404, message: "file not found" }), undefined);
});

test("wikiUrl: lot도 새 라이브러리 주소를 쓴다", () => {
  assert.equal(wikiUrl("lot", "L1"), "/v1/library/lot/L1/wiki");
  assert.equal(wikiUrl("docs", "a b", "x/y z.md"), "/v1/library/docs/a%20b/wiki/x/y%20z.md");
});

test("searchUrl·searchable: 검색 글은 그대로 인코딩, 2~100자(글자 수)", () => {
  assert.equal(searchUrl("온도 a&b?#"), "/v1/library/search?q=%EC%98%A8%EB%8F%84+a%26b%3F%23");
  assert.deepEqual(["a", "ab", "가나", "😀", "😀😀", "x".repeat(100), "x".repeat(101)].map(searchable), [false, true, true, false, true, true, false]);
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

test("newlyWikiOn", () => {
  const saved = [{ name: "a", source: "/a", description: "d" }, { name: "b", source: "/b", description: "d", wiki: true, guide: "g" }];
  const rows = rowsOf(saved);
  assert.deepEqual(newlyWikiOn(saved, rows), []);
  rows[1].wiki = true; rows[1].guide = "g"; // a: off -> on
  rows.push({ ...rows[1], name: "c" }); // new, on
  rows[0].wiki = false; // lot on -> off: not newly on
  assert.deepEqual(newlyWikiOn(saved, rows), ["a", "c"]);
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

const fresh = (name: string, extra: object = {}) => ({ name, source: "/s", description: "d", wiki: false, guide: "", profiles: "", wikiProfile: "", wikiMaxConcurrent: "", fresh: true, ...extra });

test("rowsOf: 빈 목록이면 내장 lot 행 하나뿐", () => {
  const r = rowsOf([]);
  assert.equal(r.length, 1);
  assert.deepEqual([r[0].name, r[0].lot], ["lot", true]);
  assert.equal(rowsOf([{ name: "a", source: "/a", description: "d" }])[1].lot, undefined);
});

test("새 행 이름이 lot이어도 내장이 아니고, 저장 전 검사가 중복을 알린다", () => {
  const rows: Row[] = [...rowsOf([]), fresh("lot")];
  assert.equal(rows[1].lot, undefined);
  assert.match(checkRows(rows), /중복/);
});

test("새 행 이름이 lots면 보통 카테고리로 PUT 본문에 들어간다", () => {
  assert.deepEqual(rawBody([...rowsOf([]), fresh("lots")]), [{ name: "lots", source: "/s", description: "d", wiki: false }]);
});

test("checkRows: 위키를 켜도 지침은 비워 둘 수 있다(기본 지침)", () => {
  const rows = [...rowsOf([]), fresh("a", { wiki: true, guide: "  " })];
  assert.equal(checkRows(rows), "");
  assert.deepEqual(rawBody(rows), [{ name: "a", source: "/s", description: "d", wiki: true }]); // a blank guide is not sent
  rows[1].guide = "g";
  assert.equal(checkRows(rows), "");
  rows[1].wiki = false; rows[1].guide = "";
  assert.equal(checkRows(rows), ""); // wiki off needs no guide; lot (wiki on, empty guide) passes
});

test("위키 프로파일·동시 실행 상한: 행으로 읽고 본문으로 돌려보내며(lot 포함), 비우면 보내지 않고, 범위 밖은 저장 전에 막는다", () => {
  const saved = [{ name: "lot", wikiMaxConcurrent: 3 }, { name: "a", source: "/a", description: "d", wikiProfile: "p1", wikiMaxConcurrent: 2 }];
  const rows = rowsOf(saved);
  assert.deepEqual(rows.map((r) => [r.wikiProfile, r.wikiMaxConcurrent]), [["", "3"], ["p1", "2"]]);
  assert.deepEqual(rawBody(rows), [{ name: "lot", wikiMaxConcurrent: 3 }, { name: "a", source: "/a", description: "d", wiki: false, wikiProfile: "p1", wikiMaxConcurrent: 2 }]);
  rows[0].wikiMaxConcurrent = " "; rows[1].wikiProfile = ""; rows[1].wikiMaxConcurrent = "";
  assert.deepEqual(rawBody(rows), [{ name: "a", source: "/a", description: "d", wiki: false }]);
  for (const bad of ["0", "101", "1.5", "x", "-1"]) { rows[1].wikiMaxConcurrent = bad; assert.match(checkRows(rows), /1에서 100/, bad); }
  rows[1].wikiMaxConcurrent = "100";
  assert.equal(checkRows(rows), "");
});

test("showMenu: 관리자는 어느 화면이든, 채팅 권한자는 프로파일이 없어도 보인다", () => {
  assert.equal(showMenu({ admin: true, chat: true }), true);
  assert.equal(showMenu({ admin: true, chat: false }), true);
  assert.equal(showMenu({ admin: false, chat: true }), true);
  assert.equal(showMenu({ admin: false, chat: false }), false);
});

test("monthOf·monthGroups·pickMonth: 이름 3~8번째 YYMMDD로 년/월을 묶는다", async () => {
  const { monthOf, monthGroups, pickMonth, inMonth } = await import("../../desktop/web/src/library.ts");
  assert.equal(monthOf("AB261123001"), "2026-11");
  assert.equal(monthOf("AB261323001"), null); // month 13
  assert.equal(monthOf("AB261100001"), null); // day 00
  assert.equal(monthOf("L1"), null);
  const names = ["AB261123001", "CD261101002", "AB251231001", "TEST1"];
  const g = monthGroups(names);
  assert.deepEqual(g, [{ key: "2026-11", count: 2 }, { key: "2025-12", count: 1 }, { key: "none", count: 1 }]);
  assert.equal(pickMonth(g, ""), "2026-11"); // newest by default
  assert.equal(pickMonth(g, "2025-12"), "2025-12");
  assert.equal(pickMonth(g, "2024-01"), "2026-11"); // a month that is gone
  assert.equal(pickMonth(g, "all"), "all");
  assert.equal(pickMonth(monthGroups(["L1", "L2"]), ""), "all"); // nothing to choose between
  assert.equal(pickMonth(monthGroups(["L1", "L2", "AB261123001"]), ""), "all"); // mostly undated: not a dated list
  assert.deepEqual(names.filter((n) => inMonth(n, "2026-11")), ["AB261123001", "CD261101002"]);
  assert.deepEqual(names.filter((n) => inMonth(n, "none")), ["TEST1"]);
  assert.equal(names.filter((n) => inMonth(n, "all")).length, 4);
});

test("visibleCategories: 내장 lot은 종류로 가리고, 이름만 lot인 카테고리는 남긴다", () => {
  const cats = [{ name: "lot", kind: "lot" }, { name: "docs", kind: "library" }, { name: "code", kind: "code" }, { name: "lot", kind: "library" }];
  assert.deepEqual(visibleCategories(cats), [{ name: "docs", kind: "library" }, { name: "code", kind: "code" }, { name: "lot", kind: "library" }]);
  assert.deepEqual(visibleCategories([{ name: "lot", kind: "lot" }]), []);
});

test("saveBody: 가려진 lot 항목은 받은 그대로 다시 보내고, 다른 카테고리를 고치거나 지워도 남는다", () => {
  const lot = { name: "lot", description: "로그", wiki: true, guide: "  지침  ", wikiMaxConcurrent: 3 };
  const saved = [lot, { name: "docs", source: "/s", description: "d", wiki: false }];
  const rows = rowsOf(saved);
  rows[1].description = "새 설명";
  assert.deepEqual(saveBody(saved, rows), [lot, { name: "docs", source: "/s", description: "새 설명", wiki: false }]);
  assert.deepEqual(saveBody(saved, rows.slice(0, 1)), [lot]);
});

test("saveBody: 파일에 lot 항목이 없었으면 보내지 않는다", () => {
  const saved = [{ name: "docs", source: "/s", description: "d", wiki: false }];
  assert.deepEqual(saveBody(saved, rowsOf(saved)), saved);
  assert.deepEqual(saveBody([], rowsOf([])), []);
});

test("saveBody: 관리자가 새로 만든 lot 이름 행은 가려지지 않고 일반 행으로 간다", () => {
  const rows = rowsOf([]);
  rows.push({ name: "lot", source: "/s", description: "d", wiki: false, guide: "", profiles: "", wikiProfile: "", wikiMaxConcurrent: "", fresh: true });
  assert.deepEqual(saveBody([], rows), [{ name: "lot", source: "/s", description: "d", wiki: false }]);
});
