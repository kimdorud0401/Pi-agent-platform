import assert from "node:assert/strict";
import http from "node:http";
import type net from "node:net";
import { after, test } from "node:test";
import { mkEnv, sseEvents } from "./env.ts";

type Env = Awaited<ReturnType<typeof mkEnv>>;
type Hit = { method: string; url: string; body: any };
const OPEN = { type: "card", id: "c1", state: "open", kind: "approval", expiresAt: "2026-12-11T05:30:00.000Z", title: "Delete 12 files", rows: [{ name: "folder", value: "D:/tmp" }] };

const closers: (() => void)[] = [];
after(() => closers.forEach((c) => c()));
// A stand-in for the lease owner's agent server: records every request, answers the three routes cards use.
async function fake(state: { status?: object; card?: { status: number; body?: object } } = {}) {
  const hits: Hit[] = [];
  const srv = http.createServer((req, res) => {
    let raw = "";
    req.setEncoding("utf8").on("data", (c) => (raw += c)).on("end", () => {
      hits.push({ method: req.method!, url: req.url!, body: raw ? JSON.parse(raw) : undefined });
      const json = (code: number, b?: object) => res.writeHead(code, b ? { "content-type": "application/json" } : {}).end(b ? JSON.stringify(b) : undefined);
      if (req.method === "POST" && req.url!.includes("/messages")) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        return void res.end([OPEN, { type: "card", id: "c1", state: "approved" }, { type: "done", text: "ok" }].map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""));
      }
      if (req.method === "POST" && req.url!.endsWith("/card")) return json(state.card?.status ?? 204, state.card?.body);
      if (req.method === "GET") return json(200, state.status ?? { running: false });
      json(404, { error: "Not Found" });
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const addr = `127.0.0.1:${(srv.address() as net.AddressInfo).port}`;
  closers.push(() => { srv.closeAllConnections(); srv.close(); });
  return { addr, hits };
}
// Sessions are made on the real agent server (so they have an owner); every request that names a session goes to the fake.
const mine = async (e: Env) => (await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1" })).json.id as string;
const ready = async (state?: Parameters<typeof fake>[0]) => {
  const f = await fake(state);
  const e = await mkEnv({ maxActive: [5], pick: () => async (_p, id) => (id ? f.addr : undefined) });
  return { e, f, id: await mine(e) };
};

test("messages: cards with stream goes to the agent server as ?cards=1, the body stays as before, card events pass through", async () => {
  const { e, f, id } = await ready();
  const r = await e.call("POST", `/v1/sessions/p1/${id}/messages`, e.k.alice, { message: "hi", stream: true, cards: true });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(sseEvents(r.text), [OPEN, { type: "card", id: "c1", state: "approved" }, { type: "done", text: "ok" }]);
  assert.deepEqual(f.hits.map((h) => [h.method, h.url, h.body]), [["POST", `/internal/sessions/p1/${id}/messages?cards=1`, { message: "hi" }]]);
  f.hits.length = 0;
  await e.call("POST", `/v1/sessions/p1/${id}/messages`, e.k.alice, { message: "hi", stream: true });
  await e.call("POST", `/v1/sessions/p1/${id}/messages`, e.k.alice, { message: "hi", stream: true, cards: false });
  assert.deepEqual(f.hits.map((h) => h.url), [`/internal/sessions/p1/${id}/messages`, `/internal/sessions/p1/${id}/messages`], "no cards, no query");
});

test("messages: cards without stream is 400 and never reaches the agent server; a non-boolean is 400", async () => {
  const { e, f, id } = await ready();
  for (const body of [{ message: "hi", cards: true }, { message: "hi", stream: false, cards: true }]) {
    const r = await e.call("POST", `/v1/sessions/p1/${id}/messages`, e.k.alice, body);
    assert.deepEqual([r.status, r.json], [400, { error: "cards needs stream: true" }]);
  }
  // Literal booleans only: Fastify's coercion must not turn these into the flag (or drop it as false)
  for (const cards of ["yes", "true", 1, 0, null, [true], "false"]) {
    const r = await e.call("POST", `/v1/sessions/p1/${id}/messages`, e.k.alice, { message: "hi", stream: true, cards });
    assert.equal(r.status, 400, JSON.stringify(cards));
  }
  assert.deepEqual(f.hits, []);
});

test("messages: an agent's call (X-Agent-Call) drops cards, with or without stream", async () => {
  const { e, f, id } = await ready();
  const agent = { "x-agent-call": "1" };
  const a = await e.call("POST", `/v1/sessions/p1/${id}/messages`, e.k.alice, { message: "hi", stream: true, cards: true }, agent);
  assert.equal(a.status, 200, a.text);
  const b = await e.call("POST", `/v1/sessions/p1/${id}/messages`, e.k.alice, { message: "hi", cards: true }, agent);
  assert.equal(b.status, 200, b.text);
  assert.deepEqual(f.hits.map((h) => h.url), [`/internal/sessions/p1/${id}/messages?noWait=1`, `/internal/sessions/p1/${id}/messages?noWait=1`]);
  assert.deepEqual(f.hits.map((h) => h.body), [{ message: "hi" }, { message: "hi" }]);
});

test("messages: an admin's turn in another user's session drops cards (only the owner can answer one); the owner's keeps it", async () => {
  const { e, f, id } = await ready();
  const a = await e.call("POST", `/v1/sessions/p1/${id}/messages`, e.k.admin, { message: "hi", stream: true, cards: true });
  assert.equal(a.status, 200, a.text);
  const o = await e.call("POST", `/v1/sessions/p1/${id}/messages`, e.k.alice, { message: "hi", stream: true, cards: true });
  assert.equal(o.status, 200, o.text);
  assert.deepEqual(f.hits.map((h) => [h.url, h.body]), [[`/internal/sessions/p1/${id}/messages`, { message: "hi" }], [`/internal/sessions/p1/${id}/messages?cards=1`, { message: "hi" }]]);
});

test("GET session: the waiting card comes along while running, and only then", async () => {
  const state: { status: object } = { status: { running: true, card: OPEN, ownerAddr: "x" } };
  const { e, id } = await ready(state);
  assert.deepEqual((await e.call("GET", `/v1/sessions/p1/${id}`, e.k.alice)).json, { running: true, card: OPEN });
  state.status = { running: true };
  assert.deepEqual((await e.call("GET", `/v1/sessions/p1/${id}`, e.k.alice)).json, { running: true });
  state.status = { running: false, card: OPEN };
  assert.deepEqual((await e.call("GET", `/v1/sessions/p1/${id}`, e.k.alice)).json, { running: false });
  state.status = { running: true, card: "nope" };
  assert.deepEqual((await e.call("GET", `/v1/sessions/p1/${id}`, e.k.alice)).json, { running: true });
});

test("POST …/card: the owner's answer goes to the lease owner as is and 204 comes back; no audit line", async () => {
  const { e, f, id } = await ready();
  for (const body of [{ id: "c1", answers: [{ picked: [0, 2], text: "" }, { picked: [], text: "mine" }] }, { id: "c1", approve: true }, { id: "c1", approve: false, reason: "other folder" }]) {
    f.hits.length = 0;
    const r = await e.call("POST", `/v1/sessions/p1/${id}/card`, e.k.alice, body);
    assert.deepEqual([r.status, r.text], [204, ""]);
    assert.deepEqual(f.hits.map((h) => [h.method, h.url, h.body]), [["POST", `/internal/sessions/p1/${id}/card`, body]]);
  }
  assert.equal((await e.auditLines()).filter((l) => String(l.route).endsWith("/card")).length, 0);
});

test("POST …/card: only the session's owner; an admin and another user get 403 forbidden, nothing reaches the agent server", async () => {
  const { e, f, id } = await ready();
  for (const key of [e.k.admin, e.k.bob]) {
    const r = await e.call("POST", `/v1/sessions/p1/${id}/card`, key, { id: "c1", approve: true });
    assert.deepEqual([r.status, r.json], [403, { error: "forbidden" }]);
  }
  assert.deepEqual(f.hits, []);
});

test("POST …/card: profile not allowed 403, missing session 404, no key 401", async () => {
  const { e, f, id } = await ready();
  const body = { id: "c1", approve: true };
  assert.deepEqual((await e.call("POST", `/v1/sessions/p2/${id}/card`, e.k.alice, body)).json, { error: "profile not allowed" });
  const gone = await e.call("POST", "/v1/sessions/p1/nope/card", e.k.alice, body);
  assert.deepEqual([gone.status, gone.json], [404, { error: "session not found" }]);
  assert.equal((await e.call("POST", `/v1/sessions/p1/${id}/card`, undefined, body)).status, 401);
  assert.deepEqual(f.hits, []);
});

test("POST …/card: the body shape is checked here (400, unknown fields too); the agent server's own answers pass through unchanged", async () => {
  const state: { card: { status: number; body?: object } } = { card: { status: 400, body: { error: "answer does not match the card" } } };
  const { e, f, id } = await ready(state);
  const bad: unknown[] = [{}, { approve: true }, { id: "" }, { id: "c".repeat(201), approve: true }, { id: "c1", extra: 1 }, { id: "c1", approve: "yes" },
    { id: "c1", reason: "r".repeat(501) }, { id: "c1", answers: [] }, { id: "c1", answers: Array(5).fill({ picked: [0], text: "" }) },
    { id: "c1", answers: [{ picked: [5], text: "" }] }, { id: "c1", answers: [{ picked: [0, 1, 2, 3, 4, 0], text: "" }] }, { id: "c1", answers: [{ picked: [-1], text: "" }] },
    { id: "c1", answers: [{ picked: [0], text: "t".repeat(1001) }] }, { id: "c1", answers: [{ picked: [0], text: "", more: 1 }] }];
  // values Fastify's default coercion would turn into the right type (1 or [true] into an approval, null into a rejection, "1" into an option)
  const coercible: unknown[] = [{ id: "c1", approve: 1 }, { id: "c1", approve: "true" }, { id: "c1", approve: [true] }, { id: "c1", approve: null }, { id: "c1", approve: 0 },
    { id: 5, approve: true }, { id: "c1", approve: false, reason: 1 }, { id: "c1", answers: [{ picked: ["1"], text: "" }] }, { id: "c1", answers: [{ picked: 1, text: "" }] },
    { id: "c1", answers: [{ picked: [0], text: true }] }, { id: "c1", answers: { picked: [0], text: "" } }, { id: "c1", answers: [{ picked: [null], text: "" }] }];
  for (const body of [...bad, ...coercible]) assert.equal((await e.call("POST", `/v1/sessions/p1/${id}/card`, e.k.alice, body)).status, 400, JSON.stringify(body).slice(0, 80));
  assert.deepEqual(f.hits, []);
  const ok = [{ id: "c1", answers: [{ picked: [0, 1, 2, 3, 4], text: "t".repeat(1000) }] }, { id: "c".repeat(200), approve: false, reason: "r".repeat(500) }];
  for (const [i, c] of [{ status: 400, body: { error: "answer does not match the card" } }, { status: 404, body: { error: "card not found" } }, { status: 409, body: { error: "card already answered" } }, { status: 410, body: { error: "card expired" } }].entries()) {
    state.card = c;
    const r = await e.call("POST", `/v1/sessions/p1/${id}/card`, e.k.alice, ok[i % 2]);
    assert.deepEqual([r.status, r.json], [c.status, c.body]);
  }
});

test("POST …/card: an agent server without the route (Fastify 404) is passed through as 404", async () => {
  const { e, id } = await ready({ card: { status: 404, body: { message: "Route POST:/internal/sessions/p1/x/card not found", error: "Not Found", statusCode: 404 } } });
  const r = await e.call("POST", `/v1/sessions/p1/${id}/card`, e.k.alice, { id: "c1", approve: true });
  assert.equal(r.status, 404);
});
