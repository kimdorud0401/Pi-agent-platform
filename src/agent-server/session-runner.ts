import { open } from "node:fs/promises";
import { Ajv } from "ajv";
import type { ValidateFunction } from "ajv";
import type { AgentAdapter, AgentHandle, StartSpec, TurnUsage } from "./adapter.ts";
import { ModelError } from "./pi-adapter.ts";
import type { AgentEvent } from "../shared/types.ts";

// subject: who sent the turn (usage lines); onUsage: the turn's usage, also for turns that failed after the model answered.
// noWait: an agent's call (another Pi through MCP); it is refused instead of queued while the session has work, see busy().
// prepare: reads that must be current when the turn starts (it runs inside the turn, so its error fails only this turn); returns the summary file.
// signal: aborting it stops this turn only, also while it is queued or its process is starting (the delegate tool's child turns).
// onSent: the message is handed to the agent's process now (before it, nothing of the turn reached the session).
// cards: the client takes confirmation cards in this turn (?cards=1); read by the session manager only.
// screen: sent from a login screen (?screen=1); goes into the usage line only.
export type SendOptions = { cards?: boolean; screen?: boolean; timeoutSec?: number; onEvent?: (e: AgentEvent) => void; summaryFile?: string; prepare?: () => Promise<string | undefined>; subject?: string; onUsage?: (u: TurnUsage, failed: boolean) => void; noWait?: boolean; onOwned?: () => void; signal?: AbortSignal; onSent?: () => void };
export type SendResult = { text: string; structured?: unknown; usage?: TurnUsage; at?: string; stopReason?: string }; // at: the usage line's, set by the session manager. stopReason: lot wiki only, never sent to chat clients

export class TimeoutError extends Error {
  statusCode = 504;
}
export class AgentCrashedError extends Error {
  statusCode = 502;
  constructor(cause?: unknown) {
    super(`agent process exited${cause instanceof Error ? `: ${cause.message}` : ""}`, { cause });
  }
}
export class ResponseFormatError extends Error {
  statusCode = 502;
  raw: string;
  constructor(raw: string) {
    super("agent response does not match the response schema");
    this.raw = raw;
  }
}
// The running turn may be the very one waiting on this call (a session calling itself, or A -> B -> A): queueing would deadlock
// until the caller's MCP timeout and then run the message as a turn nobody reads.
const busy = () => Object.assign(new Error("session is busy with another turn; an agent call does not wait (a session calling itself or back along its own chain). Try again later or use another session"), { statusCode: 409 });

// The lot overview is written by the wiki agent with no hard limit; only its head rides along with every message.
export const SUMMARY_MAX_BYTES = 16 * 1024;
async function readHead(file: string, max: number): Promise<string> {
  const fh = await open(file, "r");
  try {
    const buf = Buffer.alloc(max);
    const { bytesRead } = await fh.read(buf, 0, max, 0);
    return new TextDecoder().decode(buf.subarray(0, bytesRead)); // a character cut at the end becomes U+FFFD
  } finally { await fh.close(); }
}
const stoppedError = () => Object.assign(new Error("session stopped"), { statusCode: 503 });

// Test hooks: compile counter, how long to wait for an aborted send to settle, and for a live history answer.
// now: the turn clock (monotonic: a wall clock moved by the host changes no turn's remaining time); tests replace it.
export const _internals = { compiles: 0, settleWaitMs: 2000, liveHistoryMs: 3000, now: () => performance.now() };

// Keyed by content: profiles are reloaded on every start, so identity would recompile (and a repeated $id would throw).
const ajv = new Ajv({ allErrors: true, strict: false, addUsedSchema: false });
const validators = new Map<string, ValidateFunction>();
const validatorFor = (schema: object) => {
  const key = JSON.stringify(schema);
  let v = validators.get(key);
  if (!v) {
    v = ajv.compile(schema);
    _internals.compiles++;
    validators.set(key, v);
  }
  return v;
};

// "/name args" or "/skill:name": Pi expands it only at the very start of a message. "/data/logs ..." is a path, not a command.
const SLASH_COMMAND = /^\/[^\s/]+(?=\s|$)/;

// Whole text as JSON, else the first ```json fenced block.
function extractJson(text: string): { value: unknown } | undefined {
  const candidates = [text, /```json\s*([\s\S]*?)```/.exec(text)?.[1]];
  for (const c of candidates) {
    if (c === undefined) continue;
    try {
      return { value: JSON.parse(c) };
    } catch {}
  }
  return undefined;
}

type Waiter = { reject: (e: unknown) => void; cancelled: boolean };
// The session's current send turn (`inflight`). No Flight: nothing preparing or running (queued turns are not current).
// No h: preparing (prepare, summary read, process start). h: running on that process. aborted: abort() asked for it, also before h existed.
// started: settles once h is set or the send settles (never rejects), for a live history read that came before the process.
type Flight = { h?: AgentHandle; aborted: boolean; crash: () => void; started: Promise<void>; start: () => void };
const abortedError = () => new ModelError("run aborted"); // what the adapter throws for a run aborted while running

export class SessionRunner {
  private adapter: AgentAdapter;
  private makeSpec: () => Promise<StartSpec>;
  private hooks: { onIdle: () => void; onActive?: () => void };
  private handle?: AgentHandle;
  private starting?: Promise<AgentHandle>;
  private stopping?: Promise<void>;
  private idleSec = 600;
  private schema?: object;
  private guide?: string; // message guide of the running process
  private tail: Promise<unknown> = Promise.resolve();
  private pending = 0;
  private waiting = new Set<Waiter>();
  private idleTimer?: NodeJS.Timeout;
  private inflight?: Flight;
  private stopped = false;
  private activeNotified = false;

  constructor(adapter: AgentAdapter, makeSpec: () => Promise<StartSpec>, hooks: { onIdle: () => void; onActive?: () => void }) {
    this.adapter = adapter;
    this.makeSpec = makeSpec;
    this.hooks = hooks;
  }

  get active(): boolean {
    return this.handle !== undefined;
  }

  send(message: string, opts: SendOptions = {}): Promise<SendResult> {
    if (opts.noWait && this.pending > 0) return Promise.reject(busy());
    let start = () => {};
    const flight: Flight = { aborted: false, crash: () => {}, started: new Promise<void>((r) => { start = r; }), start: () => start() };
    // Nothing ahead: the turn is current at once, so an abort that comes before its job starts still reaches it.
    if (this.pending === 0 && !this.stopped) this.inflight = flight;
    const sig = opts.signal;
    if (!sig) return this.enqueue(() => this.execute(message, opts, flight)).finally(flight.start);
    const stop = () => { flight.aborted = true; void flight.h?.abort().catch(() => {}); };
    if (sig.aborted) flight.aborted = true;
    else sig.addEventListener("abort", stop, { once: true });
    return this.enqueue(() => this.execute(message, opts, flight)).finally(() => { sig.removeEventListener("abort", stop); flight.start(); });
  }

  // live: while a send turn is current, ask its process at once (Pi answers during a turn, without the text still streaming). A turn
  // still preparing or starting its process is waited for until it runs on one (not until it ends). No answer within
  // _internals.liveHistoryMs, or a failure, falls back to the queue as without live; so does no current turn.
  history(noWait = false, live = false): Promise<unknown[]> {
    if (noWait && this.pending > 0) return Promise.reject(busy());
    const queued = () => this.enqueue(async () => (await this.ensure()).history());
    const f = live ? this.inflight : undefined;
    if (!f) return queued();
    if (!f.h) return f.started.then(() => (this.inflight === f && !f.h ? queued() : this.history(noWait, live))); // ended without a process: the next turn, else the queue
    const h = f.h;
    if (h !== this.handle) return queued();
    const direct = h.history();
    direct.catch(() => {}); // abandoned after the time limit; it still fails when the process exits
    let t: NodeJS.Timeout | undefined;
    const late = new Promise<null>((r) => { t = setTimeout(() => r(null), _internals.liveHistoryMs); t.unref(); });
    return Promise.race([direct, late]).then((m) => m ?? queued(), () => queued()).finally(() => clearTimeout(t));
  }

  // One job: RPC on the running process (never starts one) and `commit` (the meta write), so a later start sees the new meta.
  // A failed RPC the caller accepts (canRestart: the model exists in the current models.json, which the running copy predates) or a
  // failed commit drops the process: the next start passes the recorded model as --model, so process and meta cannot disagree.
  setModel<T>(provider: string, modelId: string, commit: () => Promise<T>, canRestart: () => Promise<boolean>): Promise<T> {
    return this.enqueue(async () => {
      const h = this.handle;
      if (h?.setModel) {
        try { await h.setModel(provider, modelId); } catch (e) {
          if (!(await canRestart())) throw e;
          await this.release();
        }
      }
      try { return await commit(); } catch (e) {
        if (h && this.handle === h) await this.release(); // the process may already be on the new model
        throw e;
      }
    });
  }

  // Lot wiki: the next turn starts a fresh conversation. Without a running process there is nothing to reset;
  // if the process cannot reset, it is dropped and the next turn starts a new one.
  newSession(): Promise<void> {
    return this.enqueue(async () => {
      const h = this.handle;
      if (!h) return;
      try {
        if (!h.newSession) throw new Error("no new_session");
        await h.newSession();
      } catch { await this.release(); }
    });
  }

  runBetweenTurns<T>(fn: () => Promise<T>): Promise<T> {
    return this.enqueue(fn);
  }

  // Stops the current turn only; queued turns run next. A turn still preparing ends before its message is sent (see exchange).
  async abort(): Promise<void> {
    const f = this.inflight;
    if (!f) return;
    f.aborted = true;
    await f.h?.abort();
  }

  async stop(opts: { graceMs?: number } = {}): Promise<void> {
    this.stopped = true;
    this.clearIdle();
    for (const w of this.waiting) {
      w.cancelled = true;
      w.reject(stoppedError());
    }
    this.waiting.clear();
    try { await this.starting; } catch {} // a start in flight stops its own handle once it sees `stopped`
    await this.release(opts.graceMs);
    this.inflight?.crash();
    this.notifyGone();
  }

  // onActive / onIdle are paired: onIdle fires once per onActive.
  private notifyGone() {
    if (!this.activeNotified) return;
    this.activeNotified = false;
    try { this.hooks.onIdle(); } catch {} // a throwing hook must not break the queue
  }

  // Marks the process gone and stops it; later requests wait for the stop before starting a new one.
  private release(graceMs?: number): Promise<void> {
    const h = this.handle;
    this.handle = undefined;
    if (!h) return this.stopping ?? Promise.resolve();
    const p = (async () => { try { await h.stop(graceMs); } catch {} })();
    this.stopping = p;
    return p;
  }

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    if (this.stopped) return Promise.reject(stoppedError());
    this.clearIdle();
    this.pending++;
    return new Promise<T>((resolve, reject) => {
      const w: Waiter = { reject, cancelled: false };
      this.waiting.add(w);
      const prev = this.tail;
      const finish = () => { if (--this.pending === 0) this.handle ? this.armIdle() : this.notifyGone(); };
      this.tail = (async () => {
        await prev; // tail never rejects
        this.waiting.delete(w);
        if (w.cancelled) return finish();
        let out: { ok: true; v: T } | { ok: false; e: unknown };
        try { out = { ok: true, v: await job() }; } catch (e) { out = { ok: false, e }; }
        finish(); // bookkeeping before the caller is released, so it sees a consistent state
        if (out.ok) resolve(out.v); else reject(out.e);
      })();
    });
  }

  private clearIdle() {
    clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
  }

  private armIdle() {
    if (!this.handle) return;
    this.clearIdle();
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined;
      void this.release().then(() => this.notifyGone());
    }, this.idleSec * 1000);
    this.idleTimer.unref();
  }

  private async ensure(): Promise<AgentHandle> {
    await this.stopping;
    if (this.handle) return this.handle;
    this.starting ??= (async () => {
      try {
        if (this.stopped) throw stoppedError();
        const spec = await this.makeSpec();
        if (this.stopped) throw stoppedError();
        const h = await this.adapter.start(spec);
        if (this.stopped) {
          try { await h.stop(); } catch {}
          throw stoppedError();
        }
        this.idleSec = spec.profile.idleTimeoutSec;
        this.schema = spec.profile.responseSchema;
        this.guide = spec.messageGuide;
        this.handle = h;
        h.onExit(() => {
          if (this.handle === h) {
            this.handle = undefined;
            if (this.pending === 0) { this.clearIdle(); this.notifyGone(); }
          }
          if (this.inflight?.h === h) this.inflight.crash();
        });
        if (!this.activeNotified) {
          this.activeNotified = true;
          try { this.hooks.onActive?.(); } catch {}
        }
        if (this.pending === 0) this.armIdle(); // started for a request that already timed out
        return h;
      } finally {
        this.starting = undefined;
      }
    })();
    return this.starting;
  }

  private async execute(message: string, opts: SendOptions, flight: Flight): Promise<SendResult> {
    let timedOut = false, crashed = false;
    let abortDone: Promise<void> = Promise.resolve();
    let timer: NodeJS.Timeout | undefined;
    let exSettled: Promise<unknown> = Promise.resolve();
    let fail!: (e: unknown) => void;
    const guard = new Promise<never>((_, rej) => { fail = rej; });
    guard.catch(() => {});
    // The time limit does not run while a confirmation card waits for the user: an open card stops the clock, its closing starts it
    // again with the time that was left. over: the turn is decided, a late card event must not arm a new timer. A card that opens with
    // no time left does not stop the clock: the limit timer, already due, ends the turn and cancels the card.
    let left = (opts.timeoutSec ?? 600) * 1000, armedAt = 0, paused = false, over = false;
    const arm = () => {
      armedAt = _internals.now();
      timer = setTimeout(() => {
        timedOut = true;
        abortDone = this.abortForTimeout(exSettled);
        void abortDone.then(() => fail(new TimeoutError(`request timed out after ${opts.timeoutSec ?? 600}s`)));
      }, left);
      timer.unref();
    };
    arm();
    flight.crash = () => { crashed = true; fail(this.stopped ? stoppedError() : new AgentCrashedError()); };
    this.inflight = flight;
    const emit = (e: AgentEvent) => {
      if (e.type === "card" && !timedOut && !over) {
        if (e.state === "open" && !paused) { const rest = left - (_internals.now() - armedAt); if (rest > 0) { paused = true; clearTimeout(timer); left = rest; } }
        else if (e.state !== "open" && paused) { paused = false; arm(); }
      }
      try { opts.onEvent?.(e); } catch {}
    };
    try {
      const ex = this.exchange(message, opts, flight, emit, () => timedOut);
      exSettled = ex.then(() => {}, () => {});
      let r: SendResult | undefined, failure: { e: unknown } | undefined;
      try { r = await Promise.race([ex, guard]); } catch (e) { failure = { e }; }
      over = true;
      clearTimeout(timer); // the usage read below is not part of the turn's time limit
      // A turn that ended with an answer or a model/format error spent tokens; after a timeout or crash the process is busy or gone.
      if (!timedOut) {
        const u = await this.turnUsage(flight, crashed, opts, !!failure);
        if (u && r) r.usage = u;
      }
      if (failure) throw failure.e;
      return r!;
    } catch (e) {
      if (timedOut) {
        await abortDone;
        await this.turnUsage(flight, crashed, opts, true); // the aborted run settled on a surviving process: charge it to this turn, not the next
        throw e instanceof TimeoutError ? e : new TimeoutError(`request timed out after ${opts.timeoutSec ?? 600}s`);
      }
      if (!crashed) throw e;
      if (this.stopped) throw stoppedError();
      const err = e instanceof AgentCrashedError ? e : new AgentCrashedError(e);
      if (flight.h?.exitDetail) Object.defineProperty(err, "internalDetail", { value: flight.h.exitDetail, enumerable: false }); // logged once (http.ts adds it beside err; a non-enumerable property stays out of err itself), never in the response
      throw err;
    } finally {
      clearTimeout(timer);
      if (this.inflight === flight) this.inflight = undefined;
    }
  }

  // Only while the turn's process is still the current one and alive (after a crash or a dropped process there is nothing to ask).
  private async turnUsage(flight: Flight, crashed: boolean, opts: SendOptions, failed: boolean): Promise<TurnUsage | null> {
    const h = flight.h;
    if (crashed || !h || h !== this.handle || !h.usage) return null;
    const u = await h.usage().catch(() => null);
    if (u) try { opts.onUsage?.(u, failed); } catch {}
    return u;
  }

  private async abortForTimeout(settled: Promise<unknown>): Promise<void> {
    const h = this.handle;
    if (!h) return;
    try {
      await h.abort();
      // Never two sends on one handle: if the old send does not settle, drop the process.
      let t: NodeJS.Timeout | undefined;
      const gaveUp = new Promise<boolean>((r) => { t = setTimeout(() => r(true), _internals.settleWaitMs); t.unref(); });
      const stuck = await Promise.race([settled.then(() => false), gaveUp]);
      clearTimeout(t);
      if (stuck) await this.release();
    } catch {
      await this.release(); // abort failed: treat the process as gone
    }
  }

  private async exchange(message: string, opts: SendOptions, flight: Flight, emit: (e: AgentEvent) => void, timedOut: () => boolean): Promise<SendResult> {
    // Before each step that could reach the agent. Ends the turn like an abort while running (the adapter's error event and error);
    // up to the start, flight.h is unset: nothing was sent, so no usage is read for the turn.
    const stopIfAborted = () => {
      if (!flight.aborted) return;
      emit({ type: "error", message: "run aborted" });
      throw abortedError();
    };
    stopIfAborted();
    let summary = "";
    const summaryFile = opts.prepare ? await opts.prepare() : opts.summaryFile;
    stopIfAborted();
    if (summaryFile) {
      try {
        summary = "[lot 현황 요약]\n" + (await readHead(summaryFile, SUMMARY_MAX_BYTES)) + "\n\n";
      } catch (e: any) {
        if (e?.code !== "ENOENT") throw e;
      }
    }
    stopIfAborted();
    const h = await this.ensure();
    stopIfAborted(); // a start in flight is waited for: the process serves the next turn
    flight.h = h;
    flight.start();
    if (timedOut()) throw new TimeoutError("request timed out");
    opts.onSent?.();
    const head = (this.guide && !SLASH_COMMAND.test(message) ? `[메시지 지침]\n${this.guide}\n\n` : "") + summary;
    let text = await h.send(head ? `${head}[요청]\n${message}` : message, emit);
    const schema = this.schema;
    if (!schema) return { text, ...(h.lastStop !== undefined ? { stopReason: h.lastStop } : {}) };
    const validate = validatorFor(schema);
    const check = (t: string) => {
      const j = extractJson(t);
      return j && validate(j.value) ? j : undefined;
    };
    let ok = check(text);
    if (!ok) {
      if (timedOut()) throw new TimeoutError("request timed out");
      stopIfAborted(); // an abort between the answer and the format retry
      text = await h.send("응답이 정해진 형식에 맞지 않습니다. 다음 JSON Schema에 맞는 JSON만 다시 답하세요: " + JSON.stringify(schema), emit);
      ok = check(text);
    }
    if (!ok) throw new ResponseFormatError(text);
    return { text, structured: ok.value };
  }
}
