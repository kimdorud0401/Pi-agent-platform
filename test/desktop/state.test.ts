import assert from "node:assert/strict";
import { test } from "node:test";
// @ts-expect-error plain JS modules without type declarations
import { next } from "../../desktop/lib/state.mjs";

const run = (start: string, ...events: string[]) => events.reduce<string>(next, start);

test("정상: starting → ready → stopping → stopped", () => {
  assert.equal(run("starting", "ready"), "ready");
  assert.equal(run("starting", "ready", "close"), "stopping");
  assert.equal(run("starting", "ready", "close", "runnerExit", "stopped"), "stopped");
});

test("켜진 뒤 실행기가 스스로 끝나면 failed", () => {
  assert.equal(run("starting", "ready", "runnerExit"), "failed");
});

test("시작 중 실행기가 끝나거나 시간이 넘으면 failed", () => {
  assert.equal(run("starting", "runnerExit"), "failed");
  assert.equal(run("starting", "timeout"), "failed");
});

test("failed 뒤에는 늦게 온 runnerExit나 ready가 상태를 바꾸지 않음", () => {
  assert.equal(run("starting", "timeout", "runnerExit", "ready"), "failed");
});

test("시작 중이나 failed에서 닫으면 stopping, 끝난 뒤의 사건은 무시", () => {
  assert.equal(run("starting", "close"), "stopping");
  assert.equal(run("starting", "close", "ready"), "stopping");
  assert.equal(run("failed", "close", "stopped"), "stopped");
  assert.equal(run("stopped", "close", "ready", "runnerExit"), "stopped");
});
