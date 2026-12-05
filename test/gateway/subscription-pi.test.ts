import assert from "node:assert/strict";
import { test, after } from "node:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { paths } from "../../src/shared/paths.ts";
import { callPi, compareVersions, installedRuntimes, loadCatalog, loadOAuth, validCred } from "../../src/gateway/subscription-pi.ts";

// One stub for the whole file; tests change what it answers. callPi wraps whatever fetch is here the first time it runs.
let answers: Record<string, number> = {};
globalThis.fetch = async (input) => new Response("{}", { status: answers[String(input)] ?? 200 });

const root = await mkdtemp(join(tmpdir(), "sub-pi-"));
after(() => rm(root, { recursive: true, force: true }));
const P = paths(root, join(root, "logs"));
const CLI = "node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js";

test("compareVersions is numeric and puts custom names first", () => {
  assert.deepEqual(["1.5.2", "1.10.0", "custom", "1.9"].sort(compareVersions), ["custom", "1.5.2", "1.9", "1.10.0"]);
});

test("installedRuntimes lists only folders with cli.js, lowest first", async () => {
  assert.deepEqual(await installedRuntimes(P), []);
  for (const [v, cli] of [["1.5.2", true], ["1.10.0", true], ["2.0.0", false], ["1.5.2.tmp-123", false]] as const) {
    await mkdir(join(P.runtime("pi", v), CLI, ".."), { recursive: true });
    if (cli) await writeFile(join(P.runtime("pi", v), CLI), "");
  }
  assert.deepEqual(await installedRuntimes(P), ["1.5.2", "1.10.0"]);
});

test("loadOAuth and loadCatalog return null for a folder without pi", async () => {
  const empty = await mkdtemp(join(root, "empty-"));
  assert.equal(await loadOAuth(empty, "anthropic"), null);
  assert.equal(await loadCatalog(empty, "anthropic"), null);
});

test("callPi keeps the statuses of its own requests and drops the error", async () => {
  answers = { "https://x/1": 503, "https://x/2": 401 };
  const r = await callPi(async () => { await fetch("https://x/1"); await fetch("https://x/2"); throw new Error("x sk-ant-oat01-SECRET"); });
  assert.deepEqual(r, { ok: false, statuses: [503, 401] });
  assert.ok(!JSON.stringify(r).includes("SECRET"));
  await fetch("https://x/1"); // outside any callPi
  const next = await callPi(async () => { await fetch("https://x/2"); return "v"; });
  assert.deepEqual(next, { ok: true, value: "v" });
  const again = await callPi(async () => { throw new Error("e"); });
  assert.deepEqual(again, { ok: false, statuses: [] });
});

test("two callPi at once do not see each other's statuses", async () => {
  answers = { "https://x/a": 400, "https://x/b": 401 };
  const gap = () => new Promise((r) => setTimeout(r, 20));
  const [a, b] = await Promise.all([
    callPi(async () => { await fetch("https://x/a"); await gap(); await fetch("https://x/a"); throw 1; }),
    callPi(async () => { await gap(); await fetch("https://x/b"); throw 1; }),
  ]);
  assert.deepEqual(a, { ok: false, statuses: [400, 400] });
  assert.deepEqual(b, { ok: false, statuses: [401] });
});

test("validCred checks each of the four conditions", () => {
  const now = 1000;
  const good = { access: "a", refresh: "r", expires: 2000 };
  assert.equal(validCred("anthropic", good, now), true);
  assert.equal(validCred("anthropic", { ...good, refresh: "" }, now), true); // an empty refresh token is still a string
  for (const bad of [{ ...good, access: "" }, { ...good, access: 1 }, { ...good, expires: 1000 }, { ...good, expires: NaN }, { ...good, expires: "9" }, { ...good, refresh: undefined }, null, "x"]) {
    assert.equal(validCred("anthropic", bad, now), false, JSON.stringify(bad));
  }
  assert.equal(validCred("openai-codex", good, now), false);
  assert.equal(validCred("openai-codex", { ...good, accountId: "" }, now), false);
  assert.equal(validCred("openai-codex", { ...good, accountId: "acct" }, now), true);
});
