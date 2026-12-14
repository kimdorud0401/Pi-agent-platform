import assert from "node:assert/strict";
import { test } from "node:test";
import { serverWarnings } from "../../desktop/web/src/admin/server-warnings.ts";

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

test("draining and clock differences", () => {
  assert.deepEqual(serverWarnings([row({ draining: true })]), ["새 세션을 받을 에이전트 서버가 없습니다(모두 내리는 중)"]);
  assert.deepEqual(serverWarnings([row({ draining: true }), row({ addr: "b:2" })]), []);
  assert.deepEqual(serverWarnings([row({ clockSkewMs: 4000 }), row({ addr: "b:2", clockSkewMs: -4000 })]), []);
  assert.deepEqual(serverWarnings([row({ clockSkewMs: 7200 })]), ["a:1: 시계가 저장소(NFS)보다 7.2초 빠름"]);
  const w = serverWarnings([row({ clockSkewMs: 6000 }), row({ addr: "b:2", clockSkewMs: -6000 })]);
  assert.match(w[0], /^에이전트 서버끼리 시계가 12\.0초 다름/);
  assert.deepEqual(w.slice(1), ["a:1: 시계가 저장소(NFS)보다 6.0초 빠름", "b:2: 시계가 저장소(NFS)보다 6.0초 느림"]);
});

test("skill library unreadable on a live server", () => {
  assert.deepEqual(serverWarnings([{ addr: "a:1", active: 0, max: 10, ok: true, skillLibraryError: "EACCES" }]),
    ["a:1: 스킬 보관함을 읽지 못합니다(EACCES). 이 서버에서 시작하는 세션은 배정된 스킬 없이 뜹니다"]);
  assert.equal(serverWarnings([{ addr: "a:1", active: 0, max: null, ok: false, stale: true, updatedAt: "2026-12-14T00:00:00Z", skillLibraryError: "EACCES" }]).some((w) => w.includes("스킬 보관함")), false);
});
