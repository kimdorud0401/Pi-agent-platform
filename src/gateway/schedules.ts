import { randomUUID } from "node:crypto";
import { readdir, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { readJson, withLock, writeJson } from "../shared/json-file.ts";
import { LeaseHolder, type LeaseHandle } from "../shared/lease-holder.ts";
import { assertName } from "../shared/names.ts";
import type { Caller } from "../shared/types.ts";
import type { AuditEntry } from "./audit.ts";
import { fail, type Ops } from "./ops.ts";

// 예약 (GLOSSARY): <dir>/<id>.json is what admins write, <id>.state.json what the gateway writes, so an admin save never overwrites a run record.
export type Wake = { kind: "daily"; at: string } | { kind: "every"; minutes: number } | { kind: "wiki"; category: string };
type TimeWake = Exclude<Wake, { kind: "wiki" }>;
// armedAt: set when the schedule is made, switched on or given another wake. A state armed for another value starts over from it: what
// already exists then (the current slot, the items' wiki times) is recorded and not run.
export type Schedule = { id: string; name: string; enabled: boolean; profile: string; wake: Wake; message: string; conversation?: string; owner: string; armedAt: string; createdAt: string; updatedAt: string };
// One record of runs (oldest first). skipped: not run (late = more than LATE_MS after its time, running = the previous run still ran);
// missed: earlier slots that passed unrun before this one (gateway down). sendError: the answer stays in the session.
export type Run = { at: string; ok: boolean; slot?: string; item?: string; manual?: true; missed?: number; skipped?: "late" | "running"; session?: string; error?: string; sendError?: string };
export type ScheduleState = {
  armedAt?: string;
  slot?: number; // time wakes: the newest slot (ms) taken, run or skipped
  seen?: Record<string, number>; // wiki: per item, the newest page time (ms) that ran or was there when armed
  last?: Record<string, { m: number; at: number }>; // wiki: per item, the page time last observed and when it was first observed
  running?: Pick<Run, "at" | "slot" | "item" | "manual" | "missed"> & { token: string };
  runs: Run[];
};
export type Job = { slot: number; missed?: number } | { item: string; mtime: number } | { manual: true; item?: string };
// running: a run of this schedule is in progress (in this process, or another gateway holds its lease). items: the category's item -> newest
// wiki page time, null when this check could not read them all.
export type Observed = { running: boolean; items?: Record<string, number> | null };

export const LATE_MS = 10 * 60_000, KEEP_RUNS = 20, MAX_SCHEDULES = 50;
// "Two consecutive 60 s checks saw the same value" as a time, so several gateways observing in turn cannot confirm it within seconds.
export const SETTLE_MS = 50_000;
const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString();
const keep = (runs: Run[], r: Run) => [...runs, r].slice(-KEEP_RUNS);

// The newest slot at or before t. daily: HH:MM in this host's local time; every: multiples of N minutes since 1970-01-01 00:00 UTC.
// shortcut: a daily time that a DST change skips or repeats runs at whatever Date.setHours makes of it; no DST zone was tested.
export function slotAt(w: TimeWake, t: number): number {
  if (w.kind === "every") return Math.floor(t / (w.minutes * 60_000)) * w.minutes * 60_000;
  const [h, m] = w.at.split(":").map(Number), d = new Date(t);
  d.setHours(h!, m!, 0, 0);
  if (+d > t) { d.setDate(d.getDate() - 1); d.setHours(h!, m!, 0, 0); }
  return +d;
}

// The wake rules, with no clock, file or lease: the state to save (the same object when nothing changed) and the job to run, if any.
export function due(s: Schedule, st: ScheduleState, now: number, o: Observed): { state: ScheduleState; run: Job | null } {
  if (!s.enabled) return { state: st, run: null };
  const w = s.wake;
  const armed = (x: Partial<ScheduleState>): ScheduleState => ({ runs: st.runs, ...(st.running ? { running: st.running } : {}), armedAt: s.armedAt, ...x });
  if (w.kind === "wiki") {
    if (!o.items) return { state: st, run: null }; // an unread check neither arms nor runs: a blip must not make every item new
    if (st.armedAt !== s.armedAt) return { state: armed({ seen: { ...o.items }, last: {} }), run: null };
    // shortcut: seen/last keep entries of items that went away; prune them if a category churns through thousands of items.
    const last = { ...st.last };
    let run: Job | null = null, changed = false;
    for (const item of Object.keys(o.items).sort()) {
      const m = o.items[item]!, l = last[item];
      if (l?.m !== m) { last[item] = { m, at: now }; changed = true; }
      else if (!run && !o.running && m > (st.seen?.[item] ?? 0) && now - l.at >= SETTLE_MS) run = { item, mtime: m };
    }
    return { state: changed ? { ...st, last } : st, run };
  }
  if (st.armedAt !== s.armedAt) st = armed({ slot: slotAt(w, Date.parse(s.armedAt)) }); // only slots after armedAt are due
  const slot = slotAt(w, now);
  if (st.slot !== undefined && st.slot >= slot) return { state: st, run: null };
  const missed = st.slot === undefined ? 0 : Math.max(0, Math.round((slot - st.slot) / (w.kind === "every" ? w.minutes * 60_000 : DAY)) - 1);
  const skipped = now - slot > LATE_MS ? "late" as const : o.running ? "running" as const : null;
  if (skipped) return { state: { ...st, slot, runs: keep(st.runs, { at: iso(now), ok: false, slot: iso(slot), skipped, ...(missed ? { missed } : {}) }) }, run: null };
  return { state: st, run: { slot, ...(missed ? { missed } : {}) } };
}

// Under the lease, on a fresh read: null when this tick or this item version was already taken (another gateway, or before a crash).
// The job is marked taken here, before the long work, so a crash mid-run never runs it again. A running mark left behind is interrupted.
export function begin(st: ScheduleState, job: Job, token: string, now: number): ScheduleState | null {
  if ("slot" in job && st.slot !== undefined && st.slot >= job.slot) return null;
  if ("mtime" in job && (st.seen?.[job.item] ?? 0) >= job.mtime) return null;
  const runs = st.running ? keep(st.runs, cut(st.running, { ok: false, error: "interrupted" })) : st.runs;
  const running = { token, at: iso(now), ...("slot" in job ? { slot: iso(job.slot), ...(job.missed ? { missed: job.missed } : {}) } : {}), ...("item" in job && job.item ? { item: job.item } : {}), ...("manual" in job ? { manual: true as const } : {}) };
  return { ...st, runs, running, ...("slot" in job ? { slot: job.slot } : {}), ...("mtime" in job ? { seen: { ...st.seen, [job.item]: job.mtime } } : {}) };
}
const cut = ({ token: _t, ...from }: NonNullable<ScheduleState["running"]>, r: Omit<Run, "at">): Run => ({ ...from, ...r });
// Only the run that marked itself writes its result: one recorded as interrupted meanwhile (lost lease) stays so.
export function finish(st: ScheduleState, token: string, r: Omit<Run, "at">): ScheduleState | null {
  if (st.running?.token !== token) return null;
  const { running, ...rest } = st;
  return { ...rest, runs: keep(st.runs, cut(running, r)) };
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// The id becomes a file name: only the shape the gateway makes (assertName would let "x.state" reach another schedule's state file).
export const idOk = (id: string) => ID.test(id);
const DEF = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/;
const isSchedule = (v: any, id: string): v is Schedule => v?.id === id && typeof v.name === "string" && typeof v.enabled === "boolean" && typeof v.profile === "string"
  && typeof v.message === "string" && typeof v.owner === "string" && typeof v.armedAt === "string" && ["daily", "every", "wiki"].includes(v.wake?.kind);

export function scheduleStore(dir: string) {
  const def = (id: string) => join(dir, `${id}.json`), stateFile = (id: string) => join(dir, `${id}.state.json`);
  const get = async (id: string) => { const v = await readJson<unknown>(def(id)); return isSchedule(v, id) ? v : null; };
  const state = async (id: string): Promise<ScheduleState> => {
    const v = await readJson<ScheduleState>(stateFile(id));
    return v && typeof v === "object" ? { ...v, runs: Array.isArray(v.runs) ? v.runs : [] } : { runs: [] };
  };
  return {
    get, state,
    // A file that is not a schedule (hand-edited, half-written by hand) is left out, not an error for the whole list.
    async list(): Promise<Schedule[]> {
      const names = await readdir(dir).catch((e) => { if (e?.code === "ENOENT") return [] as string[]; throw e; });
      const all = await Promise.all(names.flatMap((n) => { const m = DEF.exec(n); return m ? [get(m[1]!).catch(() => null)] : []; }));
      return all.filter((s): s is Schedule => s !== null).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    },
    save: (s: Schedule) => withLock(def(s.id), () => writeJson(def(s.id), s)),
    // Read-modify-write of the state; nothing is written when f returns null or the same object, or when the schedule was deleted meanwhile.
    async change(id: string, f: (st: ScheduleState) => ScheduleState | null): Promise<ScheduleState | null> {
      return withLock(stateFile(id), async () => {
        const st = await state(id), next = f(st);
        if (!next || next === st || !(await get(id))) return null;
        await writeJson(stateFile(id), next);
        return next;
      });
    },
    // The definition first, so a run still in flight finds it gone and does not write its state back.
    async remove(id: string): Promise<boolean> {
      const gone = (e: any) => { if (e?.code !== "ENOENT") throw e; return false; };
      if (!(await unlink(def(id)).then(() => true, gone))) return false;
      const lease = `${id}.lease.json.`;
      await Promise.all([stateFile(id), ...(await readdir(dir)).filter((n) => n.startsWith(lease)).map((n) => join(dir, n))].map((f) => unlink(f).catch(gone)));
      return true;
    },
  };
}
export type ScheduleStore = ReturnType<typeof scheduleStore>;

// The messenger bridge's internal route (BRIDGE_URL); it splits long text the way its replies are split.
export const bridgeSender = (url: string, token: string) => async (conversation: string, text: string) => {
  let r: Response;
  try {
    r = await fetch(`${url.replace(/\/+$/, "")}/internal/send`, { method: "POST", headers: { "content-type": "application/json", "x-internal-token": token }, body: JSON.stringify({ conversation, text }), signal: AbortSignal.timeout(120_000), redirect: "error" });
  } catch { throw new Error("messenger bridge unreachable"); } // the cause names the host: never stored
  await r.body?.cancel().catch(() => {});
  if (!r.ok) throw new Error(`messenger bridge answered ${r.status}`);
};

export type SchedulerDeps = {
  store: ScheduleStore; ops: Pick<Ops, "createSession" | "sendMessage">; users: { resolve(subject: string): Promise<Caller | null> };
  items(category: string): Promise<Record<string, number> | null>; // wiki wake: item -> newest page time; null = could not read them all
  audit(e: Omit<AuditEntry, "at">): void;
  send?: (conversation: string, text: string) => Promise<void>; // absent: no BRIDGE_URL
  dir: string; instance: string; log(m: string): void;
  now?: () => number; leaseTtlMs?: number; // test seams
};
// Only an error's code or our own status text leaves: a file system message holds a path.
const why = (e: any) => (Number.isInteger(e?.statusCode) ? e.message : String(e?.code ?? "internal error"));
const errOf = (b: unknown) => (b && typeof b === "object" && typeof (b as any).error === "string" ? (b as any).error as string : undefined);
const stamp = (t: number) => { const d = new Date(t), z = (n: number) => String(n).padStart(2, "0"); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}`; };

export function createScheduler(d: SchedulerDeps) {
  const now = d.now ?? Date.now, ttl = d.leaseTtlMs ?? 30_000, { store } = d;
  // Unique per process: acquireLease renews (true) for a lease its own owner already holds.
  const holder = new LeaseHolder({ owner: `${d.instance}-${randomUUID()}`, ttlMs: ttl, renewMs: ttl / 3, unref: true });
  const busy = new Map<string, LeaseHandle | null>(); // runs of this process; null while the lease is being taken
  const timers: NodeJS.Timeout[] = [];
  const ticking = new Set<string>();
  let stopped = false;
  const acquire = (id: string) => holder.acquire(join(d.dir, `${id}.lease.json`), d.instance, () => d.log(`schedule ${id}: lease lost during a run`));

  // A running mark whose lease nobody holds was cut off (crash, shutdown): taking the lease proves it, then it is recorded as interrupted.
  async function othersRunning(id: string): Promise<boolean> {
    const seen = (await store.state(id)).running;
    if (!seen) return false;
    busy.set(id, null); // a run-now meanwhile would "take" this same-owner lease and lose it to the release below
    try {
      const h = await acquire(id);
      if (!h) return true;
      try { await store.change(id, (st) => (st.running?.token === seen.token ? finish(st, seen.token, { ok: false, error: "interrupted" }) : null)); }
      finally { await h.release(); }
      return false;
    } finally { busy.delete(id); }
  }

  // Takes the lease and marks the job; the run itself goes on in the background. false: running here or elsewhere, already taken, or deleted.
  async function start(s: Schedule, job: Job): Promise<boolean> {
    if (stopped || busy.has(s.id)) return false;
    busy.set(s.id, null);
    let h: LeaseHandle | null = null;
    try {
      h = await acquire(s.id);
      const token = randomUUID();
      if (!h || !(await store.change(s.id, (st) => begin(st, job, token, now())))) { await h?.release(); busy.delete(s.id); return false; }
      busy.set(s.id, h);
      void execute(s, job, token, h).finally(() => busy.delete(s.id));
      return true;
    } catch (e) { await h?.release(); busy.delete(s.id); throw e; }
  }

  async function execute(s: Schedule, job: Job, token: string, h: LeaseHandle) {
    const item = "item" in job ? job.item : undefined, wiki = s.wake.kind === "wiki" ? s.wake.category : undefined;
    const lot = wiki === "lot" ? item : undefined;
    const r: Omit<Run, "at"> = { ok: false };
    let status = 200;
    try {
      // The owner's rights now, not when the schedule was made.
      const c = await d.users.resolve(s.owner);
      if (!c || c.chat === false) throw fail(403, "owner account missing or disabled");
      if (!c.admin && !c.profiles.includes(s.profile)) throw fail(403, "owner may not use this profile");
      const ctx = { caller: c, audit: () => {} };
      const made = await d.ops.createSession(ctx, { profile: s.profile, name: `${s.name} ${stamp(now())}`, ...(lot ? { lot } : {}) });
      const id = (made.body as { id?: unknown } | undefined)?.id;
      if (made.status >= 300 || typeof id !== "string") throw fail(made.status >= 300 ? made.status : 502, errOf(made.body) ?? "session not created");
      r.session = id;
      const message = wiki && item ? s.message.replaceAll("{category}", wiki).replaceAll("{item}", item) : s.message;
      // Through ops like any caller: the owner's daily limit, usage and routing apply.
      const ans = await d.ops.sendMessage(ctx, { profile: s.profile, id, message });
      if (ans.status !== 200) throw fail(ans.status, errOf(ans.body) ?? `agent answered ${ans.status}`);
      r.ok = true;
      if (s.conversation) {
        try { if (!d.send) throw new Error("BRIDGE_URL is not set"); await d.send(s.conversation, String((ans.body as { text?: unknown }).text ?? "")); }
        catch (e: any) { r.sendError = e?.message ?? "send failed"; }
      }
    } catch (e: any) { r.error = why(e); status = Number.isInteger(e?.statusCode) ? e.statusCode : 500; }
    d.audit({ event: "schedule_run", subject: s.owner, method: "POST", route: "schedule", status, target: s.id, profile: s.profile, ...(r.session ? { id: r.session } : {}), ...(lot ? { lot } : {}) });
    try { await store.change(s.id, (st) => finish(st, token, r)); } catch (e) { d.log(`schedule ${s.id}: result not recorded (${why(e)})`); }
    finally { await h.release(); } // after the result: a gateway taking the lease next finds this run finished, not interrupted
  }

  // One pass over the schedules of one kind; a pass still going when the timer fires again is not doubled.
  async function tick(kind: "time" | "wiki") {
    if (stopped || ticking.has(kind)) return;
    ticking.add(kind);
    try {
      const items = new Map<string, Promise<Record<string, number> | null>>(); // one listing per category per pass
      for (const s of await store.list()) {
        if ((s.wake.kind === "wiki") !== (kind === "wiki")) continue;
        try {
          const running = busy.has(s.id) || (await othersRunning(s.id));
          const cat = s.wake.kind === "wiki" && s.enabled ? s.wake.category : null;
          if (cat && !items.has(cat)) items.set(cat, d.items(cat).catch(() => null));
          const o: Observed = { running, ...(cat ? { items: await items.get(cat)! } : {}) };
          let job = null as Job | null;
          await store.change(s.id, (st) => { const r = due(s, st, now(), o); job = r.run; return r.state; });
          if (job) await start(s, job);
        } catch (e) { d.log(`schedule ${s.id}: ${why(e)}`); }
      }
    } catch (e) { d.log(`schedules not read (${why(e)})`); }
    finally { ticking.delete(kind); }
  }

  return {
    tick,
    // 지금 실행: whether or not the schedule is on; it takes no slot or item version, so the wake still runs when it comes.
    async runNow(s: Schedule, item?: string) { if (!(await start(s, { manual: true, ...(item ? { item } : {}) }))) throw fail(409, "schedule is running"); },
    running: (id: string) => busy.has(id),
    start() {
      holder.start();
      timers.push(setInterval(() => void tick("time"), 30_000), setInterval(() => void tick("wiki"), 60_000));
      for (const t of timers) t.unref();
    },
    // Stops the timers and gives the leases back without waiting for runs: a run cut off by the exit is recorded as interrupted by the
    // next tick of any gateway (this one after a restart).
    async stop() {
      stopped = true;
      for (const t of timers.splice(0)) clearInterval(t);
      holder.stop();
      await Promise.all([...busy.values()].map((h) => h?.release()));
    },
  };
}
export type Scheduler = ReturnType<typeof createScheduler>;

const line = { type: "string", minLength: 1, pattern: "^[^\\x00-\\x1f\\x7f\\u0085\\u2028\\u2029]+$" } as const;
const body = {
  type: "object", additionalProperties: false, required: ["name", "enabled", "profile", "wake", "message"],
  properties: {
    name: { ...line, maxLength: 100 }, enabled: { type: "boolean" }, profile: { type: "string", minLength: 1, maxLength: 64 },
    wake: { oneOf: [
      { type: "object", additionalProperties: false, required: ["kind", "at"], properties: { kind: { const: "daily" }, at: { type: "string", pattern: "^([01][0-9]|2[0-3]):[0-5][0-9]$" } } },
      { type: "object", additionalProperties: false, required: ["kind", "minutes"], properties: { kind: { const: "every" }, minutes: { type: "integer", minimum: 5, maximum: 1440 } } },
      { type: "object", additionalProperties: false, required: ["kind", "category"], properties: { kind: { const: "wiki" }, category: { type: "string", minLength: 1, maxLength: 64 } } },
    ] },
    message: { type: "string", minLength: 1, maxLength: 100_000 }, // well under the message route's 1 000 000: one file per schedule
    conversation: { ...line, maxLength: 200 }, // the webhook adapter's limit for a conversation id
  },
} as const;
type Body = Pick<Schedule, "name" | "enabled" | "profile" | "wake" | "message" | "conversation">;

export type ScheduleRoutes = {
  adminOnly: (req: FastifyRequest) => Promise<void>; store: ScheduleStore; scheduler: Scheduler; users: { resolve(subject: string): Promise<Caller | null> };
  profileExists(name: string): Promise<boolean>; categories(): Promise<string[]>; bridge: boolean;
};

export function registerSchedules(v1: FastifyInstance, o: ScheduleRoutes): void {
  const opts = (schema?: object) => ({ preValidation: o.adminOnly, ...(schema ? { schema } : {}) });
  const load = async (req: FastifyRequest, id: string) => {
    const s = idOk(id) ? await o.store.get(id) : null;
    if (!s) throw fail(404, "schedule not found");
    req.audit = { target: id };
    return s;
  };
  const check = async (b: Body) => {
    assertName("profile", b.profile);
    if (!(await o.profileExists(b.profile))) throw fail(422, `profile "${b.profile}" not found`);
    if (b.wake.kind === "wiki") {
      assertName("category", b.wake.category);
      if (!(await o.categories()).includes(b.wake.category)) throw fail(422, `category "${b.wake.category}" not found`);
    }
    if (b.conversation !== undefined && !o.bridge) throw fail(422, "conversation needs BRIDGE_URL on the gateway");
  };
  const write = async (req: FastifyRequest, s: Schedule) => {
    try { await o.store.save(s); } catch (e: any) {
      if (!["EACCES", "EPERM", "EROFS"].includes(e?.code)) throw e;
      req.log.error(`schedule write failed (${e.code})`); // the code only: the message holds the path
      throw fail(500, "schedule store is not writable");
    }
  };
  const view = async (s: Schedule) => {
    const { running, runs } = await o.store.state(s.id).catch(() => ({ runs: [] as Run[], running: undefined }));
    return { ...s, state: { runs, ...(running ? { running: { at: running.at, ...(running.item ? { item: running.item } : {}) } } : {}) } };
  };

  v1.get("/admin/schedules", opts(), async () => ({ bridge: o.bridge, schedules: await Promise.all((await o.store.list()).map(view)) }));

  v1.post<{ Body: Body }>("/admin/schedules", opts({ body }), async (req, reply) => {
    await check(req.body);
    // The owner's rights are checked again at every run, which needs a user account (a key alone has no record to re-read).
    if (!(await o.users.resolve(req.caller!.subject))) throw fail(422, "schedules need an admin with a user account");
    // shortcut: two admins creating the 50th at once can both pass; admin only, low rate.
    if ((await o.store.list()).length >= MAX_SCHEDULES) throw fail(422, `at most ${MAX_SCHEDULES} schedules`);
    const t = new Date().toISOString(), s: Schedule = { id: randomUUID(), ...req.body, owner: req.caller!.subject, armedAt: t, createdAt: t, updatedAt: t };
    req.audit = { target: s.id, profile: s.profile };
    await write(req, s);
    return reply.code(201).send(await view(s));
  });

  v1.put<{ Params: { id: string }; Body: Body }>("/admin/schedules/:id", opts({ body }), async (req) => {
    const old = await load(req, req.params.id);
    await check(req.body);
    const t = new Date().toISOString();
    const { conversation: _c, ...kept } = old; // a body without conversation removes it
    // Switched on or given another wake: start over from now (the state re-arms on its next look). The owner stays the creator.
    const rearm = req.body.enabled && (!old.enabled || JSON.stringify(old.wake) !== JSON.stringify(req.body.wake));
    const s: Schedule = { ...kept, ...req.body, updatedAt: t, ...(rearm ? { armedAt: t } : {}) };
    await write(req, s);
    return view(s);
  });

  v1.delete<{ Params: { id: string } }>("/admin/schedules/:id", opts(), async (req, reply) => {
    await load(req, req.params.id);
    if (!(await o.store.remove(req.params.id))) throw fail(404, "schedule not found");
    return reply.code(204).send();
  });

  // No body schema: the screen may send no body at all for a time wake.
  v1.post<{ Params: { id: string }; Body: { item?: unknown } | undefined }>("/admin/schedules/:id/run", opts(), async (req, reply) => {
    const s = await load(req, req.params.id);
    const b = req.body, extra = b && typeof b === "object" ? Object.keys(b).filter((k) => k !== "item") : [];
    if (b !== undefined && b !== null && (typeof b !== "object" || Array.isArray(b) || extra.length)) throw fail(400, "body may only hold item");
    const item = b?.item;
    if (s.wake.kind === "wiki" && item === undefined) throw fail(400, "item required for a wiki wake");
    if (s.wake.kind !== "wiki" && item !== undefined) throw fail(400, "item is only for a wiki wake");
    if (item !== undefined) { if (typeof item !== "string") throw fail(400, "invalid item name"); assertName("item", item); }
    await o.scheduler.runNow(s, item as string | undefined);
    return reply.code(202).send({ started: true });
  });
}
