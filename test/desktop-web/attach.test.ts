import { test } from "node:test";
import assert from "node:assert/strict";
import { takeFiles, MAX, PER_MESSAGE } from "../../desktop/web/src/attach-limit.ts";

const f = (name: string, size = 1) => ({ name, size });

test("takeFiles: 한도 안이면 모두 받음", () => {
  assert.deepEqual(takeFiles([f("a"), f("b")], 0), { ok: [f("a"), f("b")], errors: [] });
});

test("takeFiles: 5 MiB 초과는 건너뛰고 나머지는 받음", () => {
  const r = takeFiles([f("big", MAX + 1), f("ok", MAX)], 0);
  assert.deepEqual(r.ok, [f("ok", MAX)]);
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0]!, /big/);
});

test("takeFiles: 개수 한도에서 멈추고 한 번만 알림", () => {
  const list = Array.from({ length: 5 }, (_, i) => f(`n${i}`));
  const r = takeFiles(list, PER_MESSAGE - 2);
  assert.equal(r.ok.length, 2);
  assert.equal(r.errors.length, 1);
  assert.equal(takeFiles(list, PER_MESSAGE).ok.length, 0);
});
