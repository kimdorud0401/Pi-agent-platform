import { readFile } from "node:fs/promises";
import { Ajv } from "ajv";
import type { ValidateFunction } from "ajv";
import type { AgentAdapter, AgentHandle, StartSpec } from "./adapter.ts";
import type { AgentEvent } from "../shared/types.ts";

export type SendOptions = { timeoutSec?: number; onEvent?: (e: AgentEvent) => void; summaryFile?: string };
export type SendResult = { text: string; structured?: unknown };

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
const stoppedError = () => Object.assign(new Error("session stopped"), { statusCode: 503 });

const ajv = new Ajv({ allErrors: true, strict: false });
const validators = new WeakMap<object, ValidateFunction>();
const validatorFor = (schema: object) => {
  let v = validators.get(schema);
  if (!v) validators.set(schema, (v = ajv.compile(schema)));
  return v;
};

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
type Flight = { h?: AgentHandle; crash: () => void };

export class SessionRunner {
  private adapter: AgentAdapter;
  private makeSpec: () => Promise<StartSpec>;
  private hooks: { onIdle: () => void; onActive?: () => void };
  private handle?: AgentHandle;
  private starting?: Promise<AgentHandle>;
  private stopping?: Promise<void>;
  private idleSec = 600;
  private schema?: object;
  private tail: Promise<unknown> = Promise.resolve();
  private pending = 0;
  private waiting = new Set<Waiter>();
  private idleTimer?: NodeJS.Timeout;
  private inflight?: Flight;

  constructor(adapter: AgentAdapter, makeSpec: () => Promise<StartSpec>, hooks: { onIdle: () => void; onActive?: () => void }) {
    this.adapter = adapter;
    this.makeSpec = makeSpec;
    this.hooks = hooks;
  }

  get active(): boolean {
    return this.handle !== undefined;
  }

  send(message: string, opts: SendOptions = {}): Promise<SendResult> {
    return this.enqueue(() => this.execute(message, opts));
  }

  history(): Promise<unknown[]> {
    return this.enqueue(async () => (await this.ensure()).history());
  }

  runBetweenTurns<T>(fn: () => Promise<T>): Promise<T> {
    return this.enqueue(fn);
  }

  async abort(): Promise<void> {
    await this.inflight?.h?.abort();
  }

  async stop(): Promise<void> {
    this.clearIdle();
    for (const w of this.waiting) {
      w.cancelled = true;
      w.reject(stoppedError());
    }
    this.waiting.clear();
    await this.release();
  }

  // Marks the process gone and stops it; later requests wait for the stop before starting a new one.
  private release(): Promise<void> {
    const h = this.handle;
    this.handle = undefined;
    if (!h) return this.stopping ?? Promise.resolve();
    const p = (async () => { try { await h.stop(); } catch {} })();
    this.stopping = p;
    return p;
  }

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    this.clearIdle();
    this.pending++;
    return new Promise<T>((resolve, reject) => {
      const w: Waiter = { reject, cancelled: false };
      this.waiting.add(w);
      const prev = this.tail;
      this.tail = (async () => {
        await prev; // tail never rejects
        this.waiting.delete(w);
        if (w.cancelled) return;
        try { resolve(await job()); } catch (e) { reject(e); }
      })().finally(() => {
        if (--this.pending === 0) this.armIdle();
      });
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
      void this.release().then(() => this.hooks.onIdle());
    }, this.idleSec * 1000);
    this.idleTimer.unref();
  }

  private async ensure(): Promise<AgentHandle> {
    await this.stopping;
    if (this.handle) return this.handle;
    this.starting ??= (async () => {
      try {
        const spec = await this.makeSpec();
        const h = await this.adapter.start(spec);
        this.idleSec = spec.profile.idleTimeoutSec;
        this.schema = spec.profile.responseSchema;
        this.handle = h;
        h.onExit(() => {
          if (this.handle === h) this.handle = undefined;
          if (this.inflight?.h === h) this.inflight.crash();
        });
        this.hooks.onActive?.();
        return h;
      } finally {
        this.starting = undefined;
      }
    })();
    return this.starting;
  }

  private async execute(message: string, opts: SendOptions): Promise<SendResult> {
    let timedOut = false, crashed = false;
    let abortDone: Promise<void> = Promise.resolve();
    let timer: NodeJS.Timeout | undefined;
    let fail!: (e: unknown) => void;
    const guard = new Promise<never>((_, rej) => {
      fail = rej;
      timer = setTimeout(() => {
        timedOut = true;
        abortDone = this.abortForTimeout();
        void abortDone.then(() => rej(new TimeoutError(`request timed out after ${opts.timeoutSec ?? 600}s`)));
      }, (opts.timeoutSec ?? 600) * 1000);
    });
    guard.catch(() => {});
    const flight: Flight = { crash: () => { crashed = true; fail(new AgentCrashedError()); } };
    this.inflight = flight;
    const emit = (e: AgentEvent) => { try { opts.onEvent?.(e); } catch {} };
    try {
      return await Promise.race([this.exchange(message, opts, flight, emit, () => timedOut), guard]);
    } catch (e) {
      if (timedOut) {
        await abortDone;
        throw e instanceof TimeoutError ? e : new TimeoutError(`request timed out after ${opts.timeoutSec ?? 600}s`);
      }
      throw crashed && !(e instanceof AgentCrashedError) ? new AgentCrashedError(e) : e;
    } finally {
      clearTimeout(timer);
      if (this.inflight === flight) this.inflight = undefined;
    }
  }

  private async abortForTimeout(): Promise<void> {
    const h = this.handle;
    if (!h) return;
    try {
      await h.abort();
    } catch {
      await this.release(); // abort failed: treat the process as gone
    }
  }

  private async exchange(message: string, opts: SendOptions, flight: Flight, emit: (e: AgentEvent) => void, timedOut: () => boolean): Promise<SendResult> {
    let body = message;
    if (opts.summaryFile) {
      try {
        body = "[lot 현황 요약]\n" + (await readFile(opts.summaryFile, "utf8")) + "\n\n[요청]\n" + message;
      } catch (e: any) {
        if (e?.code !== "ENOENT") throw e;
      }
    }
    const h = await this.ensure();
    flight.h = h;
    if (timedOut()) throw new TimeoutError("request timed out");
    let text = await h.send(body, emit);
    const schema = this.schema;
    if (!schema) return { text };
    const validate = validatorFor(schema);
    const check = (t: string) => {
      const j = extractJson(t);
      return j && validate(j.value) ? j : undefined;
    };
    let ok = check(text);
    if (!ok) {
      if (timedOut()) throw new TimeoutError("request timed out");
      text = await h.send("응답이 정해진 형식에 맞지 않습니다. 다음 JSON Schema에 맞는 JSON만 다시 답하세요: " + JSON.stringify(schema), emit);
      ok = check(text);
    }
    if (!ok) throw new ResponseFormatError(text);
    return { text, structured: ok.value };
  }
}
