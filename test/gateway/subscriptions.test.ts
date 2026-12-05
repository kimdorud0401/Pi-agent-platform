import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { buildGateway } from "../../src/gateway/http.ts";
import type { PiInteraction, PiOAuth } from "../../src/gateway/subscription-pi.ts";
import { SUB_FILE_ERROR } from "../../src/gateway/subscription-store.ts";
import { mkEnv, TOKEN } from "./env.ts";

// One fetch stub for the file (callPi wraps it once). Only the token endpoint is answered here.
let token: { status: number; body: unknown } = { status: 200, body: {} };
const realFetch = globalThis.fetch;
globalThis.fetch = async (u, o) => (String(u) === "https://platform.claude.com/v1/oauth/token" ? new Response(JSON.stringify(token.body), { status: token.status }) : realFetch(u, o));
const T0 = Date.now();
const good = { access: "sk-ant-oat01-FAKE-API-A", refresh: "sk-ant-ort01-FAKE-API-R", expires: T0 + 8 * 3600_000, accountId: "acct-FAKE" };

const fakeOAuth: PiOAuth = {
  async login(i: PiInteraction) {
    const flow = await i.prompt({ type: "select" });
    if (flow === "copy_code") {
      i.notify({ type: "auth_url", url: "https://claude.ai/oauth/authorize?state=ST" });
      await i.prompt({ type: "manual_code" });
    } else {
      i.notify({ type: "device_code", userCode: "UC-1", verificationUri: "https://auth.openai.com/codex/device" });
      await new Promise((_, rej) => i.signal.addEventListener("abort", () => rej(new Error("aborted"))));
    }
    const r = await fetch("https://platform.claude.com/v1/oauth/token", { method: "POST" });
    if (!r.ok) throw new Error(`token ${r.status}`);
    return r.json();
  },
  async refresh() { throw new Error("not used"); },
};
const CATALOG = { anthropic: [{ id: "claude-a", name: "Claude A", reasoning: true, contextWindow: 1_000_000 }], "openai-codex": [{ id: "gpt-x", name: "GPT X", reasoning: false, contextWindow: 400_000 }] };
const seam = { oauth: async () => fakeOAuth, catalog: async (v: unknown, id: "anthropic" | "openai-codex") => (v === "1.5.2" ? CATALOG[id] : null) };
const CLI = "node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js";

async function setup(s: object = seam) {
  const e = await mkEnv({ gw: { _subscription: s } });
  await mkdir(join(e.p.runtime("pi", "1.5.2"), CLI, ".."), { recursive: true });
  await writeFile(join(e.p.runtime("pi", "1.5.2"), CLI), "");
  return e;
}
const file = (e: { p: { authDir: string } }) => join(e.p.authDir, "subscriptions.json");

test("all four routes are admin only; an unknown provider is 404", async () => {
  const e = await setup();
  for (const [m, u, b] of [["GET", "/v1/admin/subscriptions"], ["POST", "/v1/admin/subscriptions/anthropic/login"], ["POST", "/v1/admin/subscriptions/anthropic/login/code", { attempt: "a", code: "c" }], ["DELETE", "/v1/admin/subscriptions/anthropic/login", { logout: true }]] as const)
    assert.equal((await e.call(m, u, e.k.alice, b)).status, 403, `${m} ${u}`);
  const r = await e.call("POST", "/v1/admin/subscriptions/vllm/login", e.k.admin);
  assert.deepEqual([r.status, r.json], [404, { error: "unknown subscription provider" }]);
});

test("GET without a file: both providers none, the catalog of the highest version; no file is made", async () => {
  const e = await setup();
  const r = await e.call("GET", "/v1/admin/subscriptions", e.k.admin);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { supported: true, providers: [
    { id: "anthropic", label: "Anthropic (Claude Pro/Max)", flow: "copy_code", state: "none", models: CATALOG.anthropic },
    { id: "openai-codex", label: "OpenAI (ChatGPT Plus/Pro)", flow: "device_code", state: "none", models: CATALOG["openai-codex"] },
  ] });
  assert.deepEqual((await e.call("GET", "/v1/admin/subscriptions?runtime=1.0.0", e.k.admin)).json.providers.map((p: any) => p.models), [[], []]);
  assert.equal((await e.call("GET", "/v1/admin/subscriptions?runtime=../x", e.k.admin)).status, 400);
  assert.ok(!existsSync(file(e)));
});

test("login through the routes; GET shows state and the asked attempt only; no secret in any answer", async () => {
  const e = await setup();
  const s = await e.call("POST", "/v1/admin/subscriptions/anthropic/login", e.k.admin);
  assert.equal(s.status, 200);
  assert.deepEqual(Object.keys(s.json).sort(), ["attempt", "expiresAt", "flow", "url"]);
  assert.equal(s.json.flow, "copy_code");
  const d = await e.call("POST", "/v1/admin/subscriptions/openai-codex/login", e.k.admin);
  assert.deepEqual([d.json.flow, d.json.userCode, d.json.url], ["device_code", "UC-1", "https://auth.openai.com/codex/device"]);
  const pending = await e.call("GET", `/v1/admin/subscriptions?attempt=${d.json.attempt}`, e.k.admin);
  assert.deepEqual(pending.json.providers.map((p: any) => p.attempt), [undefined, { status: "pending" }]);
  token = { status: 200, body: good };
  const c = await e.call("POST", "/v1/admin/subscriptions/anthropic/login/code", e.k.admin, { attempt: s.json.attempt, code: "PASTED#ST" });
  assert.deepEqual([c.status, c.json], [200, { ok: true }]);
  const g = await e.call("GET", `/v1/admin/subscriptions?attempt=${s.json.attempt}`, e.k.admin);
  assert.equal(g.json.providers[0].state, "ok");
  assert.equal(typeof g.json.providers[0].loggedInAt, "string");
  assert.deepEqual(g.json.providers[0].attempt, { status: "done" });
  assert.equal(g.json.providers[1].attempt, undefined);
  for (const k of ['"access"', '"refresh"', '"url"', '"userCode"', good.access, good.refresh]) assert.ok(!g.text.includes(k), k);
  const unknown = await e.call("GET", "/v1/admin/subscriptions?attempt=nope", e.k.admin);
  assert.deepEqual(unknown.json.providers.map((p: any) => p.attempt), [{ status: "gone" }, { status: "gone" }]);
});

test("a rejected code is 400 with the text and the code", async () => {
  const e = await setup();
  const s = await e.call("POST", "/v1/admin/subscriptions/anthropic/login", e.k.admin);
  token = { status: 401, body: { error: "sk-ant-ort01-ECHO" } };
  const r = await e.call("POST", "/v1/admin/subscriptions/anthropic/login/code", e.k.admin, { attempt: s.json.attempt, code: "PASTED#ST" });
  assert.deepEqual([r.status, r.json], [400, { error: "로그인이 거절됐습니다. 다시 로그인하세요.", code: "rejected" }]);
});

test("DELETE takes exactly one of attempt and logout", async () => {
  const e = await setup();
  const u = "/v1/admin/subscriptions/anthropic/login";
  const s = await e.call("POST", u, e.k.admin);
  assert.equal((await e.call("DELETE", u, e.k.admin, {})).status, 400);
  assert.equal((await e.call("DELETE", u, e.k.admin, { attempt: s.json.attempt, logout: true })).status, 400);
  assert.deepEqual((await e.call("DELETE", u, e.k.admin, { attempt: s.json.attempt })).json, { ok: true });
  assert.equal((await e.call("DELETE", u, e.k.admin, { attempt: s.json.attempt })).status, 409);
  assert.equal((await e.call("GET", `/v1/admin/subscriptions?attempt=${s.json.attempt}`, e.k.admin)).json.providers[0].attempt.status, "gone");
  await mkdir(e.p.authDir, { recursive: true });
  await writeFile(file(e), JSON.stringify({ anthropic: { gen: 1, rev: 5, access: "a", refresh: "r", expires: T0 + 1e9 } }));
  assert.deepEqual((await e.call("DELETE", u, e.k.admin, { logout: true })).json, { ok: true });
  const g = await e.call("GET", "/v1/admin/subscriptions", e.k.admin);
  assert.equal(g.json.providers[0].state, "none");
  const lines = (await e.auditLines()).filter((a: any) => a.event.startsWith("subscription"));
  assert.deepEqual(lines.map((a: any) => [a.event, a.target, a.status]), [["subscription_login_start", "anthropic", 200], ["subscription_logout", "anthropic", 200]]);
});

test("pi without the OAuth objects: supported false, login 422", async () => {
  const e = await setup({ ...seam, oauth: async () => null });
  assert.deepEqual((await e.call("GET", "/v1/admin/subscriptions", e.k.admin)).json, { supported: false, providers: [] });
  const r = await e.call("POST", "/v1/admin/subscriptions/anthropic/login", e.k.admin);
  assert.deepEqual([r.status, r.json], [422, { error: "설치된 pi가 구독 로그인을 지원하지 않습니다." }]);
});

test("a corrupt file: GET is 503 with the file text", async () => {
  const e = await setup();
  await mkdir(e.p.authDir, { recursive: true });
  await writeFile(file(e), "{");
  const r = await e.call("GET", "/v1/admin/subscriptions", e.k.admin);
  assert.deepEqual([r.status, r.json], [503, { error: SUB_FILE_ERROR }]);
});

test("another gateway on the same NFS does not know this gateway's attempt", async () => {
  const e = await setup();
  const s = await e.call("POST", "/v1/admin/subscriptions/anthropic/login", e.k.admin);
  const gw2 = buildGateway({ nfsRoot: e.nfsRoot, logRoot: e.logRoot, internalToken: TOKEN, keys: e.keys, users: e.users, _subscription: seam } as any);
  try {
    const h = { authorization: `Bearer ${e.k.admin}` };
    const c = await gw2.inject({ method: "POST", url: "/v1/admin/subscriptions/anthropic/login/code", headers: h, payload: { attempt: s.json.attempt, code: "PASTED#ST" } });
    assert.equal(c.statusCode, 409);
    const g = await gw2.inject({ method: "GET", url: `/v1/admin/subscriptions?attempt=${s.json.attempt}`, headers: h });
    assert.deepEqual(g.json().providers[0].attempt, { status: "gone" });
  } finally { await gw2.close(); }
});

test("B3: cancelling a login that already finished answers 409 with the text the screen shows", async () => {
  const e = await setup();
  const u = "/v1/admin/subscriptions/anthropic/login";
  const s = await e.call("POST", u, e.k.admin);
  token = { status: 200, body: good };
  assert.equal((await e.call("POST", `${u}/code`, e.k.admin, { attempt: s.json.attempt, code: "PASTED#ST" })).status, 200);
  const r = await e.call("DELETE", u, e.k.admin, { attempt: s.json.attempt });
  assert.deepEqual([r.status, r.json.error], [409, "이미 끝난 로그인입니다."]);
});
