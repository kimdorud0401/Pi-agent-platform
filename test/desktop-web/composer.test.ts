import assert from "node:assert/strict";
import { test } from "node:test";
import { sendsOnKey, slashMatches } from "../../desktop/web/src/composer.ts";

test("slashMatches: slash-word only, prefix first then substring, max 8", () => {
  const c = (name: string) => ({ name, description: "", kind: "prompt" as const });
  const all = [c("review"), c("rebase"), c("skill:preview"), c("hi")];
  assert.deepEqual(slashMatches("/re", all).map((x) => x.name), ["review", "rebase"]);
  assert.deepEqual(slashMatches("/view", all).map((x) => x.name), ["review", "skill:preview"]);
  assert.equal(slashMatches("/", all).length, 4);
  assert.deepEqual(slashMatches("hi", all), []);
  assert.deepEqual(slashMatches("/re x", all), []);
  assert.deepEqual(slashMatches("/zzz", all), []);
  assert.equal(slashMatches("/", Array.from({ length: 12 }, (_, i) => c(`a${i}`))).length, 8);
});

test("Enter sends, Shift+Enter and other keys do not", () => {
  assert.equal(sendsOnKey({ key: "Enter", shiftKey: false, isComposing: false, keyCode: 13 }), true);
  assert.equal(sendsOnKey({ key: "Enter", shiftKey: true, isComposing: false, keyCode: 13 }), false);
  assert.equal(sendsOnKey({ key: "a", shiftKey: false, isComposing: false, keyCode: 65 }), false);
});

test("Enter during IME composition never sends (isComposing or keyCode 229)", () => {
  assert.equal(sendsOnKey({ key: "Enter", shiftKey: false, isComposing: true, keyCode: 13 }), false);
  assert.equal(sendsOnKey({ key: "Enter", shiftKey: false, isComposing: false, keyCode: 229 }), false);
  assert.equal(sendsOnKey({ key: "Process", shiftKey: false, isComposing: true, keyCode: 229 }), false);
});
