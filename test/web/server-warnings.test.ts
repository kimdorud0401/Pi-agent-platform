import assert from "node:assert/strict";
import { test } from "node:test";
import { serverWarnings } from "../../web/src/admin/server-warnings.ts";

const row = (o: object) => ({ addr: "a:1", active: 0, max: 50, ok: true, ...o });

test("healthy servers give no warning", () => {
  assert.deepEqual(serverWarnings([row({ active: 39 })]), []);
});
test("no live server", () => {
  assert.deepEqual(serverWarnings([]), ["살아 있는 에이전트 서버가 없습니다"]);
  const w = serverWarnings([row({ ok: false, stale: true, max: null, updatedAt: "2026-01-01T00:00:00Z" })]);
  assert.equal(w.length, 2);
  assert.match(w[1], /^a:1: 중단된 것으로 보임, 마지막 신호 /);
});
test("unresponsive and near limit", () => {
  assert.deepEqual(serverWarnings([row({ ok: false, max: null }), row({ addr: "b:2", active: 40 })]), ["a:1: 응답 없음", "b:2: 활성 한도 근접 40/50"]);
});
