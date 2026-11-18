import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { HELP } from "../../src/messenger-bridge/commands.ts";
import { createState, fileKey } from "../../src/messenger-bridge/state.ts";
import { mkEnv } from "../gateway/env.ts";
import { fakeMessenger, mkBridge, post, SECRET, waitFor } from "./env.ts";

const e = await mkEnv({ maxActive: [5] });
await e.call("POST", "/v1/sessions", e.k.writer, { profile: "p1", lot: "L1", base: true });
const m = await fakeMessenger();
const gatewayUrl = "http://127.0.0.1:" + e.port;
const seenFile = (id: string) => join(e.nfsRoot, "agent/bridge/seen", fileKey(id));
const mk = (over: Record<string, unknown> = {}, replyUrl = m.url) => mkBridge({
  gatewayUrl, bridgeKey: e.k.alice, nfsRoot: e.nfsRoot, replyUrl, defaultProfile: "p1",
  maxReplyChars: 4000, replyTimeoutSec: 30, allowedUsers: [], ...over,
} as any);
const b = await mk();
const msg = (id: string, text: string, extra: object = {}) => ({ id, conversation: "c1", user: "u1", text, ...extra });
let seq = 0;
const connect = async (bridge = b, conversation = "c1") => {
  if (await createState(e.nfsRoot).getBinding(conversation)) return; // each /lot makes a new copy session; keep the agent slots free
  const n = m.got.length;
  assert.equal((await post(bridge.port, { id: "lot-" + seq++, conversation, user: "u1", text: "/lot L1" })).status, 200);
  await waitFor(() => m.got.length > n);
};

test("전체 흐름: /lot → 질문 → 답", async () => {
  await connect();
  const n = m.got.length;
  assert.equal((await post(b.port, msg("a2", "hello"))).status, 200);
  await waitFor(() => m.got.length === n + 1);
  assert.deepEqual(m.got[n], { conversation: "c1", text: "echo: hello" });
  assert.ok(m.signed.every(Boolean));
});

test("틀린 서명·오래된 시각·서명 없음은 401이고 아무 일도 없음", async () => {
  await b.idle();
  const hits = e.hitCount(), n = m.got.length;
  const old = String(Math.floor(Date.now() / 1000) - 301);
  const cases = [{ id: "bad1", o: { secret: "x".repeat(32) } }, { id: "bad2", o: { ts: old } }, { id: "bad3", o: { sig: null } }];
  for (const c of cases) {
    const r = await post(b.port, msg(c.id, "hi"), c.o);
    assert.equal(r.status, 401);
    assert.deepEqual(JSON.parse(r.text), { error: "unauthorized" });
    await b.idle();
    assert.equal(existsSync(seenFile(c.id)), false);
  }
  assert.equal(e.hitCount(), hits);
  assert.equal(m.got.length, n);
});

test("위조 요청이 메시지 ID를 태우지 못함", async () => {
  await connect();
  const n = m.got.length;
  assert.equal((await post(b.port, msg("f1", "real"), { sig: null })).status, 401);
  assert.equal((await post(b.port, msg("f1", "real"))).status, 200);
  await waitFor(() => m.got.length === n + 1);
  assert.equal(m.got[n]!.text, "echo: real");
});

test("같은 메시지 ID는 한 번만", async () => {
  await connect();
  const body = msg("d1", "once");
  assert.equal((await post(b.port, body)).status, 200);
  assert.equal((await post(b.port, body)).status, 200);
  await b.idle();
  assert.equal(m.got.filter((g) => g.text === "echo: once").length, 1);
});

test("서비스 둘이 같은 ID를 동시에 받아도 한 번", async () => {
  await connect();
  const b2 = await mk();
  const body = msg("d2", "twice");
  const rs = await Promise.all([post(b.port, body), post(b2.port, body)]);
  assert.deepEqual(rs.map((r) => r.status), [200, 200]);
  await b.idle();
  await b2.idle();
  assert.equal(m.got.filter((g) => g.text === "echo: twice").length, 1);
});

test("재시작 뒤에도 같은 세션", async () => {
  const b1 = await mk();
  await connect(b1, "restart");
  const session = (await createState(e.nfsRoot).getBinding("restart"))!.session;
  await b1.app.close();
  const b2 = await mk();
  const n = m.got.length;
  await post(b2.port, msg("r1", "after restart", { conversation: "restart" }));
  await waitFor(() => m.got.length === n + 1);
  assert.equal(m.got[n]!.text, "echo: after restart");
  const h = await e.call("GET", `/v1/sessions/p1/${session}/messages`, e.k.alice);
  assert.ok(JSON.stringify(h.json).includes("after restart"));
});

test("허용되지 않은 사용자는 무시", async () => {
  const bb = await mk({ allowedUsers: ["u1"] });
  await connect(bb, "c1");
  const hits = e.hitCount(), n = m.got.length;
  assert.equal((await post(bb.port, msg("u2m", "nope", { user: "u2", conversation: "c1" }))).status, 200);
  await bb.idle();
  assert.equal(m.got.length, n);
  assert.equal(e.hitCount(), hits);
  assert.equal(existsSync(seenFile("u2m")), false);
  await post(bb.port, msg("u1m", "yes", { conversation: "c1" }));
  await waitFor(() => m.got.length === n + 1);
});

test("즉시 응답", async () => {
  const bb = await mk({ replyTimeoutSec: 2 });
  await connect(bb, "hang");
  const t = Date.now(), n = m.got.length;
  assert.equal((await post(bb.port, msg("h1", "__hang__", { conversation: "hang" }))).status, 200);
  assert.ok(Date.now() - t < 1000);
  await waitFor(() => m.got.length === n + 1, 15000);
  assert.match(m.got[n]!.text, /잠시 뒤 다시/);
});

test("긴 답은 나눠 보냄", async () => {
  const bb = await mk({ maxReplyChars: 10 });
  await connect(bb, "c1");
  const n = m.got.length;
  await post(bb.port, msg("l1", "0123456789abcdefghij", { conversation: "c1" }));
  await waitFor(() => m.got.length > n);
  await bb.idle();
  const parts = m.got.slice(n).map((g) => g.text);
  assert.ok(parts.every((p) => p.length <= 10));
  assert.equal(parts.join(""), "echo: 0123456789abcdefghij");
});

test("연결이 없으면 도움말", async () => {
  const n = m.got.length;
  await post(b.port, msg("n1", "hi", { conversation: "fresh" }));
  await waitFor(() => m.got.length === n + 1);
  assert.equal(m.got[n]!.text, HELP);
});

test("빈 글·공백 글은 에이전트에 가지 않음", async () => {
  await connect(b, "c1");
  const hits = e.hitCount(), n = m.got.length;
  assert.equal((await post(b.port, msg("w0", "", { conversation: "c1" }))).status, 200);
  assert.equal((await post(b.port, msg("w1", "  \n\t ", { conversation: "c1" }))).status, 200);
  await b.idle();
  assert.equal(e.hitCount(), hits);
  assert.ok(m.got.slice(n).every((g) => g.text === HELP));
});

test("답 받는 쪽이 500이어도 서비스는 살아 있음", async () => {
  const bad = await fakeMessenger("500");
  const bb = await mk({}, bad.url);
  assert.equal((await post(bb.port, msg("s1", "a"))).status, 200);
  assert.equal((await post(bb.port, msg("s2", "b"))).status, 200);
  await bb.idle();
  const r = await new Promise<{ status: number; text: string }>((res) =>
    http.get({ host: "127.0.0.1", port: bb.port, path: "/health" }, (x) => { let t = ""; x.on("data", (c) => (t += c)).on("end", () => res({ status: x.statusCode!, text: t })); }));
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(r.text), { ok: true });
});

test("seen 저장소 오류는 503", async () => {
  const f = join(e.root, "afile");
  writeFileSync(f, "x");
  const bb = await mk({ nfsRoot: f });
  const r = await post(bb.port, msg("o1", "x"));
  assert.equal(r.status, 503);
  assert.deepEqual(JSON.parse(r.text), { error: "state store unavailable" });
});

test("로그에 본문·키가 없음", async () => {
  const bb = await mk();
  const lines: any[] = [];
  (bb.app.log as any).info = (o: any) => lines.push(o);
  (bb.app.log as any).error = (o: any) => lines.push(o);
  await connect(bb, "c1");
  await post(bb.port, msg("g1", "SECRET-BODY-123", { conversation: "c1" }));
  await bb.idle();
  const line = lines.find((l) => l && l.conversation === "c1" && l.user === "u1" && l.session && l.ms !== undefined);
  assert.ok(line);
  assert.equal(line.profile, "p1");
  const all = JSON.stringify(lines);
  for (const s of ["SECRET-BODY-123", e.k.alice, SECRET]) assert.ok(!all.includes(s));
});

test("다른 경로와 본문 크기", async () => {
  assert.equal((await post(b.port, msg("x", "y"), { path: "/messenger/other" })).status, 404);
  assert.equal((await post(b.port, "x".repeat(1_200_000))).status, 413);
  const r = await new Promise<number>((res) => { const q = http.request({ host: "127.0.0.1", port: b.port, method: "POST", path: "/messenger/webhook" }, (x) => { x.resume(); res(x.statusCode!); }); q.end(); });
  assert.equal(r, 401);
});

test("같은 대화의 메시지는 도착 순서대로 처리 (/new → 질문 → /where)", async () => {
  const bb = await mk();
  const n = m.got.length;
  for (const [i, t] of ["/new", "ordered question", "/where"].entries()) {
    assert.equal((await post(bb.port, msg("ord" + i, t, { conversation: "ord" }))).status, 200);
  }
  await waitFor(() => m.got.length === n + 3);
  const [a, q, w] = m.got.slice(n).map((g) => g.text);
  assert.doesNotMatch(a!, /echo:/);
  assert.equal(q, "echo: ordered question");
  assert.match(w!, /p1/);
});

test("다른 대화는 동시에 처리", async () => {
  const bb = await mk({ replyTimeoutSec: 2 });
  await connect(bb, "hang"); // reuse earlier bindings: agent slots are scarce
  const n = m.got.length;
  await post(bb.port, msg("cc1", "__hang__", { conversation: "hang" }));
  await post(bb.port, msg("cc2", "quick", { conversation: "c1" }));
  await waitFor(() => m.got.length === n + 1, 1500);
  assert.equal(m.got[n]!.text, "echo: quick");
  await waitFor(() => m.got.length === n + 2, 15000);
  assert.match(m.got[n + 1]!.text, /잠시 뒤 다시/);
});

test("앞 메시지의 처리가 실패해도 다음 메시지는 처리", async () => {
  const bad = await fakeMessenger("500");
  const bb = await mk({}, bad.url);
  await post(bb.port, msg("fl1", "/help", { conversation: "failc" }));
  await post(bb.port, msg("fl2", "/help", { conversation: "failc" }));
  await waitFor(() => bad.got.length === 2);
  await bb.idle();
});
