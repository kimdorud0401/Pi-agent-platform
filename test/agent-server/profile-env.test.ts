// Profile environment variables, secrets and run paths on the agent server: run-path checks, the memory copy of the secrets, what a
// session process (fake Pi, directly or through the fake container runtime) really receives.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { createConfinement } from "../../src/agent-server/confinement.ts";
import { hash8, WRAPPED_SECRETS } from "../../src/agent-server/container.ts";
import { buildAgentServer } from "../../src/agent-server/http.ts";
import { piAdapter, SECRET_MASK, secretMask } from "../../src/agent-server/pi-adapter.ts";
import { SessionManager, type ManagerConfig } from "../../src/agent-server/session-manager.ts";
import { encodeSecrets, SECRETS_HEADER, SECRETS_REV_HEADER } from "../../src/shared/profile-env.ts";
import { paths } from "../../src/shared/paths.ts";
import { validateProfile } from "../../src/shared/profile.ts";

const FAKE_PI = path.resolve(import.meta.dirname, "../fixtures/fake-pi.mjs");
const FAKE_RUNTIME = path.resolve(import.meta.dirname, "../fixtures/fake-runtime.mjs");
const SECRET = "ghp-made-up-secret-value-7f3a";
const dirs: string[] = [];
const managers: SessionManager[] = [];
after(async () => {
  await Promise.all(managers.map((m) => m.stop().catch(() => {})));
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const tmp = (prefix: string) => { const d = mkdtempSync(path.join(tmpdir(), prefix)); dirs.push(d); return d; };

type Dirs = { tools: string; more: string };
function setup(profile: object | ((d: Dirs) => object), over: Partial<ManagerConfig> | ((ext: string) => Partial<ManagerConfig>) = {}) {
  const root = tmp("pe-test-");
  const ext = realpathSync.native(tmp("pe-roots-"));
  const tools = path.join(ext, "tools"), more = path.join(ext, "more");
  mkdirSync(tools); mkdirSync(more);
  const nfsRoot = path.join(root, "nfs"), logRoot = path.join(root, "logs"), localRunDir = path.join(root, "local"), state = path.join(root, "rt");
  const p = paths(nfsRoot, logRoot);
  mkdirSync(path.join(p.profileDir("p1"), "agent", "skills"), { recursive: true });
  const write = (raw: object) => writeFileSync(path.join(p.profileDir("p1"), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.5.2", model: "internal/fake", ...raw }));
  write(typeof profile === "function" ? profile({ tools, more }) : profile);
  const container = { runtime: [process.execPath, FAKE_RUNTIME, state], image: "test-image", network: "n", user: "1000:1000", memory: "1g", pids: 256, extraArgs: [], serverTag: hash8("s1") };
  const logs: string[] = [];
  const m = new SessionManager({ nfsRoot, logRoot, serverId: "s1", addr: "s1:1", maxActive: 50, extraPathRoots: [], runPathRoots: [ext], localRunDir, adapters: { pi: piAdapter },
    cliPathFor: () => FAKE_PI, leaseTtlMs: 3000, renewMs: 300, container, log: (w) => logs.push(w), ...(typeof over === "function" ? over(ext) : over) });
  managers.push(m);
  const runs = (): string[][] => existsSync(path.join(state, "calls.jsonl")) ? readFileSync(path.join(state, "calls.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((c) => c[0] === "run") : [];
  return { m, p, ext, tools, more, write, logs, runs, root };
}
const envOf = async (m: SessionManager, id: string, names: string) => JSON.parse((await m.send("p1", id, `__env__${names}`)).text.slice(5));

test("runPaths: real paths inside the roots; outside, missing, a link out of the roots, a separator in the real path and no roots are refused by name", async () => {
  const root = tmp("rp-cf-"), ext = realpathSync.native(tmp("rp-ext-")), outside = realpathSync.native(tmp("rp-out-"));
  const ok = path.join(ext, "ok"); mkdirSync(ok);
  const base = { nfsRoot: path.join(root, "nfs"), logRoot: path.join(root, "logs"), localRunDir: path.join(root, "local") };
  const c = createConfinement({ ...base, extraPathRoots: [], runPathRoots: [ext] });
  const prof = (pathDirs: string[], raw: object = {}) => validateProfile("p1", { agent: "pi", runtimeVersion: "1.5.2", model: "m/x", pathDirs, ...raw }, path.join(root, "p1"));
  assert.deepEqual(await c.runPaths(prof([])), []);
  assert.deepEqual(await c.runPaths(prof([ok])), [ok]);
  const link = path.join(ext, "inlink"); symlinkSync(ok, link, "junction");
  assert.deepEqual(await c.runPaths(prof([link])), [ok]); // the real path goes on PATH
  const reason = (d: string) => (e: any) => e.statusCode === 422 && e.message === `run path "${d}" is not an existing directory inside an allowed root`;
  await assert.rejects(c.runPaths(prof([outside])), reason(outside));
  await assert.rejects(c.runPaths(prof([ok, path.join(ext, "gone")])), reason(path.join(ext, "gone")));
  const out = path.join(ext, "outlink"); symlinkSync(outside, out, "junction");
  await assert.rejects(c.runPaths(prof([out])), reason(out));
  const sep = path.join(outside, `a${path.delimiter}b`); mkdirSync(sep);
  const sepLink = path.join(ext, "seplink"); symlinkSync(sep, sepLink, "junction");
  await assert.rejects(c.runPaths(prof([sepLink])), reason(sepLink));
  await assert.rejects(c.runPaths(prof([path.join(ext, "x")], { free: true })), reason(path.join(ext, "x"))); // a free profile too
  // Off without RUN_PATH_ROOTS, even where EXTRA_PATH_ROOTS holds the folder; and a folder inside EXTRA_PATH_ROOTS only is outside the range.
  await assert.rejects(createConfinement({ ...base, extraPathRoots: [ext] }).runPaths(prof([ok])), (e: any) => e.statusCode === 422 && e.message === "run paths are not enabled on this server (RUN_PATH_ROOTS)");
  const xd = path.join(outside, "x"); mkdirSync(xd);
  await assert.rejects(createConfinement({ ...base, extraPathRoots: [outside], runPathRoots: [ext] }).runPaths(prof([xd])), reason(xd));
});

// The reviewer's scenario: another profile's session must not be handed a run path to write into (it could plant a program there).
test("no session is handed a run path to write: a workspace or session path inside RUN_PATH_ROOTS is refused, a free profile's workspace too", async () => {
  const root = tmp("rp-plant-"), run = realpathSync.native(tmp("rp-run-")), ext = realpathSync.native(tmp("rp-ext-"));
  const tools = path.join(run, "tools"); mkdirSync(tools);
  const base = { nfsRoot: path.join(root, "nfs"), logRoot: path.join(root, "logs"), localRunDir: path.join(root, "local") };
  const c = createConfinement({ ...base, extraPathRoots: [ext], runPathRoots: [run], allowFreeProfiles: true });
  const other = (raw: object) => validateProfile("p2", { agent: "pi", runtimeVersion: "1.5.2", model: "m/x", ...raw }, path.join(root, "p2"));
  const guarded = other({ sessionWorkspace: true, allowSessionPaths: true });
  const refused = (e: any) => e.statusCode === 422;
  for (const d of [run, tools]) {
    await assert.rejects(c.checkCreate(guarded, { extraPaths: [], workspace: d }), refused, d);
    await assert.rejects(c.checkCreate(guarded, { extraPaths: [{ path: d, write: true }] }), refused, d);
    await assert.rejects(c.forStart(guarded, { id: "s", profile: "p2", owner: "u", workspace: d } as any), refused, d);
    await assert.rejects(c.forStart(other({ extraPaths: [{ path: d, write: true }] }), { id: "s", profile: "p2", owner: "u" } as any), refused, d);
    await assert.rejects(c.checkCreate(other({ free: true }), { extraPaths: [], workspace: d }), (e: any) => e.statusCode === 422 && e.message === `workspace "${d}" is inside RUN_PATH_ROOTS`, d);
  }
  assert.equal((await c.checkCreate(other({ free: true }), { extraPaths: [], workspace: ext })).free, true); // elsewhere as before
  assert.equal((await c.checkCreate(other({ free: true }), { extraPaths: [], workspace: path.dirname(run) })).free, true); // a folder holding the range too
  assert.deepEqual((await c.offer(guarded)).runPathRoots, [run]); // what the screens read through GET /v1/extra-paths
});

test("account session: plain env, the memory copy of the secrets and run paths reach the process; a child of the same profile uses the memory copy", async () => {
  const s = setup(({ tools }: Dirs) => ({ env: { HTTP_PROXY: "http://proxy:3128" }, pathDirs: [tools] }));
  await s.m.start();
  s.m.setProfileSecrets("p1", { GH_TOKEN: SECRET });
  const a = await s.m.create({ profile: "p1", owner: "u1" });
  const got = await envOf(s.m, a.id, "GH_TOKEN,HTTP_PROXY,PATH,AGENT_ALLOWED_ROOTS,AGENT_FILE_WRITE_ROOTS");
  assert.equal(got.GH_TOKEN, SECRET);
  assert.equal(got.HTTP_PROXY, "http://proxy:3128");
  assert.deepEqual(got.PATH.split(path.delimiter).slice(0, 2), [s.tools, process.env.PATH!.split(path.delimiter)[0]]);
  assert.ok(got.AGENT_ALLOWED_ROOTS.split(path.delimiter).includes(s.tools), "readable"); // the guard lets the session read it ...
  assert.ok(!got.AGENT_FILE_WRITE_ROOTS.split(path.delimiter).includes(s.tools), "not writable"); // ... and the file tools never write into it (a shell command still can in an account-isolated session: docs/profile-env-cautions.md)
  // A delegated child is started by an internal send (no request, no hand-off): it takes the same memory copy.
  const child = await s.m.create({ profile: "p1", owner: "u1", parent: a.id, task: "t" });
  assert.equal((await envOf(s.m, child.id, "GH_TOKEN")).GH_TOKEN, SECRET);
  s.m.setProfileSecrets("p1", {}); // the gateway sent none: forgotten, the next process start has none
  s.m.restartProfile("p1");
  await new Promise((r) => setTimeout(r, 300));
  assert.equal((await envOf(s.m, a.id, "GH_TOKEN")).GH_TOKEN, null);
});

test("ranges overlapping despite the startup check: a writable workspace is refused at creation, the run path at start; nothing starts", async () => {
  const s = setup(({ tools }: Dirs) => ({ sessionWorkspace: true, pathDirs: [tools] }), (ext) => ({ extraPathRoots: [ext], runPathRoots: [ext] }));
  await s.m.start();
  await assert.rejects(s.m.create({ profile: "p1", owner: "u1", workspace: s.more }), (e: any) => e.statusCode === 422 && e.message === `extra path "${s.more}" is not an existing directory inside an allowed root`);
  const a = await s.m.create({ profile: "p1", owner: "u1" });
  await assert.rejects(s.m.send("p1", a.id, "hi"), (e: any) => e.statusCode === 422 && e.message === `run path "${s.tools}" is not an existing directory inside an allowed root`);
  assert.equal(s.m.activeCount, 0);
});

// The reviewer's junction: RUN_PATH_ROOTS and EXTRA_PATH_ROOTS differ as written (the startup check passes) but one root leads into
// the other. Every start compares real paths, for every profile, with or without run paths.
test("a root that is a link into the other range: run paths through it and writable folders inside it are refused, for every profile", async (t) => {
  const root = tmp("rp-link-"), ext = realpathSync.native(tmp("rp-ext-"));
  const tools = path.join(ext, "tools"); mkdirSync(tools);
  const run = path.join(root, "run");
  try { symlinkSync(ext, run, "junction"); } catch { return t.skip("this system refuses to create the link"); }
  const base = { nfsRoot: path.join(root, "nfs"), logRoot: path.join(root, "logs"), localRunDir: path.join(root, "local") };
  const c = createConfinement({ ...base, extraPathRoots: [ext], runPathRoots: [run] });
  const prof = (raw: object) => validateProfile("p1", { agent: "pi", runtimeVersion: "1.5.2", model: "m/x", ...raw }, path.join(root, "p1"));
  const viaLink = path.join(run, "tools");
  await assert.rejects(c.runPaths(prof({ pathDirs: [viaLink] })), (e: any) => e.statusCode === 422 && e.message === `run path "${viaLink}" is not an existing directory inside an allowed root`);
  const guarded = prof({ sessionWorkspace: true, allowSessionPaths: true }); // no run paths of its own
  const refused = (e: any) => e.statusCode === 422 && e.message === `extra path "${tools}" is not an existing directory inside an allowed root`;
  await assert.rejects(c.checkCreate(guarded, { extraPaths: [], workspace: tools }), refused);
  await assert.rejects(c.checkCreate(guarded, { extraPaths: [{ path: tools, write: true }] }), refused);
  await assert.rejects(c.forStart(guarded, { id: "s", profile: "p1", owner: "u", workspace: tools } as any), refused);
  await assert.rejects(c.forStart(prof({ extraPaths: [{ path: tools, write: true }] }), { id: "s", profile: "p1", owner: "u" } as any), refused);
  // Without RUN_PATH_ROOTS the same folders are ordinary extra paths.
  assert.deepEqual((await createConfinement({ ...base, extraPathRoots: [ext] }).forStart(guarded, { id: "s", profile: "p1", owner: "u", workspace: tools } as any)).extra, [{ path: tools, write: true }]);
});

test("a run path on the log structurer's run folder is refused at start", async () => {
  const root = tmp("rp-wiki-"), run = realpathSync.native(tmp("rp-run-"));
  const wiki = path.join(run, "lot-wiki-run"), ok = path.join(run, "ok");
  mkdirSync(wiki); mkdirSync(ok);
  const c = createConfinement({ nfsRoot: path.join(root, "nfs"), logRoot: path.join(root, "logs"), localRunDir: path.join(root, "local"), extraPathRoots: [], runPathRoots: [run], wikiRunDirs: [wiki] });
  const prof = (pathDirs: string[]) => validateProfile("p1", { agent: "pi", runtimeVersion: "1.5.2", model: "m/x", pathDirs }, path.join(root, "p1"));
  assert.deepEqual(await c.runPaths(prof([ok])), [ok]);
  await assert.rejects(c.runPaths(prof([wiki])), (e: any) => e.statusCode === 422 && e.message === `run path "${wiki}" is not an existing directory inside an allowed root`);
});

test("a free session whose workspace holds the run-path range starts with its run path (the clash check is for guarded sessions)", async () => {
  const s = setup(({ tools }: Dirs) => ({ free: true, pathDirs: [tools] }), { allowFreeProfiles: true });
  await s.m.start();
  const a = await s.m.create({ profile: "p1", owner: "u1", workspace: path.dirname(s.ext) });
  assert.equal((await envOf(s.m, a.id, "PATH")).PATH.split(path.delimiter)[0], s.tools);
});

test("a run path gone at start fails the start with its reason; nothing is started", async () => {
  const s = setup(({ more }: Dirs) => ({ pathDirs: [path.join(more, "gone")] }));
  await s.m.start();
  const a = await s.m.create({ profile: "p1", owner: "u1" });
  await assert.rejects(s.m.send("p1", a.id, "hi"), (e: any) => e.statusCode === 422 && e.message === `run path "${path.join(s.more, "gone")}" is not an existing directory inside an allowed root`);
  assert.equal(s.m.activeCount, 0);
});

test("container session: plain env as NAME=VALUE, the secret as a bare -e (value only in the runtime client's environment), run path mounted read-only and first on PATH", async () => {
  const s = setup(({ tools }: Dirs) => ({ isolation: "container", tools: ["read", "bash"], env: { HTTP_PROXY: "http://proxy:3128" }, pathDirs: [tools] }));
  await s.m.start();
  s.m.setProfileSecrets("p1", { GH_TOKEN: SECRET });
  const a = await s.m.create({ profile: "p1", owner: "u1" });
  const got = await envOf(s.m, a.id, "GH_TOKEN,HTTP_PROXY,PATH");
  assert.equal(got.GH_TOKEN, SECRET);
  assert.equal(got.HTTP_PROXY, "http://proxy:3128");
  assert.ok(got.PATH.startsWith(`${s.tools}:`), got.PATH); // the image PATH form (":"), whatever this host uses
  const run = s.runs()[0]!;
  assert.ok(!run.join("\n").includes(SECRET), "the secret value is on no command line");
  assert.equal(run[run.indexOf("GH_TOKEN") - 1], "-e");
  assert.ok(run.includes("HTTP_PROXY=http://proxy:3128"));
  assert.ok(run.includes(`${s.tools}:${s.tools}:ro`));
  assert.deepEqual(run.slice(run.indexOf("test-image") + 1, run.indexOf("test-image") + 6).slice(0, 2), ["sh", "-c"]);
});

test("container session through a wrapped runtime (sudo -n podman): a profile with secrets is refused with 422 and nothing starts; without secrets it starts", async () => {
  const state = tmp("rt-wrapped-");
  const wrapped = setup({ isolation: "container", tools: ["read", "bash"] }, { container: { runtime: [process.execPath, FAKE_RUNTIME, state], image: "test-image", network: "n", user: "1000:1000", memory: "1g", pids: 256, extraArgs: [], serverTag: hash8("s1"), wrapped: true } });
  await wrapped.m.start();
  wrapped.m.setProfileSecrets("p1", { GH_TOKEN: SECRET });
  const a = await wrapped.m.create({ profile: "p1", owner: "u1" });
  await assert.rejects(wrapped.m.send("p1", a.id, "hi"), (e: any) => e.statusCode === 422 && e.message === WRAPPED_SECRETS && !e.message.includes("GH_TOKEN"));
  assert.equal(wrapped.m.activeCount, 0);
  assert.equal(existsSync(path.join(state, "calls.jsonl")) && readFileSync(path.join(state, "calls.jsonl"), "utf8").includes('"run"'), false, "no container run");
  wrapped.m.setProfileSecrets("p1", {});
  assert.equal((await envOf(wrapped.m, a.id, "GH_TOKEN")).GH_TOKEN, null); // the same profile without secrets starts as before
});

test("secretMask: every occurrence, raw or JSON-escaped, and a value's tail cut at the start of the text; empty values are skipped", () => {
  const m = secretMask({ A: "abcdefgh", B: 'q"uote', C: "" });
  assert.equal(m("x abcdefgh y abcdefgh"), `x ${SECRET_MASK} y ${SECRET_MASK}`);
  assert.equal(m(JSON.stringify({ v: 'q"uote' })), `{"v":"${SECRET_MASK}"}`);
  assert.equal(m("defgh then text"), `${SECRET_MASK} then text`); // the stderr tail cut the value's head off
  assert.equal(m("fgh then text"), "fgh then text"); // under 4 characters: left
  assert.equal(secretMask(undefined)("abc"), "abc");
});

test("secretMask: overlapping values become one marker, and a marker is never masked again", () => {
  assert.equal(secretMask({ A: "abcd", B: "cdef" })("abcdef"), SECRET_MASK);
  assert.equal(secretMask({ A: "abcd", B: "cdef" })("x abcdef y"), `x ${SECRET_MASK} y`);
  assert.equal(secretMask({ A: "abcdefgh", B: "e" })("abcdefgh e"), `${SECRET_MASK} ${SECRET_MASK}`); // "e" does not hit the marker's letters
});

// The gateway read the value, then a newer request (here: one saying the secret was removed) overtook it at this server. The late,
// older hand-off must not bring the value back for the next process start; a newer one applies; no revision (an older gateway) applies as before.
test("HTTP: a hand-off older than the revision held is ignored, also after a clear; a newer one applies; a bad revision changes nothing", async () => {
  const s = setup({});
  await s.m.start();
  const app = buildAgentServer(s.m, "tok", {});
  const a = await s.m.create({ profile: "p1", owner: "u1" });
  const withSecret = (rev?: string) => ({ "x-internal-token": "tok", "x-caller-subject": "u1", [SECRETS_HEADER]: encodeSecrets({ GH_TOKEN: SECRET })!, ...(rev ? { [SECRETS_REV_HEADER]: rev } : {}) });
  const cleared = (rev?: string) => ({ "x-internal-token": "tok", "x-caller-subject": "u1", ...(rev ? { [SECRETS_REV_HEADER]: rev } : {}) });
  const history = (headers: Record<string, string>) => app.inject({ method: "GET", url: `/internal/sessions/p1/${a.id}/messages`, headers });
  const fresh = async () => { s.m.restartProfile("p1"); await new Promise((r) => setTimeout(r, 300)); return (await envOf(s.m, a.id, "GH_TOKEN")).GH_TOKEN; }; // a start without a hand-off: the memory copy
  try {
    assert.equal((await history(withSecret("100"))).statusCode, 200);
    assert.equal(await fresh(), SECRET);
    assert.equal((await history(cleared("200"))).statusCode, 200); // removed at the gateway (revision 200)
    assert.equal((await history(withSecret("150"))).statusCode, 200); // the late request read before the removal
    assert.equal(await fresh(), null);
    await history(withSecret("abc")); // not a revision: ignored as a whole
    assert.equal(await fresh(), null);
    await history(withSecret("300"));
    assert.equal(await fresh(), SECRET);
    await history(cleared()); // an older gateway: no header at all still clears
    assert.equal(await fresh(), null);
  } finally { await app.close(); }
});

// A Pi that prints its environment to stderr while failing to start, or before it dies mid-turn: the stderr tail and Pi's error words
// reach the log (internalDetail, the error and its cause) masked, and no answer carries the value.
test("a failed start or a mid-turn exit of a process with secrets: the log has the stderr tail with the value masked; neither the log nor the answer has the value", async () => {
  const s = setup({ env: { FAKE_PI_STDERR: "GH_TOKEN", FAKE_PI_FAIL: "exit" } });
  await s.m.start();
  let log = "";
  const app = buildAgentServer(s.m, "tok", { logger: { level: "info", stream: { write: (l: string) => void (log += l) } } });
  const headers = { "x-internal-token": "tok", "x-caller-subject": "u1", [SECRETS_HEADER]: encodeSecrets({ GH_TOKEN: SECRET })! };
  try {
    const bodies: string[] = [];
    for (const fail of ["exit", "state", ""]) {
      s.write({ env: { FAKE_PI_STDERR: "GH_TOKEN", ...(fail ? { FAKE_PI_FAIL: fail } : {}) } });
      const a = await s.m.create({ profile: "p1", owner: "u1" });
      const before = log.length;
      const r = await app.inject({ method: "POST", url: `/internal/sessions/p1/${a.id}/messages`, headers, payload: { message: fail ? "hi" : "__crash__" } });
      bodies.push(r.body);
      assert.ok(r.body.includes(fail ? "agent failed to start" : "agent process exited"), r.body);
      assert.ok(log.slice(before).includes(`GH_TOKEN=${SECRET_MASK}`), `the masked stderr reached the log (${fail || "mid-turn"})`);
    }
    assert.ok(log.includes(`bad environment GH_TOKEN=${SECRET_MASK}`), "Pi's own error words, masked");
    for (const t of [log, ...bodies]) assert.ok(!t.includes(SECRET), t.slice(0, 200));
  } finally { await app.close(); }
});

// The hand-off over HTTP: the header on a history read (which starts Pi) and on a message; absence clears; a bad header changes nothing.
test("HTTP: a history read starts Pi with the handed-over secrets; no header clears them; a bad header is ignored; nothing is written to disk", async () => {
  const s = setup({});
  await s.m.start();
  const app = buildAgentServer(s.m, "tok", {});
  const a = await s.m.create({ profile: "p1", owner: "u1" });
  const h = (extra: Record<string, string> = {}) => ({ "x-internal-token": "tok", "x-caller-subject": "u1", ...extra });
  const withSecret = { [SECRETS_HEADER]: encodeSecrets({ GH_TOKEN: SECRET })! };
  const send = async (headers: Record<string, string>) => {
    const r = await app.inject({ method: "POST", url: `/internal/sessions/p1/${a.id}/messages`, headers: h(headers), payload: { message: "__env__GH_TOKEN" } });
    const done = r.body.split("\n\n").filter((b) => b.startsWith("data: ")).map((b) => JSON.parse(b.slice(6))).find((e) => e.type === "done");
    return JSON.parse(done.text.slice(5)).GH_TOKEN;
  };
  try {
    const hist = await app.inject({ method: "GET", url: `/internal/sessions/p1/${a.id}/messages`, headers: h(withSecret) });
    assert.equal(hist.statusCode, 200);
    assert.equal(s.m.activeCount, 1, "the history read started the process");
    assert.equal(await send(withSecret), SECRET); // the process the history read started has it
    assert.equal(await send({ [SECRETS_HEADER]: "%%not-base64-json%%" }), SECRET); // ignored: the memory copy stays
    assert.equal(await send({}), SECRET); // the running process keeps what it started with ...
    s.m.restartProfile("p1");
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await send({}), null); // ... but the absent header cleared the memory copy, so the next start has none
    // Neither the session folder nor the run folder holds the value outside Pi's own conversation file (fake Pi echoes it there).
    const files = (d: string): string[] => (existsSync(d) ? readdirSync(d, { recursive: true }).map((f) => path.join(d, String(f))).filter((f) => statSync(f).isFile()) : []);
    for (const f of [...files(s.root)].filter((f) => !f.endsWith(".jsonl"))) assert.ok(!readFileSync(f, "utf8").includes(SECRET), f);
  } finally { await app.close(); }
});
