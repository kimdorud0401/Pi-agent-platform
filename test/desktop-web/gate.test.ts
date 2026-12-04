import assert from "node:assert/strict";
import { test } from "node:test";
import { atLeast15 } from "../../desktop/web/src/admin/gate.ts";
import { runtimeAtLeast15 } from "../../src/shared/profile.ts";

test("atLeast15: 서버 runtimeAtLeast15와 같은 표", () => {
  for (const v of ["1.5.2", "1.5", "2.0.0", "1.10.0", "dev"]) { assert.equal(atLeast15(v), true, v); assert.equal(runtimeAtLeast15(v), true, `server ${v}`); }
  for (const v of ["1", "1.4.9", "0.99.0", ""]) { assert.equal(atLeast15(v), false, v); assert.equal(runtimeAtLeast15(v), false, `server ${v}`); }
});
