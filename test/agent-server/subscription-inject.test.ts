import "../fixtures/subscription/offline.mjs";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import http from "node:http";
import type { AgentAdapter, AgentHandle, StartSpec } from "../../src/agent-server/adapter.ts";
import { AgentStartError } from "../../src/agent-server/pi-adapter.ts";
import { injectSubscription, withSubscription } from "../../src/agent-server/subscription-inject.ts";
import { createRelay } from "../../src/agent-server/subscription-relay.ts";
import { encodeHandoff } from "../../src/shared/subscription.ts";
import type { Profile } from "../../src/shared/profile.ts";

const FAR = Date.now() + 3_600_000;
const dir = () => { const d = mkdtempSync(path.join(tmpdir(), "sub-inject-")); mkdirSync(path.join(d, "agent")); return path.join(d, "agent"); };
const tree = (d: string): Record<string, string> => Object.fromEntries(readdirSync(d, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => [path.join(e.parentPath, e.name), readFileSync(path.join(e.parentPath, e.name), "utf8")]));
const profile = (subscriptionRefs: string[]) => ({ name: "p", subscriptionRefs } as unknown as Profile);
const status = (base: string, token: string, p = "/v1/messages?beta=true") => new Promise<number>((resolve) => {
  const u = new URL(base);
  const r = http.request({ host: u.hostname, port: u.port, method: "POST", path: p, headers: { authorization: `Bearer ${token}` } }, (res) => { res.resume(); resolve(res.statusCode!); });
  r.end("{}");
});
const tokenOf = (agentDir: string, id: string) => JSON.parse(readFileSync(path.join(agentDir, "auth.json"), "utf8"))[id].access as string;
// A relay whose upstream never answers 2xx we care about: only the 401/404 distinction matters (no login handed over -> 401, unknown bearer -> 404).

function fakeAdapter(models: (spec: StartSpec) => { provider: string; id: string; baseUrl?: string }[] | undefined, over: { throwOnStart?: boolean } = {}) {
  const exits: (() => void)[] = [];
  const stopped: (number | undefined)[] = [];
  const adapter: AgentAdapter = {
    async start(spec) {
      if (over.throwOnStart) throw new Error("boom");
      const m = models(spec);
      const h: AgentHandle = {
        send: async () => "", abort: async () => {}, history: async () => [], stop: async (g) => void stopped.push(g), onExit: (cb) => void exits.push(cb),
        ...(m ? { models: async () => m } : {}),
      };
      return h;
    },
  };
  return { adapter, exits, stopped };
}
const startSpec = (agentDir: string, refs: string[]) => ({ profile: profile(refs), agentDir } as unknown as StartSpec);

test("injection: only the provider's entry and the dummy token are written; the rest stays", async () => {
  const relay = createRelay();
  const d = dir();
  writeFileSync(path.join(d, "models.json"), JSON.stringify({ providers: { anthropic: { models: [{ id: "a" }] }, internal: { baseUrl: "http://x", models: [{ id: "m" }] } }, extra: 1 }));
  writeFileSync(path.join(d, "auth.json"), JSON.stringify({ openai: { type: "api_key", key: "k" } }));
  try {
    const inj = await injectSubscription(d, ["anthropic"], relay);
    const models = JSON.parse(readFileSync(path.join(d, "models.json"), "utf8"));
    assert.deepEqual(models.providers.anthropic, { baseUrl: relay.address() });
    assert.equal(models.providers.internal.baseUrl, "http://x");
    assert.equal(models.extra, 1);
    const auth = JSON.parse(readFileSync(path.join(d, "auth.json"), "utf8"));
    assert.deepEqual(auth.openai, { type: "api_key", key: "k" });
    assert.equal(auth.anthropic.type, "oauth");
    assert.equal(auth.anthropic.refresh, "");
    assert.ok(auth.anthropic.expires > Date.now() + 86_400_000);
    assert.match(auth.anthropic.access, /^sk-ant-oat/);
    inj.release();
  } finally { await relay.close(); }
});

test("injection creates missing files; a models.json that is not JSON throws and leaves no live token", async () => {
  const relay = createRelay();
  try {
    const d = dir();
    await injectSubscription(d, ["anthropic", "openai-codex"], relay);
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(path.join(d, "auth.json"), "utf8"))), ["anthropic", "openai-codex"]);
    const bad = dir();
    writeFileSync(path.join(bad, "models.json"), "{nope");
    await assert.rejects(injectSubscription(bad, ["anthropic"], relay));
    assert.equal(existsSync(path.join(bad, "auth.json")), false);
  } finally { await relay.close(); }
});

test("injection through a symlinked models.json leaves the original untouched", async (t) => {
  const relay = createRelay();
  const d = dir();
  const orig = path.join(path.dirname(d), "orig.json");
  writeFileSync(orig, '{"providers":{}}');
  try { symlinkSync(orig, path.join(d, "models.json"), "file"); } catch { return void t.skip("no symlink privilege"); }
  try {
    await injectSubscription(d, ["anthropic"], relay);
    assert.equal(readFileSync(orig, "utf8"), '{"providers":{}}');
    assert.ok(JSON.parse(readFileSync(path.join(d, "models.json"), "utf8")).providers.anthropic.baseUrl);
  } finally { await relay.close(); }
});

test("empty subscriptionRefs: the run copy is byte-identical, even with a hand-made providers.anthropic, and no port opens", async () => {
  const relay = createRelay();
  const d = dir();
  writeFileSync(path.join(d, "models.json"), '{"providers":{"anthropic":{"baseUrl":"http://hand-made","models":[{"id":"x"}]}}}');
  const before = tree(d);
  const { adapter } = fakeAdapter(() => undefined);
  await withSubscription(adapter, relay).start(startSpec(d, []));
  assert.deepEqual(tree(d), before);
  assert.equal(relay.address(), null);
  // without a relay at all the result is the same
  await withSubscription(adapter, undefined).start(startSpec(d, []));
  assert.deepEqual(tree(d), before);
});

test("a start that throws releases the token", async () => {
  const relay = createRelay();
  const d = dir();
  try {
    const { adapter } = fakeAdapter(() => undefined, { throwOnStart: true });
    await assert.rejects(withSubscription(adapter, relay).start(startSpec(d, ["anthropic/a"])), /boom/);
    assert.equal(await status(relay.address()!, tokenOf(d, "anthropic")), 404);
  } finally { await relay.close(); }
});

test("a failed route check stops the process at once and releases the token", async () => {
  for (const [name, list] of [
    ["a model with another baseUrl", (s: StartSpec) => [{ provider: "anthropic", id: "a", baseUrl: "http://other" }, { provider: "anthropic", id: "b", baseUrl: JSON.parse(readFileSync(path.join(s.agentDir, "models.json"), "utf8")).providers.anthropic.baseUrl }]],
    ["the model is missing", (s: StartSpec) => [{ provider: "anthropic", id: "z", baseUrl: JSON.parse(readFileSync(path.join(s.agentDir, "models.json"), "utf8")).providers.anthropic.baseUrl }]],
    ["no models()", () => undefined],
  ] as const) {
    const relay = createRelay();
    const d = dir();
    try {
      const { adapter, stopped } = fakeAdapter(list as any);
      const spec = startSpec(d, ["anthropic/a"]);
      await assert.rejects(withSubscription(adapter, relay).start(spec), AgentStartError, name);
      assert.deepEqual(stopped, [0], name);
      assert.equal(await status(relay.address()!, tokenOf(d, "anthropic")), 404, name);
    } finally { await relay.close(); }
  }
});

test("process exit releases the token; a late exit of an old process leaves the new token alone", async () => {
  const relay = createRelay();
  const route = (s: StartSpec) => [{ provider: "anthropic", id: "a", baseUrl: JSON.parse(readFileSync(path.join(s.agentDir, "models.json"), "utf8")).providers.anthropic.baseUrl }];
  const { adapter, exits } = fakeAdapter(route);
  const wrapped = withSubscription(adapter, relay);
  relay.accept(encodeHandoff({ anthropic: { rev: 1, access: "sk-real", expires: FAR } })!);
  try {
    const d1 = dir(), d2 = dir();
    await wrapped.start(startSpec(d1, ["anthropic/a"]));
    const t1 = tokenOf(d1, "anthropic");
    assert.notEqual(await status(relay.address()!, t1), 404); // routed; the answer past that depends on the upstream
    await wrapped.start(startSpec(d2, ["anthropic/a"]));
    const t2 = tokenOf(d2, "anthropic");
    assert.notEqual(t1, t2);
    exits[0]!();
    assert.equal(await status(relay.address()!, t1), 404);
    assert.notEqual(await status(relay.address()!, t2), 404);
    exits[0]!(); // late and repeated
    assert.notEqual(await status(relay.address()!, t2), 404);
  } finally { await relay.close(); }
});

test("A3: a run copy whose agent folder is a link to elsewhere is refused before anything is written through it", async (t) => {
  const relay = createRelay();
  const d = dir(); // <tmp>/agent, a real folder we swap for a link
  const run = path.dirname(d);
  const orig = mkdtempSync(path.join(tmpdir(), "sub-inject-orig-"));
  writeFileSync(path.join(orig, "models.json"), '{"providers":{}}');
  rmSync(d, { recursive: true });
  try { symlinkSync(orig, d, "junction"); } catch { return void t.skip("cannot create a directory link"); }
  try {
    const { adapter } = fakeAdapter(() => []);
    await assert.rejects(withSubscription(adapter, relay).start(startSpec(d, ["anthropic/claude-a"])), AgentStartError);
    assert.deepEqual(readdirSync(orig), ["models.json"]);
    assert.equal(readFileSync(path.join(orig, "models.json"), "utf8"), '{"providers":{}}');
    await assert.rejects(injectSubscription(d, ["anthropic"], relay), AgentStartError);
    assert.deepEqual(readdirSync(orig), ["models.json"]);
    assert.ok(run);
  } finally { await relay.close(); }
});
