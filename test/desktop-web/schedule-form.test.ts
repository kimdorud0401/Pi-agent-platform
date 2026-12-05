import assert from "node:assert/strict";
import { test } from "node:test";
import { bodyOf, formOf, lastRunText, runText, wakeText, type StoredSchedule } from "../../desktop/web/src/admin/schedule-form.ts";

const stored: StoredSchedule = {
  id: "i", name: "요약", enabled: false, profile: "p2", wake: { kind: "every", minutes: 15 }, message: "m", conversation: "room", owner: "admin",
  armedAt: "", createdAt: "", updatedAt: "", state: { runs: [] },
};

test("formOf → bodyOf: 저장된 예약은 같은 몸으로 돌아감, 새 예약은 첫 프로파일·매일 09:00", () => {
  assert.deepEqual(bodyOf(formOf(stored, ["p1", "p2"])), { body: { name: "요약", enabled: false, profile: "p2", wake: { kind: "every", minutes: 15 }, message: "m", conversation: "room" } });
  const f = formOf(null, ["p1"]);
  assert.deepEqual([f.profile, f.kind, f.at, f.enabled], ["p1", "daily", "09:00", true]);
  assert.deepEqual(bodyOf({ ...f, name: " 아침 ", message: "글", conversation: "  " }), { body: { name: "아침", enabled: true, profile: "p1", wake: { kind: "daily", at: "09:00" }, message: "글" } });
  assert.deepEqual(bodyOf({ ...f, name: "a", message: "b", kind: "wiki", category: "docs" }), { body: { name: "a", enabled: true, profile: "p1", wake: { kind: "wiki", category: "docs" }, message: "b" } });
});

test("bodyOf: 화면 문구로 첫 문제를 알림", () => {
  const f = { ...formOf(null, ["p1"]), name: "a", message: "b" };
  assert.deepEqual(bodyOf({ ...f, name: " " }), { error: "이름을 적으세요" });
  assert.deepEqual(bodyOf({ ...f, kind: "every", minutes: "4" }), { error: "간격은 5~1440분 정수입니다" });
  assert.deepEqual(bodyOf({ ...f, kind: "every", minutes: "7.5" }), { error: "간격은 5~1440분 정수입니다" });
  assert.deepEqual(bodyOf({ ...f, at: "24:00" }), { error: "시각은 00:00~23:59 형식입니다" });
  assert.deepEqual(bodyOf({ ...f, kind: "wiki" }), { error: "카테고리를 고르세요" });
});

test("wakeText·runText: 목록의 깨움과 마지막 실행 결과", () => {
  assert.deepEqual([wakeText({ kind: "daily", at: "07:30" }), wakeText({ kind: "every", minutes: 5 }), wakeText({ kind: "wiki", category: "lot" })], ["매일 07:30", "5분마다", "위키 갱신: lot"]);
  assert.equal(runText(undefined), "아직 없음");
  assert.equal(runText({ at: "", ok: true }, true), "실행 중");
  assert.equal(runText({ at: "", ok: true }), "성공");
  assert.equal(runText({ at: "", ok: true, sendError: "messenger bridge answered 502" }), "성공, 메신저 보내기 실패 (messenger bridge answered 502)");
  assert.equal(runText({ at: "", ok: false, error: "owner is no longer an admin" }), "실패: 만든 사람이 더는 관리자가 아님");
  assert.equal(runText({ at: "", ok: false, error: "model unreachable" }), "실패: model unreachable");
  assert.equal(runText({ at: "", ok: false, skipped: "late" }), "건너뜀 (10분 넘게 늦음)");
});

test("lastRunText: 기록 파일을 읽지 못한 예약은 '아직 없음'이 아니라 그렇다고 보여 줌", () => {
  assert.equal(lastRunText({ runs: [], unreadable: true }), "실행 기록을 읽지 못함 (기록 파일이 깨짐)");
  assert.equal(lastRunText({ runs: [] }), "아직 없음");
  assert.equal(lastRunText({ runs: [{ at: "", ok: true }], running: { at: "" } }), "실행 중");
});
