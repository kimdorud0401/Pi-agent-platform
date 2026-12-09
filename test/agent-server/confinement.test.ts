import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { createConfinement, FREE_OFF } from "../../src/agent-server/confinement.ts";
import type { ConfinementConfig } from "../../src/agent-server/confinement.ts";
import { validateProfile } from "../../src/shared/profile.ts";
import type { SessionMeta } from "../../src/shared/types.ts";

const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const tmp = (prefix: string) => { const d = mkdtempSync(path.join(tmpdir(), prefix)); dirs.push(d); return d; };

const root = tmp("cf-test-");
const ext = tmp("cf-extra-");
const [A, B] = ["a", "b"].map((n) => { mkdirSync(path.join(ext, n)); return realpathSync.native(path.join(ext, n)); });
const outside = realpathSync.native(tmp("cf-outside-")); // an existing folder under no root
const base = { nfsRoot: path.join(root, "nfs"), logRoot: path.join(root, "logs"), localRunDir: path.join(root, "local") };
const make = (over: Partial<ConfinementConfig> = {}) => createConfinement({ ...base, extraPathRoots: [ext], ...over });
const profile = (raw: object = {}) => validateProfile("p1", { agent: "pi", runtimeVersion: "1.5.2", model: "internal/fake", ...raw }, path.join(root, "p1"));
const meta = (over: Partial<SessionMeta> = {}): SessionMeta => ({ id: "s1", profile: "p1", owner: "u1", filesDir: "pi", createdAt: "x", lastUsedAt: "x", ...over });
const status = (code: number, message: string | RegExp) => (e: any) => e.statusCode === code && (typeof message === "string" ? e.message === message : message.test(e.message));

const normal = profile();
const paths = profile({ allowSessionPaths: true });
const ws = profile({ sessionWorkspace: true });
const free = profile({ free: true, extraPaths: [{ path: B }] });

test("offer: each profile kind, with and without extraPathRoots; never throws for a free profile on a server that refuses it", async () => {
  const on = make({ allowFreeProfiles: true }), off = make(), none = make({ extraPathRoots: [], allowFreeProfiles: true });
  assert.deepEqual(await on.offer(normal), { roots: [ext], runPathRoots: [], sessionPaths: false, workspace: false, free: false });
  assert.deepEqual(await on.offer(paths), { roots: [ext], runPathRoots: [], sessionPaths: true, workspace: false, free: false });
  assert.deepEqual(await on.offer(ws), { roots: [ext], runPathRoots: [], sessionPaths: false, workspace: true, free: false });
  assert.deepEqual(await on.offer(free), { roots: [ext], runPathRoots: [], sessionPaths: false, workspace: true, free: true });
  assert.deepEqual(await off.offer(free), { roots: [ext], runPathRoots: [], sessionPaths: false, workspace: false, free: false });
  assert.deepEqual(await off.offer(profile({ free: true, allowSessionPaths: true, sessionWorkspace: true })), { roots: [ext], runPathRoots: [], sessionPaths: true, workspace: true, free: false });
  // Without roots only a free profile keeps a workspace.
  assert.deepEqual(await none.offer(paths), { roots: [], runPathRoots: [], sessionPaths: false, workspace: false, free: false });
  assert.deepEqual(await none.offer(ws), { roots: [], runPathRoots: [], sessionPaths: false, workspace: false, free: false });
  assert.deepEqual(await none.offer(free), { roots: [], runPathRoots: [], sessionPaths: false, workspace: true, free: true });
});

test("checkCreate: a free profile on a server that refuses it is 422 before anything else", async () => {
  const c = make();
  for (const input of [{ extraPaths: [] }, { extraPaths: [{ path: A }], workspace: A, lot: "l1" }]) {
    await assert.rejects(c.checkCreate(free, input), status(422, FREE_OFF));
  }
  assert.equal(FREE_OFF, "free profiles are not allowed on this server (ALLOW_FREE_PROFILES)");
});

test("checkCreate: session paths", async () => {
  const c = make({ allowFreeProfiles: true });
  assert.deepEqual(await c.checkCreate(normal, { extraPaths: [] }), { free: false });
  await assert.rejects(c.checkCreate(normal, { extraPaths: [{ path: A }] }), status(400, "this profile does not take session paths"));
  await assert.rejects(c.checkCreate(free, { extraPaths: [{ path: A }] }), status(400, "this profile does not take session paths")); // create refuses, start ignores
  assert.deepEqual(await c.checkCreate(paths, { extraPaths: [{ path: A, write: true }] }), { free: false });
  await assert.rejects(c.checkCreate(paths, { extraPaths: [{ path: outside }] }), (e: any) => e.statusCode === 422); // outside the roots: resolveExtraPaths' refusal
  await assert.rejects(make({ extraPathRoots: [] }).checkCreate(paths, { extraPaths: [{ path: A }] }), (e: any) => e.statusCode === 422);
});

test("checkCreate: workspace, in order: not taken (400), lot (400), then the folder (422)", async () => {
  const c = make({ allowFreeProfiles: true });
  await assert.rejects(c.checkCreate(normal, { extraPaths: [], workspace: A }), status(400, "this profile does not take a workspace"));
  await assert.rejects(c.checkCreate(paths, { extraPaths: [], workspace: A, lot: "l1" }), status(400, "this profile does not take a workspace")); // not taken wins over lot
  await assert.rejects(c.checkCreate(ws, { extraPaths: [], workspace: A, lot: "l1" }), status(400, "a workspace session cannot have a lot"));
  await assert.rejects(c.checkCreate(free, { extraPaths: [], workspace: A, lot: "l1" }), status(400, "a workspace session cannot have a lot"));
  assert.deepEqual(await c.checkCreate(ws, { extraPaths: [], workspace: A }), { free: false });
  assert.deepEqual(await c.checkCreate(ws, { extraPaths: [], lot: "l1" }), { free: false }); // a lot without a workspace is fine
  await assert.rejects(c.checkCreate(ws, { extraPaths: [], workspace: outside }), (e: any) => e.statusCode === 422);
  // A free workspace skips the roots: any existing absolute folder; a missing or relative one is its own 422.
  assert.deepEqual(await c.checkCreate(free, { extraPaths: [], workspace: outside }), { free: true });
  await assert.rejects(c.checkCreate(free, { extraPaths: [], workspace: path.join(outside, "missing") }), status(422, `workspace "${path.join(outside, "missing")}" is not an existing directory`));
  await assert.rejects(c.checkCreate(free, { extraPaths: [], workspace: "rel/dir" }), status(422, 'workspace "rel/dir" is not an existing directory'));
});

test("forStart: unconfined only for a free profile on a server that allows it", async () => {
  const on = make({ allowFreeProfiles: true }), off = make();
  for (const p of [normal, paths, ws]) {
    assert.equal((await on.forStart(p, meta())).unconfined, false);
    assert.equal((await off.forStart(p, meta())).unconfined, false);
  }
  assert.equal((await on.forStart(free, meta())).unconfined, true);
  await assert.rejects(off.forStart(free, meta()), status(422, FREE_OFF));
  await assert.rejects(off.forStart(free, meta({ workspace: A, extraPaths: [{ path: A }] })), status(422, FREE_OFF)); // before any other check
});

test("forStart: extra paths and workspace", async () => {
  const on = make({ allowFreeProfiles: true });
  assert.deepEqual((await on.forStart(normal, meta())).extra, []);
  // Session paths on a profile that no longer takes them: 422 at start (create said 400).
  await assert.rejects(on.forStart(normal, meta({ extraPaths: [{ path: A }] })), status(422, "this profile no longer takes session paths; create a new session"));
  await assert.rejects(on.forStart(normal, meta({ workspace: A })), status(422, "this profile no longer takes a workspace; create a new session"));
  // Profile paths and session paths merge and resolve; the workspace goes first and a duplicate of it is dropped.
  const both = profile({ allowSessionPaths: true, sessionWorkspace: true, extraPaths: [{ path: A }] });
  assert.deepEqual((await on.forStart(both, meta({ extraPaths: [{ path: B, write: true }] }))).extra, [{ path: A }, { path: B, write: true }]);
  assert.deepEqual((await on.forStart(both, meta({ workspace: B, extraPaths: [{ path: B }] }))).extra, [{ path: B, write: true }, { path: A }]);
  assert.deepEqual((await on.forStart(ws, meta({ workspace: A }))).extra, [{ path: A, write: true }]);
  await assert.rejects(on.forStart(ws, meta({ workspace: outside })), (e: any) => e.statusCode === 422);
});

test("the item cap is per list at creation and at start: a full profile list does not eat into the session's eight", async () => {
  const many = Array.from({ length: 17 }, (_, i) => { const d = path.join(ext, "m" + i); mkdirSync(d); return { path: realpathSync.native(d) }; });
  const full = profile({ allowSessionPaths: true, extraPaths: many.slice(0, 8) });
  const c = make(), own = many.slice(8, 16);
  await c.checkCreate(full, { extraPaths: own });
  assert.equal((await c.forStart(full, meta({ extraPaths: own }))).extra.length, 16);
  const nine = many.slice(8, 17);
  await assert.rejects(c.checkCreate(full, { extraPaths: nine }), status(422, "extra paths: must have at most 8 items"));
  await assert.rejects(c.forStart(full, meta({ extraPaths: nine })), status(422, "extra paths: must have at most 8 items"));
});

test("forStart: a free profile ignores its own and the session's extra paths and takes any existing folder as workspace", async () => {
  const on = make({ allowFreeProfiles: true });
  assert.deepEqual(await on.forStart(free, meta({ extraPaths: [{ path: A }, { path: outside }] })), { unconfined: true, extra: [] }); // no error, no paths
  assert.deepEqual(await on.forStart(free, meta({ workspace: outside })), { unconfined: true, extra: [{ path: outside, write: true }] });
  assert.deepEqual(await make({ allowFreeProfiles: true, extraPathRoots: [] }).forStart(free, meta({ workspace: outside })), { unconfined: true, extra: [{ path: outside, write: true }] });
  await assert.rejects(on.forStart(free, meta({ workspace: path.join(outside, "missing") })), (e: any) => e.statusCode === 422 && /is not an existing directory/.test(e.message));
});

test("an extra path that overlaps a library source is logged, with no path value", async () => {
  const logs: string[] = [];
  const library = { sources: async () => [A] } as any;
  const c = make({ library, log: (m) => logs.push(m) });
  await assert.rejects(c.checkCreate(paths, { extraPaths: [{ path: A }] }), (e: any) => e.statusCode === 422);
  assert.deepEqual(logs, ["profile p1: an extra path overlaps a library source"]);
});

test("a free profile's workspace may be a forbidden folder; create checks session paths before the workspace", async () => {
  const on = make({ allowFreeProfiles: true });
  const forbidden = path.join(base.nfsRoot, "agent");
  mkdirSync(forbidden, { recursive: true });
  const real = realpathSync.native(forbidden);
  assert.deepEqual(await on.checkCreate(free, { extraPaths: [], workspace: forbidden }), { free: true });
  assert.deepEqual(await on.forStart(free, meta({ workspace: forbidden })), { unconfined: true, extra: [{ path: real, write: true }] });
  // Both invalid: the session-paths 400 wins over the workspace 422.
  await assert.rejects(on.checkCreate(ws, { extraPaths: [{ path: A }], workspace: outside }), status(400, "this profile does not take session paths"));
});
