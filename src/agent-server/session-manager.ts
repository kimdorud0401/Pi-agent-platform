import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { chmod, cp, lstat, mkdir, opendir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { acquireLease, readLease, releaseLease, renewLease } from "../shared/lease.ts";
import { readJson, writeJson } from "../shared/json-file.ts";
import { mergeExtraPaths, resolveExtraPaths } from "../shared/extra-paths.ts";
import type { ExtraPath } from "../shared/extra-paths.ts";
import { visibleTo } from "../shared/library.ts";
import type { Category, Library } from "../shared/library.ts";
import { listModelRefs, splitRef } from "../shared/models.ts";
import { assertName, ATTACH_MARK, uploadName } from "../shared/names.ts";
import { paths } from "../shared/paths.ts";
import { loadProfile, runtimeAtLeast15 } from "../shared/profile.ts";
import type { Profile } from "../shared/profile.ts";
import type { SessionMeta } from "../shared/types.ts";
import type { AgentAdapter, StartSpec, TurnUsage } from "./adapter.ts";
import { appendUsage } from "./usage.ts";
import type { UsageLine } from "./usage.ts";
import { cleanupContainers } from "./container.ts";
import type { ContainerSetup, Mount } from "./container.ts";
import { CodeError, type CodeAtResult } from "./code-repos.ts";
import type { CodeRepos } from "./code-repos.ts";
import { CODE_TOOL_PATH } from "./pi-adapter.ts";
import { SessionRunner } from "./session-runner.ts";
import type { SendOptions, SendResult } from "./session-runner.ts";

export type ManagerConfig = {
  nfsRoot: string; logRoot: string; serverId: string; addr: string; maxActive: number; localRunDir: string;
  extraPathRoots: string[];
  adapters: Record<string, AgentAdapter>; cliPathFor?: (profile: Profile) => string; leaseTtlMs?: number; renewMs?: number;
  container?: ContainerSetup; // from the environment; absent or incomplete: container profiles answer 422
  log?: (warning: string) => void; // operator-facing warnings
  codeRepos?: CodeRepos; // from CODE_REPOS_FILE; absent: no profile gets code_at
  library?: Library; // from LIBRARY_ROOTS; absent: sessions read lot data only
  _renew?: typeof renewLease; // test seam: replaces renewLease
  _beforeServerWrite?: () => Promise<void>; // test seam: runs at the start of every servers/<id>.json write
};

export class NotFoundError extends Error {
  statusCode = 404;
}

export const NAME_MAX = 100, AUTO_NAME_MAX = 40;
// One line, no control characters, at most max characters (code points, so a cut never splits an emoji); longer gets "…".
export function cleanName(text: string, max: number): string {
  const chars = Array.from(text.replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim());
  return chars.length > max ? `${chars.slice(0, max).join("").trimEnd()}…` : chars.join("");
}
export class NotOwnerError extends Error {
  statusCode = 409;
  ownerAddr: string;
  constructor(ownerAddr: string) {
    super("session is owned by another server"); // the address travels in ownerAddr only, never in a message
    this.ownerAddr = ownerAddr;
  }
}
export class BusyError extends Error {
  statusCode = 503;
  constructor() {
    super("server is at its active process limit");
  }
}

// A lease this server holds, with everything that must stop before it is released.
type Held = {
  key: string; profile: string; id: string; file: string;
  lastOk: number; renewing?: Promise<void>; runner?: SessionRunner;
  ops: number; counted: boolean; reserving: boolean; lost: boolean; noRelease: boolean; dead: boolean; dropP?: Promise<void>;
  metaQ?: Promise<unknown>; // serializes meta.json read-modify-writes; never rejects
  uploadQ?: Promise<unknown>; // serializes uploads, so two cannot both pass the limit check; never rejects
};

const RUN_DIR_MARKER = ".agent-run-dir";
const CLOCK_WARN_MS = 5000;
const MiB = 1024 * 1024;
export const UPLOAD_MAX = 5 * MiB, UPLOAD_FILES = 20, UPLOAD_TOTAL = 50 * MiB;
const status = (statusCode: number, m: string) => Object.assign(new Error(m), { statusCode });
// The session's uploads folder: true a real folder, null missing, false anything else (a symlink, a file).
const uploadsState = (dir: string) => lstat(dir).then((s) => s.isDirectory(), (e) => { if (e.code === "ENOENT") return null; throw e; });
const GUARD_PATH = path.resolve(import.meta.dirname, "path-guard.ts");
// Folders an extra path may never touch; the install folder holds the guard every session loads.
// The wiki output roots are inside agent/ unless LOT_WIKI_ROOT / LIBRARY_WIKI_ROOT moved them: a workspace or library source on them could rewrite or re-read the wikis.
export const extraForbidden = (nfsRoot: string, logRoot: string, localRunDir: string): string[] => {
  const p = paths(nfsRoot, logRoot);
  return [path.join(nfsRoot, "agent"), logRoot, localRunDir, path.resolve(import.meta.dirname, "../.."), p.lotsRoot, p.libraryRoot];
};

// Where Pi keeps its session files: "pi" sessions use <session>/pi, older ones the session folder itself.
const piFilesDir = (sessionDir: string, meta: Pick<SessionMeta, "filesDir">) => (meta.filesDir === "pi" ? path.join(sessionDir, "pi") : sessionDir);

// The lot wiki's overview; lots processed before the wiki only have summary.md. Regular files only: a symlink is never attached.
const lotSummary = async (lotOut: string): Promise<string | undefined> => {
  for (const f of [path.join(lotOut, "wiki", "overview.md"), path.join(lotOut, "summary.md")]) {
    if (await lstat(f).then((s) => s.isFile(), () => false)) return f;
  }
  return undefined;
};

// Every session reads all of LOG_ROOT: it must not be, hold or sit inside the NFS agent folder (auth/, other sessions) or LOCAL_RUN_DIR (profile copies with keys).
const realish = (p: string): string => { // realpath of the deepest existing ancestor plus the missing tail
  const tail: string[] = [];
  for (let cur = path.resolve(p); ; cur = path.dirname(cur)) {
    try { return path.join(realpathSync(cur), ...tail.reverse()); } catch { if (path.dirname(cur) === cur) return path.resolve(p); tail.push(path.basename(cur)); }
  }
};
export function assertLogRootSeparate(logRoot: string, nfsRoot: string, localRunDir: string): void {
  if (!path.isAbsolute(logRoot)) throw new Error("LOG_ROOT must be an absolute path");
  const fold = (x: string) => (process.platform === "win32" ? x.toLowerCase() : x);
  const log = fold(realish(logRoot));
  const within = (a: string, b: string) => { const r = path.relative(a, b); return !r.startsWith("..") && !path.isAbsolute(r); }; // equal counts as within
  const overlaps = (a: string, b: string) => within(a, b) || within(b, a);
  for (const [name, dir] of [["NFS_ROOT/agent", path.join(nfsRoot, "agent")], ["LOCAL_RUN_DIR", localRunDir]] as const)
    if (overlaps(log, fold(realish(dir)))) throw new Error(`LOG_ROOT must not be, contain or lie inside ${name}: every session can read LOG_ROOT`);
}

export class SessionManager {
  private cfg: ManagerConfig;
  private p: ReturnType<typeof paths>;
  private ttl: number;
  private renewMs: number;
  private held = new Map<string, Held>();
  private acquiring = new Map<string, Promise<Held>>();
  private releasing = new Map<string, Promise<void>>();
  private timers: NodeJS.Timeout[] = [];
  private active = 0;
  private starting = 0; // processes being started on behalf of sessions not yet counted
  private writing: Promise<void> = Promise.resolve();
  private writeBusy = false;
  private adapter: AgentAdapter;
  private stopped = false;
  private usageQ: Promise<void> = Promise.resolve(); // never rejects
  private usageWarnAt = -Infinity;

  constructor(cfg: ManagerConfig) {
    this.cfg = cfg;
    this.p = paths(cfg.nfsRoot, cfg.logRoot);
    this.ttl = cfg.leaseTtlMs ?? 30_000;
    this.renewMs = cfg.renewMs ?? 10_000;
    const pick = (s: StartSpec) => {
      const a = cfg.adapters[s.profile.agent];
      if (!a) throw new Error(`no adapter for agent "${s.profile.agent}"`);
      return a;
    };
    this.adapter = { start: (s) => pick(s).start(s) };
  }

  get activeCount(): number {
    return this.active;
  }

  // ":" in host:port names an alternate data stream on NTFS, so the file name uses "_"; the gateway reads addr from the content.
  private serverFile = () => path.join(this.p.serversDir, `${this.cfg.serverId.replaceAll(":", "_")}.json`);
  private metaFile = (profile: string, id: string) => path.join(this.p.sessionDir(profile, id), "meta.json");

  private boot = randomUUID();
  private draining = false;
  private skewMs?: number;
  private skewWarnAt = -Infinity;
  private wrote = false;
  private readServer = () => readJson<{ updatedAt?: string; host?: string; pid?: number; boot?: string }>(this.serverFile()).catch(() => null);

  private async writeServer() {
    await this.cfg._beforeServerWrite?.();
    await mkdir(this.p.serversDir, { recursive: true });
    // Two starts at the same instant both pass assertNoTwin: the running check at least says so, every tick.
    const cur = this.wrote ? await this.readServer() : null;
    if (cur?.boot && cur.boot !== this.boot) this.cfg.log?.(`another agent server is writing the server file of ${this.cfg.serverId}: ADVERTISE_ADDR must be unique per server, stop one of them`);
    const t0 = Date.now();
    await writeJson(this.serverFile(), {
      addr: this.cfg.addr, active: this.active, updatedAt: new Date().toISOString(), host: os.hostname(), pid: process.pid, boot: this.boot,
      ...(this.draining ? { draining: true } : {}), ...(this.skewMs !== undefined ? { clockSkewMs: this.skewMs } : {}),
    });
    this.wrote = true;
    // Leases compare clocks across servers. The file's mtime is the storage server's clock: our distance from it is published
    // (the admin screen compares servers) and warned about. Never a reason to refuse work: the storage clock may be the wrong one.
    const st = await stat(this.serverFile()).catch(() => null);
    if (!st) return;
    this.skewMs = Math.round((t0 + Date.now()) / 2 - st.mtimeMs);
    if (Math.abs(this.skewMs) > CLOCK_WARN_MS && Date.now() - this.skewWarnAt >= 60_000) {
      this.skewWarnAt = Date.now();
      this.cfg.log?.(`clock differs from the storage clock by ${(this.skewMs / 1000).toFixed(1)} s: check time sync on this server and the storage server (leases compare clocks across servers)`);
    }
  }

  // Deploy: take nothing new and let running answers finish. Resolves true once no session is held, false after maxMs or when `cut` settles.
  async drain(maxMs: number, cut?: Promise<unknown>): Promise<boolean> {
    this.draining = true;
    await this.writeServer().catch(() => {}); // the gateway stops sending new sessions here
    for (const h of [...this.held.values()]) if (h.ops === 0) void this.drop(h); // idle sessions go at once, another server takes them
    const busy = () => this.held.size + this.acquiring.size + this.releasing.size > 0;
    let stop = false;
    void cut?.then(() => { stop = true; }, () => { stop = true; });
    for (const end = Date.now() + maxMs; busy() && !stop && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
    return !busy();
  }

  // Two servers under one ADVERTISE_ADDR would both own every lease (the owner name is the same). A fresh server file that keeps
  // changing means a twin; one that stops changing is a crashed predecessor. No shortcut by host name and pid: cloned machines share host names.
  private async assertNoTwin() {
    const a = await this.readServer();
    if (!a || !(Date.now() - Date.parse(a.updatedAt ?? "") < this.ttl)) return; // missing, unreadable or stale
    await new Promise((r) => setTimeout(r, this.renewMs * 2));
    const b = await this.readServer();
    if (b && b.updatedAt !== a.updatedAt) throw new Error(`another agent server is running as ${this.cfg.serverId}: ADVERTISE_ADDR must be unique per server`);
  }

  private notStopped() {
    if (this.stopped) throw Object.assign(new Error("server is stopping"), { statusCode: 503 });
  }

  async start(): Promise<void> {
    assertLogRootSeparate(this.cfg.logRoot, this.cfg.nfsRoot, this.cfg.localRunDir);
    await this.assertNoTwin(); // first: the cleanup below would remove a running twin's containers and run folders
    // Leftovers of a crashed run hold copies of models.json / auth.json: start from an empty, private folder.
    // A wrong LOCAL_RUN_DIR (`/`, a home folder) must never be emptied: only a folder we marked ourselves is cleared.
    const dir = this.cfg.localRunDir;
    if (!path.isAbsolute(dir)) throw new Error("LOCAL_RUN_DIR must be an absolute path");
    // Containers left by a crashed run of this server go first; a runtime that cannot run fails the start.
    if (this.cfg.container && !("missing" in this.cfg.container)) await cleanupContainers(this.cfg.container, this.cfg.log);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const names = await readdir(dir);
    if (names.length && !names.includes(RUN_DIR_MARKER)) throw new Error(`LOCAL_RUN_DIR ${dir} is not empty and has no ${RUN_DIR_MARKER} marker; refusing to clear it`);
    await Promise.all(names.filter((n) => n !== RUN_DIR_MARKER).map((n) => rm(path.join(dir, n), { recursive: true, force: true })));
    await writeFile(path.join(dir, RUN_DIR_MARKER), "");
    await chmod(dir, 0o700); // only now that the folder is ours; mkdir leaves the mode of an existing folder alone
    await this.writeServer();
    const tick = setInterval(() => {
      if (!this.writeBusy) { // a write slower than the interval (NFS) must not pile up open files
        this.writeBusy = true;
        this.writing = this.writeServer().catch(() => {}).finally(() => { this.writeBusy = false; });
      }
      for (const h of this.held.values()) this.renew(h);
    }, this.renewMs);
    // Hang fence: a renew call stuck on NFS must not keep a process alive past the lease.
    const margin = Math.min(5000, this.ttl / 3);
    const fence = setInterval(() => {
      for (const h of this.held.values()) if (!h.lost && Date.now() - h.lastOk >= this.ttl - margin) this.lost(h);
    }, Math.min(1000, this.renewMs));
    tick.unref(); fence.unref();
    this.timers.push(tick, fence);
  }

  async stop(): Promise<void> {
    this.stopped = true; // from here on nothing new may take a lease
    // Timers keep running until everything is settled: a slow acquire or drop must not let held leases expire.
    await Promise.allSettled([...this.acquiring.values()]); // an acquire in flight ends up in `held` and is dropped below
    await Promise.all([...this.held.values()].map((h) => this.drop(h)));
    await Promise.all([...this.releasing.values()]);
    for (const t of this.timers.splice(0)) clearInterval(t);
    await Promise.race([this.usageQ, new Promise((r) => setTimeout(r, 5000).unref())]); // a hung NFS append must not block shutdown
    await this.writing; // an in-flight tick must not recreate the file after we delete it
    await rm(this.serverFile(), { force: true });
  }

  private renew(h: Held) {
    if (h.renewing || h.dead || h.lost) return;
    const p = (async () => {
      const t0 = Date.now(); // the real expiry is measured from before the call
      try {
        if (await (this.cfg._renew ?? renewLease)(h.file, this.cfg.serverId, this.ttl)) {
          if (!h.lost) h.lastOk = t0;
        } else this.lost(h);
      } catch {
        // A throw (an NFS blip) is never success, but not a loss either: lastOk stays, the next tick retries and the fence drops the process before expiry.
      }
    })();
    h.renewing = p;
    void p.finally(() => { if (h.renewing === p) h.renewing = undefined; });
  }

  private lost(h: Held) {
    if (h.lost) return;
    h.lost = true;
    void this.drop(h, 0); // the lease is gone: no grace for the process
  }

  // Stops the process and renewing, then gives the lease back (unless lost or the folder is being deleted).
  private drop(h: Held, graceMs?: number): Promise<void> {
    if (h.dropP) return h.dropP;
    h.dead = true;
    if (this.held.get(h.key) === h) this.held.delete(h.key);
    const p = (async () => {
      try { await h.runner?.stop(graceMs === undefined ? {} : { graceMs }); } catch {}
      if (!h.lost) {
        // Never overlap renew and release; a renew hung on NFS is waited for at most one ttl, then the lease just expires.
        let t: NodeJS.Timeout | undefined;
        const waited = await Promise.race([h.renewing?.then(() => true), new Promise<boolean>((r) => { t = setTimeout(() => r(false), this.ttl); t.unref(); })]);
        clearTimeout(t);
        if (waited !== false && !h.noRelease) await releaseLease(h.file, this.cfg.serverId).catch(() => {});
      }
      await rm(path.join(this.cfg.localRunDir, h.profile, h.id), { recursive: true, force: true }).catch(() => {});
    })();
    h.dropP = p;
    this.releasing.set(h.key, p);
    void p.finally(() => { if (this.releasing.get(h.key) === p) this.releasing.delete(h.key); });
    return p;
  }

  // A dropped Held never gets a new runner: drop() already stopped the one made at acquire.
  private runnerOf(h: Held): SessionRunner {
    if (h.dead) throw Object.assign(new Error("session stopped"), { statusCode: 503 });
    return h.runner!;
  }

  private acquire(profile: string, id: string): Promise<Held> {
    this.notStopped();
    const key = `${profile}/${id}`;
    const have = this.held.get(key);
    if (have) return Promise.resolve(have);
    if (this.draining) throw Object.assign(new Error("server is draining"), { statusCode: 503 }); // the gateway tries another server
    let p = this.acquiring.get(key);
    if (!p) {
      p = this.doAcquire(key, profile, id).finally(() => this.acquiring.delete(key));
      this.acquiring.set(key, p);
    }
    return p;
  }

  private async doAcquire(key: string, profile: string, id: string): Promise<Held> {
    await this.releasing.get(key);
    const have = this.held.get(key);
    if (have) return have;
    if (!(await readJson<SessionMeta>(this.metaFile(profile, id)))) throw new NotFoundError(`session "${id}" not found`);
    const file = path.join(this.p.sessionDir(profile, id), "lease.json");
    const t = Date.now();
    const ok = await acquireLease(file, this.cfg.serverId, this.cfg.addr, this.ttl).catch(() => false);
    if (!ok) throw new NotOwnerError((await readLease(file).catch(() => null))?.addr ?? "");
    const h: Held = { key, profile, id, file, lastOk: t, ops: 0, counted: false, reserving: false, lost: false, noRelease: false, dead: false };
    h.runner = new SessionRunner(this.adapter, () => this.makeSpec(h.profile, h.id), {
      onActive: () => { this.active++; h.counted = true; this.unreserve(h); },
      onIdle: () => { this.active--; h.counted = false; if (h.ops === 0) void this.drop(h); },
    });
    this.held.set(key, h);
    return h;
  }

  private unreserve(h: Held) {
    if (h.reserving) { h.reserving = false; this.starting--; }
  }

  private async use<T>(profile: string, id: string, needProcess: boolean, fn: (h: Held) => Promise<T>): Promise<T> {
    assertName("profile", profile);
    assertName("session", id);
    for (;;) {
      const h = await this.acquire(profile, id);
      this.notStopped();
      if (h.dead) continue;
      h.ops++;
      try {
        // A session that is still counted (even one whose process is dying) keeps its own slot.
        if (needProcess && !h.counted && !h.reserving) {
          if (this.active + this.starting >= this.cfg.maxActive) throw new BusyError();
          h.reserving = true;
          this.starting++;
        }
        return await fn(h);
      } finally {
        h.ops--;
        if (h.ops === 0) this.unreserve(h);
        if (h.ops === 0 && (!h.runner?.active || this.draining)) await this.drop(h); // awaited: the lease is back before the caller sees the result
      }
    }
  }

  // Runs at every process start: fresh copy of the profile's agent folder, current profile.json.
  private async makeSpec(profileName: string, id: string): Promise<StartSpec> {
    const [profile, meta] = await Promise.all([loadProfile(this.p, profileName), readJson<SessionMeta>(this.metaFile(profileName, id))]);
    if (!meta) throw new NotFoundError(`session "${id}" not found`);
    if (profile.isolation === "account" && profile.allowShellWithoutContainer) this.cfg.log?.(`session ${profileName}/${id} started with shell tools and no container`);
    return this.specFor(profile, meta);
  }

  private async specFor(profile: Profile, meta: SessionMeta): Promise<StartSpec> {
    const sessionDir = this.p.sessionDir(profile.name, meta.id);
    const runDir = path.join(this.cfg.localRunDir, profile.name, meta.id);
    const agentDir = path.join(runDir, "agent");
    const container = profile.isolation === "container";
    const setup = this.cfg.container;
    if (container) {
      if (!setup || "missing" in setup) {
        this.cfg.log?.(`container profile ${profile.name}: missing ${(setup ? setup.missing : ["CONTAINER_RUNTIME", "CONTAINER_IMAGE", "CONTAINER_NETWORK"]).join(", ")}`);
        throw Object.assign(new Error("container runtime not configured"), { statusCode: 422 });
      }
      if (meta.filesDir !== "pi") throw Object.assign(new Error("session predates container isolation; create a new session"), { statusCode: 422 });
    }
    // Checked before any copying; also at every start: a session handed over to another server meets that server's roots.
    const own = meta.extraPaths ?? [];
    if (own.length && !profile.allowSessionPaths) throw Object.assign(new Error("this profile no longer takes session paths; create a new session"), { statusCode: 422 });
    if (meta.workspace && !profile.sessionWorkspace) throw Object.assign(new Error("this profile no longer takes a workspace; create a new session"), { statusCode: 422 });
    // The workspace is resolved alone (it does not count toward the item cap) and goes first: extra[0] is its real path.
    const [ws] = meta.workspace ? await this.resolveExtra([{ path: meta.workspace, write: true }], profile.name) : [];
    const fold = (p: string) => (process.platform === "win32" ? p.toLowerCase() : p);
    const extra = [...(ws ? [ws] : []), ...(await this.resolveExtra(mergeExtraPaths(profile.extraPaths, own), profile.name)).filter((x) => !ws || fold(x.path) !== fold(ws.path))];
    await rm(agentDir, { recursive: true, force: true });
    await mkdir(runDir, { recursive: true, mode: 0o700 });
    await cp(profile.agentDir, agentDir, { recursive: true, force: true });
    // The one answer to "can a prompt block be written for this profile?" (SYSTEM.md, or Pi 1.5+ with APPEND_SYSTEM.md); the run copy is final from here on.
    const sysFile = path.join(agentDir, "SYSTEM.md");
    const promptFile = await stat(sysFile).then(() => sysFile, () => (runtimeAtLeast15(profile.runtimeVersion) ? path.join(agentDir, "APPEND_SYSTEM.md") : null));
    const piDir = piFilesDir(sessionDir, meta);
    const base = container ? piDir : sessionDir;
    let cwd = base;
    const allowedRoots = [base, path.join(agentDir, "skills")];
    // A container sees only its mounts, fixed at start: the folder is made now so a later first upload shows up. Not a real folder: no mount.
    const uploads = path.join(sessionDir, "uploads");
    let mountUploads = false;
    if (container) {
      const st = await uploadsState(uploads);
      if (st === null) await mkdir(uploads);
      mountUploads = st !== false;
      if (mountUploads) allowedRoots.push(uploads);
    }
    if (meta.lot) {
      cwd = this.p.lotOut(meta.lot);
      await mkdir(cwd, { recursive: true });
    }
    if (meta.workspace) cwd = extra[0]!.path;
    // Every session reads all lots' output and raw logs (user decision 2026-11-18); a lot session's cwd lies inside lotsRoot.
    allowedRoots.push(this.p.lotsRoot, this.p.logRoot);
    if (!container || cwd !== base) allowedRoots.unshift(cwd); // a container session without a lot already has cwd in the list
    const cliPath = this.cfg.cliPathFor?.(profile) ??
      path.join(this.p.runtime(profile.agent, profile.runtimeVersion), "node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js");
    // A chosen model that was removed from the profile falls back to the default; meta keeps the choice.
    const model = meta.model && runtimeAtLeast15(profile.runtimeVersion) && (await listModelRefs(profile.agentDir)).includes(meta.model) ? meta.model : undefined;
    allowedRoots.push(...extra.slice(meta.workspace ? 1 : 0).map((x) => x.path)); // the workspace is already in the list as cwd
    // Names this session may read: the profile's choice that the server knows. Unknown ones are skipped with a warning.
    // Without a SYSTEM.md on Pi < 1.5 the [코드] block cannot be written, so the tool would be given without the repository names: no code feature then.
    const codeOff = !!this.cfg.codeRepos && profile.codeRepos.length > 0 && !promptFile;
    if (codeOff) this.cfg.log?.(`profile ${profile.name}: code repositories skipped, runtime below Pi 1.5 without SYSTEM.md cannot carry the [코드] instructions`);
    const known = this.cfg.codeRepos && profile.codeRepos.length && !codeOff ? await this.cfg.codeRepos.names() : [];
    const codeNames: string[] = [];
    for (const n of profile.codeRepos) if (this.cfg.codeRepos && !codeOff && !known.includes(n)) this.cfg.log?.(`profile ${profile.name}: code repository "${n}" is not configured on this server`);
    const codeDirs: string[] = [];
    for (const n of profile.codeRepos.filter((x) => known.includes(x))) {
      const d = this.cfg.codeRepos!.atDir(n);
      // A folder that cannot be made (read-only or broken storage) must not stop the session: that repository is dropped.
      try { await mkdir(d, { recursive: true }); } catch (e: any) { this.cfg.log?.(`profile ${profile.name}: code repository "${n}" skipped, cannot create its folder: ${e?.code ?? e?.message}`); continue; }
      codeNames.push(n); codeDirs.push(d);
    }
    // PR folders (pr/) for profiles with the switch; one that cannot be made drops that repository's PRs only.
    const prNames: string[] = [], prDirs: string[] = [];
    for (const n of profile.codePullRequests ? codeNames : []) {
      const d = this.cfg.codeRepos!.prDir(n);
      try { await mkdir(d, { recursive: true }); } catch (e: any) { this.cfg.log?.(`profile ${profile.name}: pull requests of "${n}" skipped, cannot create its folder: ${e?.code ?? e?.message}`); continue; }
      prNames.push(n); prDirs.push(d);
    }
    allowedRoots.push(...codeDirs, ...prDirs); // at/ and pr/ only: repo.git and tmp/ stay outside
    // Library categories this profile may see, read-only; one whose folders cannot be had is dropped alone.
    const libCats: Category[] = [];
    for (const c of this.cfg.library ? (await this.cfg.library.categories()).filter((x) => !x.builtin && visibleTo(x, profile.name)) : []) {
      try {
        if (!(await stat(c.sourceRoot)).isDirectory()) throw Object.assign(new Error("not a folder"), { code: "ENOTDIR" });
        await mkdir(c.outRoot, { recursive: true });
      } catch (e: any) { this.cfg.log?.(`profile ${profile.name}: library category "${c.name}" skipped: ${e?.code ?? e?.message}`); continue; }
      libCats.push(c);
    }
    allowedRoots.push(...libCats.flatMap((c) => [c.sourceRoot, c.outRoot]));
    // A stopped wiki that left folders behind stays readable and is marked as not updated.
    // opendir stops at the first directory: a category may hold tens of thousands of entries.
    const hasItems = async (d: string) => {
      let dir;
      try {
        dir = await opendir(d);
        for await (const e of dir) if (e.isDirectory()) return true;
      } catch { /* unreadable counts as none */ } finally { await dir?.close().catch(() => {}); }
      return false;
    };
    let libBlock = "";
    if (libCats.length) {
      if (!promptFile) {
        this.cfg.log?.(`profile ${profile.name}: [자료 라이브러리] block skipped, runtime below Pi 1.5 without SYSTEM.md cannot carry it`);
      } else {
        const lines: string[] = [];
        for (const c of libCats) {
          const src = `원본 ${path.join(c.sourceRoot, "<항목>")}`, wiki = `위키 ${path.join(c.outRoot, "<항목>", "wiki")}`;
          const tail = c.wiki ? `${src}, ${wiki} (index.md부터 읽는다)` : (await hasItems(c.outRoot)) ? `${src}, ${wiki} (갱신 중지)` : `${src} (위키 없음)`;
          lines.push(`- ${c.name}: ${c.description}\n  ${tail}`);
        }
        libBlock = `\n[자료 라이브러리]\nlot 말고도 아래 자료를 읽을 수 있다. 모두 읽기 전용이다. 항목 목록은 원본 폴더를 ls로 본다.\n${lines.join("\n")}\n`;
      }
    }
    const spec: StartSpec = { profile, cliPath, agentDir, sessionDir: piDir, sessionId: meta.id, cwd, allowedRoots, fileWriteRoots: [base, ...extra.filter((x) => x.write).map((x) => x.path)], guardPath: GUARD_PATH, ...(model ? { model } : {}), ...(this.cfg.log ? { log: this.cfg.log } : {}) };
    if (container && setup && !("missing" in setup)) {
      const i = cliPath.indexOf(`${path.sep}node_modules${path.sep}`);
      const mounts: Mount[] = [
        { path: i >= 0 ? cliPath.slice(0, i) : path.dirname(cliPath), readOnly: true }, { path: GUARD_PATH, readOnly: true },
        { path: agentDir, readOnly: false }, { path: piDir, readOnly: false },
      ];
      if (mountUploads) mounts.push({ path: uploads, readOnly: true });
      if (codeNames.length) mounts.push({ path: CODE_TOOL_PATH, readOnly: true }, ...[...codeDirs, ...prDirs].map((d) => ({ path: d, readOnly: true })));
      mounts.push(...libCats.flatMap((c) => [c.sourceRoot, c.outRoot]).map((d) => ({ path: d, readOnly: true })));
      for (const dir of [this.p.lotsRoot, this.p.logRoot]) {
        if (await stat(dir).then((s) => s.isDirectory(), () => false)) mounts.push({ path: dir, readOnly: true });
      }
      for (const x of extra) {
        const had = mounts.find((m) => m.path === x.path);
        if (!had) mounts.push({ path: x.path, readOnly: !x.write });
        else if (x.write) had.readOnly = false;
      }
      spec.container = { config: setup, mounts, log: this.cfg.log };
    }
    if (codeNames.length) {
      const codeRepos = this.cfg.codeRepos!;
      const key = `${profile.name}/${meta.id}`;
      const count = (d: number) => this.codeCreated.set(key, (this.codeCreated.get(key) ?? 0) + d);
      // Reserved before the await so parallel calls cannot pass the cap; given back unless a folder was really made.
      const withSlot = async (call: (mayCreate: boolean) => Promise<CodeAtResult>) => {
        const mayCreate = (this.codeCreated.get(key) ?? 0) < 20;
        if (mayCreate) count(1);
        try {
          const r = await call(mayCreate);
          if (mayCreate && !r.created) count(-1);
          return r.text;
        // A timed-out or aborted call may still create its folder in the background, so that reservation stays used.
        } catch (e) { if (mayCreate && !(e instanceof CodeError && e.message === "timed out")) count(-1); throw e; }
      };
      spec.codeAt = { toolPath: CODE_TOOL_PATH, handle: async (args, signal) => {
        if (typeof args.repo !== "string") throw new CodeError("unknown repository");
        if (args.time !== undefined && typeof args.time !== "string") throw new CodeError("time must be ISO 8601 with a time zone");
        const { repo, time } = args;
        return withSlot((mayCreate) => codeRepos.resolve({ repo, ...(time !== undefined ? { time } : {}), allowed: codeNames, mayCreate, signal }));
      } };
      if (prNames.length) spec.codeAt.handlePr = async (args, signal) => {
        if (typeof args.repo !== "string") throw new CodeError("unknown repository");
        if (typeof args.number !== "number") throw new CodeError("bad pull request number");
        if (args.base !== undefined && typeof args.base !== "string") throw new CodeError("bad base branch");
        if (args.head !== undefined && typeof args.head !== "string") throw new CodeError("pull request head changed");
        const { repo, number, base, head } = args;
        return withSlot((mayCreate) => codeRepos.resolvePr({ repo, number, ...(base !== undefined ? { base } : {}), ...(head !== undefined ? { head } : {}), allowed: prNames, mayCreate, signal }));
      };
    }
    // Without these lines a session that is not tied to a lot has no way to know where lot data lives (its cwd is the session folder).
    {
      const file = promptFile;
      if (file) {
        const lines = extra.map((x) => `- ${x.path} (${x.write ? "읽기와 쓰기" : "읽기 전용"})`).join("\n");
        const cur = await readFile(file, "utf8").catch((e) => { if (e?.code === "ENOENT") return ""; throw e; });
        await rm(file, { force: true }); // the run copy may hold a symlink to the NFS original: never write through it
        await writeFile(file, `${cur}

[lot 자료]
- ${path.join(this.p.lotsRoot, "<lot>")} (lot별 정제 결과. 위키는 그 아래 wiki 폴더. 읽기 전용)
- ${path.join(this.p.logRoot, "<lot>")} (lot별 원본 로그. 읽기 전용)
모든 lot을 읽을 수 있다. lot 목록은 위 폴더의 상위 폴더를 ls로 본다.
${libBlock}${codeNames.length ? `
[코드]
읽을 수 있는 저장소: ${codeNames.join(", ")}
코드를 보려면 먼저 code_at 도구로 폴더 경로를 받는다. 돌려받은 폴더는 읽기 전용이다.
- 기본은 최신 배포 코드다: time 없이 부른다.
- lot의 로그가 발생한 시점의 코드가 필요하면, 그 lot의 로그와 위키에서 작업·발생 시각을 확인해 time으로 준다.
- 시각이 여럿이거나, 날짜가 없거나, 시간대를 알 수 없으면 사용자에게 물어 확정한 뒤 부른다.
- 시점 코드는 그 시각에 배포 브랜치 맨 앞에 있던 커밋으로 고른 추정이다. 답에 커밋과 추정임을 밝힌다.
${prNames.length ? "- PR(병합 전 코드)을 보려면 code_pr 도구에 저장소 이름과 PR 번호를 준다. 돌려받은 변경분 파일과 코드 경로를 읽는다.\n" : ""}` : ""}${extra.length ? `
[추가 경로]
${lines}
쓰기는 세션 폴더와 위의 쓰기 경로 안에서만 한다.
` : ""}`);
      }
    }
    return spec;
  }

  private async resolveExtra(items: ExtraPath[], profile: string): Promise<ExtraPath[]> {
    if (!items.length) return [];
    // Registered library sources are read through the library only, and the registry can change, so they are read per call.
    const base = extraForbidden(this.cfg.nfsRoot, this.cfg.logRoot, this.cfg.localRunDir);
    const sources = this.cfg.library ? await this.cfg.library.sources() : [];
    try {
      return await resolveExtraPaths(items, this.cfg.extraPathRoots, [...base, ...sources]);
    } catch (e: any) {
      // The caller sees the same refusal either way; the admin log says when a library source was the reason (no path value).
      if (sources.length && e?.statusCode === 422 && await resolveExtraPaths(items, this.cfg.extraPathRoots, base).then(() => true, () => false)) {
        this.cfg.log?.(`profile ${profile}: an extra path overlaps a library source`);
      }
      throw e;
    }
  }

  async extraPathInfo(profile: string): Promise<{ roots: string[]; sessionPaths: boolean; container: boolean; workspace: boolean }> {
    this.notStopped();
    assertName("profile", profile);
    const pr = await loadProfile(this.p, profile);
    const roots = this.cfg.extraPathRoots;
    return { roots, sessionPaths: roots.length > 0 && pr.allowSessionPaths, container: pr.isolation === "container", workspace: roots.length > 0 && pr.sessionWorkspace };
  }

  // Idle processes only: a turn holds ops > 0 via use(). The drop is not awaited; a request that arrives meanwhile waits on `releasing`.
  restartProfile(profile: string): { restarted: number; busy: number } {
    assertName("profile", profile);
    let restarted = 0, busy = 0;
    for (const h of [...this.held.values()]) {
      if (h.profile !== profile || !h.runner?.active) continue;
      if (h.ops === 0) { restarted++; void this.drop(h); } else busy++;
    }
    return { restarted, busy };
  }

  async create(input: { profile: string; id?: string; owner: string; lot?: string; name?: string; extraPaths?: ExtraPath[]; workspace?: string }): Promise<SessionMeta> {
    this.notStopped();
    assertName("profile", input.profile);
    if (input.lot !== undefined) assertName("lot", input.lot);
    const id = input.id ?? randomUUID();
    assertName("session", id);
    const profile = await loadProfile(this.p, input.profile); // 404 / 422 for an unknown or unusable profile
    const extra = input.extraPaths ?? [];
    if (extra.length) {
      if (!profile.allowSessionPaths) throw Object.assign(new Error("this profile does not take session paths"), { statusCode: 400 });
      await this.resolveExtra(extra, input.profile); // checked now for a fast error; the session meta keeps the paths as sent
    }
    if (input.workspace) {
      if (!profile.sessionWorkspace) throw Object.assign(new Error("this profile does not take a workspace"), { statusCode: 400 });
      if (input.lot) throw Object.assign(new Error("a workspace session cannot have a lot"), { statusCode: 400 });
      await this.resolveExtra([{ path: input.workspace, write: true }], input.profile); // fast error; the meta keeps the value as sent
    }
    if (await readJson<SessionMeta>(this.metaFile(input.profile, id))) throw Object.assign(new Error(`session "${id}" already exists`), { statusCode: 409 });
    const now = new Date().toISOString();
    const meta: SessionMeta = {
      id, profile: input.profile, owner: input.owner,
      ...(input.lot ? { lot: input.lot } : {}), ...(input.name ? { name: input.name } : {}), ...(extra.length ? { extraPaths: extra } : {}), ...(input.workspace ? { workspace: input.workspace } : {}),
      filesDir: "pi", createdAt: now, lastUsedAt: now,
    };
    await mkdir(piFilesDir(this.p.sessionDir(input.profile, id), meta), { recursive: true });
    await writeJson(this.metaFile(input.profile, id), meta);
    return meta;
  }

  async list(profile: string): Promise<SessionMeta[]> {
    this.notStopped();
    assertName("profile", profile);
    let names: string[];
    try {
      names = await readdir(this.p.sessionsRoot(profile));
    } catch (e: any) {
      if (e.code === "ENOENT") return [];
      throw e;
    }
    const metas = await Promise.all(names.map((n) => readJson<SessionMeta>(path.join(this.p.sessionsRoot(profile), n, "meta.json")).catch(() => null)));
    return metas.filter((m): m is SessionMeta => !!m).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async get(profile: string, id: string): Promise<SessionMeta> {
    this.notStopped();
    assertName("profile", profile);
    assertName("session", id);
    const meta = await readJson<SessionMeta>(this.metaFile(profile, id));
    if (!meta) throw new NotFoundError(`session "${id}" not found`);
    return meta;
  }

  // A send in progress, queued ones included. In memory only: a restart ends every run anyway.
  private codeCreated = new Map<string, number>(); // new commit folders per session (profile/id), for the process lifetime
  private sending = new Map<string, number>();
  running(profile: string, id: string): boolean {
    return (this.sending.get(`${profile}/${id}`) ?? 0) > 0;
  }

  send(profile: string, id: string, message: string, opts: SendOptions = {}): Promise<SendResult> {
    const key = `${profile}/${id}`;
    this.sending.set(key, (this.sending.get(key) ?? 0) + 1);
    return this.doSend(profile, id, message, opts).finally(() => {
      const n = this.sending.get(key)! - 1;
      if (n > 0) this.sending.set(key, n); else this.sending.delete(key);
    });
  }

  private doSend(profile: string, id: string, message: string, opts: SendOptions): Promise<SendResult> {
    return this.use(profile, id, true, async (h) => {
      const [meta, prof] = await Promise.all([this.get(profile, id), loadProfile(this.p, profile)]);
      const summaryFile = meta.lot && prof.attachLotSummary ? await lotSummary(this.p.lotOut(meta.lot)) : opts.summaryFile;
      const onUsage = (u: TurnUsage) => this.recordUsage({ at: new Date().toISOString(), profile, sessionId: id, subject: opts.subject ?? "-", ...u });
      const r = await this.runnerOf(h).send(message, { ...opts, summaryFile, onUsage });
      try {
        // contextPct null (just compacted) clears the old value: a stale high percentage would keep warning.
        // An unnamed session takes its first message as name.
        const name = !meta.name ? cleanName(message.split(ATTACH_MARK)[0]!, AUTO_NAME_MAX) : ""; // never the attached files' paths
        await this.patchMeta(h, { lastUsedAt: new Date().toISOString(), ...(r.usage ? { contextPct: r.usage.contextPct ?? undefined } : {}), ...(name ? { name } : {}) });
      } catch {} // the answer exists; a failed bookkeeping write must not hide it
      return r;
    });
  }

  _usageFlush(): Promise<void> { return this.usageQ; } // test-only

  // Queued so stop() can wait for the last lines; a failure is a (rate-limited) warning, never an error of the turn.
  private recordUsage(line: UsageLine) {
    this.usageQ = this.usageQ.then(() => appendUsage(this.p.usageDir, this.cfg.serverId, line)).catch((e) => {
      if (Date.now() - this.usageWarnAt < 60_000) return;
      this.usageWarnAt = Date.now();
      this.cfg.log?.(`usage write failed: ${e?.message ?? e}`);
    });
  }

  // Read-modify-write of meta.json, chained per session so concurrent patches (lastUsedAt, model) never lose each other. null: no meta.
  private patchMeta(h: Held, patch: Partial<SessionMeta>): Promise<SessionMeta | null> {
    const file = this.metaFile(h.profile, h.id);
    const run = (h.metaQ ?? Promise.resolve()).then(async () => {
      const cur = await readJson<SessionMeta>(file);
      if (!cur) return null;
      const next = { ...cur, ...patch };
      await writeJson(file, next);
      return next;
    });
    h.metaQ = run.catch(() => {});
    return run;
  }

  // RPC and meta write run as one runner job. A failed RPC leaves meta unchanged unless the model is in the profile's current models.json
  // (added after the process started): then the process is dropped and restarts on it. The allow-list is the gateway's; a start checks again.
  setModel(profile: string, id: string, model: string): Promise<SessionMeta> {
    const ref = splitRef(model);
    if (!ref) return Promise.reject(Object.assign(new Error("model must be provider/id"), { statusCode: 400 }));
    return this.use(profile, id, false, async (h) => {
      const commit = async () => {
        const meta = await this.patchMeta(h, { model, contextPct: undefined }); // another model may have another context window
        if (!meta) throw new NotFoundError(`session "${id}" not found`);
        return meta;
      };
      const inProfile = async () => (await listModelRefs((await loadProfile(this.p, profile)).agentDir)).includes(model);
      return this.runnerOf(h).setModel(ref.provider, ref.id, commit, inProfile);
    });
  }

  rename(profile: string, id: string, name: string): Promise<SessionMeta> {
    const clean = cleanName(name, NAME_MAX);
    if (!clean) return Promise.reject(Object.assign(new Error("name must not be empty"), { statusCode: 400 }));
    return this.use(profile, id, false, async (h) => {
      const meta = await this.patchMeta(h, { name: clean });
      if (!meta) throw new NotFoundError(`session "${id}" not found`);
      return meta;
    });
  }

  // Writes <session>/uploads/<name> (same name overwrites). Lease holder only, one upload at a time per session.
  upload(profile: string, id: string, rawName: string, data: Buffer): Promise<{ name: string; bytes: number }> {
    const name = uploadName(rawName);
    if (data.length > UPLOAD_MAX) return Promise.reject(status(413, "file larger than 5 MiB"));
    if (data.includes(0)) return Promise.reject(status(415, "text files only"));
    return this.use(profile, id, false, (h) => {
      const run = (h.uploadQ ?? Promise.resolve()).then(() => this.writeUpload(h, name, data));
      h.uploadQ = run.catch(() => {});
      return run;
    });
  }

  private async writeUpload(h: Held, name: string, data: Buffer) {
    const dir = path.join(this.p.sessionDir(h.profile, h.id), "uploads");
    // shortcut: lstat and the write are not atomic (same limit as wiki.ts); only the agent user writes sessions/.
    const st = await uploadsState(dir);
    if (st === false) throw status(409, "uploads is not a folder");
    if (st === null) await mkdir(dir);
    let count = 0, total = 0;
    for (const n of await readdir(dir)) {
      if (n === name || n.startsWith(".")) continue; // the file being replaced and temp files do not count
      const s = await lstat(path.join(dir, n)).catch(() => null);
      if (s?.isFile()) { count++; total += s.size; }
    }
    if (count >= UPLOAD_FILES) throw status(413, `at most ${UPLOAD_FILES} files per session`);
    if (total + data.length > UPLOAD_TOTAL) throw status(413, "at most 50 MiB of files per session");
    const tmp = path.join(dir, `.${randomUUID()}.tmp`); // uploadName never starts with "."
    try {
      await writeFile(tmp, data, { flag: "wx" });
      await rename(tmp, path.join(dir, name));
    } catch (e) {
      await rm(tmp, { force: true }).catch(() => {});
      throw e;
    }
    return { name, bytes: data.length };
  }

  history(profile: string, id: string, noWait = false): Promise<unknown[]> {
    return this.use(profile, id, true, (h) => this.runnerOf(h).history(noWait));
  }

  abort(profile: string, id: string): Promise<void> {
    return this.use(profile, id, false, async (h) => { await h.runner?.abort(); });
  }

  // Removes sessions whose lastUsedAt is older than `days`; returns how many. Sessions this server holds, owned by another server,
  // without a readable meta.json/lastUsedAt, or failing in any way are left alone.
  // shortcut: a message arriving between the check and the delete is not stopped (the session is N days idle); if that matters, take the lease first and re-read meta.
  async pruneSessions(days: number, now = Date.now()): Promise<number> {
    this.notStopped();
    const ms = days * 86_400_000;
    let profiles: string[];
    try { profiles = await readdir(this.p.sessionsBase); } catch { return 0; }
    const all: { profile: string; id: string; at: number }[] = [];
    for (const profile of profiles) {
      try {
        for (const m of await this.list(profile)) {
          const at = Date.parse(m.lastUsedAt);
          if (Number.isFinite(at)) all.push({ profile, id: m.id, at });
        }
      } catch {}
    }
    // A clock far ahead of the sessions must not delete everything: also keep `days` before the newest lastUsedAt (like pruneAudit).
    const cutoff = Math.min(now - ms, all.reduce((m, s) => Math.max(m, s.at), -Infinity) - ms);
    let removed = 0;
    for (const s of all) {
      if (s.at >= cutoff || this.held.has(`${s.profile}/${s.id}`)) continue;
      try { await this.remove(s.profile, s.id); removed++; } catch {} // NotOwnerError, stopping, bad name: next time
    }
    return removed;
  }

  async remove(profile: string, id: string): Promise<void> {
    this.notStopped();
    assertName("profile", profile);
    assertName("session", id);
    let h: Held;
    do { h = await this.acquire(profile, id); this.notStopped(); } while (h.dead);
    h.noRelease = true; // the lease files go away with the folder
    await this.drop(h); // runner stopped, renewing stopped
    await rm(this.p.sessionDir(profile, id), { recursive: true, force: true });
    this.codeCreated.delete(`${profile}/${id}`);
  }
}
