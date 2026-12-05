import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { startFakeProvider } from "../fixtures/subscription/fake-provider.mjs";

const OFFLINE = new URL("../fixtures/subscription/offline.mjs", import.meta.url);
const fake = await startFakeProvider();
after(() => fake.close());

function run(script: string, env: Record<string, string> = {}): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const c = spawn(process.execPath, ["--import", OFFLINE.href, "-e", script], { env: { ...process.env, ...env } });
    let out = "";
    c.stdout.on("data", (d) => (out += d));
    c.stderr.on("data", (d) => (out += d));
    c.on("close", (code) => resolve({ code, out }));
  });
}

const CONNECT = `require("node:net").connect(80, "192.0.2.1").on("error", (e) => console.log(e.code)).on("connect", () => console.log("CONNECTED"));`;

test("a connection outside 127.0.0.1 is cut", async () => {
  const r = await run(CONNECT);
  assert.equal(r.out.trim(), "EGUARD");
});

test("a grandchild with its own env is cut too", async () => {
  const script = `const { spawn } = require("node:child_process");
    const c = spawn(process.execPath, ["-e", ${JSON.stringify(CONNECT)}], { env: { PATH: process.env.PATH } });
    c.stdout.on("data", (d) => process.stdout.write(d)); c.stderr.on("data", (d) => process.stdout.write(d));`;
  const r = await run(script);
  assert.equal(r.out.trim(), "EGUARD");
});

test("provider hosts are served by the fake provider: fetch, and https.request in three call shapes", async () => {
  fake.seen.length = 0;
  const script = `const https = require("node:https");
    const call = (...a) => new Promise((res, rej) => { const r = https.request(...a, (resp) => { resp.resume(); resp.on("end", res); }); r.on("error", rej); r.end("{}"); });
    (async () => {
      await fetch("https://platform.claude.com/v1/oauth/token", { method: "POST" });
      const h = { "content-type": "application/json" };
      await call(new URL("https://api.anthropic.com/v1/messages?beta=true"), { method: "POST", headers: h });
      await call("https://api.anthropic.com/v1/messages?x=1", { method: "POST", headers: h });
      await call({ hostname: "chatgpt.com", path: "/backend-api/codex/responses", method: "POST", headers: h });
      await call(new URL("https://api.anthropic.com/v1/messages"), { method: "POST", headers: h, agent: new https.Agent() });
    })().catch((e) => { console.log("ERR", e.code, e.message); process.exit(1); });`;
  const r = await run(script, { FAKE_PROVIDER_URL: fake.url });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(fake.seen.map((s) => s.url), [
    "/platform.claude.com/v1/oauth/token", "/api.anthropic.com/v1/messages?beta=true", "/api.anthropic.com/v1/messages?x=1",
    "/chatgpt.com/backend-api/codex/responses", "/api.anthropic.com/v1/messages",
  ]);
});

test("a FAKE_PROVIDER_URL that is not 127.0.0.1 stops the process", async () => {
  const r = await run("", { FAKE_PROVIDER_URL: "http://example.com" });
  assert.notEqual(r.code, 0);
});

test("no code under src/ or tools/ reads FAKE_PROVIDER_URL", () => {
  const hits: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules") continue;
      const f = join(dir, name);
      if (statSync(f).isDirectory()) walk(f);
      else if (readFileSync(f, "utf8").includes("FAKE_PROVIDER_URL")) hits.push(f);
    }
  };
  walk(new URL("../../src", import.meta.url).pathname.replace(/^\/(\w:)/, "$1"));
  walk(new URL("../../tools", import.meta.url).pathname.replace(/^\/(\w:)/, "$1"));
  assert.deepEqual(hits, []);
});
