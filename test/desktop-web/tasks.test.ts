import assert from "node:assert/strict";
import { test } from "node:test";
import { elapsedText, freshChildren, nowText, parentNote, pending, reasonText, spanText, stateClass, stateText, summaryText, turnLimit } from "../../desktop/web/src/tasks.ts";

const t0 = "2026-12-06T10:00:00.000Z", ms = (s: number) => Date.parse(t0) + s * 1000;

test("상태 문구와 표시 색", () => {
  assert.deepEqual(["queued", "running", "done", "failed", "stopped", "timeout"].map(stateText), ["대기", "진행 중", "끝", "실패", "멈춤", "시간 초과"]);
  assert.equal(stateText("later"), "later");
  assert.deepEqual(["running", "done", "failed", "timeout", "stopped", "queued"].map(stateClass), ["badge warn", "badge success", "badge err", "badge err", "badge", "badge"]);
});

test("걸린 시간: 진행 중이면 흐르고, 끝난 것은 고정, 시작 전이면 없음", () => {
  assert.equal(spanText(0), "0초"); assert.equal(spanText(59), "59초"); assert.equal(spanText(60), "1분 0초"); assert.equal(spanText(3599), "59분 59초"); assert.equal(spanText(3600), "1시간 0분"); assert.equal(spanText(7384), "2시간 3분");
  assert.equal(elapsedText({ state: "running", startedAt: t0 }, ms(75)), "1분 15초");
  assert.equal(elapsedText({ state: "done", startedAt: t0, endedAt: new Date(ms(9)).toISOString() }, ms(500)), "9초");
  assert.equal(elapsedText({ state: "queued" }, ms(5)), "");
  assert.equal(elapsedText({ state: "running", startedAt: "nope" }, ms(5)), "");
  assert.equal(elapsedText({ state: "running", startedAt: t0 }, ms(-3)), "0초"); // clock skew never shows a negative time
  assert.equal(elapsedText({ state: "failed", startedAt: t0 }, ms(5)), ""); // ended without a time (cut by a restart): nothing to count
});

test("까닭: 아는 문장은 한국어로, 모르는 것은 그대로", () => {
  assert.equal(reasonText("agent server restarted"), "에이전트 서버가 다시 시작되어 멈췄습니다");
  assert.equal(reasonText("stopped before it started"), "시작하기 전에 멈췄습니다");
  assert.equal(reasonText("run aborted"), "중단되었습니다");
  assert.equal(reasonText("server is at its active process limit"), "서버가 동시에 돌릴 수 있는 수에 이르러 시작하지 못했습니다");
  assert.equal(reasonText("request timed out after 1800s"), "1800초 안에 끝나지 않았습니다");
  assert.equal(reasonText("request timed out"), "시간 안에 끝나지 않았습니다");
  assert.equal(reasonText("something else"), "something else");
  assert.equal(reasonText(undefined), "");
});

test("지금 하는 일: 도구는 읽기 쉽게, 글은 끝부분 한 줄", () => {
  assert.equal(nowText("tool: bash"), "도구 bash 실행 중");
  assert.equal(nowText("tool: "), "도구 실행 중");
  assert.equal(nowText("앞 줄\n  마지막   줄  \n\n"), "마지막 줄");
  assert.equal(nowText("   "), "");
  assert.equal(nowText(undefined), "");
});

test("새 자식 세션: 처음 보는 세션 id만", () => {
  const known = new Set(["a"]);
  assert.deepEqual(freshChildren(known, [{ session: "a" }, { session: "b" }, {}, { session: "b" }]), ["b"]);
  assert.deepEqual(known, new Set(["a"])); // the caller decides when to remember
  assert.deepEqual(freshChildren(new Set(), []), []);
});

test("보낼 턴 제한: 오케스트레이터(도구를 받고 부모가 없는 세션)만 3600초", () => {
  assert.deepEqual(turnLimit(true, undefined), { timeoutSec: 3600 });
  assert.deepEqual(turnLimit(true, "p1"), {});
  assert.deepEqual(turnLimit(false, undefined), {});
});

test("목록 요약과 자식 세션 위의 표시", () => {
  assert.equal(summaryText([{ state: "running" }, { state: "done" }, { state: "running" }]), "맡긴 일 3개 · 진행 중 2");
  assert.equal(summaryText([{ state: "done" }]), "맡긴 일 1개");
  assert.equal(parentNote({ id: "abcdef123456", name: "큰 일" }), "맡긴 세션: 큰 일");
  assert.equal(parentNote({ id: "abcdef123456", lot: "L1" }), "맡긴 세션: L1");
  assert.equal(parentNote({ id: "abcdef123456" }), "맡긴 세션: abcdef12");
  assert.equal(parentNote(undefined), "맡긴 일로 만든 세션");
});

test("대기나 진행 중인 태스크가 하나라도 있으면 목록을 계속 읽는다", () => {
  assert.equal(pending([{ state: "done" }, { state: "queued" }]), true);
  assert.equal(pending([{ state: "running" }]), true);
  assert.equal(pending([{ state: "done" }, { state: "stopped" }, { state: "failed" }, { state: "timeout" }]), false);
  assert.equal(pending([]), false);
});
