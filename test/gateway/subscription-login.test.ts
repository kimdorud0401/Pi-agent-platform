import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { paths } from "../../src/shared/paths.ts";
import type { SubProviderId } from "../../src/shared/subscription.ts";
import { createSubLogin, LOGIN_TTL_MS } from "../../src/gateway/subscription-login.ts";
import type { PiInteraction, PiOAuth } from "../../src/gateway/subscription-pi.ts";
import { stateOf, subscriptionStore } from "../../src/gateway/subscription-store.ts";

// One fetch stub for the file (callPi wraps it once); tests change what the token endpoint answers.
let token: { status: number; body: unknown } = { status: 200, body: {} };
let n = 0;
globalThis.fetch = async () => { if (token.status === 0) throw new TypeError("fetch failed"); return new Response(JSON.stringify(token.body), { status: token.status }); }; // status 0: the network fails
const T0 = 1_900_000_000_000;
const good = (id: SubProviderId) => {
  n++;
  return { status: 200, body: { access: `sk-ant-oat01-FAKE-A${n}`, refresh: `sk-ant-ort01-FAKE-R${n}`, expires: T0 + 8 * 3600_000, ...(id === "openai-codex" ? { accountId: "acct-FAKE" } : {}) } };
};
const URL_SECRET = "URLSECRET-state", USER_CODE = "USERCODE-42", CODE = "PASTEDCODE#URLSECRET-state";

// Behaves like pi's flows: select, then an auth_url (copy_code) or device_code notify; the token endpoint is the stubbed fetch.
const aborted = (s: AbortSignal) => new Promise<never>((_, rej) => s.addEventListener("abort", () => rej(new Error("aborted")), { once: true }));
let deviceDone: (() => void) | null = null;
let lastSignal: AbortSignal | null = null;
const fakeOAuth: PiOAuth = {
  async login(i: PiInteraction) {
    lastSignal = i.signal;
    const flow = await i.prompt({ type: "select" });
    if (flow === "copy_code") {
      i.notify({ type: "auth_url", url: `https://claude.ai/oauth/authorize?state=${URL_SECRET}` });
      const code = await i.prompt({ type: "manual_code" });
      if (!code.includes("#")) throw new Error(`bad code ${code}`);
    } else {
      i.notify({ type: "device_code", userCode: USER_CODE, verificationUri: "https://auth.openai.com/codex/device" });
      await Promise.race([new Promise<void>((r) => (deviceDone = r)), aborted(i.signal)]);
    }
    const r = await fetch("https://platform.claude.com/v1/oauth/token", { method: "POST" });
    const body = await r.json();
    if (!r.ok) throw new Error(`token ${r.status} ${JSON.stringify(body)}`);
    return body;
  },
  async refresh() { throw new Error("not used"); },
};

const root = await mkdtemp(join(tmpdir(), "sub-login-"));
after(() => rm(root, { recursive: true, force: true }));
let k = 0;
function env() {
  const p = paths(join(root, String(k++)), join(root, "logs"));
  const store = subscriptionStore(p);
  const audit: object[] = [], logs: string[] = [];
  const clock = { t: T0 };
  const mk = () => createSubLogin({ store, oauth: async () => fakeOAuth, audit: (e) => audit.push(e), log: (m) => logs.push(m), now: () => clock.t });
  const login = mk();
  const bytes = () => (existsSync(store.file) ? readFileSync(store.file, "utf8") : null);
  return { p, store, audit, logs, clock, login, mk, bytes };
}
const until = async (f: () => boolean) => { for (let i = 0; !f(); i++) { if (i > 500) throw new Error("timeout"); await new Promise((r) => setTimeout(r, 5)); } };
const code = (c: string) => (e: any) => e.statusCode === 400 && e.subCode === c;
const is409 = (e: any) => e.statusCode === 409;

test("copy_code: start, paste the code, the file holds gen 1 and the tokens", async () => {
  const e = env();
  const s = await e.login.start("anthropic", "root");
  assert.equal(s.flow, "copy_code");
  assert.ok(s.url.includes(URL_SECRET));
  assert.equal(s.expiresAt, new Date(T0 + LOGIN_TTL_MS).toISOString());
  token = good("anthropic");
  await e.login.submitCode("anthropic", s.attempt, CODE);
  const f = (await e.store.read())!.anthropic!;
  assert.equal(f.gen, 1);
  assert.ok(f.rev > 0);
  assert.equal(f.access, (token.body as any).access);
  assert.equal(f.loggedInAt, new Date(T0).toISOString());
  assert.deepEqual(e.login.status("anthropic", s.attempt), { status: "done" });
  assert.deepEqual(e.audit, [{ event: "subscription_login", subject: "root", method: "POST", route: "/v1/admin/subscriptions/:provider/login", status: 200, target: "anthropic" }]);
});

test("device_code: start gives the user code, status becomes done when the provider finishes", async () => {
  const e = env();
  const s = await e.login.start("openai-codex", "root");
  assert.deepEqual([s.flow, s.userCode, s.url], ["device_code", USER_CODE, "https://auth.openai.com/codex/device"]);
  assert.deepEqual(e.login.status("openai-codex", s.attempt), { status: "pending" });
  await assert.rejects(e.login.submitCode("openai-codex", s.attempt, "x"), is409);
  token = good("openai-codex");
  deviceDone!();
  await until(() => e.login.status("openai-codex", s.attempt).status === "done");
  assert.equal((await e.store.read())!["openai-codex"]!.accountId, "acct-FAKE");
});

test("a wrong attempt id gets 409; a new start cancels the old attempt", async () => {
  const e = env();
  const a = await e.login.start("anthropic", "root");
  await assert.rejects(e.login.submitCode("anthropic", "nope", CODE), is409);
  assert.throws(() => e.login.cancel("anthropic", "nope"), is409);
  const sig = lastSignal!;
  const b = await e.login.start("anthropic", "root");
  assert.ok(sig.aborted);
  await assert.rejects(e.login.submitCode("anthropic", a.attempt, CODE), is409);
  assert.deepEqual(e.login.status("anthropic", a.attempt), { status: "gone" });
  e.login.cancel("anthropic", b.attempt);
  assert.deepEqual(e.login.status("anthropic", b.attempt), { status: "gone" });
  assert.equal(e.bytes(), null);
});

test("after 15 minutes the attempt is failed/timeout and the file is untouched", async () => {
  const e = env();
  const s = await e.login.start("anthropic", "root");
  e.clock.t += LOGIN_TTL_MS;
  assert.deepEqual(e.login.status("anthropic", s.attempt), { status: "failed", error: "timeout" });
  await assert.rejects(e.login.submitCode("anthropic", s.attempt, CODE), is409);
  assert.equal(e.bytes(), null);
});

test("outcomes come from real HTTP statuses, not from error text", async () => {
  const e = env();
  for (const [t, want] of [[{ status: 401, body: {} }, "rejected"], [{ status: 400, body: {} }, "rejected"], [{ status: 503, body: { error: "upstream said 401" } }, "failed"]] as const) {
    const s = await e.login.start("anthropic", "root");
    token = t;
    await assert.rejects(e.login.submitCode("anthropic", s.attempt, CODE), code(want));
    assert.deepEqual(e.login.status("anthropic", s.attempt), { status: "failed", error: want });
  }
  const s = await e.login.start("anthropic", "root");
  await assert.rejects(e.login.submitCode("anthropic", s.attempt, "no-hash-PASTED"), code("bad_code"));
  const c = await e.login.start("openai-codex", "root");
  token = { status: 200, body: { access: "a.b.c", refresh: "r", expires: T0 + 3600_000 } }; // no accountId
  deviceDone!();
  await until(() => e.login.status("openai-codex", c.attempt).status === "failed");
  assert.deepEqual(e.login.status("openai-codex", c.attempt), { status: "failed", error: "failed" });
  assert.equal(e.bytes(), null);
});

test("gen: a logout during an attempt wins, here and from another gateway", async () => {
  const e = env();
  token = good("anthropic");
  const s = await e.login.start("anthropic", "root");
  await e.login.start("openai-codex", "root"); // no entry yet: logout still writes { gen, rev } (B2)
  await e.login.logout("openai-codex");
  assert.deepEqual(Object.keys(JSON.parse(e.bytes()!)["openai-codex"]).sort(), ["gen", "rev"]);
  // another gateway logs in and out (gen 0 -> 1) while this attempt is open: the late success is never written
  await e.store.update("anthropic", async () => ({ write: { gen: 0, access: "x", refresh: "y", expires: T0 + 1e9 }, result: 0 }));
  await e.mk().logout("anthropic");
  await assert.rejects(e.login.submitCode("anthropic", s.attempt, CODE), is409);
  assert.deepEqual(e.login.status("anthropic", s.attempt), { status: "gone" });
  const f = (await e.store.read())!.anthropic!;
  assert.deepEqual(Object.keys(f).sort(), ["gen", "rev"]);
  assert.equal(f.gen, 1);
  // same gateway: logout drops the attempt, a late code gets 409
  const t = await e.login.start("anthropic", "root");
  const rev = f.rev;
  await e.login.logout("anthropic");
  await assert.rejects(e.login.submitCode("anthropic", t.attempt, CODE), is409);
  const g = (await e.store.read())!.anthropic!;
  assert.deepEqual([Object.keys(g).sort(), g.gen, g.rev > rev], [["gen", "rev"], 2, true]);
});

test("Review Focus 1: a re-login that is cancelled, rejected or times out leaves the old login byte for byte", async () => {
  const e = env();
  token = good("anthropic");
  const first = await e.login.start("anthropic", "root");
  await e.login.submitCode("anthropic", first.attempt, CODE);
  const before = e.bytes();
  // (a) cancel
  const a = await e.login.start("anthropic", "root");
  e.login.cancel("anthropic", a.attempt);
  // (b) 401
  const b = await e.login.start("anthropic", "root");
  token = { status: 401, body: {} };
  await assert.rejects(e.login.submitCode("anthropic", b.attempt, CODE), code("rejected"));
  // (c) 15 minutes
  const c = await e.login.start("anthropic", "root");
  e.clock.t += LOGIN_TTL_MS;
  assert.equal(e.login.status("anthropic", c.attempt).error, "timeout");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(e.bytes(), before);
  assert.equal(stateOf((await e.store.read())!.anthropic), "ok");
});

test("audit and log lines carry no URL, user code, pasted code or token", async () => {
  const e = env();
  token = good("anthropic");
  const s = await e.login.start("anthropic", "root");
  await e.login.submitCode("anthropic", s.attempt, CODE);
  const secrets = [URL_SECRET, CODE, (token.body as any).access, (token.body as any).refresh];
  const f = await e.login.start("anthropic", "root");
  token = { status: 400, body: { error: "echo sk-ant-ort01-ECHOED" } };
  await assert.rejects(e.login.submitCode("anthropic", f.attempt, "PASTED2#x"), code("rejected"));
  const d = await e.login.start("openai-codex", "root");
  e.login.cancel("openai-codex", d.attempt);
  assert.deepEqual(e.audit.map((a: any) => [a.event, a.status, a.code]), [["subscription_login", 200, undefined], ["subscription_login_failed", 400, "rejected"]]);
  assert.deepEqual(e.logs, [`subscription login failed provider=anthropic code=rejected attempt=${f.attempt}`]);
  const all = JSON.stringify(e.audit) + e.logs.join("\n");
  for (const x of [...secrets, USER_CODE, "PASTED2", "ECHOED", "claude.ai"]) assert.ok(!all.includes(x), x);
});

test("oauth null is 422 with the unsupported text; stop() cancels every attempt", async () => {
  const e = env();
  const none = createSubLogin({ store: e.store, oauth: async () => null, audit: () => {}, log: () => {} });
  await assert.rejects(none.start("anthropic", "root"), (x: any) => x.statusCode === 422 && x.message === "설치된 pi가 구독 로그인을 지원하지 않습니다.");
  const s = await e.login.start("anthropic", "root");
  e.login.stop();
  assert.ok(lastSignal!.aborted);
  assert.deepEqual(e.login.status("anthropic", s.attempt), { status: "gone" });
});

test("two overlapping starts: one is dropped and aborted, the other lives, no failure is recorded", async () => {
  const e = env();
  const signals: AbortSignal[] = [];
  const login = createSubLogin({ store: e.store, oauth: async () => ({ ...fakeOAuth, login: (i) => { signals.push(i.signal); return fakeOAuth.login(i); } }), audit: (x) => e.audit.push(x), log: (m) => e.logs.push(m), now: () => e.clock.t });
  const [a, b] = await Promise.all([login.start("anthropic", "root"), login.start("anthropic", "root")]);
  assert.equal(signals.length, 2);
  assert.deepEqual(signals.map((s) => s.aborted), [true, false]);
  // Which start reads the file first is up to the file system; exactly one survives either way.
  assert.deepEqual([a, b].map((x) => login.status("anthropic", x.attempt).status).sort(), ["gone", "pending"]);
  const live = [a, b].find((x) => login.status("anthropic", x.attempt).status === "pending")!;
  e.clock.t += LOGIN_TTL_MS; // only the live attempt can time out
  login.status("anthropic", live.attempt);
  assert.equal(e.audit.length, 1);
  login.stop();
});

test("B2: a logout with no record still writes { gen, rev }, so a login started elsewhere at gen 0 is not saved", async () => {
  const e = env();
  token = good("anthropic");
  const s = await e.login.start("anthropic", "root"); // gateway A, no file yet
  await e.mk().logout("anthropic"); // gateway B
  const f = (await e.store.read())!.anthropic!;
  assert.deepEqual([Object.keys(f).sort(), f.gen], [["gen", "rev"], 1]);
  await assert.rejects(e.login.submitCode("anthropic", s.attempt, CODE), is409);
  assert.equal(stateOf((await e.store.read())!.anthropic), "none");
});

// A store whose writes wait at a gate, inside the lock, after the login has been marked final.
function gated(e: ReturnType<typeof env>) {
  let open!: () => void, reached!: () => void;
  const gate = new Promise<void>((r) => (open = r)), at = new Promise<void>((r) => (reached = r));
  let armed = true;
  const store = { ...e.store, update: ((id, fn, w) => e.store.update(id, async (cur) => { const r = await fn(cur); if (armed && r.write) { armed = false; reached(); await gate; } return r; }, w)) as typeof e.store.update };
  const login = createSubLogin({ store, oauth: async () => fakeOAuth, audit: (x) => e.audit.push(x), log: (m) => e.logs.push(m), now: () => e.clock.t });
  return { login, open, at };
}

test("B3: a cancel that arrives while the login is being saved is 409 'already finished'; a restart then reads the new gen", async () => {
  const e = env();
  const g = gated(e);
  token = good("anthropic");
  const s = await g.login.start("anthropic", "root");
  const submit = g.login.submitCode("anthropic", s.attempt, CODE);
  await g.at;
  assert.throws(() => g.login.cancel("anthropic", s.attempt), (x: any) => x.statusCode === 409 && x.message === "이미 끝난 로그인입니다.");
  const restart = g.login.start("anthropic", "root"); // in the same window
  g.open();
  await submit;
  assert.equal(stateOf((await e.store.read())!.anthropic), "ok");
  const t = await restart;
  token = good("anthropic");
  await g.login.submitCode("anthropic", t.attempt, CODE); // a stale gen 0 would make this 409
  assert.equal((await e.store.read())!.anthropic!.gen, 2);
});

test("B6: a network failure after a pasted code is failed, not bad_code; a 400 outside the token endpoint is failed, not rejected", async () => {
  const e = env();
  const s = await e.login.start("anthropic", "root");
  token = { status: 0, body: {} };
  await assert.rejects(e.login.submitCode("anthropic", s.attempt, CODE), code("failed"));
  const startFails: PiOAuth = { ...fakeOAuth, async login(i) {
    await i.prompt({ type: "select" });
    const r = await fetch("https://auth.openai.com/api/accounts/deviceauth/usercode", { method: "POST" });
    throw new Error(`device code request failed with status ${r.status}`);
  } };
  const l = createSubLogin({ store: e.store, oauth: async () => startFails, audit: () => {}, log: () => {} });
  token = { status: 400, body: {} };
  await assert.rejects(l.start("openai-codex", "root"), code("failed"));
});

test("B7: a start that never shows a URL or user code ends as failed after its limit", async () => {
  const e = env();
  let signal: AbortSignal | null = null;
  const silent: PiOAuth = { ...fakeOAuth, async login(i) { signal = i.signal; await i.prompt({ type: "select" }); return aborted(i.signal); } };
  const l = createSubLogin({ store: e.store, oauth: async () => silent, audit: (x) => e.audit.push(x), log: () => {}, startMs: 50 });
  const t0 = Date.now();
  // The start limit timer is unref'd; a gateway's listening server holds the loop, here this timer does.
  const hold = setTimeout(() => {}, 5000);
  try { await assert.rejects(l.start("openai-codex", "root"), code("failed")); } finally { clearTimeout(hold); }
  assert.ok(Date.now() - t0 < 5000);
  assert.ok(signal!.aborted);
});

test("F7: a late cancel is judged by its own attempt id and provider", async () => {
  const e = env();
  token = good("anthropic");
  const a = await e.login.start("anthropic", "root");
  await e.login.submitCode("anthropic", a.attempt, CODE);
  const b = await e.login.start("anthropic", "root"); // a newer attempt of the same provider is pending
  assert.throws(() => e.login.cancel("anthropic", a.attempt), (x: any) => x.statusCode === 409 && x.message === "이미 끝난 로그인입니다.");
  assert.deepEqual(e.login.status("anthropic", b.attempt), { status: "pending" }, "the newer attempt is left alone");
  e.login.cancel("anthropic", b.attempt);
  // With no current attempt, another provider's finished attempt is not this provider's.
  assert.throws(() => e.login.cancel("openai-codex", a.attempt), (x: any) => x.statusCode === 409 && x.message !== "이미 끝난 로그인입니다.");
});

test("F4: a login whose refresh token is empty is failed and the previous login stays byte for byte", async () => {
  const e = env();
  token = good("anthropic");
  const first = await e.login.start("anthropic", "root");
  await e.login.submitCode("anthropic", first.attempt, CODE);
  const before = e.bytes();
  const again = await e.login.start("anthropic", "root");
  token = { status: 200, body: { ...(good("anthropic").body as object), refresh: "" } };
  await assert.rejects(e.login.submitCode("anthropic", again.attempt, CODE), code("failed"));
  assert.equal(e.bytes(), before);
});
