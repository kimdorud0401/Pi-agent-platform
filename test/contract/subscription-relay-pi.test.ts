// Real Pi behind the relay (needs env PI_CLI): dummy credentials in the run copy, the fake provider behind the relay, nothing leaves 127.0.0.1.
import "../fixtures/subscription/offline.mjs";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { loadCatalog } from "../../src/gateway/subscription-pi.ts";
import { piAdapter } from "../../src/agent-server/pi-adapter.ts";
import { SessionManager } from "../../src/agent-server/session-manager.ts";
import { createRelay } from "../../src/agent-server/subscription-relay.ts";
import { paths } from "../../src/shared/paths.ts";
import { encodeHandoff, SUB_USER_TEXT, LOGIN_REQUIRED, TOKEN_EXPIRED, type Handoff } from "../../src/shared/subscription.ts";
import { startFakeProvider } from "../fixtures/subscription/fake-provider.mjs";

const cli = process.env.PI_CLI;
const runtimeDir = cli ? cli.slice(0, cli.indexOf("node_modules")) : "";
const root = mkdtempSync(path.join(tmpdir(), "relay-pi-"));
const guardLog = path.join(root, "guard.log");
process.env.GUARD_LOG = guardLog;
after(() => {
  const blocked = existsSync(guardLog) ? readFileSync(guardLog, "utf8") : "";
  rmSync(root, { recursive: true, force: true });
  assert.equal(blocked, "", "a connection left 127.0.0.1");
});

const REAL_A = "sk-ant-oat01-REAL-SECRET-A", REAL_C = "x.cmVhbA.REAL-SECRET-C";
const hand = (rev: number, a: "on" | "off" | "expired", c: "on" | "off" | "expired"): string => {
  const item = (on: "on" | "off" | "expired", access: string, extra: object = {}) =>
    on === "off" ? { rev } : { rev, access, expires: on === "on" ? Date.now() + 3_600_000 : Date.now() - 1000, ...extra };
  const h: Handoff = { anthropic: item(a, REAL_A), "openai-codex": item(c, REAL_C, { accountId: "acct-REAL" }) };
  return encodeHandoff(h)!;
};
const allFiles = (d: string): string[] => existsSync(d) ? readdirSync(d, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)) : [];

test("실제 Pi가 중계기와 가짜 제공자에 붙는다: 프롬프트, 도구, 로그아웃에서 시작, 같은 프로세스에서 회복, 만료, 모델 바꾸기", { skip: !cli, timeout: 180_000 }, async () => {
  const fake = await startFakeProvider();
  const relay = createRelay({ upstreams: { anthropic: `${fake.url}/api.anthropic.com/v1/messages?beta=true`, "openai-codex": `${fake.url}/chatgpt.com/backend-api/codex/responses` } });
  const anth = (await loadCatalog(runtimeDir, "anthropic"))![0]!, codex = (await loadCatalog(runtimeDir, "openai-codex"))![0]!;
  const nfs = path.join(root, "nfs"), logs = path.join(root, "logs"), local = path.join(root, "local");
  const p = paths(nfs, logs);
  mkdirSync(path.join(p.profileDir("p"), "agent"), { recursive: true });
  writeFileSync(path.join(p.profileDir("p"), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.5.2", model: `anthropic/${anth.id}`, subscriptionRefs: [`anthropic/${anth.id}`, `openai-codex/${codex.id}`] }));
  writeFileSync(path.join(p.profileDir("p"), "agent", "models.json"), JSON.stringify({ providers: { anthropic: { models: [{ id: anth.id }] }, "openai-codex": { models: [{ id: codex.id }] } } }));
  let starts = 0;
  const adapter = { start: async (spec: any) => { starts++; return piAdapter.start(spec); } };
  const m = new SessionManager({
    nfsRoot: nfs, logRoot: logs, serverId: "s1", addr: "s1:1", maxActive: 5, extraPathRoots: [], localRunDir: local,
    adapters: { pi: adapter }, cliPathFor: () => cli!, relay,
  });
  const lastAuth = (k: string) => fake.seen.filter((s) => s.url.includes(k)).at(-1)?.headers.authorization;
  try {
    await m.start();
    const { id } = await m.create({ profile: "p", owner: "u" });

    // Review Focus 3: reading the history starts pi without any hand-off; that must not fail.
    await m.history("p", id);
    assert.equal(starts, 1);
    // Started while logged out: the user is told so, in Korean.
    await assert.rejects(m.send("p", id, "ping"), { message: SUB_USER_TEXT[LOGIN_REQUIRED] });
    assert.equal(fake.seen.some((s) => s.url.includes("/v1/messages")), false, "nothing reached the provider while logged out");

    // A token arrives; the same process answers.
    relay.accept(hand(1, "on", "off"));
    assert.equal((await m.send("p", id, "ping")).text, "pong");
    assert.equal(starts, 1, "recovered in the same process");
    assert.equal(lastAuth("/v1/messages"), `Bearer ${REAL_A}`);

    // A tool call runs once and the answer follows.
    fake.set({ chat: "tool" });
    const before = fake.seen.length;
    assert.equal((await m.send("p", id, "read the file")).text, "pong");
    assert.ok(fake.seen.length - before >= 2, "tool_use then tool_result: two model calls");
    fake.set({ chat: "ok" });

    // An expired token.
    relay.accept(hand(2, "expired", "off"));
    await assert.rejects(m.send("p", id, "ping"), { message: SUB_USER_TEXT[TOKEN_EXPIRED] });
    relay.accept(hand(3, "on", "off"));
    assert.equal((await m.send("p", id, "ping")).text, "pong");

    // Switching to the other provider: told to log in until its token comes.
    await m.setModel("p", id, `openai-codex/${codex.id}`);
    await assert.rejects(m.send("p", id, "ping"), { message: SUB_USER_TEXT[LOGIN_REQUIRED] });
    relay.accept(hand(4, "on", "on"));
    assert.equal((await m.send("p", id, "ping")).text, "pong");
    const codexCall = fake.seen.filter((s) => s.url.includes("/codex/responses")).at(-1)!;
    assert.equal(codexCall.headers.authorization, `Bearer ${REAL_C}`);
    assert.equal(codexCall.headers["chatgpt-account-id"], "acct-REAL");

    // The real tokens are in no file of the run copy or the session folder.
    for (const f of [...allFiles(local), ...allFiles(nfs), ...allFiles(logs)]) {
      if (statSync(f).size > 20_000_000) continue;
      const text = readFileSync(f, "utf8");
      for (const s of [REAL_A, REAL_C]) assert.equal(text.includes(s), false, `${f} holds a real token`);
    }
    assert.equal(starts, 1, "history, logged-out send, recovery, tool, expiry and the model switch all ran in one process");
  } finally {
    await m.stop();
    await relay.close();
    fake.close();
  }
});

test("F6: a profile whose Pi settings set an HTTP proxy still reaches the relay on 127.0.0.1 directly; the proxy gets nothing", { skip: !cli, timeout: 120_000 }, async () => {
  const proxied: string[] = [];
  const proxy = http.createServer((q, s) => { proxied.push(`${q.method} ${q.url}`); s.writeHead(502).end(); });
  proxy.on("connect", (q, sock) => { proxied.push(`CONNECT ${q.url}`); sock.end("HTTP/1.1 502 Bad Gateway\r\n\r\n"); });
  await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r));
  const fake = await startFakeProvider();
  const relay = createRelay({ upstreams: { anthropic: `${fake.url}/api.anthropic.com/v1/messages?beta=true`, "openai-codex": `${fake.url}/chatgpt.com/backend-api/codex/responses` } });
  const anth = (await loadCatalog(runtimeDir, "anthropic"))![0]!;
  const base = path.join(root, "proxy"), nfs = path.join(base, "nfs"), logs = path.join(base, "logs");
  const p = paths(nfs, logs), agent = path.join(p.profileDir("px"), "agent");
  mkdirSync(agent, { recursive: true });
  writeFileSync(path.join(p.profileDir("px"), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.5.2", model: `anthropic/${anth.id}`, subscriptionRefs: [`anthropic/${anth.id}`] }));
  writeFileSync(path.join(agent, "models.json"), JSON.stringify({ providers: { anthropic: { models: [{ id: anth.id }] } } }));
  writeFileSync(path.join(agent, "settings.json"), JSON.stringify({ httpProxy: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}` }));
  const m = new SessionManager({ nfsRoot: nfs, logRoot: logs, serverId: "s1", addr: "s1:1", maxActive: 5, extraPathRoots: [], localRunDir: path.join(base, "local"), adapters: { pi: piAdapter }, cliPathFor: () => cli!, relay });
  try {
    await m.start();
    const { id } = await m.create({ profile: "px", owner: "u" });
    relay.accept(hand(1, "on", "off"));
    const r = await m.send("px", id, "ping").catch((x: Error) => ({ text: `${x.message}; the proxy saw ${JSON.stringify(proxied)}` }));
    assert.equal(r.text, "pong");
    assert.ok(fake.seen.some((s) => s.url.includes("/v1/messages")), "the relay passed the call on");
    assert.deepEqual(proxied, [], "the relay call went to the proxy");
  } finally {
    await m.stop();
    await relay.close();
    fake.close();
    proxy.close();
  }
});
