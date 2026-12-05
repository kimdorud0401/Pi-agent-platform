import { test } from "node:test";
import assert from "node:assert/strict";
import { exportText, fill, ipcMessage, move, parseImport, visibleCards } from "../../desktop/web/src/start-cards.ts";
import type { Card } from "../../desktop/web/src/bridge.ts";

const card = (n: number, profile = ""): Card => ({ title: `t${n}`, note: "", text: `x${n}`, profile });

test("visibleCards: 7장 가운데 6장, 순서 유지", () => {
  const l = [1, 2, 3, 4, 5, 6, 7].map((n) => card(n));
  assert.deepEqual(visibleCards(l, "a").map((c) => c.title), ["t1", "t2", "t3", "t4", "t5", "t6"]);
});
test("visibleCards: 프로파일이 비었거나 같은 것만", () => {
  const l = [card(1, "a"), card(2, "b"), card(3, "")];
  assert.deepEqual(visibleCards(l, "a").map((c) => c.title), ["t1", "t3"]);
  assert.deepEqual(visibleCards(l, "c").map((c) => c.title), ["t3"]);
});
test("move: 위아래, 끝에서는 그대로", () => {
  const l = [card(1), card(2), card(3)];
  assert.deepEqual(move(l, 1, -1).map((c) => c.title), ["t2", "t1", "t3"]);
  assert.deepEqual(move(l, 1, 1).map((c) => c.title), ["t1", "t3", "t2"]);
  assert.equal(move(l, 0, -1), l);
  assert.equal(move(l, 2, 1), l);
});
test("parseImport: 내보낸 글을 그대로 읽는다", () => {
  const l = [card(1, "a")];
  assert.deepEqual(parseImport(exportText(l)), { cards: l });
});
test("parseImport: 깨진 글, 판 번호, 51장, 긴 제목, 모르는 키는 error", () => {
  const bad = (s: string) => assert.ok("error" in parseImport(s), s.slice(0, 40));
  bad("{");
  bad('{"version":2,"cards":[]}');
  bad(JSON.stringify({ version: 1, cards: Array.from({ length: 51 }, (_, i) => card(i)) }));
  bad(JSON.stringify({ version: 1, cards: [{ ...card(1), title: "가".repeat(41) }] }));
  bad(JSON.stringify({ version: 1, cards: [{ ...card(1), extra: "x" }] }));
  bad(JSON.stringify({ version: 1, cards: [{ ...card(1), text: "" }] }));
});
test("fill: 입력 칸이 비었으면 묻지 않고, 글이 있으면 묻는다", () => {
  assert.deepEqual(fill("  ", card(1)), { text: "x1", ask: false });
  assert.equal(fill("초안", card(1)).ask, true);
});
test("ipcMessage: IPC 접두어를 벗긴다", () => {
  assert.equal(ipcMessage(new Error("Error invoking remote method 'cowork:write-cards': Error: 1번째 카드의 제목은(는) 1~40자여야 합니다.")), "1번째 카드의 제목은(는) 1~40자여야 합니다.");
  assert.equal(ipcMessage(new Error("그냥 오류")), "그냥 오류");
});
