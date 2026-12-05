import "../fixtures/subscription/offline.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, rmdir, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import { paths } from "../../src/shared/paths.ts";
import type { PiCred, PiOAuth } from "../../src/gateway/subscription-pi.ts";
import { subscriptionStore, type SubFile } from "../../src/gateway/subscription-store.ts";
import { createSubTokens, REFRESH_BEFORE_MS } from "../../src/gateway/subscription-tokens.ts";

// One fetch stub for the file (callPi wraps it once); tests change what the refresh endpoint answers.
let answer: { status: number; body: unknown; delayMs?: number } = { status: 200, body: {} };
let refreshCalls = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = async (u, o) => {
  if (!String(u).startsWith("https://platform.claude.com/v1/oauth/token")) return realFetch(u, o);
  if (answer.delayMs) await new Promise((r) => setTimeout(r, answer.delayMs));
  return new Response(JSON.stringify(answer.body), { status: answer.status });
};
const oauth: PiOAuth = {
  async login() { throw new Error("not used"); },
  async refresh(c: PiCred) {
    refreshCalls++;
    const r = await fetch("https://platform.claude.com/v1/oauth/token", { method: "POST" });
    const body = await r.json();
    if (!r.ok) throw new Error(`refresh ${r.status} ${c.refresh} ${JSON.stringify(body)}`);
    return body;
  },
};

const T0 = 1_900_000_000_000, H = 3600_000;
const root = await mkdtemp(join(tmpdir(), "sub-tokens-"));
after(() => rm(root, { recursive: true, force: true }));
let k = 0;
async function env(file?: SubFile | string, o: { lockWaitMs?: number } = {}) {
  const p = paths(join(root, String(k++)), join(root, "logs"));
  const store = subscriptionStore(p);
  if (file !== undefined) { await mkdir(p.authDir, { recursive: true }); await writeFile(store.file, typeof file === "string" ? file : JSON.stringify(file)); }
  const logs: string[] = [], clock = { t: T0 };
  const tokens = createSubTokens({ store, oauth: async () => oauth, log: (m) => logs.push(m), now: () => clock.t, ...o });
  return { p, store, logs, clock, tokens, bytes: () => (existsSync(store.file) ? readFileSync(store.file, "utf8") : null) };
}
const A = (expires: number, extra: object = {}) => ({ anthropic: { gen: 3, rev: 10, access: "sk-ant-oat01-OLD-A", refresh: "sk-ant-ort01-OLD-R", expires, loggedInAt: "2026-01-01T00:00:00.000Z", ...extra } });
const NEW = { access: "sk-ant-oat01-NEW-A", refresh: "sk-ant-ort01-NEW-R", expires: T0 + 8 * H };

test("no file: rev 0; corrupt file: no key and a code-only log line", async () => {
  assert.deepEqual(await (await env()).tokens.handoff(["anthropic", "openai-codex"]), { anthropic: { rev: 0 }, "openai-codex": { rev: 0 } });
  const e = await env("{");
  assert.deepEqual(await e.tokens.handoff(["anthropic"]), {});
  assert.deepEqual(e.logs, ["subscription hand-off skipped provider=anthropic code=file"]);
});

test("no access (logged out or expired): only rev", async () => {
  const e = await env({ anthropic: { gen: 2, rev: 7 }, "openai-codex": { gen: 1, rev: 9, expired: true } });
  assert.deepEqual(await e.tokens.handoff(["anthropic", "openai-codex"]), { anthropic: { rev: 7 }, "openai-codex": { rev: 9 } });
});

test("75 minutes or more left: the current value, no refresh", async () => {
  const e = await env({ ...A(T0 + REFRESH_BEFORE_MS), "openai-codex": { gen: 1, rev: 4, access: "x.y.z", refresh: "r", expires: T0 + 2 * H, accountId: "acct-FAKE" } });
  const n = refreshCalls;
  assert.deepEqual(await e.tokens.handoff(["anthropic", "openai-codex"]), {
    anthropic: { rev: 10, access: "sk-ant-oat01-OLD-A", expires: T0 + REFRESH_BEFORE_MS },
    "openai-codex": { rev: 4, access: "x.y.z", expires: T0 + 2 * H, accountId: "acct-FAKE" },
  });
  assert.equal(refreshCalls, n);
});

test("less left: refreshed under the lock, rev up, gen kept, the old refresh token kept when none comes back", async () => {
  const e = await env(A(T0 + H));
  answer = { status: 200, body: { ...NEW, refresh: "" } };
  const h = await e.tokens.handoff(["anthropic"]);
  const f = JSON.parse(e.bytes()!).anthropic;
  assert.deepEqual(h, { anthropic: { rev: f.rev, access: NEW.access, expires: NEW.expires } });
  assert.ok(f.rev > 10);
  assert.deepEqual({ ...f, rev: 0 }, { gen: 3, rev: 0, access: NEW.access, refresh: "sk-ant-ort01-OLD-R", expires: NEW.expires, loggedInAt: "2026-01-01T00:00:00.000Z" });
});

test("rejected (400/401): marked expired, the raised rev goes out", async () => {
  for (const status of [400, 401]) {
    const e = await env(A(T0 + H));
    answer = { status, body: { error: "echo sk-ant-ort01-OLD-R" } };
    const h = await e.tokens.handoff(["anthropic"]);
    const f = JSON.parse(e.bytes()!).anthropic;
    assert.deepEqual(f, { gen: 3, rev: f.rev, expired: true });
    assert.ok(f.rev > 10);
    assert.deepEqual(h, { anthropic: { rev: f.rev } });
    assert.deepEqual(e.logs, ["subscription refresh failed provider=anthropic code=rejected"]);
  }
});

test("other failures leave the file byte for byte: the live token goes out, an expired one does not", async () => {
  for (const a of [{ status: 500, body: {} }, { status: 503, body: { error: "upstream said 401" } }, { status: 200, body: { access: "" } }]) {
    const e = await env(A(T0 + H));
    const before = e.bytes();
    answer = a;
    assert.deepEqual(await e.tokens.handoff(["anthropic"]), { anthropic: { rev: 10, access: "sk-ant-oat01-OLD-A", expires: T0 + H } }, JSON.stringify(a));
    assert.equal(e.bytes(), before);
    assert.deepEqual(e.logs, ["subscription refresh failed provider=anthropic code=failed"]);
  }
  const e = await env(A(T0 - 1));
  answer = { status: 500, body: {} };
  assert.deepEqual(await e.tokens.handoff(["anthropic"]), {});
});

test("five hand-offs at once share one refresh", async () => {
  const e = await env(A(T0 + H));
  answer = { status: 200, body: NEW, delayMs: 50 };
  const n = refreshCalls;
  const all = await Promise.all(Array.from({ length: 5 }, () => e.tokens.handoff(["anthropic"])));
  assert.equal(refreshCalls - n, 1);
  for (const h of all) assert.deepEqual(h, all[0]);
  assert.equal(all[0].anthropic!.access, NEW.access);
});

test("a slow refresh does not hold up another provider's hand-off", async () => {
  const e = await env({ ...A(T0 + H), "openai-codex": { gen: 1, rev: 4, access: "x.y.z", refresh: "r", expires: T0 + 2 * H, accountId: "acct-FAKE" } });
  answer = { status: 200, body: NEW, delayMs: 500 };
  const slow = e.tokens.handoff(["anthropic"]);
  const t = performance.now();
  assert.equal((await e.tokens.handoff(["openai-codex"]))["openai-codex"]!.rev, 4);
  assert.ok(performance.now() - t < 300);
  await slow;
});

test("a lock held elsewhere: the file is untouched, the live token goes out, an expired one does not", async () => {
  for (const [exp, want] of [[T0 + H, { anthropic: { rev: 10, access: "sk-ant-oat01-OLD-A", expires: T0 + H } }], [T0 - 1, {}]] as const) {
    const e = await env(A(exp), { lockWaitMs: 50 });
    await mkdir(`${e.store.file}.lock`);
    const before = e.bytes(), n = refreshCalls;
    assert.deepEqual(await e.tokens.handoff(["anthropic"]), want);
    assert.equal(refreshCalls, n);
    assert.equal(e.bytes(), before);
    assert.deepEqual(e.logs, ["subscription refresh failed provider=anthropic code=busy"]);
    await rmdir(`${e.store.file}.lock`);
  }
});

test("log lines never hold a token", async () => {
  const e = await env(A(T0 + H));
  answer = { status: 401, body: { error: "sk-ant-ort01-OLD-R sk-ant-oat01-OLD-A" } };
  await e.tokens.handoff(["anthropic"]);
  assert.ok(!e.logs.join("\n").includes("sk-ant"));
});

// Children: a fake oauth whose refresh POSTs to a local counter server; both see the stale entry at once.
const mod = (f: string) => JSON.stringify(pathToFileURL(join(import.meta.dirname, "../..", f)).href);
const child = (nfs: string, body: string) => `
  const { subscriptionStore } = await import(${mod("src/gateway/subscription-store.ts")});
  const { createSubTokens } = await import(${mod("src/gateway/subscription-tokens.ts")});
  const { paths } = await import(${mod("src/shared/paths.ts")});
  const store = subscriptionStore(paths(${JSON.stringify(nfs)}, "x"));
  ${body}`;
const run = (code: string) => new Promise<{ code: number; out: string; err: string }>((res) => {
  const c = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "pipe"] });
  let out = "", err = "";
  c.stdout.on("data", (b) => (out += b)); c.stderr.on("data", (b) => (err += b));
  c.on("exit", (x) => res({ code: x ?? 1, out, err }));
});

// B4: also with a new token of under 75 minutes, the second process uses the stored value instead of refreshing again.
for (const life of [8 * H, H]) test(`two Node processes refreshing at once: the provider sees one refresh (new token lives ${life / H}h)`, async () => {
  const e = await env(A(Date.now() + H));
  let hits = 0;
  const srv = http.createServer((_, r) => { hits++; setTimeout(() => r.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ access: "sk-ant-oat01-CHILD-A", refresh: "sk-ant-ort01-CHILD-R", expires: Date.now() + life })), 200); });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/`;
  try {
    const code = child(join(e.p.authDir, "..", ".."), `
      const oauth = { refresh: async () => (await fetch(${JSON.stringify(url)}, { method: "POST" })).json() };
      const t = createSubTokens({ store, oauth: async () => oauth, log: () => {} });
      console.log(JSON.stringify(await t.handoff(["anthropic"])));`);
    const [a, b] = await Promise.all([run(code), run(code)]);
    assert.deepEqual([a.code, b.code], [0, 0], a.err + b.err);
    assert.equal(hits, 1);
    assert.equal(JSON.parse(a.out).anthropic.access, "sk-ant-oat01-CHILD-A");
    assert.deepEqual(JSON.parse(a.out), JSON.parse(b.out));
  } finally { srv.close(); }
});

test("a refresh left behind by its caller fails quietly: no unhandled rejection, no token on stderr", async () => {
  const e = await env(A(Date.now() + H));
  const r = await run(child(join(e.p.authDir, "..", ".."), `
    process.on("unhandledRejection", () => console.error("UNHANDLED"));
    const oauth = { refresh: async (c) => { await new Promise((r) => setTimeout(r, 50)); throw new Error("refresh failed " + c.refresh + " " + c.access); } };
    const t = createSubTokens({ store, oauth: async () => oauth, log: () => {} });
    void t.handoff(["anthropic"]); // the request that asked went away
    await new Promise((r) => setTimeout(r, 300));`));
  assert.equal(r.code, 0);
  assert.ok(!r.err.includes("UNHANDLED"), r.err);
  assert.ok(!r.err.includes("sk-ant") && !r.out.includes("sk-ant"), r.err);
});

test("B5: the old refresh token is kept only when none comes back; a wrong type is a failed validation", async () => {
  const e = await env(A(T0 + H));
  answer = { status: 200, body: { access: NEW.access, expires: NEW.expires } }; // no refresh at all
  await e.tokens.handoff(["anthropic"]);
  assert.equal(JSON.parse(e.bytes()!).anthropic.refresh, "sk-ant-ort01-OLD-R");
  const w = await env(A(T0 + H));
  const before = w.bytes();
  answer = { status: 200, body: { ...NEW, refresh: 5 } };
  assert.deepEqual(await w.tokens.handoff(["anthropic"]), { anthropic: { rev: 10, access: "sk-ant-oat01-OLD-A", expires: T0 + H } });
  assert.equal(w.bytes(), before);
  assert.deepEqual(w.logs, ["subscription refresh failed provider=anthropic code=failed"]);
});

test("B1: a refreshed token that cannot go in an HTTP header is not stored", async () => {
  const e = await env(A(T0 + H));
  const before = e.bytes();
  answer = { status: 200, body: { ...NEW, access: "sk-ant-oat01-NEW\r\nx-evil: 1" } };
  await e.tokens.handoff(["anthropic"]);
  assert.equal(e.bytes(), before);
});
