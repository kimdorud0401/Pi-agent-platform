import assert from "node:assert/strict";
import { test } from "node:test";
import { joinUnder, softIsolationWarning, withPath } from "../../web/src/extra-paths.ts";

test("joinUnder", () => {
  assert.equal(joinUnder("/data/work", "eq1/conf"), "/data/work/eq1/conf");
  assert.equal(joinUnder("/data/work/", "/eq1"), null);
  assert.equal(joinUnder("/data/work", "../x"), null);
  assert.equal(joinUnder("/data/work", "a//b/"), "/data/work/a/b");
  assert.equal(joinUnder("/data/work", ""), "/data/work");
});
test("softIsolationWarning", () => {
  assert.equal(softIsolationWarning(true, [{ path: "/a", write: true }], true), "");
  assert.equal(softIsolationWarning(false, [{ path: "/a" }], false), "");
  assert.match(softIsolationWarning(false, [{ path: "/a", write: true }], false), /격리되지 않습니다/);
  assert.match(softIsolationWarning(false, [], true), /격리되지 않습니다/);
});
test("joinUnder backslashes and drives", () => {
  assert.equal(joinUnder("/data/work", "..\\x"), null);
  assert.equal(joinUnder("/data/work", "a\\..\\b"), null);
  assert.equal(joinUnder("D:\\data\\work", "eq1/conf"), "D:\\data\\work\\eq1\\conf");
  assert.equal(joinUnder("D:\\data\\work\\", ""), "D:\\data\\work");
  assert.equal(joinUnder("/data/work", "C:\\x"), null);
});
test("withPath dedupes and upgrades to write", () => {
  assert.deepEqual(withPath([{ path: "/a" }], { path: "/a" }), [{ path: "/a" }]);
  assert.deepEqual(withPath([{ path: "/a" }], { path: "/a", write: true }), [{ path: "/a", write: true }]);
  assert.deepEqual(withPath([{ path: "/a", write: true }], { path: "/a" }), [{ path: "/a", write: true }]);
  assert.deepEqual(withPath([], { path: "/b" }), [{ path: "/b" }]);
});
