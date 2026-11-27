import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFileSync } from "node:fs";
import { mkEnv, mkSession } from "./env.ts";

const url = (p: string, id: string) => `/v1/sessions/${p}/${id}/feedback`;

test("feedback: other's session 403, write, read, filter, admin-only", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const id = await mkSession(e, "p1"); // admin's session
  assert.equal((await e.call("POST", url("p1", id), e.k.alice, { rating: "up" })).status, 403);
  const aid = (await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1" })).json.id;
  assert.equal((await e.call("POST", url("p1", aid), e.k.alice, { rating: "up", answer: "a1", question: "q1" })).status, 204);
  assert.equal((await e.call("POST", url("p1", aid), e.k.alice, { rating: "down", comment: "틀림" })).status, 204);
  assert.equal((await e.call("POST", url("p1", id), e.k.admin, { rating: "up" })).status, 204);
  const all = await e.call("GET", "/v1/admin/feedback", e.k.admin);
  assert.equal(all.status, 200);
  assert.deepEqual(all.json.entries.map((x: any) => [x.subject, x.rating]).sort(), [["alice", "down"], ["alice", "up"], ["root", "up"]]);
  const down = (await e.call("GET", "/v1/admin/feedback?rating=down&limit=5", e.k.admin)).json.entries;
  assert.equal(down.length, 1);
  assert.equal(down[0].comment, "틀림");
  assert.equal(down[0].id, aid);
  assert.equal((await e.call("GET", "/v1/admin/feedback", e.k.alice)).status, 403);
});

test("feedback: invalid body 400", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const id = await mkSession(e, "p1");
  for (const b of [{ rating: "up", comment: "x".repeat(201) }, { rating: "meh" }, {}, { rating: "up", extra: 1 }]) {
    assert.equal((await e.call("POST", url("p1", id), e.k.admin, b)).status, 400);
  }
  assert.equal((await e.call("GET", "/v1/admin/feedback?rating=x", e.k.admin)).status, 400);
});

test("feedback: 저장하지 못하면 503 (204로 숨기지 않음)", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const id = await mkSession(e, "p1");
  writeFileSync(e.p.feedbackDir, "not a folder"); // mkdir of the feedback folder now fails
  const r = await e.call("POST", url("p1", id), e.k.admin, { rating: "up" });
  assert.equal(r.status, 503);
  assert.equal(r.json.error, "feedback store unavailable");
});
