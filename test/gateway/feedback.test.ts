import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { COOKIE_NAME, signSession } from "../../src/gateway/session-cookie.ts";
import { mkEnv, mkSession, sseEvents } from "./env.ts";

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
  for (const b of [{ rating: "up", comment: "x".repeat(201) }, { rating: "meh" }, {}, { rating: "up", extra: 1 }, { rating: "up", reasons: ["wrong"] }, { rating: "down", reasons: ["nope"] }, { rating: "down", reasons: ["slow", "slow"] }, { rating: "up", answerAt: "x" }]) {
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

type Env = Awaited<ReturnType<typeof mkEnv>>;
const day = new Date().toISOString().slice(0, 10), ms = (hm: string) => Date.parse(`${day}T${hm}:00Z`);
const turn = (id: string, from: string, to: string, extra: object = {}) => JSON.stringify({
  at: `${day}T${to}:00.000Z`, startedAt: `${day}T${from}:00.000Z`, profile: "p1", sessionId: id, subject: "root", inputTokens: 1, outputTokens: 1, cost: 0, contextPct: null, model: "m/a", system: "aaaaaaaaaaaa", platform: 9, screen: true, ...extra,
});
const usage = (e: Env, ...lines: string[]) => { mkdirSync(e.p.usageDir, { recursive: true }); writeFileSync(path.join(e.p.usageDir, `${day.slice(0, 7)}-srv.jsonl`), lines.join("\n") + "\n"); };

test("설정별 묶음: 답의 시각이 든 턴의 모델과 프롬프트 버전으로 세고, 다시 평가하면 마지막 것만 센다", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const id = await mkSession(e, "p1");
  usage(e,
    turn(id, "01:00", "01:10"), turn(id, "02:00", "02:10", { system: "bbbbbbbbbbbb" }), turn(id, "03:00", "03:10", { model: "m/b" }),
    turn(id, "04:00", "04:10", { failed: true }), // no answer to rate
    turn("x", "05:00", "05:10", { screen: undefined }), // a key's turn: nobody to rate it
    turn("y", "05:00", "05:10", { model: undefined })); // written before the model was
  const rate = async (b: object) => assert.equal((await e.call("POST", url("p1", id), e.k.admin, b)).status, 204);
  await rate({ rating: "up", answer: "중간 글", answerAt: ms("01:05") });
  await rate({ rating: "down", reasons: ["wrong", "slow"], answer: "답", answerAt: ms("01:10") }); // the same turn, rated again
  await rate({ rating: "up", answerAt: ms("02:10") });
  await rate({ rating: "down", answerAt: ms("02:30") }); // between turns: never guessed
  await rate({ rating: "down", question: "q", answer: "옛 답" }); // as an older screen sends it
  await rate({ rating: "up", question: "q", answer: "옛 답" });
  const get = async (q = "") => (await e.call("GET", `/v1/admin/feedback${q}`, e.k.admin)).json;
  const r = await get();
  const pick = (g: any) => [g.model ?? null, g.system ?? null, g.answers, g.up, g.down, g.reasons];
  assert.deepEqual(new Set(r.groups.map((g: any) => JSON.stringify(pick(g)))), new Set([
    [null, null, 0, 1, 1, { none: 1 }], ["m/a", "aaaaaaaaaaaa", 1, 0, 1, { wrong: 1, slow: 1 }], ["m/a", "bbbbbbbbbbbb", 1, 1, 0, {}], ["m/b", "aaaaaaaaaaaa", 1, 0, 0, {}],
  ].map((x) => JSON.stringify(x))));
  assert.equal(r.groupsTruncated, false);
  assert.equal(r.entries.length, 6); // every line stays in the list
  assert.deepEqual(r.entries.filter((x: any) => x.superseded).map((x: any) => x.answer).sort(), ["옛 답", "중간 글"]);
  const g = r.groups.find((x: any) => x.model === "m/a" && x.system === "aaaaaaaaaaaa");
  assert.equal(g.firstAt, `${day}T01:10:00.000Z`);
  const one = await get(`?group=${g.key}&rating=down`);
  assert.deepEqual(one.entries.map((x: any) => [x.model, x.reasons]), [["m/a", ["wrong", "slow"]]]);
  assert.equal(one.groups.length, r.groups.length); // the filters narrow the list only
  assert.equal((await get("?limit=2")).truncated, true);
  assert.equal((await e.call("GET", "/v1/admin/feedback?group=x", e.k.admin)).status, 400);
});

test("화면 로그인으로 보낸 답을 평가하면 모델과 프롬프트 버전이 붙고, 그 글을 관리자만 읽는다", async () => {
  const SECRET = "x".repeat(40), ORIGIN = "https://chat.example.com";
  const e = await mkEnv({ maxActive: [5], gw: { login: { secret: SECRET, publicUrl: ORIGIN, ttlMs: 3_600_000, secure: true, keyLogin: true } } });
  writeFileSync(path.join(e.p.profileDir("p1"), "agent", "SYSTEM.md"), "너는 장비 로그를 본다");
  await e.users.put("alice", { profiles: ["p1"], chat: true });
  const as = { origin: ORIGIN, cookie: `${COOKIE_NAME}=${signSession(SECRET, "alice", Date.now(), 3_600_000)}` };
  const call = (m: string, u: string, b?: unknown) => e.call(m, u, undefined, b, as);
  const id = (await call("POST", "/v1/sessions", { profile: "p1" })).json.id;
  const done = sseEvents((await call("POST", `/v1/sessions/p1/${id}/messages`, { message: "hi", stream: true })).text).at(-1);
  await e.call("POST", `/v1/sessions/p1/${await mkSession(e, "p1")}/messages`, e.k.admin, { message: "키로 보냄" }); // not counted as an answer
  assert.equal((await call("POST", url("p1", id), { rating: "down", reasons: ["not_found"], answerAt: done.at })).status, 204);
  await e.agents[0]!.mgr._usageFlush();
  const { groups } = (await e.call("GET", "/v1/admin/feedback", e.k.admin)).json;
  assert.equal(groups.length, 1);
  assert.deepEqual([groups[0].model, groups[0].answers, groups[0].down, groups[0].reasons], ["internal/fake", 1, 1, { not_found: 1 }]);
  const u = `/v1/admin/system-prompts/${groups[0].system}`;
  assert.equal((await e.call("GET", u, e.k.admin)).json.system, "너는 장비 로그를 본다");
  assert.equal((await e.call("GET", u, e.k.alice)).status, 403);
  assert.equal((await e.call("GET", "/v1/admin/system-prompts/000000000000", e.k.admin)).status, 404);
  assert.equal((await e.call("GET", "/v1/admin/system-prompts/..%2Fx", e.k.admin)).status, 400);
});
