import assert from "node:assert/strict";
import { test } from "node:test";
import { compactionWarning, formOf, toSettingsBody } from "../../desktop/web/src/admin/settings-form.ts";
import type { Loaded } from "../../desktop/web/src/admin/settings-form.ts";

const none: Loaded = { reserveTokens: null, keepRecentTokens: null, maxRetries: null, httpIdleTimeoutMs: null, defaultThinkingLevel: null, httpProxy: null, otherKeys: [] };
const set: Loaded = { reserveTokens: 4000, keepRecentTokens: 8000, maxRetries: 2, httpIdleTimeoutMs: 60000, defaultThinkingLevel: "high", httpProxy: "http://p:1", otherKeys: [] };

test("바뀐 칸만 보냄", () => {
  const f = formOf(set);
  assert.deepEqual(toSettingsBody(f, set), {});
  assert.deepEqual(toSettingsBody({ ...f, maxRetries: "5", defaultThinkingLevel: "low" }, set), { maxRetries: 5, defaultThinkingLevel: "low" });
  assert.deepEqual(toSettingsBody({ ...formOf(none), idleOff: true }, none), { httpIdleTimeoutMs: 0 });
  assert.deepEqual(toSettingsBody(formOf({ ...set, httpIdleTimeoutMs: 0 }), { ...set, httpIdleTimeoutMs: 0 }), {});
});

test("빈 칸은 null, 원래 비어 있던 칸은 보내지 않음", () => {
  assert.deepEqual(toSettingsBody({ ...formOf(set), reserveTokens: "", httpProxy: " " }, set), { reserveTokens: null, httpProxy: null });
  assert.deepEqual(toSettingsBody(formOf(none), none), {});
  assert.deepEqual(toSettingsBody({ ...formOf(set), idleOff: false, httpIdleTimeoutMs: "" }, set), { httpIdleTimeoutMs: null });
});

test("경고 조건", () => {
  const f = { reserveTokens: "16000", keepRecentTokens: "16000" };
  assert.match(compactionWarning(f, 32000), /매 턴/);
  assert.equal(compactionWarning(f, 32001), "");
  assert.equal(compactionWarning({ reserveTokens: "", keepRecentTokens: "" }, 32000), "컨텍스트 크기보다 커서 요약이 매 턴 일어납니다"); // Pi defaults 36384
  assert.equal(compactionWarning({ reserveTokens: "", keepRecentTokens: "" }, 128000), "");
  assert.equal(compactionWarning(f, undefined), "");
});
