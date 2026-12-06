import assert from "node:assert/strict";
import { test } from "node:test";
import { atLeast15, saveLocked } from "../../desktop/web/src/admin/gate.ts";
import { runtimeAtLeast15 } from "../../src/shared/profile.ts";

test("atLeast15: 서버 runtimeAtLeast15와 같은 표", () => {
  for (const v of ["1.5.2", "1.5", "2.0.0", "1.10.0", "dev"]) { assert.equal(atLeast15(v), true, v); assert.equal(runtimeAtLeast15(v), true, `server ${v}`); }
  for (const v of ["1", "1.4.9", "0.99.0", ""]) { assert.equal(atLeast15(v), false, v); assert.equal(runtimeAtLeast15(v), false, `server ${v}`); }
});

test("saveLocked: 프로파일의 스킬·확장 저장 단추는 두 읽기가 성공하기 전, 바뀐 것이 없을 때, 저장 중에 잠김(Pi 1.5 미만은 비울 때만)", () => {
  const ok = { loaded: true, dirty: true, saving: false, pi15: true, count: 1 };
  assert.equal(saveLocked(ok), false);
  assert.equal(saveLocked({ ...ok, loaded: false, count: 0 }), true, "a failed or pending read would save the empty start and detach everything");
  assert.equal(saveLocked({ ...ok, dirty: false }), true);
  assert.equal(saveLocked({ ...ok, saving: true }), true);
  assert.equal(saveLocked({ ...ok, pi15: false }), true);
  assert.equal(saveLocked({ ...ok, pi15: false, count: 0 }), false);
});

test("saveLocked: 스킬 칸은 바뀐 것이 없어도 눌러 보관함의 스킬을 다시 복사할 수 있음(두 읽기 전, 저장 중, Pi 1.5 미만에서만 잠김)", () => {
  const clean = { loaded: true, dirty: false, saving: false, pi15: true, count: 1 };
  assert.equal(saveLocked(clean, false), false);
  assert.equal(saveLocked({ ...clean, loaded: false }, false), true);
  assert.equal(saveLocked({ ...clean, saving: true }, false), true);
  assert.equal(saveLocked({ ...clean, pi15: false }, false), true);
});
