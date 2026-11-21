import assert from "node:assert/strict";
import { test } from "node:test";
import { joinUnder, parseRepos, reposText, softIsolationWarning, withPath, withRepos } from "../../web/src/extra-paths.ts";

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
test("코드 저장소: 목록과 글자 변환", () => {
  assert.equal(reposText({ codeRepos: ["r1", "r2"] }), "r1, r2");
  assert.equal(reposText({}), "");
  assert.equal(reposText({ codeRepos: "r1" }), "");
  assert.equal(reposText(null), "");
  assert.deepEqual(parseRepos("r1, r3"), ["r1", "r3"]);
  assert.deepEqual(parseRepos(""), []);
  assert.deepEqual(parseRepos("  \n "), []);
  assert.deepEqual(parseRepos(" r1 ,, r2 , r1 "), ["r1", "r2"]);
});
test("코드 저장소: 저장 JSON은 다른 필드를 그대로 둠", () => {
  const o = { tools: ["read"], idleTimeoutSec: 600, extraPaths: [{ path: "/a" }], codeRepos: ["r1", "r2"] };
  assert.deepEqual({ ...o, ...withRepos(o, "r1, r3") }, { ...o, codeRepos: ["r1", "r3"] });
  assert.deepEqual({ ...o, ...withRepos(o, "") }, { ...o, codeRepos: [] });
  const bare = { tools: ["read"] };
  assert.deepEqual(withRepos(bare, ""), {}); // field never existed: stay byte-for-byte
  assert.deepEqual(withRepos(bare, "r1"), { codeRepos: ["r1"] });
});
