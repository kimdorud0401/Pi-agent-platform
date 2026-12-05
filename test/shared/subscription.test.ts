import assert from "node:assert/strict";
import { test } from "node:test";
import { Buffer } from "node:buffer";
import {
  decodeHandoff, encodeHandoff, isSubRef, nextRev, SUBSCRIPTION_PROVIDERS, subProvider, subProvidersOf, SUB_USER_TEXT, LOGIN_REQUIRED, TOKEN_EXPIRED,
  type Handoff,
} from "../../src/shared/subscription.ts";

const b64 = (s: string) => Buffer.from(s).toString("base64");

test("provider table matches the design", () => {
  assert.deepEqual(SUBSCRIPTION_PROVIDERS.map((p) => [p.id, p.label, p.flow, p.target, p.upstream]), [
    ["anthropic", "Anthropic (Claude Pro/Max)", "copy_code", "/v1/messages?beta=true", "https://api.anthropic.com/v1/messages?beta=true"],
    ["openai-codex", "OpenAI (ChatGPT Plus/Pro)", "device_code", "/codex/responses", "https://chatgpt.com/backend-api/codex/responses"],
  ]);
});

test("fake tokens", () => {
  const a = subProvider("anthropic")!.fakeToken("S");
  assert.ok(a.includes("sk-ant-oat") && a.endsWith("S"));
  const parts = subProvider("openai-codex")!.fakeToken("S").split(".");
  assert.equal(parts.length, 3);
  assert.equal(Buffer.from(parts[1]!, "base64").toString(), '{"https://api.openai.com/auth":{"chatgpt_account_id":"session"}}');
});

test("refs", () => {
  assert.deepEqual(subProvidersOf(["vllm/a", "openai-codex/x", "anthropic/y", "anthropic/z"]), ["anthropic", "openai-codex"]);
  assert.equal(isSubRef("anthropic/"), false);
  assert.equal(isSubRef("vllm/a"), false);
  assert.equal(isSubRef("anthropic/claude-a"), true);
});

test("rev never goes below the clock or the old rev", () => {
  assert.equal(nextRev(undefined, 1000), 1000);
  assert.equal(nextRev(5, 1000), 1000);
  assert.equal(nextRev(5000, 1000), 5001);
});

test("chat texts", () => {
  assert.equal(SUB_USER_TEXT[LOGIN_REQUIRED], "구독 로그인이 필요합니다. 관리자에게 알려 주세요.");
  assert.equal(SUB_USER_TEXT[TOKEN_EXPIRED], "구독 로그인 토큰이 만료됐습니다. 다시 보내 주세요.");
});

test("hand-off round trip: value, only rev, no key", () => {
  const full: Handoff = { anthropic: { rev: 3, access: "a", expires: 9e12 }, "openai-codex": { rev: 4, access: "b", expires: 9e12, accountId: "acct" } };
  assert.deepEqual(decodeHandoff(encodeHandoff(full)!), { items: full, ignored: [] });
  const onlyRev: Handoff = { anthropic: { rev: 0 } };
  assert.deepEqual(decodeHandoff(encodeHandoff(onlyRev)!), { items: onlyRev, ignored: [] });
  assert.deepEqual(decodeHandoff(encodeHandoff({})!), { items: {}, ignored: [] });
});

test("hand-off decoding never throws and drops bad items", () => {
  assert.equal(decodeHandoff("%%%").ignored, "all");
  assert.equal(decodeHandoff(b64("[]")).ignored, "all");
  assert.equal(decodeHandoff(b64("null")).ignored, "all");
  const d = decodeHandoff(b64(JSON.stringify({ anthropic: { rev: 1, access: "a", expires: 5 }, "openai-codex": { rev: 1, access: "b", expires: 5 }, other: { rev: 1 } })));
  assert.deepEqual(d.ignored, ["openai-codex"]);
  assert.deepEqual(d.items, { anthropic: { rev: 1, access: "a", expires: 5 } });
  for (const bad of [{ rev: -1 }, { rev: 1.5 }, { rev: 1, access: "", expires: 5 }, { rev: 1, access: "a" }, { rev: 1, access: "a", expires: null }, 7]) {
    assert.deepEqual(decodeHandoff(b64(JSON.stringify({ anthropic: bad }))), { items: {}, ignored: ["anthropic"] }, JSON.stringify(bad));
  }
});

test("a 7000-char token does not fit the header", () => {
  assert.equal(encodeHandoff({ anthropic: { rev: 1, access: "x".repeat(7000), expires: 9e12 } }), null);
});

test("B8: only the exact { rev } clears; a partial item is ignored", () => {
  for (const partial of [{ rev: 2, expires: 9e12 }, { rev: 2, accountId: "a" }, { rev: 2, access: "a" }, { rev: 2, refresh: "r" }]) {
    assert.deepEqual(decodeHandoff(b64(JSON.stringify({ anthropic: partial }))), { items: {}, ignored: ["anthropic"] }, JSON.stringify(partial));
  }
  assert.deepEqual(decodeHandoff(b64(JSON.stringify({ anthropic: { rev: 2 } }))).items, { anthropic: { rev: 2 } });
});

test("B1: a token or account id that cannot go in an HTTP header is ignored", () => {
  for (const bad of [{ access: "a\r\nx-evil: 1" }, { access: "tok en" }, { access: "töken" }, { accountId: "acct\n" }]) {
    const item = { rev: 1, access: "a", expires: 9e12, accountId: "acct", ...bad };
    assert.deepEqual(decodeHandoff(b64(JSON.stringify({ "openai-codex": item }))), { items: {}, ignored: ["openai-codex"] }, JSON.stringify(bad));
  }
});
