import assert from "node:assert/strict";
import { test } from "node:test";
import { readCookie, signSession, verifySession } from "../../src/gateway/session-cookie.ts";

const S = "s".repeat(32);
test("서명→검증 왕복", () => {
  assert.deepEqual(verifySession(S, signSession(S, "alice", 1000, 5000), 2000), { subject: "alice" });
});
test("변조·다른 비밀값·만료·이상한 값은 null", () => {
  const v = signSession(S, "alice", 1000, 5000);
  const flip = v.slice(0, -1) + (v.endsWith("A") ? "B" : "A");
  assert.equal(verifySession(S, flip, 2000), null);
  assert.equal(verifySession(S, "x" + v.slice(1), 2000), null);
  assert.equal(verifySession("t".repeat(32), v, 2000), null);
  assert.equal(verifySession(S, v, 6000), null);
  for (const bad of ["", ".", "a.b", "abc", "...", v + ".x"]) assert.equal(verifySession(S, bad, 2000), null);
});
test("readCookie", () => {
  assert.equal(readCookie("a=1; agent_session=xyz;  b=2", "agent_session"), "xyz");
  assert.equal(readCookie("  agent_session=q", "agent_session"), "q");
  assert.equal(readCookie("a=1", "agent_session"), undefined);
  assert.equal(readCookie(undefined, "agent_session"), undefined);
});
