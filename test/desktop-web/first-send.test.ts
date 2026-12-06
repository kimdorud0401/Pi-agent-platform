import { test } from "node:test";
import assert from "node:assert/strict";
import { firstAction, firstInput, presend, sendLock } from "../../desktop/web/src/first-send.ts";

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

test("presend: 보내기 전(조회를 기다리는 동안)의 중단은 그 메시지를 보내지 않고, 보낸 뒤의 중단은 서버에 맡긴다", () => {
  const g = presend();
  assert.equal(g.cancel(), false); // nothing waits: the stop goes to the server
  g.begin();
  assert.equal(g.cancel(), true); // waiting: cancelled here, nothing to stop on the server
  assert.equal(g.go(), false); // so the message is not sent
  g.begin();
  assert.equal(g.go(), true);
  assert.equal(g.cancel(), false); // sent: the server stops the turn
  g.begin(); g.end();
  assert.equal(g.cancel(), false); // a send that ended early (a failed read) leaves nothing to cancel
});
