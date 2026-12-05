import "../fixtures/subscription/offline.mjs";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { callPi, loadCatalog, loadOAuth, rejected, TOKEN_URLS, validCred, type PiInteraction } from "../../src/gateway/subscription-pi.ts";
import { subscriptionStore } from "../../src/gateway/subscription-store.ts";
import { createSubTokens } from "../../src/gateway/subscription-tokens.ts";
import { paths } from "../../src/shared/paths.ts";
import { mkdir, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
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

type Fail = "ok" | "401" | "503_quoting_401" | "no_claim" | "no_refresh" | "refresh_number" | "usercode_400" | "302" | "307";
let fail: Fail = "ok";
let n = 0;
const jwt = (acct: string, i: number) => `${Buffer.from('{"alg":"none"}').toString("base64")}.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: acct }, n: i })).toString("base64")}.sig`;
// F3: a local server whose /token redirects to /elsewhere, which answers 401 and counts what reaches it.
const elsewhere: string[] = [];
const redirector = http.createServer((q, s) => {
  let body = "";
  q.on("data", (d) => (body += d)).on("end", () => {
    if (q.url!.startsWith("/token")) return void s.writeHead(Number(q.url!.slice(-3)), { location: "/elsewhere" }).end();
    elsewhere.push(`${q.method} ${body}`);
    s.writeHead(401, { "content-type": "application/json" }).end('{"error":"invalid_grant"}');
  });
});
await new Promise<void>((r) => redirector.listen(0, "127.0.0.1", r));
after(() => redirector.close());
const loopFetch = globalThis.fetch; // the offline guard's fetch: 127.0.0.1 only
globalThis.fetch = async (input, init = {}) => {
  const url = String(input instanceof Request ? input.url : input);
  const json = (status: number, o: unknown) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
  const tokenEndpoint = url === "https://platform.claude.com/v1/oauth/token" || url === "https://auth.openai.com/oauth/token";
  if (tokenEndpoint && fail === "401") return json(401, { error: "invalid_grant" });
  if (tokenEndpoint && (fail === "302" || fail === "307")) return loopFetch(`http://127.0.0.1:${(redirector.address() as AddressInfo).port}/token-${fail}`, init); // init as pi sent it, through the gateway's wrapper
  if (tokenEndpoint && fail === "503_quoting_401") return new Response('{"error":"upstream said 401"}', { status: 503 });
  const i = ++n;
  if (url === "https://auth.openai.com/api/accounts/deviceauth/usercode" && fail === "usercode_400") return json(400, { error: "bad_request" });
  const refresh = (r: string) => (fail === "no_refresh" ? {} : { refresh_token: fail === "refresh_number" ? 5 : r });
  if (url === "https://platform.claude.com/v1/oauth/token") return json(200, { access_token: `sk-ant-oat01-FAKE-A${i}`, ...refresh(`sk-ant-ort01-FAKE-R${i}`), expires_in: 28800 });
  if (url === "https://auth.openai.com/api/accounts/deviceauth/usercode") return json(200, { device_auth_id: "fake-device-auth-id", user_code: "FAKE-CODE", interval: "0" });
  if (url === "https://auth.openai.com/api/accounts/deviceauth/token") return json(200, { authorization_code: "fake-authz-code", code_verifier: "fake-verifier" });
  if (url === "https://auth.openai.com/oauth/token") return json(200, { access_token: fail === "no_claim" ? "a.b.c" : jwt("acct-FAKE", i), ...refresh(`fake-codex-r${i}`), expires_in: 3600 });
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
  assert.deepEqual(a.calls.at(-1), { token: true, status: 401 });
  assert.ok(rejected(a.calls));
  fail = "503_quoting_401";
  const b = await callPi(() => o.login(interaction("copy_code").it));
  assert.ok(!b.ok);
  assert.equal(b.calls.at(-1)?.status, 503);
  assert.ok(!rejected(b.calls));
  fail = "ok";
});

test("a wrong pasted code fails before any request is made", opts, async () => {
  const o = await oauth("anthropic");
  const r = await callPi(() => o.login(interaction("copy_code", () => "code#wrong").it));
  assert.deepEqual(r, { ok: false, calls: [] });
});

test("a codex token without an account id is a failure that pi reports after a 200", opts, async () => {
  fail = "no_claim";
  const o = await oauth("openai-codex");
  const r = await callPi(() => o.login(interaction("device_code").it));
  assert.ok(!r.ok);
  assert.equal(r.calls.at(-1)?.status, 200);
  fail = "ok";
});


test("B6: the token endpoints the gateway knows are the ones pi calls; a 400 on OpenAI's device-code start is not a rejection", opts, async () => {
  const dir = join(runtimeDir, "node_modules/@earendil-works/pi-ai/dist/auth/oauth");
  const src = readFileSync(join(dir, "anthropic.js"), "utf8") + readFileSync(join(dir, "openai-codex.js"), "utf8");
  assert.ok(src.includes('TOKEN_URL = "https://platform.claude.com/v1/oauth/token"'));
  assert.ok(src.includes('AUTH_BASE_URL = "https://auth.openai.com"') && src.includes("TOKEN_URL = `${AUTH_BASE_URL}/oauth/token`"));
  assert.deepEqual([...TOKEN_URLS].sort(), ["https://auth.openai.com/oauth/token", "https://platform.claude.com/v1/oauth/token"]);
  fail = "usercode_400";
  const o = await oauth("openai-codex");
  const r = await callPi(() => o.login(interaction("device_code").it));
  fail = "ok";
  assert.ok(!r.ok);
  assert.deepEqual(r.calls, [{ token: false, status: 400 }]);
  assert.equal(rejected(r.calls), false);
});

test("B5: a refresh answer without a refresh token: anthropic keeps the old one, openai-codex fails in pi and the stored login stays; a wrong type fails", opts, async () => {
  const run = async (id: SubProviderId, mode: Fail, entry: object) => {
    const p = paths(mkdtempSync(join(scratch, "nfs-")), join(scratch, "logs"));
    const store = subscriptionStore(p);
    await mkdir(p.authDir, { recursive: true });
    await writeFile(store.file, JSON.stringify({ [id]: entry }));
    const before = readFileSync(store.file, "utf8");
    const logs: string[] = [];
    fail = mode;
    try {
      const h = await createSubTokens({ store, oauth: async (x) => (await loadOAuth(runtimeDir, x))!, log: (m) => logs.push(m) }).handoff([id]);
      return { h, before, after: readFileSync(store.file, "utf8"), logs };
    } finally { fail = "ok"; }
  };
  const soon = Date.now() + 30 * 60_000;
  const a = await run("anthropic", "no_refresh", { gen: 1, rev: 1, access: "sk-ant-oat01-OLD", refresh: "sk-ant-ort01-OLD", expires: soon });
  const fa = JSON.parse(a.after).anthropic;
  assert.equal(fa.refresh, "sk-ant-ort01-OLD");
  assert.match(fa.access, /^sk-ant-oat01-FAKE-A/);
  const c = await run("openai-codex", "no_refresh", { gen: 1, rev: 1, access: "x.y.z", refresh: "codex-OLD", expires: soon, accountId: "acct-OLD" });
  assert.equal(c.after, c.before);
  assert.deepEqual(c.logs, ["subscription refresh failed provider=openai-codex code=failed"]);
  assert.deepEqual(c.h, { "openai-codex": { rev: 1, access: "x.y.z", expires: soon, accountId: "acct-OLD" } });
  const w = await run("anthropic", "refresh_number", { gen: 1, rev: 1, access: "sk-ant-oat01-OLD", refresh: "sk-ant-ort01-OLD", expires: soon });
  assert.equal(w.after, w.before);
  assert.deepEqual(w.logs, ["subscription refresh failed provider=anthropic code=failed"]);
});

test("F3: a redirect from the token endpoint is not followed: failed, never rejected, and nothing reaches the target", opts, async () => {
  for (const mode of ["302", "307"] as const) {
    fail = mode;
    const a = await callPi(async () => (await oauth("anthropic")).login(interaction("copy_code").it));
    const login = await oauth("anthropic"), cred = { access: "sk-ant-oat01-OLD", refresh: "sk-ant-ort01-OLD", expires: Date.now() + 60_000 };
    const b = await callPi(() => login.refresh(cred, new AbortController().signal));
    fail = "ok";
    for (const r of [a, b]) {
      assert.ok(!r.ok);
      assert.deepEqual(r.calls.at(-1), { token: true, status: Number(mode) });
      assert.equal(rejected(r.calls), false);
    }
  }
  assert.deepEqual(elsewhere, [], "the code or refresh token was sent on to the redirect target");
});
