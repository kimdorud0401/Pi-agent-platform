import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { type Carries, extNameOk, type ExtMeta, readExtension } from "../shared/extension-library.ts";
import { readJson, withLock, writeJson } from "../shared/json-file.ts";
import { readLease } from "../shared/lease.ts";
import { LeaseHolder, type LeaseHandle } from "../shared/lease-holder.ts";
import { DEVICE_RE } from "../shared/names.ts";
import type { paths } from "../shared/paths.ts";
import type { AdminHelpers } from "./admin.ts";
import type { AuditEntry } from "./audit.ts";
import { killTree, lockProblem, runNpm } from "./npm-install.ts";
import { profileLock, profilesUsing } from "./profile-refs.ts";

type Paths = ReturnType<typeof paths>;
const MAX_EXTENSIONS = 200, MAX_FILE = 10_485_760;
const FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.(ts|js|mjs)$/;
const B64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
// npm's name rules (lowercase, URL-safe, optional @scope/), and an exact version with an optional -prerelease: no range, tag or build.
const PKG_RE = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;
const VER_RE = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$/;
const RESOURCES = ["extensions", "skills", "prompts", "themes"];
const rmOpts = { recursive: true, force: true, maxRetries: 5 }; // Windows: a just-killed npm may hold a file for a moment
const BUSY = new Set(["EPERM", "EBUSY", "EACCES"]);
const bad = (m: string, statusCode = 400) => Object.assign(new Error(m), { statusCode });
class Refused extends Error { code: string; constructor(m: string, code: string) { super(m); this.code = code; } } // message: the sentence the screen shows

export type InstallState = { state: "idle" } | { state: "running" | "done" | "failed"; name: string; package: string; version: string; startedAt: string; endedAt?: string; error?: string };
export type ExtensionLibraryOpts = {
  registry: string; npmCli: string | null; instance: string; nodeExe?: string;
  audit: (e: Omit<AuditEntry, "at">) => void; log: (m: string) => void;
  timeoutMs?: number; retryMs?: number; maxBytes?: number; leaseTtlMs?: number; // test seams
};
export type ExtensionLibrary = ReturnType<typeof createExtensionLibrary>;

const exists = (f: string) => lstat(f).then(() => true, (e) => { if (e?.code !== "ENOENT") throw e; return false; });
const isDir = (f: string) => stat(f).then((s) => s.isDirectory(), () => false);

// One short library-wide lock (<lib>/.library.lock, shared over NFS) around each check-then-write: delete's in-use check and removal, attach's
// existence check and profile.json write, an upload's or install's count check and swap. npm itself and removing old trees stay outside it
// (withLock takes a lock older than 30 s for a crashed holder's). Lock order: this lock first, then profileLock inside, never the other way round.
const libLock = <T>(lib: string, fn: () => Promise<T>) => withLock(join(lib, ".library"), fn);

// Folder size without following links (node_modules/.bin holds symlinks on Linux); stops counting once past `cap`.
async function du(dir: string, cap: number): Promise<number> {
  let total = 0;
  const walk = async (d: string): Promise<void> => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      if (total > cap) return;
      if (e.isDirectory()) await walk(join(d, e.name)); else total += (await lstat(join(d, e.name))).size;
    }
  };
  await walk(dir);
  return total;
}

// Skills and prompts Pi loads with the package: a pi manifest that lists any resource decides alone, else the conventional folders.
async function carriesOf(root: string): Promise<Carries> {
  const pi = (await readJson<any>(join(root, "package.json")).catch(() => null))?.pi;
  const manifest = pi && typeof pi === "object" && !Array.isArray(pi) && RESOURCES.some((k) => pi[k] !== undefined);
  const has = async (k: string) => (manifest ? (Array.isArray(pi[k]) ? pi[k].length > 0 : !!pi[k]) : isDir(join(root, k)));
  return { skills: await has("skills"), prompts: await has("prompts") };
}

// Folder renames that Windows refuses for a moment (antivirus, indexer) are tried again for a few seconds.
export async function renameRetry(from: string, to: string): Promise<void> {
  for (let i = 1; ; i++) {
    try { return await rename(from, to); } catch (e: any) { if (!BUSY.has(e?.code) || i >= 20) throw e; await new Promise((r) => setTimeout(r, 250)); }
  }
}

// Renames the finished `inc` folder to <lib>/<name>, replacing what was there, so the agent server never reads a half-written extension.
// The old folder carries the name (.old-<ms>-<uuid>.<name>): if moving it back fails too, clean() keeps it while <lib>/<name> is missing.
// `ready` runs between the two renames (an install that lost its lease stops there and the old folder goes back). Returns the old folder,
// which the caller removes after leaving the library lock, or null when the name was new.
async function swapIn(lib: string, name: string, inc: string, ready = () => {}): Promise<string | null> {
  const final = join(lib, name), old = join(lib, `.old-${Date.now()}-${randomUUID()}.${name}`), had = await exists(final);
  if (had) await renameRetry(final, old);
  try { ready(); await renameRetry(inc, final); } catch (e) { if (had) await renameRetry(old, final).catch(() => {}); throw e; }
  return had ? old : null;
}

const names = async (lib: string) => (await readdir(lib, { withFileTypes: true }).catch((e) => { if (e?.code !== "ENOENT") throw e; return []; }))
  .filter((e) => !e.name.startsWith(".") && e.isDirectory()).map((e) => e.name).sort();

// Work folders older than an hour are a crashed write's: aged by the name, as a renamed folder keeps its old mtime.
async function clean(lib: string): Promise<void> {
  for (const e of await readdir(lib).catch(() => [] as string[])) {
    const m = /^\.(?:incoming|old)-(\d+)-/.exec(e);
    if (!m || Date.now() - Number(m[1]) <= 3_600_000) continue;
    const owner = /^\.old-.*\.([a-z0-9-]+)$/.exec(e)?.[1]; // swapIn's; the delete route's .old- has no name and always goes
    if (owner && !(await exists(join(lib, owner)).catch(() => false))) continue; // cannot tell (EACCES, EIO): keep it
    await rm(join(lib, e), rmOpts).catch(() => {});
  }
}

// npm work folders in the OS temp folder: a gateway killed mid-install (Windows: the runner and the app end it at once) leaves its own.
// One older than an hour is no install's (an install stops after 10 minutes); aged by mtime, as mkdtemp names carry no time.
async function sweepTmp(): Promise<void> {
  const t = tmpdir();
  for (const d of await readdir(t).catch(() => [] as string[])) {
    if (!d.startsWith("ext-npm-")) continue;
    const st = await stat(join(t, d)).catch(() => null);
    if (st?.isDirectory() && Date.now() - st.mtimeMs > 3_600_000) await rm(join(t, d), rmOpts).catch(() => {});
  }
}

// One npm install at a time across every gateway: a lease (several gateways share NFS) and a state file any gateway reads.
export function createExtensionLibrary(p: Paths, o: ExtensionLibraryOpts) {
  const lib = p.extensionLibrary, stateFile = join(lib, ".install.json"), leaseFile = join(lib, ".install.lease.json");
  const timeoutMs = o.timeoutMs ?? 10 * 60_000, maxBytes = o.maxBytes ?? 200 * 1024 * 1024, ttl = o.leaseTtlMs ?? 30_000;
  // Unique per process: acquireLease renews (true) for a lease its own owner already holds.
  const holder = new LeaseHolder({ owner: `${o.instance}-${randomUUID()}`, ttlMs: ttl, renewMs: ttl / 3, unref: true });
  holder.start();
  let job: Promise<void> | "starting" | null = null, child: ChildProcess | null = null, stopped = false;
  let finishing = false; // npm is done and the result is being written: the state file may already say so

  async function status(): Promise<InstallState> {
    const s = await readJson<any>(stateFile).catch(() => null);
    if (!s || typeof s !== "object" || !["running", "done", "failed"].includes(s.state) || typeof s.name !== "string") return { state: "idle" };
    const out = { state: s.state, name: s.name, package: String(s.package ?? ""), version: String(s.version ?? ""), startedAt: String(s.startedAt ?? ""), ...(typeof s.endedAt === "string" ? { endedAt: s.endedAt } : {}), ...(typeof s.error === "string" ? { error: s.error } : {}) };
    // A running mark whose lease nobody holds was cut off (crash, kill): no gateway will finish it.
    if (out.state === "running" && !(await readLease(leaseFile).catch(() => ({})))) return { ...out, state: "failed", error: "설치가 중간에 끊겼습니다(관문이 멈췄거나 임대를 잃었습니다). 다시 설치하세요." };
    return out;
  }

  // The name an install is writing now (on any gateway), or null.
  const installing = async () => { const s = await status(); return s.state === "running" ? s.name : null; };

  // trash: the folders the caller removes after it wrote the result (a slow removal must not keep the state file at "running").
  async function install(name: string, pkg: string, version: string, h: LeaseHandle, lost: { v: boolean }, trash: string[]): Promise<void> {
    const alive = () => { if (stopped) throw new Refused("관문이 멈춰 설치를 멈췄습니다.", "stopped"); if (lost.v || !h.fresh()) throw new Refused("설치 임대를 잃어 설치를 멈췄습니다.", "lease"); };
    await sweepTmp();
    const inc = join(lib, `.incoming-${Date.now()}-${randomUUID()}`);
    trash.push(inc);
    const work = await mkdtemp(join(tmpdir(), "ext-npm-"));
    trash.push(work);
    await clean(lib);
    await mkdir(inc);
    await writeFile(join(inc, "package.json"), JSON.stringify({ name: "extension-library-item", private: true, dependencies: { [pkg]: version } }, null, 2));
    for (const d of [join(work, "home", "tmp"), join(work, "home", "AppData", "Roaming", "npm"), join(work, "home", "AppData", "Local")]) await mkdir(d, { recursive: true });
    for (const f of ["user-npmrc", "global-npmrc"]) await writeFile(join(work, f), "");
    alive();
    const r = await runNpm({ nodeExe: o.nodeExe ?? process.execPath, npmCli: o.npmCli!, cwd: inc, work, registry: o.registry, timeoutMs, ...(o.retryMs ? { retryMs: o.retryMs } : {}), onChild: (c) => { child = c; } });
    alive(); // a stop or a lost lease killed npm: say so, not "npm failed"
    if (r.code === "timeout" || r.code === "stuck") throw new Refused(`${Math.round(timeoutMs / 60_000) || 1}분 안에 끝나지 않아 설치를 멈췄습니다.`, "timeout");
    if (r.code !== 0) {
      o.log(`extension install ${name} (${pkg}@${version}): npm exit ${r.code}\n${r.tail}`);
      const line = r.tail.split(/\r?\n/).reverse().find((l) => /^npm (error|ERR!)/.test(l) && !/complete log|A complete log/i.test(l)) ?? "";
      throw new Refused(`npm이 설치에 실패했습니다(${r.code})${line ? `: ${line.slice(0, 300)}` : "."}`, "npm");
    }
    const root = join(inc, "node_modules", ...pkg.split("/"));
    const got = (await readJson<any>(join(root, "package.json")).catch(() => null))?.version;
    if (got !== version) throw new Refused(`설치된 패키지가 ${pkg} ${version}이 아닙니다(${String(got)}).`, "version");
    const problem = lockProblem(await readFile(join(inc, "package-lock.json"), "utf8").catch(() => null), o.registry, pkg, version);
    if (problem) { o.log(`extension install ${name} (${pkg}@${version}): refused, ${problem}`); throw new Refused(`레지스트리 밖에서 받았거나 무결성 값이 없는 패키지가 있어 설치를 거절했습니다: ${problem}`, "lock"); }
    const size = await du(inc, maxBytes);
    if (size > maxBytes) throw new Refused(`설치 결과가 ${Math.round(maxBytes / 1048576)} MiB를 넘어 설치를 거절했습니다.`, "size");
    const meta: ExtMeta = { kind: "npm", package: pkg, version, entry: `node_modules/${pkg}`, carries: await carriesOf(root), size, addedAt: new Date().toISOString() };
    await writeJson(join(inc, "meta.json"), meta);
    const old = await libLock(lib, async () => {
      if (!(await exists(join(lib, name))) && (await names(lib)).length >= MAX_EXTENSIONS) throw new Refused(`보관함이 가득 찼습니다(${MAX_EXTENSIONS}개).`, "full");
      alive();
      return swapIn(lib, name, inc, alive); // checked again between the renames: the last check before the folder goes live
    });
    if (old) trash.push(old);
  }

  return {
    registry: o.registry,
    npm: o.npmCli !== null,
    status,
    installing,
    // Takes the lease and marks the install running; npm then goes on in the background. 409 when one runs here or on another gateway.
    async start(name: string, pkg: string, version: string, subject: string): Promise<InstallState> {
      if (stopped) throw bad("gateway is stopping", 503);
      if (!o.npmCli) throw bad("npm not found on the gateway; set NPM_CLI_PATH", 503);
      if (job && job !== "starting" && finishing) await job; // a request right after the screen showed the result must not get 409
      if (job) throw bad("an extension install is already running", 409);
      job = "starting"; // set before the first await: a second request on this gateway must not take the same-owner lease
      const lost = { v: false };
      let h: LeaseHandle | null = null, state: InstallState;
      try {
        await mkdir(lib, { recursive: true });
        h = await holder.acquire(leaseFile, o.instance, () => { lost.v = true; try { if (child) killTree(child); } catch {} });
        if (!h) throw bad("an extension install is already running", 409);
        state = { state: "running", name, package: pkg, version, startedAt: new Date().toISOString() };
        await writeJson(stateFile, state);
      } catch (e) { await h?.release(); job = null; throw e; }
      const held = h;
      const target = `${name} ${pkg}@${version}`, route = "/v1/admin/extensions/:name/install";
      job = (async () => {
        finishing = false;
        let end: InstallState = { ...state, state: "done" };
        const trash: string[] = [];
        try { await install(name, pkg, version, held, lost, trash); } catch (e: any) {
          if (!(e instanceof Refused)) o.log(`extension install ${name} (${pkg}@${version}): ${e?.stack ?? e}`);
          end = { ...state, state: "failed", error: e instanceof Refused ? e.message : `설치하지 못했습니다(${e?.code ?? e?.message ?? e}).` };
          o.audit({ event: "extension_install_failed", subject, method: "POST", route, status: 400, target, code: e instanceof Refused ? e.code : "error" });
        }
        finishing = true;
        if (end.state === "done") o.audit({ event: "extension_install", subject, method: "POST", route, status: 200, target });
        try { if (!lost.v) await writeJson(stateFile, { ...end, endedAt: new Date().toISOString() }); } catch (e: any) { o.log(`extension install state not written: ${e?.code ?? e}`); }
        await held.release();
        for (const d of trash) await rm(d, rmOpts).catch(() => {}); // the incoming folder is gone after a swap; a leftover is cleaned an hour later
      })().finally(() => { job = null; });
      return state;
    },
    // The gateway is closing: nothing new starts, a running npm is killed and its install recorded as failed. The caller bounds the wait.
    async stop(): Promise<void> {
      stopped = true;
      try { if (child) killTree(child); } catch {}
      if (job && job !== "starting") await job;
      holder.stop();
    },
  };
}

export function registerExtensionLibrary(v1: FastifyInstance, p: Paths, h: AdminHelpers, x: ExtensionLibrary): void {
  const { opts, fail, dirOf, gate } = h;
  const lib = p.extensionLibrary;
  const checkName = (req: any, name: string) => { if (!extNameOk(name)) throw fail(400, "invalid extension name"); req.audit = { target: name }; };
  const notInstalling = async (name: string) => { if ((await x.installing()) === name) throw fail(409, "extension is being installed; wait until it ends"); };

  v1.get("/admin/extensions", opts(), async () => {
    const used = (await profilesUsing(p, "extensions")).uses;
    const extensions = await Promise.all((await names(lib)).map(async (name) => {
      const r = await readExtension(lib, name);
      const usedBy = used.filter((u) => u.values.includes(name)).map((u) => u.profile);
      if (!r.ok) return { name, kind: null, size: 0, updatedAt: null, usedBy, carries: { skills: false, prompts: false }, valid: false, error: r.error };
      const m = r.meta;
      return { name, kind: m.kind, ...(m.kind === "npm" ? { package: m.package, version: m.version } : { file: m.file }), size: m.size, updatedAt: m.addedAt || null, usedBy, carries: m.carries, valid: true };
    }));
    return { extensions, install: await x.status(), registry: x.registry, npm: x.npm };
  });

  v1.put<{ Params: { name: string }; Body: { file: { name: string; content: string } } }>("/admin/extensions/:name", {
    ...opts({ body: { type: "object", additionalProperties: false, required: ["file"], properties: { file: { type: "object", additionalProperties: false, required: ["name", "content"], properties: { name: { type: "string", maxLength: 200 }, content: { type: "string" } } } } } }),
    bodyLimit: 15_728_640, // a 10 MiB file is 13.98 MB as base64 JSON (global limit is 1.1 MB)
  }, async (req) => {
    const name = req.params.name;
    checkName(req, name);
    const { name: file, content } = req.body.file;
    if (!FILE_RE.test(file) || DEVICE_RE.test(file)) throw fail(400, "파일 이름은 영문·숫자·._- 로 된 .ts, .js, .mjs 파일이어야 합니다");
    if (content.length % 4 !== 0 || !B64_RE.test(content)) throw fail(400, "base64가 올바르지 않습니다");
    const data = Buffer.from(content, "base64");
    if (data.length > MAX_FILE) throw fail(400, "파일이 10MiB를 넘습니다");
    await notInstalling(name);
    await mkdir(lib, { recursive: true });
    await clean(lib);
    const inc = join(lib, `.incoming-${Date.now()}-${randomUUID()}`);
    try {
      await mkdir(inc);
      await writeFile(join(inc, file), data);
      const meta: ExtMeta = { kind: "file", file, entry: file, carries: { skills: false, prompts: false }, size: data.length, addedAt: new Date().toISOString() };
      await writeJson(join(inc, "meta.json"), meta);
      const old = await libLock(lib, async () => {
        await notInstalling(name);
        if (!(await exists(join(lib, name))) && (await names(lib)).length >= MAX_EXTENSIONS) throw fail(409, `at most ${MAX_EXTENSIONS} extensions in the library`);
        return swapIn(lib, name, inc);
      });
      if (old) await rm(old, rmOpts).catch(() => {});
      return { ok: true, created: !old };
    } finally { await rm(inc, rmOpts).catch(() => {}); }
  });

  v1.post<{ Params: { name: string }; Body: { package: string; version: string } }>("/admin/extensions/:name/install", opts({
    body: { type: "object", additionalProperties: false, required: ["package", "version"], properties: { package: { type: "string", maxLength: 214 }, version: { type: "string", maxLength: 64 } } },
  }), async (req, reply) => {
    const name = req.params.name;
    checkName(req, name);
    const { package: pkg, version } = req.body;
    if (!PKG_RE.test(pkg)) throw fail(400, "invalid npm package name");
    if (!VER_RE.test(version)) throw fail(400, "version must be an exact x.y.z (ranges and tags are refused)");
    if (!(await exists(join(lib, name))) && (await names(lib)).length >= MAX_EXTENSIONS) throw fail(409, `at most ${MAX_EXTENSIONS} extensions in the library`);
    return reply.code(202).send({ install: await x.start(name, pkg, version, req.caller!.subject) });
  });

  v1.delete<{ Params: { name: string } }>("/admin/extensions/:name", opts(), async (req, reply) => {
    const name = req.params.name;
    checkName(req, name);
    const old = join(lib, `.old-${Date.now()}-${randomUUID()}`); // moved aside first: an agent server never reads a half-deleted folder
    const refused = await libLock(lib, async () => {
      if (!(await names(lib)).includes(name)) throw fail(404, "extension not found");
      await notInstalling(name);
      const { uses, skipped } = await profilesUsing(p, "extensions");
      if (skipped.length) return { error: "profile.json unreadable in some profiles; fix them first", usedBy: [], skipped };
      const usedBy = uses.filter((u) => u.values.includes(name)).map((u) => u.profile);
      if (usedBy.length) return { error: "extension in use", usedBy };
      await renameRetry(join(lib, name), old);
      return null;
    });
    if (refused) return reply.code(409).send(refused);
    await rm(old, rmOpts).catch(() => {});
    return reply.code(204).send();
  });

  v1.put<{ Params: { name: string }; Body: { extensions: string[] } }>("/admin/profiles/:name/extensions", opts({
    body: { type: "object", additionalProperties: false, required: ["extensions"], properties: { extensions: { type: "array", maxItems: 50, uniqueItems: true, items: { type: "string", maxLength: 64 } } } },
  }), async (req) => {
    const dir = await dirOf(req.params.name);
    req.audit = { target: req.params.name };
    const next = req.body.extensions;
    await libLock(lib, async () => { // a delete cannot take an extension away between this check and the write
      for (const n of next) {
        const r = await readExtension(lib, n);
        if (!r.ok) throw fail(422, (await names(lib)).includes(n) ? `extension "${n}" is not usable: ${r.error}` : `unknown extension "${n}"`);
      }
      await profileLock(dir, async () => {
        const pjFile = join(dir, "profile.json");
        const pj = await readJson<any>(pjFile).catch((e) => { if (!(e instanceof SyntaxError)) throw e; return null; });
        if (!pj || typeof pj !== "object" || Array.isArray(pj)) throw fail(422, "profile.json is not valid; fix it first");
        if (next.length) gate(pj);
        const { extensions: _, ...rest } = pj;
        await writeJson(pjFile, next.length ? { ...rest, extensions: next } : rest);
      });
    });
    return { ok: true };
  });
}
