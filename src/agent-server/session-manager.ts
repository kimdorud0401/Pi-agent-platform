import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, opendir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { readLease, renewLease } from "../shared/lease.ts";
import { LeaseHolder, type LeaseHandle } from "../shared/lease-holder.ts";
import { readJson, writeJson } from "../shared/json-file.ts";
import { overlap, resolveReal, RUN_DIR_MARKERS } from "../shared/extra-paths.ts";
import type { ExtraPath } from "../shared/extra-paths.ts";
import { listModelRefs, splitRef } from "../shared/models.ts";
import { assertName, ATTACH_MARK, AUTO_NAME_MAX, cleanName, NAME_MAX, uploadName } from "../shared/names.ts";
import { paths } from "../shared/paths.ts";
import { loadProfile } from "../shared/profile.ts";
import type { AgentEvent, SessionMeta } from "../shared/types.ts";
import type { AgentAdapter, StartSpec, TurnUsage } from "./adapter.ts";
import { appendUsage } from "./usage.ts";
import { PLATFORM_PROMPTS } from "../shared/prompt-versions.ts";
import type { UsageLine } from "./usage.ts";
import { cleanupContainers, WRAPPED_SECRETS } from "./container.ts";
import { createConfinement } from "./confinement.ts";
import { createSessionStart, piFilesDir, sessionCwd, uploadsState } from "./session-start.ts";
import { readSessionImage } from "./session-image.ts";
import type { StartConfig } from "./session-start.ts";
import { SessionRunner } from "./session-runner.ts";
import { bundleNames } from "./scripts.ts";
import type { SendOptions, SendResult } from "./session-runner.ts";
import { withSubscription } from "./subscription-inject.ts";
import type { Relay } from "./subscription-relay.ts";
import { createOrchestration, type TaskRecord } from "./orchestration.ts";
import { createConfirmCards, type CardAnswer, type CardEvent, type TurnCards } from "./confirm-cards.ts";

export type ManagerConfig = StartConfig & {
  serverId: string; addr: string; maxActive: number;
  confirmWaitMin?: number; // CONFIRM_WAIT_MIN: how long a confirmation card waits for its answer; absent: 30
  adapters: Record<string, AgentAdapter>; leaseTtlMs?: number; renewMs?: number;
  relay?: Relay; // subscription models: dummy credentials in the run copy, a loopback relay holds the real token
  _renew?: typeof renewLease; // test seam: replaces renewLease
  _beforeServerWrite?: () => Promise<void>; // test seam: runs at the start of every servers/<id>.json write
};

export class NotFoundError extends Error {
  statusCode = 404;
}

export { AUTO_NAME_MAX, cleanName, NAME_MAX } from "../shared/names.ts";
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
  lease: LeaseHandle; runner?: SessionRunner;
  ops: number; counted: boolean; reserving: boolean; noRelease: boolean; dead: boolean; dropP?: Promise<void>;
  metaQ?: Promise<unknown>; // serializes meta.json read-modify-writes; never rejects
  uploadQ?: Promise<unknown>; // serializes uploads, so two cannot both pass the limit check; never rejects
  texts?: Pick<UsageLine, "prompts" | "system">; // of the process now running (StartSpec), for the usage lines
};

// What an attached client gets (attach()): gap (the log's head was dropped), the turn's events, end (the turn settled).
export type AttachEvent = AgentEvent | { type: "gap" } | { type: "end" };
// The events of one turn, for clients that attach while it runs. owned: a turn started into it; else attach() made it for a send
// that has not started yet, and the next turn to start adopts it.
type Turn = { events: AgentEvent[]; bytes: number; gap: boolean; subs: Set<(e: AttachEvent) => void>; owned: boolean };
const TURN_LOG_MAX = 2 * 1024 * 1024, TURN_ARGS_MAX = 20_000;
export const ATTACH_MAX = 32; // clients per turn; one more gets null (204: the screens poll the status instead)
const sizeOf = (e: AgentEvent) => Buffer.byteLength(JSON.stringify(e));
const notify = (t: Turn, e: AttachEvent) => { for (const s of [...t.subs]) try { s(e); } catch {} };

const RUN_DIR_MARKER = RUN_DIR_MARKERS.agent;
const CLOCK_WARN_MS = 5000;
const ORCH_STOP_MS = 3000; // how long a stop waits for delegate calls to end and write their records
const MiB = 1024 * 1024;
export const UPLOAD_MAX = 5 * MiB, UPLOAD_FILES = 20, UPLOAD_TOTAL = 50 * MiB;
const status = (statusCode: number, m: string) => Object.assign(new Error(m), { statusCode });
const deleting = () => status(409, "session is being deleted"); // no ownerAddr: the gateway passes it on as is
// The lot wiki's overview; lots processed before the wiki only have summary.md. Regular files only: a symlink is never attached.
const lotSummary = async (lotOut: string): Promise<string | undefined> => {
  for (const f of [path.join(lotOut, "wiki", "overview.md"), path.join(lotOut, "summary.md")]) {
    if (await lstat(f).then((s) => s.isFile(), () => false)) return f;
  }
  return undefined;
};

// A delegated child of `parent` for a deletion: it names that session as parent and has its owner (another user's session that
// names it, or the parent itself, is never one).
const childOf = (m: SessionMeta, parent: SessionMeta) => m.parent === parent.id && m.id !== parent.id && m.owner === parent.owner;

// Every session reads all of LOG_ROOT: it must not be, hold or sit inside the NFS agent folder (auth/, other sessions) or LOCAL_RUN_DIR (profile copies with keys).
export function assertLogRootSeparate(logRoot: string, nfsRoot: string, localRunDir: string, runDirName = "LOCAL_RUN_DIR"): void {
  if (!path.isAbsolute(logRoot)) throw new Error("LOG_ROOT must be an absolute path");
  const log = resolveReal(logRoot);
  for (const [name, dir] of [["NFS_ROOT/agent", path.join(nfsRoot, "agent")], [runDirName, localRunDir]] as const)
    if (overlap(log, resolveReal(dir))) throw new Error(`LOG_ROOT must not be, contain or lie inside ${name}: every session can read LOG_ROOT`);
}

export class SessionManager {
  private cfg: ManagerConfig;
  private p: ReturnType<typeof paths>;
  private sessionStart: ReturnType<typeof createSessionStart>;
  private confinement: ReturnType<typeof createConfinement>;
  private ttl: number;
  private renewMs: number;
  private leases: LeaseHolder;
  private held = new Map<string, Held>();
  private acquiring = new Map<string, Promise<Held>>();
  private releasing = new Map<string, Promise<void>>();
  // `profile/id` -> how many deletions (remove, prune, discard) hold it: no new turn, child or lease until they end.
  private removing = new Map<string, number>();
  private timers: NodeJS.Timeout[] = [];
  private active = 0;
  private starting = 0; // processes being started on behalf of sessions not yet counted
  private writing: Promise<void> = Promise.resolve();
  private writeBusy = false;
  private adapter: AgentAdapter;
  private stopped = false;
  private usageQ: Promise<void> = Promise.resolve(); // never rejects
  private usageWarnAt = -Infinity;
  private orch: ReturnType<typeof createOrchestration>;
  private cards: ReturnType<typeof createConfirmCards>;
  private metaCache = new Map<string, { key: string; meta: SessionMeta }>(); // `profile/id`; list() only, never trusted without a stat (other servers write meta.json over NFS)

  constructor(cfg: ManagerConfig) {
    this.cfg = cfg;
    this.p = paths(cfg.nfsRoot, cfg.logRoot);
    this.sessionStart = createSessionStart(cfg);
    this.confinement = createConfinement(cfg);
    this.ttl = cfg.leaseTtlMs ?? 30_000;
    this.renewMs = cfg.renewMs ?? 10_000;
    this.leases = new LeaseHolder({ owner: cfg.serverId, ttlMs: this.ttl, renewMs: this.renewMs, unref: true, renew: cfg._renew });
    const pick = (s: StartSpec) => {
      const a = cfg.adapters[s.profile.agent];
      if (!a) throw new Error(`no adapter for agent "${s.profile.agent}"`);
      return a;
    };
    this.adapter = withSubscription({ start: (s) => pick(s).start(s) }, cfg.relay);
    // Built without ALLOW_ORCHESTRATION too: GET .../tasks still reads records written while it was on (the numbers are then unused).
    this.orch = createOrchestration(cfg.orchestration ?? { maxParallel: 4, maxChildren: 20, taskTimeoutSec: 1800 }, {
      sessionDir: (profile, id) => this.p.sessionDir(profile, id), get: (profile, id) => this.get(profile, id), create: (i) => this.create(i),
      send: (profile, id, message, opts) => this.send(profile, id, message, opts), release: (profile, id) => this.releaseIdle(profile, id),
      discard: (profile, id) => this.discard(profile, id), ...(cfg.log ? { log: cfg.log } : {}),
    });
    this.cards = createConfirmCards({ waitMin: cfg.confirmWaitMin ?? 30 });
  }

  get activeCount(): number {
    return this.active;
  }

  private serverFile = () => this.p.serverFile(this.cfg.serverId);
  private metaFile = (profile: string, id: string) => path.join(this.p.sessionDir(profile, id), "meta.json");

  private boot = randomUUID();
  private draining = false;
  private skewMs?: number;
  private skewWarnAt = -Infinity;
  private wrote = false;
  private skillLibErr?: string; // last code from opening the skill library, logged when it changes
  private readServer = () => readJson<{ updatedAt?: string; host?: string; pid?: number; boot?: string }>(this.serverFile()).catch(() => null);

  private async writeServer() {
    await this.cfg._beforeServerWrite?.();
    await mkdir(this.p.serversDir, { recursive: true });
    // Two starts at the same instant both pass assertNoTwin: the running check at least says so, every tick.
    const cur = this.wrote ? await this.readServer() : null;
    if (cur?.boot && cur.boot !== this.boot) this.cfg.log?.(`another agent server is writing the server file of ${this.cfg.serverId}: ADVERTISE_ADDR must be unique per server, stop one of them`);
    // The gateway shows a warning: sessions here start without their assigned skills. No folder is no warning (no skill uploaded yet).
    const libErr = await opendir(this.p.skillLibrary).then((d) => d.close().then(() => undefined), (e) => (e?.code === "ENOENT" ? undefined : String(e?.code ?? "EIO")));
    if (libErr !== this.skillLibErr && libErr) this.cfg.log?.(`skill library is not readable by this server (${libErr}): sessions start without their assigned skills`);
    this.skillLibErr = libErr;
    const t0 = Date.now();
    await writeJson(this.serverFile(), {
      addr: this.cfg.addr, active: this.active, updatedAt: new Date().toISOString(), host: os.hostname(), pid: process.pid, boot: this.boot,
      ...(this.draining ? { draining: true } : {}), ...(this.skewMs !== undefined ? { clockSkewMs: this.skewMs } : {}), ...(libErr ? { skillLibraryError: libErr } : {}),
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
    }, this.renewMs);
    tick.unref();
    this.timers.push(tick);
    this.leases.start();
  }

  async stop(): Promise<void> {
    this.stopped = true; // from here on nothing new may take a lease
    this.orch.stopAll(); // delegate calls stop their children now, so the tasks end as stopped
    // Timers keep running until everything is settled: a slow acquire or drop must not let held leases expire.
    await Promise.allSettled([...this.acquiring.values()]); // an acquire in flight ends up in `held` and is dropped below
    await Promise.all([...this.held.values()].map((h) => this.drop(h)));
    await Promise.all([...this.releasing.values()]);
    await this.orch.idle(ORCH_STOP_MS); // their unsent children go and their records are written (leases still renew meanwhile)
    await Promise.all([...this.releasing.values()]);
    for (const t of this.timers.splice(0)) clearInterval(t);
    this.leases.stop();
    await Promise.race([this.usageQ, new Promise((r) => setTimeout(r, 5000).unref())]); // a hung NFS append must not block shutdown
    await this.writing; // an in-flight tick must not recreate the file after we delete it
    await rm(this.serverFile(), { force: true });
  }

  // Stops the process and renewing, then gives the lease back (unless lost or the folder is being deleted).
  private drop(h: Held, graceMs?: number): Promise<void> {
    if (h.dropP) return h.dropP;
    h.dead = true;
    void h.lease.stopRenewing(); // renewing stops now, not after the process is stopped
    if (this.held.get(h.key) === h) this.held.delete(h.key);
    const p = (async () => {
      try { await h.runner?.stop(graceMs === undefined ? {} : { graceMs }); } catch {}
      await (h.noRelease ? h.lease.stopRenewing() : h.lease.release()); // a lost lease is never released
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

  private mark(keys: string[]) { for (const k of keys) this.removing.set(k, (this.removing.get(k) ?? 0) + 1); }
  private unmark(keys: string[]) {
    for (const k of keys) { const n = (this.removing.get(k) ?? 1) - 1; if (n > 0) this.removing.set(k, n); else this.removing.delete(k); }
  }
  // In use here: a turn or request holds it, is taking it, is letting it go, or a deletion has it.
  private busy(key: string): boolean { return this.held.has(key) || this.acquiring.has(key) || this.releasing.has(key) || this.removing.has(key); }

  // removal: the deletion's own acquire, which a session being deleted still lets through.
  private acquire(profile: string, id: string, removal = false): Promise<Held> {
    this.notStopped();
    const key = `${profile}/${id}`;
    if (!removal && this.removing.has(key)) throw deleting();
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
    const lease = await this.leases.acquire(file, this.cfg.addr, () => void this.drop(h, 0)).catch(() => null); // lost: no grace for the process
    if (!lease) throw new NotOwnerError((await readLease(file).catch(() => null))?.addr ?? "");
    const h: Held = { key, profile, id, file, lease, ops: 0, counted: false, reserving: false, noRelease: false, dead: false };
    h.runner = new SessionRunner(this.adapter, async () => { const spec = await this.makeSpec(h.profile, h.id); h.texts = { ...(spec.prompts ? { prompts: spec.prompts } : {}), ...(spec.system ? { system: spec.system } : {}) }; return spec; }, {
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
    const key = `${profileName}/${id}`;
    const spec = await this.sessionStart.specFor(profile, meta, (args, signal) => this.orch.handle(profileName, id, args, signal),
      { handle: (args, signal, emit) => this.cards.ask(key, args, signal, emit), offered: () => this.cards.offered(key) });
    const secrets = this.secrets.get(profileName);
    // Loud, never a start without them: no value goes on a command line or into a file instead.
    if (secrets && spec.container?.config.wrapped) throw Object.assign(new Error(WRAPPED_SECRETS), { statusCode: 422 });
    if (secrets) spec.secretEnv = secrets;
    return spec;
  }

  // Secret environment variables per profile, as the gateway last handed them over with a message or history read (http.ts).
  // Memory only: never a file, a log line or an answer. A process start always runs inside such a request (or a delegated child's,
  // inside its parent's turn), so the map is current for it; after a restart the first request fills it again.
  private secrets = new Map<string, Record<string, string>>();
  // The gateway's revision of the set held (kept after a clear): a late request carrying an older one must not bring back a
  // removed or replaced value. Memory only, like the values; empty after a restart.
  private secretRevs = new Map<string, number>();
  // An empty set clears: the gateway sends no header for a profile without secrets. rev absent: an older gateway, applied as before.
  setProfileSecrets(profile: string, secrets: Record<string, string>, rev?: number): void {
    if (rev !== undefined) {
      if (rev < (this.secretRevs.get(profile) ?? 0)) return;
      this.secretRevs.set(profile, rev);
    }
    if (Object.keys(secrets).length) this.secrets.set(profile, secrets); else this.secrets.delete(profile);
  }

  // A delegated child that answered: its process goes now instead of holding a MAX_ACTIVE slot until the idle timeout. Not while anything else uses the session.
  private async releaseIdle(profile: string, id: string): Promise<void> {
    const h = this.held.get(`${profile}/${id}`);
    if (h && h.ops === 0) await this.drop(h);
  }

  // A delegated child that never got its message: its process (if one started) and its folder go (true). Only with this server's lease
  // and nothing else on it: one another server holds, or one a request uses (a person's turn: releaseIdle's condition), stays (false).
  // Takes the lease without acquire(), so it works while the server drains or stops.
  private async discard(profile: string, id: string): Promise<boolean> {
    const key = `${profile}/${id}`;
    await this.acquiring.get(key)?.catch(() => {});
    const h = this.held.get(key);
    if ((h && h.ops > 0) || this.acquiring.has(key) || this.removing.has(key)) return false;
    this.mark([key]); // in the same tick as the check: no request takes it from here
    try {
      if (h) { h.noRelease = true; await this.drop(h); }
      else {
        await this.releasing.get(key);
        const lease = await this.leases.acquire(path.join(this.p.sessionDir(profile, id), "lease.json"), this.cfg.addr, () => {}).catch(() => null);
        if (!lease) return false;
        await lease.stopRenewing(); // the lease file goes with the folder
      }
      await this.wipe(profile, id);
      return true;
    } finally { this.unmark([key]); }
  }

  // The delegated tasks of a parent session (orchestration.ts); [] for a session that never delegated.
  async tasks(profile: string, id: string): Promise<TaskRecord[]> {
    await this.get(profile, id); // 404 for a missing session; checks the names
    return this.orch.list(profile, id);
  }

  // What the screen may offer, as confinement.ts answers; free: the profile's sessions run unconfined here; orchestration/orchestrate: only with ALLOW_ORCHESTRATION.
  async extraPathInfo(profile: string): Promise<{ roots: string[]; runPathRoots: string[]; sessionPaths: boolean; container: boolean; workspace: boolean; free: boolean; orchestration?: true; orchestrate?: boolean }> {
    this.notStopped();
    assertName("profile", profile);
    const pr = await loadProfile(this.p, profile);
    return { ...(await this.confinement.offer(pr)), container: pr.isolation === "container" };
  }

  scriptBundles(): Promise<string[]> { return this.cfg.scriptRoot ? bundleNames(this.cfg.scriptRoot) : Promise.resolve([]); }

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

  // The answer is the meta plus free: true for a free profile's session (for the gateway's audit; never written to meta.json).
  // parent, task, createdAt: set only by the delegate tool (orchestration.ts); the internal HTTP body cannot carry them.
  async create(input: { profile: string; id?: string; owner: string; lot?: string; name?: string; extraPaths?: ExtraPath[]; workspace?: string; group?: string; parent?: string; task?: string; createdAt?: string }): Promise<SessionMeta & { free?: true }> {
    this.notStopped();
    assertName("profile", input.profile);
    if (input.lot !== undefined) assertName("lot", input.lot);
    const id = input.id ?? randomUUID();
    assertName("session", id);
    if (input.parent && this.removing.has(`${input.profile}/${input.parent}`)) throw deleting(); // no child for a parent being deleted
    const profile = await loadProfile(this.p, input.profile); // 404 / 422 for an unknown or unusable profile
    const { free } = await this.confinement.checkCreate(profile, { extraPaths: input.extraPaths ?? [], workspace: input.workspace, lot: input.lot });
    const extra = input.extraPaths ?? [];
    if (await readJson<SessionMeta>(this.metaFile(input.profile, id))) throw Object.assign(new Error(`session "${id}" already exists`), { statusCode: 409 });
    const now = input.createdAt ?? new Date().toISOString();
    const meta: SessionMeta = {
      id, profile: input.profile, owner: input.owner,
      ...(input.lot ? { lot: input.lot } : {}), ...(input.name ? { name: input.name } : {}), ...(extra.length ? { extraPaths: extra } : {}), ...(input.workspace ? { workspace: input.workspace } : {}),
      ...(input.group ? { group: input.group } : {}), ...(input.parent ? { parent: input.parent } : {}), ...(input.task ? { task: input.task } : {}), filesDir: "pi", createdAt: now, lastUsedAt: now,
    };
    await mkdir(piFilesDir(this.p.sessionDir(input.profile, id), meta), { recursive: true });
    await writeJson(this.metaFile(input.profile, id), meta);
    return free ? { ...meta, free: true } : meta;
  }

  // A folder's meta.json through metaCache (a stat decides whether it is still good); null when unreadable.
  private async cachedMeta(profile: string, n: string): Promise<SessionMeta | null> {
    const ck = `${profile}/${n}`;
    try {
      const file = path.join(this.p.sessionsRoot(profile), n, "meta.json");
      const st = await stat(file);
      const key = `${st.mtimeMs}:${st.size}:${st.ino}`; // writeJson renames, so the inode changes on every write
      const hit = this.metaCache.get(ck);
      if (hit?.key === key) return hit.meta;
      const meta = await readJson<SessionMeta>(file);
      if (!meta) { this.metaCache.delete(ck); return null; }
      this.metaCache.set(ck, { key, meta });
      return meta;
    } catch { this.metaCache.delete(ck); return null; }
  }

  async list(profile: string): Promise<SessionMeta[]> {
    this.notStopped();
    assertName("profile", profile);
    let names: string[];
    try {
      names = await readdir(this.p.sessionsRoot(profile));
    } catch (e: any) {
      if (e.code !== "ENOENT") throw e;
      names = []; // falls through to the sweep below: the folder is gone, so are its cache entries
    }
    const metas = await Promise.all(names.map((n) => this.cachedMeta(profile, n)));
    const live = new Set(names.map((n) => `${profile}/${n}`));
    for (const k of this.metaCache.keys()) if (k.startsWith(`${profile}/`) && !live.has(k)) this.metaCache.delete(k);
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

  // One image file of the session (session-image.ts), read from the folder Pi would use as cwd. Takes no lease and starts no process.
  async image(profile: string, id: string, raw: string) {
    const meta = await this.get(profile, id);
    const prof = await loadProfile(this.p, profile);
    // A profile that no longer allows what the session was made with is the same "not found" as any other path problem here.
    const { extra } = await this.confinement.forStart(prof, meta).catch(() => { throw Object.assign(new Error("image not found"), { statusCode: 404 }); });
    return readSessionImage(sessionCwd(this.p, this.p.sessionDir(profile, id), meta, prof.isolation === "container", extra), extra.map((x) => x.path), raw);
  }

  // A send in progress, queued ones included. In memory only: a restart ends every run anyway.
  private sending = new Map<string, number>();
  running(profile: string, id: string): boolean {
    return (this.sending.get(`${profile}/${id}`) ?? 0) > 0;
  }

  // The confirmation card waiting in the session's running turn (its open event), else undefined. Memory only, like running().
  pendingCard(profile: string, id: string): CardEvent | undefined {
    return this.cards.pending(`${profile}/${id}`);
  }

  // The user's answer to the waiting card (confirm-cards.ts answer: 204, or 400/404/409/410). No lease, no queue: read-only like attach().
  answerCard(profile: string, id: string, body: CardAnswer): void {
    assertName("profile", profile);
    assertName("session", id);
    this.cards.answer(`${profile}/${id}`, body);
  }

  // The current turn's log per `profile/id`; at most one, dropped when its send settles. In memory only, like `sending`.
  private turns = new Map<string, Turn>();

  // Replays the session's current turn (gap first if its head was dropped) and subscribes to the rest in one synchronous step, so no
  // event is sent twice or lost; end comes once the turn settles. null: no send is queued or running here, or the turn already has
  // ATTACH_MAX clients (checked before any replay: the route writes its 200 head on the first event). Read-only: no lease, no process.
  // Returns the unsubscribe function.
  attach(profile: string, id: string, sub: (e: AttachEvent) => void): (() => void) | null {
    if (!this.running(profile, id)) return null;
    const key = `${profile}/${id}`;
    let t = this.turns.get(key);
    if (t && t.subs.size >= ATTACH_MAX) return null;
    if (!t) this.turns.set(key, (t = { events: [], bytes: 0, gap: false, subs: new Set(), owned: false })); // queued or starting: the turn adopts it
    if (t.gap) sub({ type: "gap" });
    for (const e of t.events) sub(e);
    t.subs.add(sub);
    return () => { t.subs.delete(sub); };
  }

  // A turn starts: it takes the record attach() made for it, else a fresh one (the previous turn is over: its clients get end).
  private beginTurn(key: string): Turn {
    const cur = this.turns.get(key);
    if (cur && !cur.owned) { cur.owned = true; return cur; }
    if (cur) this.closeTurn(key, cur);
    const t: Turn = { events: [], bytes: 0, gap: false, subs: new Set(), owned: true };
    this.turns.set(key, t);
    return t;
  }

  private closeTurn(key: string, t: Turn) {
    if (this.turns.get(key) === t) this.turns.delete(key);
    notify(t, { type: "end" });
    t.subs.clear();
  }

  // Live events go out as they came; the log merges consecutive text, cuts long tool arguments and keeps the newest TURN_LOG_MAX bytes.
  private logEvent(t: Turn, e: AgentEvent) {
    if (e.type === "done" || e.type === "error") return; // the answer's end is the client's history read
    notify(t, e);
    const last = t.events.at(-1);
    if (e.type === "text" && last?.type === "text") {
      t.events[t.events.length - 1] = { type: "text", delta: last.delta + e.delta }; // a new object: the caller may keep the old one
      t.bytes += Buffer.byteLength(JSON.stringify(e.delta)) - 2;
    } else {
      const args = e.type === "tool_start" && e.args !== undefined ? JSON.stringify(e.args) : "";
      const entry: AgentEvent = e.type === "tool_start" && args.length > TURN_ARGS_MAX ? { ...e, args: `${args.slice(0, TURN_ARGS_MAX)}…` } : { ...e };
      t.events.push(entry);
      t.bytes += sizeOf(entry);
    }
    while (t.bytes > TURN_LOG_MAX && t.events.length > 1) { t.bytes -= sizeOf(t.events.shift()!); t.gap = true; }
    const only = t.events[0];
    if (t.bytes > TURN_LOG_MAX && only?.type === "text") { // one answer longer than the cap: keep its tail
      t.events[0] = { type: "text", delta: only.delta.slice(-TURN_LOG_MAX / 4) };
      t.bytes = sizeOf(t.events[0]);
      t.gap = true;
    }
  }

  send(profile: string, id: string, message: string, opts: SendOptions = {}): Promise<SendResult> {
    const key = `${profile}/${id}`;
    this.sending.set(key, (this.sending.get(key) ?? 0) + 1);
    let turn: Turn | undefined; // set when this send's turn starts
    let cards: TurnCards | undefined; // this turn's confirmation cards, from the same moment
    const onEvent = (e: AgentEvent) => { if (turn) this.logEvent(turn, e); opts.onEvent?.(e); };
    return this.doSend(profile, id, message, { ...opts, onEvent }, () => { turn = this.beginTurn(key); cards = this.cards.begin(key, opts.cards === true); }).finally(() => {
      const n = this.sending.get(key)! - 1;
      if (n > 0) this.sending.set(key, n); else this.sending.delete(key); // first: a client that gets end and asks sees running false
      if (cards) this.cards.end(key, cards);
      if (turn) this.closeTurn(key, turn);
      const waiting = this.turns.get(key);
      if (waiting && n <= 0) this.closeTurn(key, waiting); // attach() made it for a send that never started
    });
  }

  private doSend(profile: string, id: string, message: string, opts: SendOptions, begin: () => void): Promise<SendResult> {
    return this.use(profile, id, true, async (h) => {
      opts.onOwned?.(); // this server holds the lease: a hand-off from the gateway is for us
      // Queued before any read, so turns reach the agent in the order the requests came; the reads run when the turn starts, so they are current.
      let meta!: SessionMeta, startedAt: string | undefined, at: string | undefined;
      const prepare = async () => {
        startedAt = new Date().toISOString();
        begin(); // the turn is the session's current one from here (the runner calls prepare first)
        const [m, prof] = await Promise.all([this.get(profile, id), loadProfile(this.p, profile)]);
        meta = m;
        return m.lot && prof.attachLotSummary ? await lotSummary(this.p.lotOut(m.lot)) : opts.summaryFile;
      };
      const onUsage = (u: TurnUsage, failed: boolean) => this.recordUsage({ at: (at = new Date().toISOString()), profile, sessionId: id, subject: opts.subject ?? "-", ...u, ...h.texts, platform: PLATFORM_PROMPTS,
        ...(startedAt ? { startedAt } : {}), ...(failed ? { failed: true as const } : {}), ...(opts.screen ? { screen: true as const } : {}) });
      const r = await this.runnerOf(h).send(message, { ...opts, prepare, onUsage });
      if (at) r.at = at;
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

  // null removes the group: an undefined field is dropped when meta.json is written.
  setGroup(profile: string, id: string, group: string | null): Promise<SessionMeta> {
    return this.use(profile, id, false, async (h) => {
      const meta = await this.patchMeta(h, { group: group ?? undefined });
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

  // Starts the process when none runs, so it takes the gateway's hand-off like a message does (onOwned: this server holds the lease).
  history(profile: string, id: string, noWait = false, live = false, onOwned?: () => void): Promise<unknown[]> {
    return this.use(profile, id, true, (h) => { onOwned?.(); return this.runnerOf(h).history(noWait, live); });
  }

  abort(profile: string, id: string): Promise<void> {
    return this.use(profile, id, false, async (h) => { await h.runner?.abort(); });
  }

  // A folder's session for a deletion: its readable meta.json naming that very folder, else null (a meta that names another session,
  // written by an agent or by hand, never leads a deletion to that session; an unreadable one never fails it).
  private metaAt(profile: string, name: string): Promise<SessionMeta | null> {
    try { assertName("session", name); } catch { return Promise.resolve(null); }
    return this.cachedMeta(profile, name).then((m) => (m && typeof m === "object" && m.id === name ? m : null));
  }

  // Every folder of a profile (names) and the sessions among them (metaAt), read once.
  private async scan(profile: string): Promise<{ names: Set<string>; metas: Map<string, SessionMeta> }> {
    let names: string[];
    try { names = await readdir(this.p.sessionsRoot(profile)); } catch (e: any) { if (e.code !== "ENOENT") throw e; names = []; }
    const metas = new Map<string, SessionMeta>();
    await Promise.all(names.map(async (n) => { const m = await this.metaAt(profile, n); if (m) metas.set(n, m); }));
    return { names: new Set(names), metas };
  }

  // A child of `parent` in a folder the scan did not see (made since): its group is not what was judged.
  private async grew(profile: string, seen: Set<string>, parent: SessionMeta): Promise<boolean> {
    const fresh = (await readdir(this.p.sessionsRoot(profile))).filter((n) => !seen.has(n));
    return (await Promise.all(fresh.map((n) => this.metaAt(profile, n)))).some((m) => !!m && childOf(m, parent));
  }

  // Removes sessions whose lastUsedAt is older than `days`; returns how many. A group (a session that is no child of a listed one, with
  // its children: what remove() takes) goes only when every member is past the cutoff. Members in use here, owned by another server,
  // without a readable lastUsedAt, or failing in any way keep the group. A child of a child is in no group this pass (remove() leaves it;
  // next pass it stands alone), so a hand-made chain never takes a session inside retention.
  async pruneSessions(days: number, now = Date.now()): Promise<number> {
    this.notStopped();
    const ms = days * 86_400_000;
    let profiles: string[];
    try { profiles = await readdir(this.p.sessionsBase); } catch { return 0; }
    const seen: { profile: string; names: Set<string>; metas: Map<string, SessionMeta> }[] = [];
    for (const profile of profiles) { try { assertName("profile", profile); seen.push({ profile, ...(await this.scan(profile)) }); } catch {} }
    const at = (m: SessionMeta | null | undefined) => Date.parse(m?.lastUsedAt ?? "");
    // A clock far ahead of the sessions must not delete everything: also keep `days` before the newest lastUsedAt (like pruneAudit).
    const newest = seen.flatMap((x) => [...x.metas.values()].map(at)).filter(Number.isFinite).reduce((a, b) => Math.max(a, b), -Infinity);
    const cutoff = Math.min(now - ms, newest - ms);
    const old = (m: SessionMeta | null | undefined) => at(m) < cutoff; // NaN is never old: an unreadable lastUsedAt keeps its group
    let removed = 0;
    for (const { profile, names, metas } of seen) {
      const parentOf = (m: SessionMeta) => { const p = m.parent === undefined ? undefined : metas.get(m.parent); return p && childOf(m, p) ? p : undefined; };
      const kids = new Map<string, string[]>();
      for (const m of metas.values()) { const p = parentOf(m); if (p) kids.set(p.id, [...(kids.get(p.id) ?? []), m.id]); }
      for (const root of metas.values()) {
        if (parentOf(root)) continue;
        const members = [root.id, ...(kids.get(root.id) ?? [])], keys = members.map((x) => `${profile}/${x}`);
        if (!members.every((x) => old(metas.get(x))) || keys.some((k) => this.busy(k))) continue;
        this.mark(keys); // in the same tick as the check: from here no turn, child or lease starts on them
        try {
          // A turn that ended before the mark wrote lastUsedAt; a new child needs a turn of the root or a folder the scan did not see.
          if (!(await Promise.all(members.map((x) => this.metaAt(profile, x)))).every(old) || (await this.grew(profile, names, root))) continue;
          // A member another server holds would stop remove() half way (its earlier siblings already gone): leave the whole group.
          if ((await Promise.all(members.map((x) => readLease(path.join(this.p.sessionDir(profile, x), "lease.json")).catch(() => null)))).some((l) => l && l.owner !== this.cfg.addr)) continue;
          await this.remove(profile, root.id, members.slice(1));
          removed += members.length;
        } catch {} // NotOwnerError, stopping: next time
        finally { this.unmark(keys); }
      }
    }
    return removed;
  }

  // A parent goes with its delegated children (childOf, same profile): they may work in its folder, and Windows refuses to delete a
  // running process's cwd. Order: the parent's process and delegate calls stop (no new child), each child goes (process first), then
  // the parent's folder. A child that cannot be removed leaves the parent's folder in place and fails the call. Until the call ends the
  // parent and its children refuse new turns, children and leases (409 session is being deleted).
  // children: the ones pruneSessions already read; else the profile's folders are read once.
  async remove(profile: string, id: string, children?: string[]): Promise<void> {
    this.notStopped();
    assertName("profile", profile);
    assertName("session", id);
    const keys = [`${profile}/${id}`];
    this.mark(keys);
    try {
      await this.get(profile, id); // 404 for a missing session
      const own = await this.metaAt(profile, id); // a meta naming another session finds no children
      await this.stopForRemoval(profile, id);
      await this.orch.halt(profile, id);
      const ids = children ?? (own ? [...(await this.scan(profile)).metas.values()].filter((m) => childOf(m, own)).map((m) => m.id) : []);
      const more = ids.map((c) => `${profile}/${c}`);
      this.mark(more);
      keys.push(...more);
      for (const c of ids) {
        try { await this.stopForRemoval(profile, c); } catch (e) { if (e instanceof NotFoundError) continue; throw e; } // gone meanwhile: nothing to do
        await this.wipe(profile, c);
        this.cfg.log?.(`session ${profile}/${c} removed with its parent ${id}`);
      }
      await this.wipe(profile, id);
    } finally { this.unmark(keys); }
  }

  // Takes the lease and stops the process and renewing; the lease files go away with the folder.
  private async stopForRemoval(profile: string, id: string): Promise<void> {
    let h: Held;
    do { h = await this.acquire(profile, id, true); this.notStopped(); } while (h.dead);
    h.noRelease = true;
    await this.drop(h);
  }

  private async wipe(profile: string, id: string): Promise<void> {
    await rm(this.p.sessionDir(profile, id), { recursive: true, force: true });
    this.sessionStart.forget(profile, id);
    this.orch.forget(profile, id);
  }
}
