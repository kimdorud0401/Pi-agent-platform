import assert from "node:assert/strict";
import { test } from "node:test";
import { sendsOnKey } from "../../web/src/composer.ts";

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
