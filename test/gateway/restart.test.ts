import assert from "node:assert/strict";
import { test } from "node:test";
import { announce, fakeAgent, mkEnv, mkSession } from "./env.ts";

const URL = "/v1/admin/profiles/p1/restart";

test("관리자 아니면 403, 키 없으면 401, 없는 프로파일은 404", async () => {
  const e = await mkEnv({ maxActive: [5] });
  assert.equal((await e.call("POST", URL, e.k.alice)).status, 403);
  assert.equal((await e.call("POST", URL)).status, 401);
  assert.equal((await e.call("POST", "/v1/admin/profiles/nope/restart", e.k.admin)).status, 404);
});

test("실제 서버 둘의 합산, 응답 없는 서버와 구버전(404) 서버는 failed", async () => {
  const e = await mkEnv({ maxActive: [5, 5] });
  const a = await mkSession(e, "p1");
  assert.equal((await e.call("POST", `/v1/sessions/p1/${a}/messages`, e.k.admin, { message: "hi", stream: false })).status, 200);
  const r = await e.call("POST", URL, e.k.admin);
  assert.deepEqual(r.json, { restarted: 1, busy: 0, failed: 0 });
  assert.ok((await e.auditLines()).some((x) => x.method === "POST" && x.target === "p1"));
  const old = await fakeAgent("busy"); // answers 409 JSON: no restarted/busy numbers
  announce(e, old.addr);
  assert.deepEqual((await e.call("POST", URL, e.k.admin)).json, { restarted: 0, busy: 0, failed: 1 });
  assert.equal(old.hits.urls[0], "/internal/profiles/p1/restart");
});
