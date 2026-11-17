import assert from "node:assert/strict";
import { test } from "node:test";
import { errorSentence, splitReply } from "../../src/messenger-bridge/text.ts";

// Same as String.prototype.isWellFormed, which the es2023 typings do not include.
const wellFormed = (s: string) => /^(?:[^\uD800-\uDFFF]|[\uD800-\uDBFF][\uDC00-\uDFFF])*$/.test(s);

test("짧은 글은 그대로", () => {
  assert.deepEqual(splitReply("abc", 10), ["abc"]);
  assert.deepEqual(splitReply("", 10), []);
});

test("줄 경계에서 나눔", () => {
  assert.deepEqual(splitReply("aaa\nbbb\nccc", 8), ["aaa\nbbb\n", "ccc"]);
});

test("줄바꿈이 없으면 max에서 자름", () => {
  assert.deepEqual(splitReply("abcdefghij", 4), ["abcd", "efgh", "ij"]);
});

test("대리 쌍을 쪼개지 않음", () => {
  const parts = splitReply("ab😀cd", 3);
  for (const p of parts) {
    assert.ok(wellFormed(p));
    assert.ok(p.length <= 3);
  }
  assert.equal(parts.join(""), "ab😀cd");
});

test("임의의 글", () => {
  let text = "";
  for (let i = 0; text.length < 5000; i++) text += "x".repeat((i * 37) % 180) + (i % 3 ? "\n" : "가😀");
  for (const max of [4000, 100, 2]) {
    const parts = splitReply(text, max);
    for (const p of parts) {
      assert.ok(p.length <= max, `piece longer than ${max}`);
      assert.ok(wellFormed(p));
    }
    assert.equal(parts.join(""), text);
  }
  assert.throws(() => splitReply("a", 1), RangeError);
});

test("errorSentence", () => {
  for (const status of [0, 401, 403, 404, 409, 503, 504]) {
    const s = errorSentence(status);
    assert.ok(s.startsWith("오류"), `starts with 오류 for ${status}`);
  }
  assert.match(errorSentence(0), /잠시 뒤 다시/);
  assert.match(errorSentence(503), /잠시 뒤 다시/);
  assert.match(errorSentence(504), /잠시 뒤 다시/);
  assert.match(errorSentence(401), /관리자/);
  assert.match(errorSentence(403), /권한/);
  assert.match(errorSentence(404), /\/lot/);
  assert.match(errorSentence(404), /\/new/);
  assert.match(errorSentence(409), /409/);
  assert.match(errorSentence(403, "forbidden"), /forbidden/);
  assert.ok(!errorSentence(0, "connect ECONNREFUSED 10.1.2.3:8080").includes("10.1.2.3"));
  assert.ok(!errorSentence(401, "x").includes("x"));
  assert.ok(errorSentence(409, "y".repeat(300)).length < 300);
});
