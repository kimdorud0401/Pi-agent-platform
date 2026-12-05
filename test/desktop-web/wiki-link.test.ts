import assert from "node:assert/strict";
import { test } from "node:test";
import { firstPage, resolveWikiLink as r } from "../../desktop/web/src/wiki-link.ts";

test("relative links resolve against the current page's folder", () => {
  assert.equal(r("index.md", "issues/a.md"), "issues/a.md");
  assert.equal(r("issues/a.md", "b.md"), "issues/b.md");
  assert.equal(r("issues/a.md", "../systems/b.md"), "systems/b.md");
  assert.equal(r("issues/a.md", "./b.md#top"), "issues/b.md");
  assert.equal(r("a.md", "x%20y.md"), "x y.md");
});

test("anything leaving the wiki or not a page is null", () => {
  for (const h of ["../../a.md", "issues/../../../a.md","/a.md", "//x.example/a.md", "https://x.example/a.md", "javascript:alert(1)", "mailto:a@b.c", "#top", "", "a.txt", "dir/", "..\\a.md", "%zz.md"]) assert.equal(r("issues/a.md", h), null, h);
});

test("first page: index, overview, then the first", () => {
  assert.equal(firstPage(["a.md", "overview.md", "index.md"]), "index.md");
  assert.equal(firstPage(["a.md", "overview.md"]), "overview.md");
  assert.equal(firstPage(["a.md", "b.md"]), "a.md");
  assert.equal(firstPage([]), undefined);
});

test("log.md is never the first page", () => {
  assert.equal(firstPage(["log.md", "a.md"]), "a.md");
  assert.equal(firstPage(["log.md"]), undefined);
});
