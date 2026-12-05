import { test } from "node:test";
import assert from "node:assert/strict";
import { afterCancel, afterPoll, asServers, badge, canConfirm, defaultDirect, errorText, legacyOpenFor, ownRefs, pickedRefs, staleSubRefs, subsUrl, withAttempt, withoutAttempt } from "../../desktop/web/src/admin/subscription-form.ts";
import type { Attempt, SubsView } from "../../desktop/web/src/admin/subscription-form.ts";

const mine: Attempt = { provider: "anthropic", attempt: "a1", flow: "copy_code", url: "https://example.invalid/x", expiresAt: "2026-12-05T00:15:00Z" };
const view = (attempt?: { status: "pending" | "done" | "failed" | "gone"; error?: string }): SubsView => ({
  supported: true,
  providers: [
    { id: "anthropic", label: "Anthropic", flow: "copy_code", state: "none", ...(attempt ? { attempt } : {}), models: [{ id: "claude-sonnet-5-5", name: "Claude Sonnet", reasoning: true, contextWindow: 200000 }] },
    { id: "openai-codex", label: "OpenAI", flow: "device_code", state: "ok", models: [] },
  ],
});

test("badge", () => {
  assert.deepEqual(badge("ok"), { text: "로그인됨", cls: "ok" });
  assert.deepEqual(badge("expired"), { text: "만료됨", cls: "warn" });
  assert.deepEqual(badge("none"), { text: "로그인 안 됨", cls: "" });
});

test("errorText: the four codes, unknown and missing fall back to failed", () => {
  assert.equal(errorText("rejected"), "로그인이 거절됐습니다. 다시 로그인하세요.");
  assert.equal(errorText("bad_code"), "코드가 맞지 않습니다. 로그인을 다시 시작하세요.");
  assert.equal(errorText("timeout"), "시간이 지났습니다. 로그인을 다시 시작하세요.");
  assert.equal(errorText("failed"), "로그인하지 못했습니다. 잠시 뒤 다시 하세요.");
  assert.equal(errorText("???"), errorText("failed"));
  assert.equal(errorText(undefined), errorText("failed"));
});

test("subsUrl", () => {
  assert.equal(subsUrl({ runtime: "1.5.2", attempt: "a b" }), "/v1/admin/subscriptions?runtime=1.5.2&attempt=a%20b");
  assert.equal(subsUrl(), "/v1/admin/subscriptions");
  assert.equal(subsUrl({ attempt: "x" }), "/v1/admin/subscriptions?attempt=x");
});

test("afterPoll", () => {
  assert.deepEqual(afterPoll(mine, view({ status: "pending" })), { mine });
  assert.deepEqual(afterPoll(mine, view({ status: "done" })), { mine: null, msg: "로그인했습니다" });
  assert.deepEqual(afterPoll(mine, view({ status: "failed", error: "rejected" })), { mine: null, err: "로그인이 거절됐습니다. 다시 로그인하세요." });
  assert.deepEqual(afterPoll(mine, view({ status: "gone" })), { mine: null, err: "로그인을 다시 시작하세요." });
  assert.deepEqual(afterPoll(mine, view()), { mine: null, err: "로그인을 다시 시작하세요." });
});

test("asServers", () => {
  const s = asServers(view());
  assert.deepEqual(s.map((x) => x.name), ["anthropic", "openai-codex"]);
  assert.equal(s[0].label, "Anthropic");
  assert.equal(s[0].models[0].id, "claude-sonnet-5-5");
  assert.deepEqual(asServers({ ...view(), supported: false }), []);
  assert.deepEqual(asServers(null), []);
});

test("pickedRefs", () => {
  assert.deepEqual(pickedRefs({ modelRefs: ["a/b"], subscriptionRefs: ["anthropic/c"] }), ["a/b", "anthropic/c"]);
  assert.deepEqual(pickedRefs({ modelRefs: ["a/b"] }), ["a/b"]);
  // F2: a hand-written anthropic/ ref in modelRefs names a hand-made entry: never ticked in the catalogue group.
  assert.deepEqual(pickedRefs({ modelRefs: ["anthropic/x", "a/b"], subscriptionRefs: [] }), ["a/b"]);
});

test("ownRefs: hand-made providers, and the hand-made entry a hand-written subscription-provider ref names", () => {
  const models = [{ ref: "internal/m", managed: false }, { ref: "anthropic/x", managed: true }, { ref: "a/b", managed: true }];
  assert.deepEqual(ownRefs({ modelRefs: ["anthropic/x", "a/b"], models }), ["internal/m", "anthropic/x"]);
  assert.deepEqual(ownRefs({ modelRefs: ["a/b"], models: [{ ref: "anthropic/c", managed: true }] }), []); // a subscription model of ours
});

test("attempts are kept per provider", () => {
  const o: Attempt = { ...mine, provider: "openai-codex", attempt: "b1" };
  const m = withAttempt(withAttempt({}, mine), o);
  assert.deepEqual(Object.keys(m).sort(), ["anthropic", "openai-codex"]);
  assert.deepEqual(Object.keys(withoutAttempt(m, "openai-codex")), ["anthropic"]);
  assert.equal(withoutAttempt(m, "anthropic", "other"), m);
});

test("canConfirm", () => {
  assert.equal(canConfirm("abc", false), true);
  assert.equal(canConfirm("abc", true), false);
  assert.equal(canConfirm("  ", false), false);
});

test("staleSubRefs: only stored subscription refs; none while loading; all of them when pi does not support it or the call failed", () => {
  const picked = ["anthropic/claude-sonnet-5-5", "anthropic/old", "anthropic/x", "vllm/q"];
  assert.deepEqual(staleSubRefs(picked, ["anthropic/claude-sonnet-5-5", "anthropic/old"], view()), ["anthropic/old"]);
  assert.deepEqual(staleSubRefs(picked, [], view()), []); // hand-written modelRefs (no subscriptionRefs): nothing new on screen
  assert.deepEqual(staleSubRefs(picked, ["anthropic/old"], undefined), []);
  // F8: otherwise they could not be unticked, and every model save would fail with 400.
  assert.deepEqual(staleSubRefs(picked, ["anthropic/claude-sonnet-5-5", "anthropic/old"], null), ["anthropic/claude-sonnet-5-5", "anthropic/old"]);
  assert.deepEqual(staleSubRefs(picked, ["anthropic/old"], { supported: false, providers: [] }), ["anthropic/old"]);
});

test("legacyOpenFor counts subscription refs", () => {
  assert.equal(legacyOpenFor({ modelRefs: [] }), true);
  assert.equal(legacyOpenFor({ modelRefs: [], subscriptionRefs: [] }), true);
  assert.equal(legacyOpenFor({ modelRefs: [], subscriptionRefs: ["anthropic/c"] }), false);
  assert.equal(legacyOpenFor({ modelRefs: ["a/b"] }), false);
});

test("defaultDirect", () => {
  assert.equal(defaultDirect(0, false), true);
  assert.equal(defaultDirect(2, true), true);
  assert.equal(defaultDirect(2, false), false);
});

test("afterCancel: a failed cancel keeps the attempt and shows its error; a 409 says why and lets it go", () => {
  assert.deepEqual(afterCancel(undefined, "Failed to fetch"), { keep: true, err: "Failed to fetch" });
  assert.deepEqual(afterCancel(500, "boom"), { keep: true, err: "boom" });
  assert.deepEqual(afterCancel(409, "이미 끝난 로그인입니다."), { keep: false, err: "이미 끝난 로그인입니다." });
  assert.deepEqual(afterCancel(409, "login attempt not found"), { keep: false, err: "로그인을 다시 시작하세요." });
});
