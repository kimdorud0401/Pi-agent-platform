import { test } from "node:test";
import assert from "node:assert/strict";
import { chatErr } from "../../web/src/chat-error.ts";

const t = chatErr;
test("maps each row", () => {
  assert.equal(t({ status: 503 }).action, "check");
  assert.deepEqual(t({ status: 429, message: "daily usage limit reached" }), { text: "오늘 사용 한도를 넘었습니다", action: null });
  assert.deepEqual(t(new TypeError("Failed to fetch")), { text: "서버에 연결할 수 없습니다", action: "check" });
  assert.equal(t({ status: 504 }).action, "check");
  assert.deepEqual(t({ status: 502, message: "run aborted" }), { text: "중단했습니다", action: null });
  assert.equal(t({ status: 502, message: "model returned no answer" }).action, "check");
  assert.equal(t({ status: 502, message: "agent failed to start" }).action, "check");
  assert.ok(t({ status: 502, message: "agent stream interrupted" }).text.includes("연결이 끊겼습니다"));
  assert.equal(t({ status: 502, message: "agent server connection lost" }).action, "check");
  assert.equal(t({ message: "응답이 중간에 끊겼습니다" }).action, "check");
  assert.equal(t({ status: 413 }).action, null);
  assert.ok(t({ status: 404 }).text.includes("세션이 없습니다"));
  assert.equal(t({ status: 404 }).action, null);
  assert.equal(t({ status: 409 }).action, "check");
  assert.deepEqual(t({ status: 403 }), { text: "권한이 없습니다 (403)", action: null });
  assert.deepEqual(t({ status: 422, message: "bad" }), { text: "bad", action: null });
});
