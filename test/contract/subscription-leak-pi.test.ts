// The whole path with real Pi (needs env PI_CLI): gateway login and refresh through pi-ai, hand-off, agent server, relay, the fake provider.
// Afterwards no access token, refresh token, pasted code, login URL or hand-off value is anywhere the system wrote or answered.
import "../fixtures/subscription/offline.mjs";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { createRelay } from "../../src/agent-server/subscription-relay.ts";
import { loadCatalog } from "../../src/gateway/subscription-pi.ts";
import { LOGIN_REQUIRED, SUB_USER_TEXT } from "../../src/shared/subscription.ts";
import { startFakeProvider } from "../fixtures/subscription/fake-provider.mjs";
import { addProfile, mkEnv, sleep } from "../gateway/env.ts";

const cli = process.env.PI_CLI;
const runtimeDir = cli ? cli.slice(0, cli.indexOf("node_modules")) : "";
const t0 = Date.now();
// The OS temp folder as this process and its children see it (Windows passes TEMP and TMP on to pi): a private one, swept whole.
// A walk of the shared one took over two minutes here; its new top-level entries are still swept, for anything that ignores the variables.
const osTmp = tmpdir();
const tmpBefore = new Set(readdirSync(osTmp));
const privateTmp = mkdtempSync(path.join(osTmp, "leak-tmp-"));
process.env.TEMP = process.env.TMP = process.env.TMPDIR = privateTmp;
const guardLog = path.join(osTmp, `leak-guard-${process.pid}.log`);
process.env.GUARD_LOG = guardLog;
after(() => { const blocked = existsSync(guardLog) ? readFileSync(guardLog, "utf8") : ""; rmSync(guardLog, { force: true }); rmSync(privateTmp, { recursive: true, force: true }); assert.equal(blocked, "", "a connection left 127.0.0.1"); });

// Everything the processes print: Fastify logs go to the streams below; anything else would come through stdout, stderr or a stray rejection.
const logLines: string[] = [];
const stream = { write: (l: string) => void logLines.push(l) };
const stderrWrite = process.stderr.write.bind(process.stderr), stdoutWrite = process.stdout.write.bind(process.stdout);
process.stderr.write = ((c: any, ...a: any[]) => { logLines.push(String(c)); return stderrWrite(c, ...a); }) as typeof process.stderr.write;
process.stdout.write = ((c: any, ...a: any[]) => { logLines.push(String(c)); return stdoutWrite(c, ...a); }) as typeof process.stdout.write;
const stray: unknown[] = [];
process.on("unhandledRejection", (e) => void stray.push(e));

// One fetch stub for the gateway's pi-ai calls: the four provider hosts go to the fake provider. callPi wraps it on its first run.
let fakeUrl = "";
let hold: { reached(): void; until: Promise<void> } | null = null; // holds the next token request, then fails it with the refresh token echoed
const realFetch = globalThis.fetch;
const TOKEN_HOSTS = ["platform.claude.com", "auth.openai.com", "api.anthropic.com", "chatgpt.com"];
globalThis.fetch = async (input, init) => {
  const u = new URL(input instanceof Request ? input.url : String(input));
  if (!TOKEN_HOSTS.includes(u.hostname)) return realFetch(input, init);
  if (hold && u.pathname.endsWith("/oauth/token")) {
    const h = hold; hold = null;
    h.reached();
    await h.until;
    const body = String(init?.body ?? "");
    const echo = /refresh_token[=":]+([^&"]+)/.exec(body)?.[1] ?? "";
    return new Response(JSON.stringify({ error: "server_error", echo: decodeURIComponent(echo) }), { status: 503 });
  }
  return realFetch(`${fakeUrl}/${u.hostname}${u.pathname}${u.search}`, init);
};

const allFiles = (d: string): string[] => existsSync(d)
  ? readdirSync(d, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)) : [];

test("no secret leaves the credential file: login, refresh, chat, logout and the failure shapes, end to end", { skip: !cli, timeout: 600_000 }, async () => {
  const fake = await startFakeProvider();
  fakeUrl = fake.url;
  const relayLog: string[] = [];
  const relay = createRelay({ upstreams: { anthropic: `${fake.url}/api.anthropic.com/v1/messages?beta=true`, "openai-codex": `${fake.url}/chatgpt.com/backend-api/codex/responses` }, log: (m) => relayLog.push(m) });
  // The hand-off values the agent server received and the dummy tokens it gave out.
  const handoffs: string[] = [], dummies: string[] = [];
  const accept = relay.accept, register = relay.register;
  relay.accept = (v) => { handoffs.push(v); accept(v); };
  relay.register = async (id) => { const r = await register(id); dummies.push(r.token); return r; };
  let shift = 0; // moves the gateway's clock so a token falls under the 75-minute refresh line
  const e = await mkEnv({ maxActive: [5], relay: () => relay, cli, agentLogger: { level: "trace", stream },
    gw: { logger: { level: "trace", stream }, _subscription: { runtimeDir, now: () => Date.now() + shift } } });
  const admin = (await e.keys.issue({ subject: "root2", profiles: ["sub"], admin: true })).key;

  const answers: string[] = [];
  const startAnswers: { text: string; url: string; userCode?: string }[] = []; // each may hold only its own URL and user code
  const call = async (method: string, url: string, body?: unknown) => { const r = await e.call(method, url, admin, body); answers.push(JSON.stringify(r.headers), r.text); return r; };
  const state = async (id: string) => (await call("GET", "/v1/admin/subscriptions")).json.providers.find((p: any) => p.id === id);
  const fileEntry = (id: string) => JSON.parse(readFileSync(path.join(e.p.authDir, "subscriptions.json"), "utf8"))[id];
  const pasted: string[] = [], urls: string[] = [];
  const start = async (id: string) => {
    const r = await e.call("POST", `/v1/admin/subscriptions/${id}/login`, admin);
    assert.equal(r.status, 200, r.text);
    startAnswers.push({ text: JSON.stringify(r.headers) + r.text, url: r.json.url, ...(r.json.userCode ? { userCode: r.json.userCode } : {}) });
    urls.push(r.json.url);
    return r.json;
  };
  const loginAnthropic = async () => {
    const s = await start("anthropic");
    const code = `PASTED-${Math.random().toString(36).slice(2)}-${pasted.length}`;
    pasted.push(code);
    return call("POST", "/v1/admin/subscriptions/anthropic/login/code", { attempt: s.attempt, code: `${code}#${new URL(s.url).searchParams.get("state")}` });
  };
  const loginCodex = async () => {
    const s = await start("openai-codex");
    for (let i = 0; i < 100; i++) {
      const a = (await call("GET", `/v1/admin/subscriptions?attempt=${s.attempt}`)).json.providers.find((p: any) => p.id === "openai-codex").attempt;
      if (a.status !== "pending") return a;
      await sleep(50);
    }
    throw new Error("device login never ended");
  };

  const anth = (await loadCatalog(runtimeDir, "anthropic"))![0]!.id, codex = (await loadCatalog(runtimeDir, "openai-codex"))![0]!.id;
  addProfile(e, "sub", { runtimeVersion: "1.5.2" });
  // Every model change answers 200. reached: the fake provider got a call on the chat endpoint of the model's provider during this send.
  let current = "";
  const chat = async (sid: string, model?: string) => {
    if (model) { assert.equal((await call("PUT", `/v1/sessions/sub/${sid}/model`, { model })).status, 200, model); current = model; }
    const at = fake.seen.length;
    const r = await call("POST", `/v1/sessions/sub/${sid}/messages`, { message: "ping" });
    const path_ = current.startsWith("openai-codex/") ? "/chatgpt.com/backend-api/codex/responses" : "/api.anthropic.com/v1/messages";
    return Object.assign(r, { reached: fake.seen.slice(at).some((s) => s.url.split("?")[0] === path_), other: fake.seen.slice(at).some((s) => /\/(v1\/messages|codex\/responses)/.test(s.url) && s.url.split("?")[0] !== path_) });
  };
  const answered = (r: { json?: any; reached: boolean; other: boolean }, what: string) => assert.deepEqual([r.json?.text, r.reached, r.other], ["pong", true, false], what);

  try {
    // Logins, a profile with one model of each, a chat with each.
    assert.equal((await loginAnthropic()).status, 200);
    assert.equal((await loginCodex()).status, "done");
    assert.equal((await call("PUT", "/v1/admin/profiles/sub/models", { refs: [`anthropic/${anth}`, `openai-codex/${codex}`], default: `anthropic/${anth}` })).status, 200);
    const sid = (await call("POST", "/v1/sessions", { profile: "sub" })).json.id as string;
    current = `anthropic/${anth}`;
    answered(await chat(sid), "the default anthropic model");
    answered(await chat(sid, `openai-codex/${codex}`), "the codex model");
    // Positive control: the walker sees the live tokens where they belong.
    const live = fileEntry("anthropic").access as string;
    assert.ok(allFiles(e.root).some((f) => f.endsWith("subscriptions.json") && readFileSync(f, "utf8").includes(live)));
    assert.ok(allFiles(e.root).some((f) => f.endsWith("auth.json") && dummies.some((d) => readFileSync(f, "utf8").includes(d))), "the dummy token is in the run copy");

    // Failure shapes at the token endpoints, on login and on refresh.
    for (const mode of ["no_access", "no_refresh", "no_account", "bad_json", "echo", "503_quoting_401"] as const) {
      const before = { a: fileEntry("anthropic"), c: fileEntry("openai-codex") };
      fake.set({ token: mode });
      await loginAnthropic();
      await loginCodex();
      if (mode !== "no_account") assert.deepEqual(fileEntry("anthropic"), before.a, `${mode}: the anthropic login stays`);
      assert.deepEqual(fileEntry("openai-codex"), before.c, `${mode}: the codex login stays`);
      shift = 7 * 3_600_000; // anthropic under 75 minutes: the next send refreshes (codex tokens last 60 minutes and always refresh)
      await chat(sid, `anthropic/${anth}`);
      await chat(sid, `openai-codex/${codex}`);
      shift = 0;
      fake.set({ token: "ok" });
      // Only the 400 that echoes the refresh token is a rejection; every other shape leaves the login. Log in again after it.
      for (const id of ["anthropic", "openai-codex"]) assert.equal((await state(id)).state, mode === "echo" ? "expired" : "ok", `${mode} ${id}`);
      if (mode === "echo") { await loginAnthropic(); await loginCodex(); }
    }

    // A refresh whose request was dropped, then failed with the refresh token echoed.
    let reached!: () => void, release!: () => void;
    const at = new Promise<void>((r) => (reached = r));
    hold = { reached: () => reached(), until: new Promise<void>((r) => (release = r)) };
    shift = 7 * 3_600_000;
    await call("PUT", `/v1/sessions/sub/${sid}/model`, { model: `anthropic/${anth}` });
    const req = http.request({ host: "127.0.0.1", port: e.port, method: "POST", path: `/v1/sessions/sub/${sid}/messages`, headers: { authorization: `Bearer ${admin}`, "content-type": "application/json" } });
    req.on("error", () => {});
    req.end(JSON.stringify({ message: "ping" }));
    await at;
    req.destroy();
    release();
    await sleep(500);
    shift = 0;
    assert.equal((await state("anthropic")).state, "ok", "a failed refresh leaves the login");

    // Failing model answers: 401, 500 and one that echoes the bearer in its body and headers.
    for (const c of ["401", "500", "echo"] as const) {
      fake.set({ chat: c });
      for (const m of [`anthropic/${anth}`, `openai-codex/${codex}`]) {
        const r = await chat(sid, m);
        assert.deepEqual([r.reached, r.other, r.json?.text === "pong"], [true, false, false], `${c} ${m}`);
      }
    }
    fake.set({ chat: "ok" });

    // A rejected refresh: expired, and the chat asks for a login.
    fake.set({ token: "401" });
    shift = 7 * 3_600_000;
    const told = await chat(sid, `anthropic/${anth}`);
    shift = 0;
    fake.set({ token: "ok" });
    assert.equal((await state("anthropic")).state, "expired");
    assert.ok(told.text.includes(SUB_USER_TEXT[LOGIN_REQUIRED]!), told.text);

    // Log in again, answer, log out of both, told again.
    await loginAnthropic();
    answered(await chat(sid, `anthropic/${anth}`), "anthropic after a new login");
    for (const id of ["anthropic", "openai-codex"]) assert.equal((await call("DELETE", `/v1/admin/subscriptions/${id}/login`, { logout: true })).status, 200);
    assert.ok((await chat(sid, `anthropic/${anth}`)).text.includes(SUB_USER_TEXT[LOGIN_REQUIRED]!));
    assert.ok((await chat(sid, `openai-codex/${codex}`)).text.includes(SUB_USER_TEXT[LOGIN_REQUIRED]!));

    // The secrets. "a.b.c" (the codex token without an account id) is too short to search for; it was never stored (asserted above).
    const states = urls.map((u) => new URL(u).searchParams.get("state")).filter((s): s is string => !!s);
    const secrets = [...new Set([...fake.secrets.filter((s) => s.length > 8), ...pasted, ...urls, ...states, ...handoffs, ...fake.userCodes])];
    assert.ok(fake.secrets.length >= 10 && pasted.length >= 7 && handoffs.length >= 10 && dummies.length >= 1 && fake.userCodes.length >= 7, JSON.stringify([fake.secrets.length, pasted.length, handoffs.length, dummies.length, fake.userCodes.length]));
    assert.equal(new Set(startAnswers.map((s) => s.userCode).filter(Boolean)).size, fake.userCodes.length, "each OpenAI start answered its own user code");
    const found: string[] = [];
    const look = (where: string, text: string, list: string[]) => { for (const s of list) if (text.includes(s)) found.push(`${where}: ${s.slice(0, 12)}…`); };
    const sweep = (label: string) => {
      const credFile = path.join(e.p.authDir, "subscriptions.json");
      const newTmp = [privateTmp, ...readdirSync(osTmp).filter((n) => !tmpBefore.has(n)).map((n) => path.join(osTmp, n))].filter((d) => d !== e.root);
      for (const f of new Set([...allFiles(e.root), ...newTmp.flatMap((d) => { try { return statSync(d).isDirectory() ? allFiles(d) : [d]; } catch { return []; } })])) {
        if (f === credFile) continue;
        let st; try { st = statSync(f); } catch { continue; }
        if (st.mtimeMs < t0 - 1000 || st.size > 50_000_000) continue;
        const text = readFileSync(f, "latin1");
        look(`${label} ${path.relative(e.root, f)}`, text, secrets);
        // The dummy token may sit only in a run copy's auth.json.
        if (!(path.basename(f) === "auth.json" && f.includes(`${path.sep}local`))) look(`${label} ${path.relative(e.root, f)}`, text, dummies);
      }
      look(`${label} log`, logLines.join("") + relayLog.join("\n"), [...secrets, ...dummies]);
      look(`${label} answer`, answers.join("\n"), [...secrets, ...dummies]);
      // A login-start answer holds its own URL (with its state) and its own user code, nothing else: not another attempt's.
      for (const s of startAnswers) {
        const own = new Set([s.url, new URL(s.url).searchParams.get("state"), s.userCode].filter(Boolean));
        look(`${label} start answer`, s.text, [...secrets.filter((x) => !own.has(x)), ...dummies]);
      }
    };
    sweep("running");
    assert.ok(logLines.length > 50, "the loggers wrote");
    await e.agents[0]!.mgr.stop();
    sweep("stopped");
    assert.deepEqual(found, []);
    assert.deepEqual(stray, [], "no unhandled rejection");
    // The audit log holds the four events (its files were swept above, and its entries are searched here too).
    const audit = await e.auditLines();
    look("audit", JSON.stringify(audit), [...secrets, ...dummies]);
    assert.deepEqual(found, []);
    assert.deepEqual([...new Set(audit.map((a: any) => a.event).filter((x: string) => x?.startsWith("subscription_")))].sort(),
      ["subscription_login", "subscription_login_failed", "subscription_login_start", "subscription_logout"]);
  } finally {
    process.stderr.write = stderrWrite;
    process.stdout.write = stdoutWrite;
    await relay.close();
    fake.close();
  }
});
