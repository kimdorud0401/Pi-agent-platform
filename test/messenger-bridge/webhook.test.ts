import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { adapters, createAdapter } from "../../src/messenger-bridge/adapters/index.ts";
import { sign, webhookAdapter } from "../../src/messenger-bridge/adapters/webhook.ts";

const SECRET = "s".repeat(32);
const NOW = 1_800_000_000_000;
const BODY = JSON.stringify({ id: "m1", conversation: "c1", user: "u1", text: "안녕" });

const fake = async (url: string | URL | Request, init?: RequestInit) => {
  sent.push({ url: String(url), init });
  return fakeResponse;
};
const sent: { url: string; init?: RequestInit }[] = [];
let fakeResponse = new Response("", { status: 200 });

const a = webhookAdapter({
  secret: SECRET,
  replyUrl: "http://m.example/reply",
  now: () => NOW,
  fetch: fake as typeof fetch,
});

const req = (body: string, ts = "1800000000", sig = sign(SECRET, ts, body)) => ({
  headers: { "x-timestamp": ts, "x-signature": sig },
  rawBody: Buffer.from(body),
});

test("맞는 서명은 메시지를 돌려줌", () => {
  assert.deepEqual(a.parseIncoming(req(BODY)), { id: "m1", conversation: "c1", user: "u1", text: "안녕" });
  const extra = JSON.stringify({ id: "m1", conversation: "c1", user: "u1", text: "안녕", extra: 1 });
  assert.deepEqual(a.parseIncoming(req(extra)), { id: "m1", conversation: "c1", user: "u1", text: "안녕" });
});

test("sign의 값", () => {
  assert.equal(sign("k", "1", "b"), "sha256=" + createHmac("sha256", "k").update("1.b").digest("hex"));
});

test("검증 실패는 null", () => {
  assert.equal(a.parseIncoming({ headers: { "x-timestamp": "1800000000" }, rawBody: Buffer.from(BODY) }), null);
  assert.equal(a.parseIncoming({ headers: { "x-signature": sign(SECRET, "1800000000", BODY) }, rawBody: Buffer.from(BODY) }), null);
  assert.equal(a.parseIncoming(req(BODY, "1800000000", sign("y".repeat(32), "1800000000", BODY))), null);
  assert.equal(
    a.parseIncoming({
      headers: { "x-timestamp": "1800000000", "x-signature": sign(SECRET, "1800000000", BODY) },
      rawBody: Buffer.from(BODY.replace("u1", "u2")),
    }),
    null,
  );
  assert.equal(a.parseIncoming(req(BODY, "1800000000", "sha256=abc")), null);
  assert.equal(a.parseIncoming(req(BODY, "1799999699")), null);
  assert.equal(a.parseIncoming(req(BODY, "1800000301")), null);
  assert.equal(a.parseIncoming(req(BODY, "abc")), null);
  assert.equal(
    a.parseIncoming({
      headers: { "x-timestamp": "1800000000", "x-signature": [sign(SECRET, "1800000000", BODY)] },
      rawBody: Buffer.from(BODY),
    }),
    null,
  );
  assert.deepEqual(a.parseIncoming(req(BODY, "1799999700")), { id: "m1", conversation: "c1", user: "u1", text: "안녕" });
});

test("서명은 맞고 본문이 틀리면 ignore", () => {
  const bad = [
    "not json",
    JSON.stringify({ id: "m1", conversation: "c1", user: "u1", text: "" }),
    JSON.stringify({ id: 1, conversation: "c1", user: "u1", text: "x" }),
    JSON.stringify({ id: "m1", conversation: "c1", text: "x" }),
    JSON.stringify({ id: "m1", conversation: "c".repeat(201), user: "u1", text: "x" }),
  ];
  for (const body of bad) assert.equal(a.parseIncoming(req(body)), "ignore", body);
});

test("send는 서명한 POST를 보냄", async () => {
  sent.length = 0;
  fakeResponse = new Response("", { status: 200 });
  await a.send("c1", "답");
  assert.equal(sent.length, 1);
  const { url, init } = sent[0];
  const headers = init?.headers as Record<string, string>;
  assert.equal(url, "http://m.example/reply");
  assert.equal(init?.method, "POST");
  assert.deepEqual(JSON.parse(init?.body as string), { conversation: "c1", text: "답" });
  assert.equal(headers["x-timestamp"], "1800000000");
  assert.equal(headers["x-signature"], sign(SECRET, "1800000000", init?.body as string));
});

test("send는 2xx가 아니면 던지고 주소를 싣지 않음", async () => {
  fakeResponse = new Response("", { status: 500 });
  await assert.rejects(a.send("c1", "답"), (e: Error) => {
    assert.match(e.message, /500/);
    assert.ok(!e.message.includes("m.example"));
    return true;
  });
});

test("목록", () => {
  assert.deepEqual(Object.keys(adapters), ["webhook"]);
  assert.throws(() => createAdapter("kakao", {}), /unknown BRIDGE_ADAPTER: kakao/);
  assert.throws(
    () => createAdapter("webhook", { BRIDGE_WEBHOOK_SECRET: "short", BRIDGE_REPLY_URL: "http://x" }),
    /at least 32 bytes/,
  );
  assert.throws(() => createAdapter("webhook", { BRIDGE_WEBHOOK_SECRET: SECRET }), /BRIDGE_REPLY_URL/);
});
