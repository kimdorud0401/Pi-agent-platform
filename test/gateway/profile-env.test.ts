// The admin endpoints for profile env, run paths and secrets, the secrets file, and the hand-off header on message and history requests.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { test } from "node:test";
import { createOps, type OpCtx } from "../../src/gateway/ops.ts";
import { REVISIONS_KEY } from "../../src/gateway/profile-env.ts";
import { groupStore } from "../../src/gateway/session-groups.ts";
import { decodeSecrets, encodeSecrets, SECRETS_HEADER, SECRETS_MAX, SECRETS_REV_HEADER } from "../../src/shared/profile-env.ts";
import { encodeHandoff, HANDOFF_HEADER, HANDOFF_MAX, type Handoff } from "../../src/shared/subscription.ts";
import { addProfile, mkEnv, sseEvents, TOKEN } from "./env.ts";

const SECRET = "ghp-made-up-gateway-secret-91c2";
const abs = (...p: string[]) => path.resolve(path.sep, ...p);
const env = async (opts: Parameters<typeof mkEnv>[0] = {}) => {
  const e = await mkEnv(opts);
  await e.users.put("root", { admin: true });
  const secretsFile = path.join(e.p.authDir, "profile-secrets.json");
  const pj = (name = "p1") => JSON.parse(readFileSync(path.join(e.p.profileDir(name), "profile.json"), "utf8"));
  return { ...e, secretsFile, pj };
};
// The secrets file without its revisions.
const entries = (file: string) => { const { [REVISIONS_KEY]: _r, ...rest } = JSON.parse(readFileSync(file, "utf8")); return rest; };
const files = (d: string): string[] => (existsSync(d) ? readdirSync(d, { recursive: true }).map((f) => path.join(d, String(f))).filter((f) => statSync(f).isFile()) : []);

test("admin only: a non-admin key gets 403, no key 401, on all five endpoints", async () => {
  const e = await env();
  const routes = [["PUT", "/v1/admin/profiles/p1/env", { env: {}, pathDirs: [] }], ["GET", "/v1/admin/profiles/p1/secrets"],
    ["PUT", "/v1/admin/profiles/p1/secrets/GH_TOKEN", { value: SECRET }], ["DELETE", "/v1/admin/profiles/p1/secrets/GH_TOKEN"], ["DELETE", "/v1/admin/profiles/p1/secrets"]] as const;
  for (const [m, url, body] of routes) {
    assert.equal((await e.call(m, url, e.k.alice, body)).status, 403, `${m} ${url}`);
    assert.equal((await e.call(m, url, undefined, body)).status, 401, `${m} ${url}`);
  }
  assert.equal(existsSync(e.secretsFile), false);
  assert.equal(e.pj().env, undefined);
});

test("PUT env: whole replace into profile.json; the rules answer 422 with the reason; empty removes the fields; 404 for an unknown profile", async () => {
  const e = await env();
  const body = { env: { HTTP_PROXY: "http://proxy:3128", LANG_X: "ko" }, pathDirs: [abs("opt", "tools", "bin")] };
  const r = await e.call("PUT", "/v1/admin/profiles/p1/env", e.k.admin, body);
  assert.deepEqual([r.status, r.json], [200, body]);
  assert.deepEqual([e.pj().env, e.pj().pathDirs, e.pj().model], [body.env, body.pathDirs, "internal/fake"]); // other fields kept
  const bad = async (b: object, status: number, re?: RegExp) => {
    const x = await e.call("PUT", "/v1/admin/profiles/p1/env", e.k.admin, b);
    assert.equal(x.status, status, JSON.stringify(b));
    if (re) assert.match(x.json.error, re);
  };
  await bad({ env: { LD_PRELOAD: "/x.so" }, pathDirs: [] }, 422, /^profile "p1": env name "LD_PRELOAD" is reserved: the server sets it or it can run code in every session$/);
  await bad({ env: { BASH_ENV: "/x" }, pathDirs: [] }, 422, /reserved/);
  await bad({ env: { lower: "x" }, pathDirs: [] }, 422, /must be 1-64 characters of A-Z, 0-9 and _/);
  await bad({ env: { "ghp-pasted-into-name": "x", OK_NAME: "y" }, pathDirs: [] }, 422);
  const refused = (await e.auditLines()).filter((a: any) => a.route === "/v1/admin/profiles/:name/env" && a.status === 422);
  assert.ok(refused.length >= 4);
  assert.ok(!JSON.stringify(refused).includes("ghp-pasted") && refused.some((a: any) => a.id === "OK_NAME")); // only names that pass the rule
  await bad({ env: { A: "a\nb" }, pathDirs: [] }, 422, /value of A must be a string of at most 4096 characters without line breaks or NUL/);
  await bad({ env: {}, pathDirs: ["rel/bin"] }, 422, /pathDirs items must be absolute paths/);
  await bad({ env: {}, pathDirs: [abs(`a${path.delimiter}b`)] }, 422, /path list separator/);
  await bad({ env: Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`V${i}`, "x"])), pathDirs: [] }, 400);
  await bad({ env: {}, pathDirs: Array.from({ length: 11 }, (_, i) => abs(`d${i}`)) }, 400);
  await bad({ env: {} }, 400);
  assert.deepEqual(e.pj().env, body.env); // nothing written by a refusal
  assert.equal((await e.call("PUT", "/v1/admin/profiles/nope/env", e.k.admin, { env: {}, pathDirs: [] })).status, 404);
  assert.equal((await e.call("PUT", "/v1/admin/profiles/p1/env", e.k.admin, { env: {}, pathDirs: [] })).status, 200);
  assert.equal("env" in e.pj() || "pathDirs" in e.pj(), false);
  // The whole-file editor cannot change them (their own screen keeps the "not also a secret" rule).
  const raw = await e.call("PUT", "/v1/admin/profiles/p1", e.k.admin, { profileJson: { ...e.pj(), env: { A: "1" } } });
  assert.deepEqual([raw.status, raw.json.error], [400, "modelRefs, subscriptionRefs, skills, extensions, mcpServers, mcpTools, piMcp, piMcpLocal, env and pathDirs are changed on their own screens"]);
});

test("secrets: names only ever leave; a name is plain or secret, never both; limits; delete; values absent from answers, audit, log, profile.json", async () => {
  const lines: string[] = [];
  const write = process.stdout.write.bind(process.stdout);
  (process.stdout as any).write = (c: any, ...rest: any[]) => { lines.push(String(c)); return write(c, ...rest); };
  try {
    const e = await env({ gw: { logger: true } });
    const answers: string[] = [];
    const call = async (m: string, url: string, body?: unknown) => { const r = await e.call(m, url, e.k.admin, body); answers.push(r.text); return r; };
    assert.deepEqual((await call("GET", "/v1/admin/profiles/p1/secrets")).json, { names: [] });
    assert.deepEqual((await call("PUT", "/v1/admin/profiles/p1/secrets/GH_TOKEN", { value: SECRET })).json, { names: ["GH_TOKEN"] });
    assert.deepEqual((await call("PUT", "/v1/admin/profiles/p1/secrets/API_KEY", { value: "k-made-up" })).json, { names: ["API_KEY", "GH_TOKEN"] });
    assert.deepEqual((await call("PUT", "/v1/admin/profiles/p1/secrets/GH_TOKEN", { value: `${SECRET}-2` })).json, { names: ["API_KEY", "GH_TOKEN"] }); // replace
    assert.deepEqual((await call("GET", "/v1/admin/profiles/p1/secrets")).json, { names: ["API_KEY", "GH_TOKEN"] });
    assert.deepEqual(entries(e.secretsFile), { p1: { GH_TOKEN: `${SECRET}-2`, API_KEY: "k-made-up" } });
    if (process.platform !== "win32") assert.equal(statSync(e.secretsFile).mode & 0o777, 0o600);
    // Not in both.
    const both = await call("PUT", "/v1/admin/profiles/p1/env", { env: { GH_TOKEN: "x" }, pathDirs: [] });
    assert.deepEqual([both.status, both.json.error], [409, "GH_TOKEN is already a secret environment variable of this profile"]);
    assert.equal((await call("PUT", "/v1/admin/profiles/p1/env", { env: { PLAIN_X: "1" }, pathDirs: [] })).status, 200);
    const both2 = await call("PUT", "/v1/admin/profiles/p1/secrets/PLAIN_X", { value: "v" });
    assert.deepEqual([both2.status, both2.json.error], [409, "PLAIN_X is already a plain environment variable of this profile"]);
    // Name and value rules, limits.
    const reserved = await call("PUT", "/v1/admin/profiles/p1/secrets/NODE_OPTIONS", { value: "--require x" });
    assert.deepEqual([reserved.status, reserved.json.error], [400, "variable name is reserved: the server sets it or it can run code in every session"]);
    assert.equal((await call("PUT", "/v1/admin/profiles/p1/secrets/lower", { value: "v" })).status, 400);
    assert.equal((await call("PUT", "/v1/admin/profiles/p1/secrets/A", { value: "a\nb" })).json.error, "value must be a string of at most 4096 characters without line breaks or NUL");
    assert.equal((await call("PUT", "/v1/admin/profiles/p1/secrets/A", { value: "x".repeat(4097) })).status, 400);
    assert.equal((await call("PUT", "/v1/admin/profiles/p1/secrets/A", {})).status, 400);
    assert.equal((await call("PUT", "/v1/admin/profiles/nope/secrets/A", { value: "v" })).status, 404);
    const big = await call("PUT", "/v1/admin/profiles/p1/secrets/BIG_A", { value: "x".repeat(4000) });
    assert.equal(big.status, 200);
    const over = await call("PUT", "/v1/admin/profiles/p1/secrets/BIG_B", { value: "y".repeat(4000) });
    assert.deepEqual([over.status, over.json.error], [422, "the secret environment variables of this profile would not fit in the 6144-character hand-off"]);
    assert.equal((await call("DELETE", "/v1/admin/profiles/p1/secrets/BIG_A")).status, 200);
    for (let i = 0; i < 18; i++) assert.equal((await call("PUT", `/v1/admin/profiles/p1/secrets/S${i}`, { value: "v" })).status, 200);
    const many = await call("PUT", "/v1/admin/profiles/p1/secrets/S99", { value: "v" });
    assert.deepEqual([many.status, many.json.error], [422, "a profile has at most 20 secret environment variables"]);
    // Delete: names back; a name that is not there is no error; the last one takes the profile's entry out of the file.
    assert.deepEqual((await call("DELETE", "/v1/admin/profiles/p1/secrets/NOT_THERE")).json.names.length, 20);
    for (const n of ["API_KEY", "GH_TOKEN", ...Array.from({ length: 18 }, (_, i) => `S${i}`)]) assert.equal((await call("DELETE", `/v1/admin/profiles/p1/secrets/${n}`)).status, 200);
    assert.deepEqual(entries(e.secretsFile), {});
    // Values went nowhere but the secrets file.
    const audit = await e.auditLines();
    assert.ok(audit.some((a: any) => a.route === "/v1/admin/profiles/:name/secrets/:var" && a.target === "p1" && a.id === "GH_TOKEN" && a.method === "PUT"));
    assert.ok(audit.some((a: any) => a.route === "/v1/admin/profiles/:name/env" && a.target === "p1" && a.id === "PLAIN_X"));
    const elsewhere = [answers.join("\n"), JSON.stringify(audit), lines.join(""), ...files(e.nfsRoot).filter((f) => f !== e.secretsFile).map((f) => readFileSync(f, "utf8"))].join("\n");
    for (const v of [SECRET, "k-made-up", "x".repeat(4000)]) assert.ok(!elsewhere.includes(v), v.slice(0, 20));
  } finally { (process.stdout as any).write = write; }
});

test("profile delete takes its secrets; a copy takes env and pathDirs but no secrets; a hand-removed folder leaves nothing to a new profile", async () => {
  const e = await env();
  await e.call("PUT", "/v1/admin/profiles/p1/env", e.k.admin, { env: { HTTP_PROXY: "http://p:1" }, pathDirs: [abs("opt", "bin")] });
  await e.call("PUT", "/v1/admin/profiles/p1/secrets/GH_TOKEN", e.k.admin, { value: SECRET });
  assert.equal((await e.call("POST", "/v1/admin/profiles", e.k.admin, { name: "c1", from: "p1" })).status, 201);
  assert.deepEqual([e.pj("c1").env, e.pj("c1").pathDirs], [{ HTTP_PROXY: "http://p:1" }, [abs("opt", "bin")]]);
  assert.deepEqual((await e.call("GET", "/v1/admin/profiles/c1/secrets", e.k.admin)).json, { names: [] });
  assert.equal((await e.call("POST", "/v1/admin/profiles", e.k.admin, { name: "c1", from: "p1" })).status, 409); // an existing name keeps its own
  await e.call("PUT", "/v1/admin/profiles/c1/secrets/C_TOKEN", e.k.admin, { value: "c-made-up" });
  assert.equal((await e.call("POST", "/v1/admin/profiles", e.k.admin, { name: "c1", from: "p1" })).status, 409);
  assert.deepEqual((await e.call("GET", "/v1/admin/profiles/c1/secrets", e.k.admin)).json, { names: ["C_TOKEN"] });
  assert.equal((await e.call("DELETE", "/v1/admin/profiles/c1", e.k.admin)).status, 204);
  assert.deepEqual(Object.keys(entries(e.secretsFile)), ["p1"]);
  // A secrets entry left by a folder removed by hand does not reach a new profile of that name.
  const all = JSON.parse(readFileSync(e.secretsFile, "utf8"));
  writeFileSync(e.secretsFile, JSON.stringify({ ...all, c2: { OLD: "old-made-up" } }));
  assert.equal((await e.call("POST", "/v1/admin/profiles", e.k.admin, { name: "c2", from: "p2" })).status, 201);
  assert.deepEqual((await e.call("GET", "/v1/admin/profiles/c2/secrets", e.k.admin)).json, { names: [] });
});

test("a corrupt secrets file is never read as empty: the secrets routes and message sends answer 503", async () => {
  const e = await env({ maxActive: [2] });
  mkdirSync(e.p.authDir, { recursive: true });
  writeFileSync(e.secretsFile, "{not json");
  assert.deepEqual((await e.call("GET", "/v1/admin/profiles/p1/secrets", e.k.admin)).json, { error: "profile secrets file cannot be read" });
  assert.equal((await e.call("PUT", "/v1/admin/profiles/p1/secrets/A", e.k.admin, { value: "v" })).status, 503);
  assert.equal(readFileSync(e.secretsFile, "utf8"), "{not json");
  const id = (await e.call("POST", "/v1/sessions", e.k.admin, { profile: "p1" })).json.id;
  const r = await e.call("POST", `/v1/sessions/p1/${id}/messages`, e.k.admin, { message: "hi" });
  assert.deepEqual([r.status, r.json.error], [503, "profile secrets file cannot be read"]);
});

test("a top-level array is a corrupt file too: 503, nothing overwritten", async () => {
  const e = await env();
  mkdirSync(e.p.authDir, { recursive: true });
  writeFileSync(e.secretsFile, "[1]");
  assert.equal((await e.call("GET", "/v1/admin/profiles/p2/secrets", e.k.admin)).status, 503);
  assert.equal((await e.call("DELETE", "/v1/admin/profiles/p2/secrets", e.k.admin)).status, 503);
  assert.equal(readFileSync(e.secretsFile, "utf8"), "[1]");
});

const ENTRY = "the secret environment variables of this profile are not valid in the secrets file; clear them and enter them again";
test("a bad entry stops only its own profile (422 on its sends, history and secret routes); others work; clearing the whole entry repairs it", async () => {
  const e = await env({ maxActive: [4] });
  mkdirSync(e.p.authDir, { recursive: true });
  for (const bad of [{ gh_token: SECRET }, { PODMAN_X: SECRET }, "x", [SECRET]]) {
    writeFileSync(e.secretsFile, JSON.stringify({ p1: bad, p2: { GH_TOKEN: SECRET } }));
    const r = await e.call("GET", "/v1/admin/profiles/p1/secrets", e.k.admin);
    assert.deepEqual([r.status, r.json], [422, { error: ENTRY }], JSON.stringify(bad));
    assert.ok(!r.text.includes(SECRET) && !r.text.includes("gh_token"));
  }
  const id1 = (await e.call("POST", "/v1/sessions", e.k.admin, { profile: "p1" })).json.id;
  const id2 = (await e.call("POST", "/v1/sessions", e.k.admin, { profile: "p2" })).json.id;
  for (const [m, url, body] of [["POST", `/v1/sessions/p1/${id1}/messages`, { message: "hi" }], ["GET", `/v1/sessions/p1/${id1}/messages`],
    ["PUT", "/v1/admin/profiles/p1/secrets/A", { value: "v" }], ["DELETE", "/v1/admin/profiles/p1/secrets/A"], ["PUT", "/v1/admin/profiles/p1/env", { env: { A: "1" }, pathDirs: [] }]] as const) {
    const r = await e.call(m, url, e.k.admin, body);
    assert.deepEqual([r.status, r.json?.error], [422, ENTRY], `${m} ${url}`);
  }
  // The other profile: its session gets its secret; its routes, profile create, copy and delete work.
  const r2 = await e.call("POST", `/v1/sessions/p2/${id2}/messages`, e.k.admin, { message: "__env__GH_TOKEN" });
  assert.deepEqual(JSON.parse(r2.json.text.slice(5)), { GH_TOKEN: SECRET });
  assert.deepEqual((await e.call("PUT", "/v1/admin/profiles/p2/secrets/B", e.k.admin, { value: "b" })).json, { names: ["B", "GH_TOKEN"] });
  assert.equal((await e.call("POST", "/v1/admin/profiles", e.k.admin, { name: "c1", from: "p2" })).status, 201);
  assert.equal((await e.call("DELETE", "/v1/admin/profiles/c1", e.k.admin)).status, 204);
  assert.deepEqual(entries(e.secretsFile).p1, [SECRET]); // kept as it was by every write for another profile
  // Admin only; then the whole entry goes, and p1 works again.
  assert.equal((await e.call("DELETE", "/v1/admin/profiles/p1/secrets", e.k.alice)).status, 403);
  assert.equal((await e.call("DELETE", "/v1/admin/profiles/nope/secrets", e.k.admin)).status, 404);
  assert.deepEqual((await e.call("DELETE", "/v1/admin/profiles/p1/secrets", e.k.admin)).json, { names: [] });
  assert.deepEqual(entries(e.secretsFile), { p2: { GH_TOKEN: SECRET, B: "b" } });
  assert.equal((await e.call("POST", `/v1/sessions/p1/${id1}/messages`, e.k.admin, { message: "hi" })).status, 200);
  assert.deepEqual((await e.call("DELETE", "/v1/admin/profiles/p1/secrets", e.k.admin)).json, { names: [] }); // none: no error
  assert.ok((await e.auditLines()).some((a: any) => a.route === "/v1/admin/profiles/:name/secrets" && a.method === "DELETE" && a.target === "p1" && a.status === 200));
});

test("a profile named constructor, toString or hasOwnProperty has no secrets until it is given some (own keys only)", async () => {
  const e = await env({ maxActive: [2] });
  for (const name of ["constructor", "toString", "hasOwnProperty"]) {
    assert.equal((await e.call("POST", "/v1/admin/profiles", e.k.admin, { name, from: "p1" })).status, 201, name);
    assert.deepEqual((await e.call("GET", `/v1/admin/profiles/${name}/secrets`, e.k.admin)).json, { names: [] }, name);
    assert.equal((await e.call("PUT", `/v1/admin/profiles/${name}/env`, e.k.admin, { env: { LENGTH: "1" }, pathDirs: [] })).status, 200, name);
  }
  assert.deepEqual((await e.call("PUT", "/v1/admin/profiles/constructor/secrets/GH_TOKEN", e.k.admin, { value: SECRET })).json, { names: ["GH_TOKEN"] });
  const id = (await e.call("POST", "/v1/sessions", e.k.admin, { profile: "constructor" })).json.id;
  const r = await e.call("POST", `/v1/sessions/constructor/${id}/messages`, e.k.admin, { message: "__env__GH_TOKEN" });
  assert.deepEqual(JSON.parse(r.json.text.slice(5)), { GH_TOKEN: SECRET });
  const idT = (await e.call("POST", "/v1/sessions", e.k.admin, { profile: "toString" })).json.id;
  assert.equal((await e.call("POST", `/v1/sessions/toString/${idT}/messages`, e.k.admin, { message: "hi" })).status, 200);
  assert.deepEqual((await e.call("DELETE", "/v1/admin/profiles/constructor/secrets/GH_TOKEN", e.k.admin)).json, { names: [] });
  assert.deepEqual(entries(e.secretsFile), {});
});

test("raw editor over an unparsable profile.json: env keeps the shape rule and is refused when it names a secret of the profile", async () => {
  const e = await env();
  await e.call("PUT", "/v1/admin/profiles/p1/secrets/GH_TOKEN", e.k.admin, { value: SECRET });
  const good = e.pj();
  writeFileSync(path.join(e.p.profileDir("p1"), "profile.json"), "{broken");
  const put = (env: object) => e.call("PUT", "/v1/admin/profiles/p1", e.k.admin, { profileJson: { ...good, env } });
  const both = await put({ GH_TOKEN: "x" });
  assert.deepEqual([both.status, both.json.error], [409, "GH_TOKEN is already a secret environment variable of this profile"]);
  assert.equal(readFileSync(path.join(e.p.profileDir("p1"), "profile.json"), "utf8"), "{broken");
  assert.equal((await put({ LD_PRELOAD: "/x.so" })).status, 422);
  assert.equal((await put({ OK_NAME: "1" })).status, 200);
  assert.deepEqual(e.pj().env, { OK_NAME: "1" });
});

test("raw editor over a readable profile.json with env does not read the secrets file: a broken one does not block the save", async () => {
  const e = await env();
  // Not reading it is safe because a readable profile.json pins env: a secret's name cannot be added as plain env here.
  await e.call("PUT", "/v1/admin/profiles/p1/secrets/GH_TOKEN", e.k.admin, { value: SECRET });
  const sneak = await e.call("PUT", "/v1/admin/profiles/p1", e.k.admin, { profileJson: { ...e.pj(), env: { GH_TOKEN: "x" } } });
  assert.deepEqual([sneak.status, e.pj().env], [400, undefined]);
  await e.call("PUT", "/v1/admin/profiles/p1/env", e.k.admin, { env: { HTTP_PROXY: "http://p:1" }, pathDirs: [] });
  writeFileSync(e.secretsFile, "{not json");
  const r = await e.call("PUT", "/v1/admin/profiles/p1", e.k.admin, { profileJson: { ...e.pj(), tools: ["read"] } });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([e.pj().tools, e.pj().env], [["read"], { HTTP_PROXY: "http://p:1" }]);
});

test("end to end: a session gets the plain env and the secret; neither service's log, the audit or a failed start's error carries the value", async () => {
  const lines: string[] = [];
  let agentLog = "";
  const write = process.stdout.write.bind(process.stdout);
  (process.stdout as any).write = (c: any, ...rest: any[]) => { lines.push(String(c)); return write(c, ...rest); };
  try {
    const e = await env({ maxActive: [2], gw: { logger: true }, agentLogger: { level: "trace", stream: { write: (s: string) => void (agentLog += s) } } });
    await e.call("PUT", "/v1/admin/profiles/p1/env", e.k.admin, { env: { HTTP_PROXY: "http://proxy:3128" }, pathDirs: [] });
    await e.call("PUT", "/v1/admin/profiles/p1/secrets/GH_TOKEN", e.k.admin, { value: SECRET });
    const id = (await e.call("POST", "/v1/sessions", e.k.admin, { profile: "p1" })).json.id;
    assert.equal((await e.call("GET", `/v1/sessions/p1/${id}/messages`, e.k.admin)).status, 200); // starts Pi with the hand-off
    const r = await e.call("POST", `/v1/sessions/p1/${id}/messages`, e.k.admin, { message: "__env__GH_TOKEN,HTTP_PROXY", stream: true });
    const done = sseEvents(r.text).find((x) => x.type === "done");
    assert.deepEqual(JSON.parse(done.text.slice(5)), { GH_TOKEN: SECRET, HTTP_PROXY: "http://proxy:3128" });
    // A failed start (run paths on a server without RUN_PATH_ROOTS): its error names the reason, not the secret.
    await e.call("PUT", "/v1/admin/profiles/p1/env", e.k.admin, { env: {}, pathDirs: [abs("opt", "bin")] });
    const id3 = (await e.call("POST", "/v1/sessions", e.k.admin, { profile: "p1" })).json.id;
    const failed = await e.call("POST", `/v1/sessions/p1/${id3}/messages`, e.k.admin, { message: "hi" });
    assert.deepEqual([failed.status, failed.json.error], [422, "run paths are not enabled on this server (RUN_PATH_ROOTS)"]);
    // A profile without secrets: the session has none.
    const id2 = (await e.call("POST", "/v1/sessions", e.k.admin, { profile: "p2" })).json.id;
    const r2 = await e.call("POST", `/v1/sessions/p2/${id2}/messages`, e.k.admin, { message: "__env__GH_TOKEN" });
    assert.deepEqual(JSON.parse(r2.json.text.slice(5)), { GH_TOKEN: null });
    const header = Buffer.from(JSON.stringify({ GH_TOKEN: SECRET })).toString("base64");
    const logs = [lines.join(""), agentLog, JSON.stringify(await e.auditLines()), failed.text].join("\n");
    assert.ok(lines.join("").includes('"msg":"request"') && agentLog.length > 0, "both loggers were captured");
    for (const v of [SECRET, header]) assert.ok(!logs.includes(v), v.slice(0, 12));
  } finally { (process.stdout as any).write = write; }
});

test("revisions: every change of a profile's secrets raises its revision, which outlives the entry; other profiles keep theirs", async () => {
  const e = await env();
  const rev = (p: string): number => JSON.parse(readFileSync(e.secretsFile, "utf8"))[REVISIONS_KEY]?.[p] ?? 0;
  const seen: number[] = [];
  const step = async (m: string, url: string, body?: object) => { assert.equal((await e.call(m, url, e.k.admin, body)).status < 300, true, `${m} ${url}`); seen.push(rev("p1")); };
  await step("PUT", "/v1/admin/profiles/p1/secrets/GH_TOKEN", { value: SECRET });
  await e.call("PUT", "/v1/admin/profiles/p2/secrets/OTHER", e.k.admin, { value: "o-made-up" });
  const p2 = rev("p2");
  await step("PUT", "/v1/admin/profiles/p1/secrets/GH_TOKEN", { value: `${SECRET}-2` });
  await step("DELETE", "/v1/admin/profiles/p1/secrets/GH_TOKEN");
  await step("PUT", "/v1/admin/profiles/p1/secrets/A", { value: "a" });
  await step("DELETE", "/v1/admin/profiles/p1/secrets");
  const unchanged = rev("p1");
  await e.call("DELETE", "/v1/admin/profiles/p1/secrets/NOT_THERE", e.k.admin); // nothing written: no new revision
  assert.equal(rev("p1"), unchanged);
  for (let i = 1; i < seen.length; i++) assert.ok(seen[i]! > seen[i - 1]!, JSON.stringify(seen));
  assert.ok(seen[0]! >= Date.now() - 60_000, "from the clock");
  assert.equal(rev("p2"), p2);
  assert.deepEqual(entries(e.secretsFile), { p2: { OTHER: "o-made-up" } }); // p1's entry is gone, its revision is not
  // A file moved aside (the recovery the cautions doc gives) still gives a revision above the old ones.
  const old = rev("p1");
  writeFileSync(e.secretsFile, "{}");
  await new Promise((r) => setTimeout(r, 5));
  await e.call("PUT", "/v1/admin/profiles/p1/secrets/GH_TOKEN", e.k.admin, { value: SECRET });
  assert.ok(rev("p1") > old);
  // Deleting a profile drops its entry and raises its revision too.
  await e.call("PUT", "/v1/admin/profiles/p2/secrets/OTHER", e.k.admin, { value: "o-made-up" });
  const p2b = rev("p2");
  assert.equal((await e.call("DELETE", "/v1/admin/profiles/p2", e.k.admin)).status, 204);
  assert.ok(rev("p2") > p2b);
  assert.deepEqual(Object.keys(entries(e.secretsFile)), ["p1"]);
});

test("revisions: a hand-edited revision above 15 digits counts as never set, so the next save returns to the clock", async () => {
  const e = await env();
  await e.call("PUT", "/v1/admin/profiles/p1/secrets/GH_TOKEN", e.k.admin, { value: SECRET });
  const all = JSON.parse(readFileSync(e.secretsFile, "utf8"));
  all[REVISIONS_KEY].p1 = 1_000_000_000_000_000;
  writeFileSync(e.secretsFile, JSON.stringify(all));
  await e.call("PUT", "/v1/admin/profiles/p1/secrets/GH_TOKEN", e.k.admin, { value: `${SECRET}-2` });
  const r = JSON.parse(readFileSync(e.secretsFile, "utf8"))[REVISIONS_KEY].p1;
  assert.ok(r <= 999_999_999_999_999 && r >= Date.now() - 60_000, String(r));
});

test("ops: a profile whose secrets were all removed sends its revision alone, so the agent server forgets them in order", async () => {
  const e = await env();
  const a = await recorder();
  try {
    mkdirSync(e.p.sessionDir("p1", "s1"), { recursive: true });
    writeFileSync(path.join(e.p.sessionDir("p1", "s1"), "meta.json"), JSON.stringify({ id: "s1", profile: "p1", owner: "root" }));
    const ctx: OpCtx = { caller: { subject: "root", profiles: ["p1"], admin: true }, audit: () => {} };
    const ops = createOps({ nfsRoot: e.nfsRoot, logRoot: e.logRoot, internalToken: TOKEN, keys: e.keys, users: e.users, _pick: async () => a.addr } as any,
      e.p, groupStore(e.p.sessionGroupsDir), () => {}, undefined, async () => ({ rev: 42 }));
    await ops.history(ctx, { profile: "p1", id: "s1" });
    assert.deepEqual([a.seen[0]!.headers[SECRETS_HEADER], a.seen[0]!.headers[SECRETS_REV_HEADER]], [undefined, "42"]);
  } finally { a.close(); }
});

// Secrets are keyed by spelling, profile folders are found by the volume. A stale entry under another spelling (a folder removed as
// "P1", made again as "p1", or a write under another spelling before this check) must not reach the profile "p1".
test("profile name spelling on a case-insensitive volume: only the folder's own spelling reaches the secrets", async (t) => {
  const e = await env({ maxActive: [2] });
  if (!existsSync(e.p.profileDir("P1"))) return t.skip("this volume tells names apart by case");
  mkdirSync(e.p.authDir, { recursive: true });
  writeFileSync(e.secretsFile, JSON.stringify({ P1: { GH_TOKEN: "stale-made-up" } }));
  for (const [m, url, body] of [["GET", "/v1/admin/profiles/P1/secrets"], ["PUT", "/v1/admin/profiles/P1/secrets/A", { value: "v" }], ["DELETE", "/v1/admin/profiles/P1/secrets/GH_TOKEN"],
    ["DELETE", "/v1/admin/profiles/P1/secrets"], ["PUT", "/v1/admin/profiles/P1/env", { env: {}, pathDirs: [] }], ["DELETE", "/v1/admin/profiles/P1"]] as const) {
    const r = await e.call(m, url, e.k.admin, body);
    assert.deepEqual([r.status, r.json?.error], [404, 'profile "P1" not found'], `${m} ${url}`);
  }
  assert.ok(existsSync(path.join(e.p.profileDir("p1"), "profile.json")), "not removed under another spelling");
  // A session addressed with the other spelling: the hand-off is the folder's own (none, then p1's), never the stale entry.
  const envOf = async () => { // a new session each time: a new process, which takes the hand-off of its first message
    const id = (await e.call("POST", "/v1/sessions", e.k.admin, { profile: "P1" })).json.id;
    return JSON.parse((await e.call("POST", `/v1/sessions/P1/${id}/messages`, e.k.admin, { message: "__env__GH_TOKEN" })).json.text.slice(5)).GH_TOKEN;
  };
  assert.equal(await envOf(), null);
  assert.equal((await e.call("PUT", "/v1/admin/profiles/p1/secrets/GH_TOKEN", e.k.admin, { value: SECRET })).status, 200);
  assert.equal(await envOf(), SECRET);
});

// A stand-in agent server that records the headers of every request.
async function recorder() {
  const seen: { method: string; url: string; headers: http.IncomingHttpHeaders }[] = [];
  const srv = http.createServer((req, res) => {
    seen.push({ method: req.method!, url: req.url!, headers: req.headers });
    req.resume().on("end", () => {
      if (req.method === "POST" && req.url!.endsWith("/messages")) return void res.writeHead(200, { "content-type": "text/event-stream" }).end(`data: ${JSON.stringify({ type: "done", text: "ok" })}\n\n`);
      res.writeHead(200, { "content-type": "application/json" }).end(req.method === "GET" ? '{"messages":[]}' : "{}");
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  return { addr: `127.0.0.1:${(srv.address() as net.AddressInfo).port}`, seen, close: () => { srv.closeAllConnections(); srv.close(); } };
}

test("ops: the header on message and history only; a profile without secrets sends exactly the headers it sent before", async () => {
  const e = await env();
  const a = await recorder();
  try {
    const sessionOf = (profile: string, id: string) => { mkdirSync(e.p.sessionDir(profile, id), { recursive: true }); writeFileSync(path.join(e.p.sessionDir(profile, id), "meta.json"), JSON.stringify({ id, profile, owner: "root" })); };
    sessionOf("p1", "s1"); sessionOf("p2", "s2");
    const ctx: OpCtx = { caller: { subject: "root", profiles: ["p1", "p2"], admin: true }, audit: () => {} };
    const base = { nfsRoot: e.nfsRoot, logRoot: e.logRoot, internalToken: TOKEN, keys: e.keys, users: e.users, _pick: async () => a.addr } as any;
    const secrets = async (p: string) => (p === "p1" ? { env: { GH_TOKEN: SECRET }, rev: 7 } : undefined);
    const ops = createOps(base, e.p, groupStore(e.p.sessionGroupsDir), () => {}, undefined, secrets);
    await ops.sendMessage(ctx, { profile: "p1", id: "s1", message: "hi" });
    await ops.history(ctx, { profile: "p1", id: "s1" });
    await ops.history({ ...ctx, agentCall: true }, { profile: "p1", id: "s1" });
    await ops.abort(ctx, { profile: "p1", id: "s1" });
    await ops.rename(ctx, { profile: "p1", id: "s1", name: "x" });
    await ops.status(ctx, { profile: "p1", id: "s1" });
    const carrying = a.seen.filter((s) => s.headers[SECRETS_HEADER] !== undefined);
    assert.deepEqual(carrying.map((s) => `${s.method} ${s.url}`), ["POST /internal/sessions/p1/s1/messages", "GET /internal/sessions/p1/s1/messages", "GET /internal/sessions/p1/s1/messages?noWait=1"]);
    for (const s of carrying) assert.deepEqual([decodeSecrets(String(s.headers[SECRETS_HEADER])), s.headers[SECRETS_REV_HEADER]], [{ GH_TOKEN: SECRET }, "7"]);
    // p2 has none: its requests carry the same header names as from a gateway without the feature.
    const old = createOps(base, e.p, groupStore(e.p.sessionGroupsDir), () => {});
    a.seen.length = 0;
    await ops.sendMessage(ctx, { profile: "p2", id: "s2", message: "hi" });
    await ops.history(ctx, { profile: "p2", id: "s2" });
    await old.sendMessage(ctx, { profile: "p2", id: "s2", message: "hi" });
    await old.history(ctx, { profile: "p2", id: "s2" });
    const names = a.seen.map((s) => Object.keys(s.headers).join(","));
    assert.deepEqual([names[0], names[1]], [names[2], names[3]]);
  } finally { a.close(); }
});

// A real Node server with the default 16 KiB header limit (the agent server sets none): both hand-off headers at their caps, with the
// longest subject (128 UTF-16 units of 3-byte characters), profile and session names, a 64-character token and ?noWait=1, still pass.
test("ops: the subscription and the secrets header, both at their caps, fit the agent server's header limit", async () => {
  const e = await env();
  const a = await recorder();
  try {
    const profile = "p".repeat(64), id = "s".repeat(96), subject = "가".repeat(128);
    addProfile(e, profile, { runtimeVersion: "1.5.2", subscriptionRefs: ["anthropic/claude-a"] });
    mkdirSync(e.p.sessionDir(profile, id), { recursive: true });
    writeFileSync(path.join(e.p.sessionDir(profile, id), "meta.json"), JSON.stringify({ id, profile, owner: subject }));
    const sub = (n: number): Handoff => ({ anthropic: { rev: 1, access: "A".repeat(n), expires: 1 } });
    const handoff = sub(HANDOFF_MAX * 3 / 4 - JSON.stringify(sub(0)).length);
    const sec = (n: number) => ({ [`A${"_".repeat(63)}`]: "x".repeat(4096), [`B${"_".repeat(63)}`]: "y".repeat(n) });
    const secrets = sec(SECRETS_MAX * 3 / 4 - JSON.stringify(sec(0)).length);
    assert.deepEqual([encodeHandoff(handoff)?.length, encodeSecrets(secrets)?.length], [HANDOFF_MAX, SECRETS_MAX]);
    const ops = createOps({ nfsRoot: e.nfsRoot, logRoot: e.logRoot, internalToken: "t".repeat(64), keys: e.keys, users: e.users, _pick: async () => a.addr } as any,
      e.p, groupStore(e.p.sessionGroupsDir), () => {}, async () => handoff, async () => ({ env: secrets, rev: 999_999_999_999_999 })); // the longest revision
    const ctx: OpCtx = { caller: { subject, profiles: [profile], admin: false }, audit: () => {}, agentCall: true };
    const r = await ops.sendMessage(ctx, { profile, id, message: "hi" });
    assert.equal(r.status, 200);
    const got = a.seen.find((s) => s.method === "POST")!;
    assert.deepEqual([got.url, String(got.headers[HANDOFF_HEADER]).length, String(got.headers[SECRETS_HEADER]).length, got.headers[SECRETS_REV_HEADER]], [`/internal/sessions/${profile}/${id}/messages?noWait=1`, HANDOFF_MAX, SECRETS_MAX, "999999999999999"]);
  } finally { a.close(); }
});
