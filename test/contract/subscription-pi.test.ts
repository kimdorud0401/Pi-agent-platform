import "../fixtures/subscription/offline.mjs";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { callPi, loadCatalog, loadOAuth, validCred, type PiInteraction } from "../../src/gateway/subscription-pi.ts";
import type { SubProviderId } from "../../src/shared/subscription.ts";

// Real pi, fake HTTP: pi's login and refresh run against a fetch stub. Nothing leaves the process; GUARD_LOG proves it.
const cli = process.env.PI_CLI;
const opts = { skip: !cli };
const runtimeDir = cli ? cli.slice(0, cli.indexOf("node_modules")) : "";
const scratch = mkdtempSync(join(tmpdir(), "sub-pi-contract-"));
const guardLog = join(scratch, "guard.log");
process.env.GUARD_LOG = guardLog;
after(() => {
  const blocked = existsSync(guardLog) ? readFileSync(guardLog, "utf8") : "";
  rmSync(scratch, { recursive: true, force: true });
  assert.equal(blocked, "", "a connection left 127.0.0.1");
});

type Fail = "ok" | "401" | "503_quoting_401" | "no_claim";
let fail: Fail = "ok";
let n = 0;
const jwt = (acct: string, i: number) => `${Buffer.from('{"alg":"none"}').toString("base64")}.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: acct }, n: i })).toString("base64")}.sig`;
globalThis.fetch = async (input, init = {}) => {
  const url = String(input instanceof Request ? input.url : input);
  const json = (status: number, o: unknown) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
  const tokenEndpoint = url === "https://platform.claude.com/v1/oauth/token" || url === "https://auth.openai.com/oauth/token";
  if (tokenEndpoint && fail === "401") return json(401, { error: "invalid_grant" });
  if (tokenEndpoint && fail === "503_quoting_401") return new Response('{"error":"upstream said 401"}', { status: 503 });
  const i = ++n;
  if (url === "https://platform.claude.com/v1/oauth/token") return json(200, { access_token: `sk-ant-oat01-FAKE-A${i}`, refresh_token: `sk-ant-ort01-FAKE-R${i}`, expires_in: 28800 });
  if (url === "https://auth.openai.com/api/accounts/deviceauth/usercode") return json(200, { device_auth_id: "fake-device-auth-id", user_code: "FAKE-CODE", interval: "0" });
  if (url === "https://auth.openai.com/api/accounts/deviceauth/token") return json(200, { authorization_code: "fake-authz-code", code_verifier: "fake-verifier" });
  if (url === "https://auth.openai.com/oauth/token") return json(200, { access_token: fail === "no_claim" ? "a.b.c" : jwt("acct-FAKE", i), refresh_token: `fake-codex-r${i}`, expires_in: 3600 });
  throw new Error(`stub: unexpected request ${init.method ?? "GET"} ${url}`); // never falls through to the network
};

type Notice = Parameters<PiInteraction["notify"]>[0];
function interaction(flow: "copy_code" | "device_code", code?: (state: string) => string) {
  const notes: Notice[] = [];
  const ctl = new AbortController();
  setTimeout(() => ctl.abort(), 20_000).unref();
  const it: PiInteraction = {
    signal: ctl.signal,
    notify: (x) => void notes.push(x),
    prompt: async (p) => {
      if (p.type === "select") return flow;
      if (p.type === "manual_code") {
        const url = notes.find((x) => x.type === "auth_url")?.url;
        return (code ?? ((s) => `fake-code#${s}`))(new URL(url!).searchParams.get("state")!);
      }
      throw new Error(`unexpected prompt ${p.type}`);
    },
  };
  return { it, notes };
}
const oauth = async (id: SubProviderId) => (await loadOAuth(runtimeDir, id))!;

test("pi-ai exports ./providers/* from dist/providers", opts, () => {
  const pkg = JSON.parse(readFileSync(join(runtimeDir, "node_modules/@earendil-works/pi-ai/package.json"), "utf8"));
  assert.equal(pkg.exports["./providers/*"].import, "./dist/providers/*.js");
});

test("both providers give OAuth objects and a catalog", opts, async () => {
  for (const id of ["anthropic", "openai-codex"] as const) {
    const o = await oauth(id);
    assert.equal(typeof o.login, "function");
    assert.equal(typeof o.refresh, "function");
    const cat = await loadCatalog(runtimeDir, id);
    assert.ok(cat && cat.length > 0);
    for (const m of cat) {
      assert.ok(typeof m.id === "string" && typeof m.name === "string" && typeof m.reasoning === "boolean" && typeof m.contextWindow === "number" && m.contextWindow > 0, JSON.stringify(m));
    }
  }
});

test("anthropic copy_code login and refresh", opts, async () => {
  fail = "ok";
  const o = await oauth("anthropic"), x = interaction("copy_code");
  const r = await callPi(() => o.login(x.it));
  assert.ok(r.ok);
  const auth = x.notes.find((s) => s.type === "auth_url");
  assert.ok(auth?.url && new URL(auth.url).searchParams.get("state"));
  assert.ok(validCred("anthropic", r.value, Date.now()));
  const next = await callPi(() => o.refresh(r.value, new AbortController().signal));
  assert.ok(next.ok);
  assert.notEqual(next.value.access, r.value.access);
});

test("openai device_code login and refresh", opts, async () => {
  fail = "ok";
  const o = await oauth("openai-codex"), x = interaction("device_code");
  const r = await callPi(() => o.login(x.it));
  assert.ok(r.ok);
  const note = x.notes.find((s) => s.type === "device_code");
  assert.equal(note?.userCode, "FAKE-CODE");
  assert.ok(note?.verificationUri);
  assert.equal(r.value.accountId, "acct-FAKE");
  assert.ok(validCred("openai-codex", r.value, Date.now()));
  const next = await callPi(() => o.refresh(r.value, new AbortController().signal));
  assert.ok(next.ok && next.value.accountId === "acct-FAKE");
});

test("the HTTP status of the token endpoint survives pi's error text", opts, async () => {
  const o = await oauth("anthropic");
  fail = "401";
  const a = await callPi(() => o.login(interaction("copy_code").it));
  assert.ok(!a.ok);
  assert.equal(a.statuses.at(-1), 401);
  fail = "503_quoting_401";
  const b = await callPi(() => o.login(interaction("copy_code").it));
  assert.ok(!b.ok);
  assert.equal(b.statuses.at(-1), 503);
  fail = "ok";
});

test("a wrong pasted code fails before any request is made", opts, async () => {
  const o = await oauth("anthropic");
  const r = await callPi(() => o.login(interaction("copy_code", () => "code#wrong").it));
  assert.deepEqual(r, { ok: false, statuses: [] });
});

test("a codex token without an account id is a failure that pi reports after a 200", opts, async () => {
  fail = "no_claim";
  const o = await oauth("openai-codex");
  const r = await callPi(() => o.login(interaction("device_code").it));
  assert.ok(!r.ok);
  assert.equal(r.statuses.at(-1), 200);
  fail = "ok";
});

