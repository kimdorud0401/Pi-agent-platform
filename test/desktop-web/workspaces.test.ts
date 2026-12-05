import assert from "node:assert/strict";
import { test } from "node:test";
import { subPathUnder, workspacePath } from "../../desktop/web/src/workspaces.ts";

test("workspacePath: 빈 하위 경로면 루트를 그대로, 아니면 joinUnder", () => {
  assert.equal(workspacePath("D:\\", ""), "D:\\");
  assert.equal(workspacePath("/", "  "), "/");
  assert.equal(workspacePath("/data/work", "a/b"), "/data/work/a/b");
  assert.equal(workspacePath("/data/work", "../x"), null);
});

test("subPathUnder: 고른 폴더가 상위 폴더와 같으면 빈 문자열, 아래면 하위 부분, 밖이면 null", () => {
  assert.equal(subPathUnder("D:\\work", "D:\\work\\a\\b"), "a\\b");
  assert.equal(subPathUnder("D:\\work", "d:\\WORK"), "");
  assert.equal(subPathUnder("D:\\work", "D:\\workshop"), null);
  assert.equal(subPathUnder("D:\\", "D:\\x"), "x");
  assert.equal(subPathUnder("/srv", "/srv/a"), "a");
  assert.equal(subPathUnder("/srv", "/Srv/a"), null); // POSIX paths are case-sensitive
  assert.equal(subPathUnder("/srv", "/srv/"), "");
  assert.equal(subPathUnder("/", "/a/b"), "a/b");
  assert.equal(subPathUnder("D:\\work\\", "D:\\work\\a"), "a");
  assert.equal(subPathUnder("D:\\work", "E:\\work\\a"), null);
});

test("subPathUnder: 소문자로 바꾸면 길이가 달라지는 글자(İ)가 있어도 원래 길이로 자른다", () => {
  assert.equal(subPathUnder("D:\\İstanbul", "D:\\İstanbul\\proj\\a"), "proj\\a");
  assert.equal(subPathUnder("D:\\İstanbul", "D:\\İstanbul"), "");
  assert.equal(subPathUnder("D:\\İstanbul", "D:\\İstanbulx"), null);
});

test("subPathUnder: UNC 경로, 슬래시 상위 폴더에 역슬래시로 고른 경로", () => {
  assert.equal(subPathUnder("\\\\srv\\share\\x", "\\\\SRV\\share\\x\\a\\b"), "a\\b");
  assert.equal(subPathUnder("\\\\srv\\share", "\\\\srv\\other\\a"), null);
  assert.equal(subPathUnder("D:/work", "D:\\work\\a\\b"), "a/b");
  assert.equal(subPathUnder("D:/work", "d:\\WORK"), "");
});
