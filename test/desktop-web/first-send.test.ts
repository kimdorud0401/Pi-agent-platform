import { test } from "node:test";
import assert from "node:assert/strict";
import { firstAction, firstInput, sendLock } from "../../desktop/web/src/first-send.ts";

test("firstAction: 입력이 그대로일 때만 보낸다, 고쳤으면 버린다", () => {
  assert.equal(firstAction("안녕", "안녕"), "send");
  assert.equal(firstAction("안녕", "안녕하세요"), "drop");
  assert.equal(firstAction("안녕", ""), "drop");
});

test("firstInput: 남아 있는 초안이 시작 글보다 먼저다", () => {
  assert.equal(firstInput("초안", "시작 글"), "초안");
  assert.equal(firstInput("", "시작 글"), "시작 글");
  assert.equal(firstInput("", undefined), "");
});

test("sendLock: 풀기 전의 두 번째 들어가기는 막힌다", () => {
  const l = sendLock();
  assert.equal(l.enter(), true);
  assert.equal(l.enter(), false);
  l.leave();
  assert.equal(l.enter(), true);
});
