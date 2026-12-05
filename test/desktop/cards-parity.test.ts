import assert from "node:assert/strict";
import { test } from "node:test";
// @ts-expect-error plain JS module without type declarations
import { checkCards as appCheck } from "../../desktop/lib/cards-file.mjs";
import { checkCards as screenCheck } from "../../desktop/web/src/start-cards.ts";

// The screen and the app each keep their own copy of the rules (the screen may not import app code): both must accept and refuse the same lists.
const c = (o: object = {}) => ({ title: "t", note: "", text: "x", profile: "", ...o });
const many = (n: number) => Array.from({ length: n }, () => c());
const proto = JSON.parse('{"title":"t","note":"","text":"x","profile":"","__proto__":{}}');
const corpus: [string, unknown, boolean][] = [
  ["empty list", [], true], ["object", {}, false], ["null", null, false], ["null card", [null], false], ["array card", [[]], false],
  ["title 40", [c({ title: "a".repeat(40) })], true], ["title 41", [c({ title: "a".repeat(41) })], false], ["title empty", [c({ title: "" })], false],
  ["note 80", [c({ note: "a".repeat(80) })], true], ["note 81", [c({ note: "a".repeat(81) })], false],
  ["text 4000", [c({ text: "a".repeat(4000) })], true], ["text 4001", [c({ text: "a".repeat(4001) })], false], ["text empty", [c({ text: "" })], false],
  ["profile 64", [c({ profile: "a".repeat(64) })], true], ["profile 65", [c({ profile: "a".repeat(65) })], false],
  ["50 cards", many(50), true], ["51 cards", many(51), false],
  ["unknown key", [c({ x: 1 })], false], ["__proto__ key (JSON.parse makes it an own key)", [proto], false], ["number title", [c({ title: 5 })], false],
  ["missing profile", [{ title: "t", note: "", text: "x" }], false], ["emoji 21 (42 units)", [c({ title: "😀".repeat(21) })], false],
];

for (const [name, v, ok] of corpus) {
  test(`checkCards: 화면과 앱이 같게 판단한다 (${name})`, () => {
    assert.equal(appCheck(v) === null, ok);
    assert.equal(screenCheck(v) === null, ok);
  });
}
