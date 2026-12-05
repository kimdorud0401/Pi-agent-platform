import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import { paths } from "../../src/shared/paths.ts";
import { stateOf, subscriptionStore, SUB_FILE_ERROR } from "../../src/gateway/subscription-store.ts";

const root = await mkdtemp(join(tmpdir(), "sub-store-"));
after(() => rm(root, { recursive: true, force: true }));
let n = 0;
const fresh = () => { const p = paths(join(root, String(n++)), join(root, "logs")); return { p, s: subscriptionStore(p) }; };
const LOGIN = { gen: 1, access: "a", refresh: "r", expires: 9e12 };

test("no file: read is null, an update without a write creates nothing", async () => {
  const { p, s } = fresh();
  assert.equal(await s.read(), null);
  assert.equal(await s.update("anthropic", async (cur) => ({ result: cur })), undefined);
  assert.ok(!existsSync(s.file));
  assert.ok(!existsSync(p.authDir) || readdirSync(p.authDir).length === 0);
});

test("a write gets a rising rev, keeps other entries and unknown keys, 0600, no temp file", async () => {
  const { p, s } = fresh();
  await mkdir(p.authDir, { recursive: true });
  await writeFile(s.file, JSON.stringify({ "openai-codex": { gen: 2, rev: 5 }, future: { gen: 0, rev: 0 } }));
  const t0 = Date.now();
  await s.update("anthropic", async () => ({ write: LOGIN, result: 0 }));
  const one = (await s.read())!.anthropic!;
  assert.deepEqual({ ...one, rev: 0 }, { ...LOGIN, rev: 0 });
  assert.ok(one.rev >= t0, "rev is time-based (nextRev)");
  await s.update("anthropic", async () => ({ write: LOGIN, result: 0 }));
  const all = JSON.parse(readFileSync(s.file, "utf8"));
  assert.ok(all.anthropic.rev > one.rev);
  assert.deepEqual(all["openai-codex"], { gen: 2, rev: 5 });
  assert.deepEqual(all.future, { gen: 0, rev: 0 });
  assert.deepEqual(readdirSync(p.authDir), ["subscriptions.json"]);
  if (process.platform !== "win32") assert.equal(statSync(s.file).mode & 0o777, 0o600);
  assert.equal(stateOf(all.anthropic), "ok");
  assert.equal(stateOf({ gen: 1, rev: 1 }), "none");
  assert.equal(stateOf({ gen: 1, rev: 1, expired: true }), "expired");
  assert.equal(stateOf(undefined), "none");
});

test("a corrupt file fails read and update with 503 and keeps its bytes", async () => {
  for (const bad of ["{", "null", "[]", '{"anthropic":1}', '{"anthropic":{"gen":"x","rev":0}}', '{"anthropic":{"gen":0,"rev":0,"access":""}}']) {
    const { p, s } = fresh();
    await mkdir(p.authDir, { recursive: true });
    await writeFile(s.file, bad);
    const is503 = (e: any) => e.statusCode === 503 && e.message === SUB_FILE_ERROR;
    await assert.rejects(s.read(), is503, bad);
    await assert.rejects(s.update("anthropic", async () => ({ write: LOGIN, result: 0 })), is503, bad);
    assert.equal(readFileSync(s.file, "utf8"), bad);
  }
});

test("two Node processes updating at once both land", async () => {
  const { p, s } = fresh();
  await mkdir(p.authDir, { recursive: true });
  const mod = pathToFileURL(join(import.meta.dirname, "../../src/gateway/subscription-store.ts")).href;
  const pmod = pathToFileURL(join(import.meta.dirname, "../../src/shared/paths.ts")).href;
  const nfs = JSON.stringify(join(p.authDir, "..", ".."));
  const code = (id: string) => `const { subscriptionStore } = await import(${JSON.stringify(mod)}); const { paths } = await import(${JSON.stringify(pmod)});
    const s = subscriptionStore(paths(${nfs}, "x"));
    await s.update(${JSON.stringify(id)}, async (cur) => { await new Promise((r) => setTimeout(r, 200)); return { write: { gen: (cur?.gen ?? 0) + 1 }, result: 0 }; });`;
  const run = (id: string) => new Promise<number>((res) => spawn(process.execPath, ["--input-type=module", "-e", code(id)], { stdio: "inherit" }).on("exit", (c) => res(c ?? 1)));
  assert.deepEqual(await Promise.all([run("anthropic"), run("anthropic")]), [0, 0]);
  assert.equal((await s.read())!.anthropic?.gen, 2); // the second read the first one's write under the lock
});

test("a lock held past waitMs makes update fail with 503", async () => {
  const { p, s } = fresh();
  await mkdir(p.authDir, { recursive: true });
  await mkdir(`${s.file}.lock`); // another gateway holds it
  const release = new Promise((r) => setTimeout(r, 300)).then(() => rmdir(`${s.file}.lock`));
  await assert.rejects(s.update("anthropic", async () => ({ write: LOGIN, result: 0 }), 50), (e: any) => e.statusCode === 503);
  await release;
  assert.ok(!existsSync(s.file));
});

test("A4: an entry is exactly logged in, expired or logged out; any other shape is a corrupt file", async () => {
  const bads = [
    { anthropic: { gen: 1, rev: 1, access: "a", expires: 9e12 } }, // no refresh: a refresh would send "" and erase a live token
    { anthropic: { gen: 1, rev: 1, access: "a", refresh: 5, expires: 9e12 } },
    { anthropic: { gen: 1, rev: 1, access: "a", refresh: "r" } },
    { anthropic: { gen: 1, rev: 1, access: "a", refresh: "r", expires: "9e12" } },
    { anthropic: { gen: 1, rev: 1, access: "a", refresh: "r", expires: null } },
    { "openai-codex": { gen: 1, rev: 1, access: "a", refresh: "r", expires: 9e12 } }, // no accountId
    { anthropic: { gen: 1, rev: 1, access: "a", refresh: "r", expires: 9e12, expired: true } },
    { anthropic: { gen: 1, rev: 1, expired: false } },
    { anthropic: { gen: 1, rev: 1, refresh: "r" } },
    { anthropic: { gen: 1, rev: 1, expires: 9e12 } },
    { anthropic: { gen: 1, rev: 1, access: "a", refresh: "r", expires: 9e12, loggedInAt: 7 } },
    { anthropic: { gen: 1, rev: 1, access: "a\nb", refresh: "r", expires: 9e12 } },
  ];
  for (const bad of bads.map((b) => JSON.stringify(b))) {
    const { p, s } = fresh();
    await mkdir(p.authDir, { recursive: true });
    await writeFile(s.file, bad);
    const is503 = (e: any) => e.statusCode === 503 && e.message === SUB_FILE_ERROR;
    await assert.rejects(s.read(), is503, bad);
    await assert.rejects(s.update("anthropic", async () => ({ write: LOGIN, result: 0 })), is503, bad);
    assert.equal(readFileSync(s.file, "utf8"), bad);
  }
  const goods = [
    { anthropic: { gen: 1, rev: 1, access: "a", refresh: "r", expires: 9e12 }, "openai-codex": { gen: 1, rev: 1, access: "a", refresh: "", expires: 1, accountId: "x", loggedInAt: "2026-12-05T00:00:00.000Z" } },
    { anthropic: { gen: 1, rev: 1, expired: true }, "openai-codex": { gen: 0, rev: 0 } },
  ];
  for (const good of goods) {
    const { p, s } = fresh();
    await mkdir(p.authDir, { recursive: true });
    await writeFile(s.file, JSON.stringify(good));
    assert.deepEqual(await s.read(), good);
  }
});
