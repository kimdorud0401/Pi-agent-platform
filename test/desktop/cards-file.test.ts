import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
// @ts-expect-error plain JS modules without type declarations
import { checkCards, readCards, writeCards } from "../../desktop/lib/cards-file.mjs";

const dir = mkdtempSync(path.join(tmpdir(), "cowork-cards-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const card = (o = {}) => ({ title: "제목", note: "설명", text: "보낼 글", profile: "", ...o });
const file = (name: string) => path.join(dir, name, "app", "start-cards.json");

test("파일이 없으면 카드가 없고 error도 없음", () => {
  assert.deepEqual(readCards(file("none")), { cards: [] });
});

test("깨진 JSON, 판 번호 다름, 51장, 제목 41자, 모르는 키는 카드 없음과 까닭", () => {
  const bad: Record<string, string> = {
    json: "{",
    version: JSON.stringify({ version: 2, cards: [] }),
    many: JSON.stringify({ version: 1, cards: Array.from({ length: 51 }, () => card()) }),
    title: JSON.stringify({ version: 1, cards: [card({ title: "가".repeat(41) })] }),
    key: JSON.stringify({ version: 1, cards: [{ ...card(), extra: 1 }] }),
  };
  for (const [name, text] of Object.entries(bad)) {
    const f = path.join(dir, `bad-${name}.json`);
    writeFileSync(f, text);
    const r = readCards(f);
    assert.deepEqual(r.cards, [], name);
    assert.ok(typeof r.error === "string" && r.error.length > 0, name);
    assert.equal(readFileSync(f, "utf8"), text, `${name}: 읽기는 파일을 고치지 않음`);
  }
});

test("writeCards 뒤 readCards가 같은 값을 주고 임시 파일이 남지 않으며 폴더는 만들어짐", () => {
  const f = file("w");
  const cards = [card(), card({ title: "둘", profile: "default", note: "" })];
  writeCards(f, cards);
  assert.deepEqual(readCards(f), { cards });
  assert.deepEqual(readdirSync(path.dirname(f)), ["start-cards.json"]);
});

test("writeCards: 규칙에 안 맞으면 던지고 파일을 만들지도 바꾸지도 않음", () => {
  const f = file("bad-write");
  assert.throws(() => writeCards(f, [card({ title: "" })]), /title/);
  assert.equal(existsSync(f), false);
  writeCards(f, [card()]);
  const before = readFileSync(f, "utf8");
  assert.throws(() => writeCards(f, [card({ text: "" })]), /text/);
  assert.equal(readFileSync(f, "utf8"), before);
});

test("checkCards: 배열이 아님, 글이 아닌 값, 설명 81자, 프로파일 65자, 50장은 통과", () => {
  assert.ok(checkCards({}));
  assert.ok(checkCards([card({ note: 1 })]));
  assert.ok(checkCards([card({ note: "가".repeat(81) })]));
  assert.ok(checkCards([card({ profile: "a".repeat(65) })]));
  assert.ok(checkCards([null]));
  assert.equal(checkCards(Array.from({ length: 50 }, () => card({ title: "가".repeat(40), text: "a".repeat(4000), note: "n".repeat(80), profile: "p".repeat(64) }))), null);
});

test("상속된 이름(constructor, toString, __proto__)은 모르는 항목: checkCards, writeCards, readCards 모두 거절", () => {
  for (const k of ["constructor", "toString"]) {
    const bad = { ...card(), [k]: "x".repeat(100_000) };
    assert.match(checkCards([bad]), /모르는 항목/);
    assert.throws(() => writeCards(file(`own-${k}`), [bad]), /모르는 항목/);
    assert.equal(existsSync(file(`own-${k}`)), false);
    const f = file(`read-${k}`);
    mkdirSync(path.dirname(f), { recursive: true });
    writeFileSync(f, JSON.stringify({ version: 1, cards: [bad] }));
    const r = readCards(f);
    assert.deepEqual(r.cards, []);
    assert.match(r.error, /모르는 항목/);
  }
  const proto = JSON.parse('{"title":"t","note":"","text":"x","profile":"","__proto__":"y"}');
  assert.match(checkCards([proto]), /모르는 항목/);
});
