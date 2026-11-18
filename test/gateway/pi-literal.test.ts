import assert from "node:assert/strict";
import { test } from "node:test";
import { fromPiLiteral, piLiteral } from "../../src/gateway/pi-literal.ts";

test("piLiteral: 이스케이프와 왕복", () => {
  assert.equal(piLiteral("!a$b"), "$!a$$b");
  assert.equal(piLiteral("none"), "none");
  for (const k of ["ab$cd", "!x", "!a$b", "$$", "plain"]) assert.deepEqual(fromPiLiteral(piLiteral(k)), { ok: true, value: k });
  for (const s of ["k$HOME", "!cmd", "a${X}", "end$"]) assert.equal(fromPiLiteral(s).ok, false);
});
