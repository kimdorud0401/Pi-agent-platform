import assert from "node:assert/strict";
import { test } from "node:test";
import { joinUnder, parseRepos, reposText, scriptRows, scriptsOf, softIsolationWarning, withPath, withOrchestrate, withRepos, withScripts } from "../../desktop/web/src/extra-paths.ts";

test("scriptRows: 폴더 목록 뒤에 폴더 없는 배정 이름을 missing으로, 목록을 못 받으면 null", () => {
  assert.deepEqual(scriptRows(["b1", "b2"], ["b2", "old"]), [{ name: "b1", missing: false }, { name: "b2", missing: false }, { name: "old", missing: true }]);
  assert.deepEqual(scriptRows([], []), []);
  assert.equal(scriptRows(null, ["b1"]), null);
  assert.deepEqual(scriptsOf({ scripts: ["a", 5, "b"] }), ["a", "b"]);
  assert.deepEqual(scriptsOf({ scripts: "a" }), []);
  assert.deepEqual(scriptsOf(null), []);
});

test("withScripts: 목록을 못 받았으면 아무것도 쓰지 않아 지금 배정이 그대로, 받았으면 비었어도 원래 있던 키는 쓴다", () => {
  const o = { scripts: ["b1", "old"] };
  assert.deepEqual({ ...o, ...withScripts(o, [], false) }, o);
  assert.deepEqual(withScripts(o, ["b1"], true), { scripts: ["b1"] });
  assert.deepEqual(withScripts(o, [], true), { scripts: [] });
  assert.deepEqual(withScripts({}, [], true), {});
  assert.deepEqual(withScripts({}, ["b1"], true), { scripts: ["b1"] });
});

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

test("withOrchestrate: 자유 프로파일일 때만 켜지고, 원래 있던 키는 끌 때도 쓴다", () => {
  assert.deepEqual(withOrchestrate({}, true, true), { orchestrate: true });
  assert.deepEqual(withOrchestrate({}, false, false), {});
  assert.deepEqual(withOrchestrate({ orchestrate: true }, true, false), { orchestrate: false });
  assert.deepEqual(withOrchestrate({ orchestrate: true }, false, true), { orchestrate: false });
  assert.deepEqual(withOrchestrate({ x: 1 }, true, false), {});
});
