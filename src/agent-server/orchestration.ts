import { randomUUID } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import { writeJson } from "../shared/json-file.ts";
import { cleanName, NAME_MAX } from "../shared/names.ts";
import type { SessionMeta } from "../shared/types.ts";
import { TimeoutError } from "./session-runner.ts";
import type { SendOptions, SendResult } from "./session-runner.ts";

// ALLOW_ORCHESTRATION=1: the numbers come from ORCH_MAX_PARALLEL, ORCH_MAX_CHILDREN, ORCH_TASK_TIMEOUT_SEC.
export type OrchestrationConfig = { maxParallel: number; maxChildren: number; taskTimeoutSec: number };
export type TaskState = "queued" | "running" | "done" | "failed" | "stopped" | "timeout";
// One delegated task as GET .../tasks shows it. now: the child's last tool ("tool: <name>") or the tail of its answer, while it runs.
export type TaskRecord = { id: string; title: string; session?: string; state: TaskState; createdAt: string; startedAt?: string; endedAt?: string; now?: string; reason?: string };
export type TaskResult = { title: string; state: TaskState; session?: string; text: string };

// TEXT_MAX per answer, RESULT_MAX for the whole tool result of one call (the parent's context holds it).
export const TEXT_MAX = 30_000, RESULT_MAX = 120_000, NOW_MAX = 200, PROMPT_MAX = 1_000_000;
export const RESTARTED = "agent server restarted", NOT_STARTED = "stopped before it started", INTERNAL = "internal error";
const iso = () => new Date().toISOString();
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const status = (statusCode: number, m: string) => Object.assign(new Error(m), { statusCode });
// The agent server's rule for HTTP answers (http.ts): only an Error with a 4xx/5xx statusCode carries text meant for the caller.
const known = (e: unknown): e is Error => { const c = (e as { statusCode?: unknown } | null)?.statusCode; return e instanceof Error && Number.isInteger(c) && (c as number) >= 400 && (c as number) <= 599; };
const UNREADABLE = "the tasks record of this session (tasks.json) cannot be read; nothing was delegated";

type Deps = {
  sessionDir: (profile: string, id: string) => string;
  get: (profile: string, id: string) => Promise<SessionMeta>;
  create: (input: { profile: string; owner: string; lot?: string; workspace?: string; group?: string; name: string; parent: string; task: string; createdAt: string }) => Promise<SessionMeta>;
  send: (profile: string, id: string, message: string, opts: SendOptions) => Promise<SendResult>;
  release: (profile: string, id: string) => Promise<void>; // the child's process goes down; session and conversation stay
  discard: (profile: string, id: string) => Promise<boolean>; // a child that never got its message: process and folder go (true), unless in use or held elsewhere
  log?: (line: string) => void;
};
// The live state of one parent: its record (the file's list), its users (delegate calls in progress), its run slots,
// `halt` (stops every call of this parent: its deletion) and `done` (resolves when the last call ended). failed: the last write
// failed (the record then stays in memory); lastAt: the createdAt of its newest child, so children of one call sort in task order.
type Rec = { tasks: TaskRecord[]; users: number; running: number; wake: (() => void)[]; writeQ: Promise<void>; halt: AbortController; done: Promise<void>; ended: () => void; failed: boolean; lastAt: number };

function parseTasks(a: { tasks?: unknown }): { title: string; prompt: string }[] {
  const bad = () => status(400, `tasks must be a non-empty array of { title, prompt } (title not empty, a longer one is cut to ${NAME_MAX} characters; prompt not empty, at most ${PROMPT_MAX} characters)`);
  if (!Array.isArray(a.tasks) || !a.tasks.length) throw bad();
  return a.tasks.map((t: any) => {
    const title = typeof t?.title === "string" ? cleanName(t.title, NAME_MAX) : "";
    if (!title || typeof t.prompt !== "string" || !t.prompt.trim() || t.prompt.length > PROMPT_MAX) throw bad();
    return { title, prompt: t.prompt };
  });
}

// UTF-16 cuts that never split a surrogate pair: an emoji at the edge stays whole or goes whole.
const high = (c: number) => c >= 0xd800 && c <= 0xdbff, low = (c: number) => c >= 0xdc00 && c <= 0xdfff;
export const head = (s: string, n: number) => (s.length <= n ? s : s.slice(0, high(s.charCodeAt(n - 1)) ? n - 1 : n));
export const tail = (s: string, n: number) => { const t = s.slice(-n); return t.length < s.length && low(t.charCodeAt(0)) ? t.slice(1) : t; };
// The cap of each answer of one call: TEXT_MAX, less when many tasks share RESULT_MAX.
export const capOf = (count: number) => Math.min(TEXT_MAX, Math.floor(RESULT_MAX / Math.max(1, count)));
const jlen = (s: string) => JSON.stringify(s).length - 2; // the characters `s` takes inside a JSON string
// The longest head of `s` (whole code points) that takes at most `room` characters inside a JSON string.
const fitHead = (s: string, room: number): string => {
  let used = 0, end = 0;
  for (const ch of s) { const l = jlen(ch); if (used + l > room) break; used += l; end += ch.length; }
  return s.slice(0, end);
};
// The text whole, else its head (at most `cap` characters) and the cut notice, at most `room` JSON characters together.
// Without room even for the notice (hundreds of tasks in one call) nothing is left.
const cut = (text: string, cap: number, room: number): string => {
  if (text.length <= cap && jlen(text) <= room) return text;
  const note = (k: number) => `\n[잘림: 전체 ${text.length}자 중 앞 ${k}자. 전체는 그 세션에서 읽을 수 있다]`;
  const left = room - jlen(note(text.length)); // the notice with the longest count it can carry
  if (left < 0) return "";
  const kept = fitHead(head(text, cap), left);
  return kept + note(kept.length);
};
// The tool result of one call: {"tasks":[...]} without indentation, at most RESULT_MAX characters with titles, states, sessions, texts and
// notices. Each entry gets an equal share; its text (answer or reason) is cut to fit (and to capOf), a title only when nothing else fits.
export function resultJson(results: TaskResult[]): string {
  const share = Math.floor((RESULT_MAX - '{"tasks":[]}'.length) / Math.max(1, results.length)), cap = capOf(results.length);
  return JSON.stringify({ tasks: results.map((x) => {
    const bare = { title: x.title, state: x.state, ...(x.session ? { session: x.session } : {}), text: "" };
    const over = JSON.stringify(bare).length + 1 - share; // + its comma
    if (over > 0) return { ...bare, title: fitHead(x.title, jlen(x.title) - over) };
    return { ...bare, text: cut(x.text, cap, -over) };
  }) });
}
const STATES = new Set<string>(["queued", "running", "done", "failed", "stopped", "timeout"]);
const OPTIONAL = ["session", "startedAt", "endedAt", "reason"] as const;
// The file sits in a folder the agent can write: an entry without the record's shape (a wrong type in any field) is left out instead
// of breaking the list, and only the record's fields are kept.
const parseRecord = (t: any): TaskRecord | null => {
  const str = (v: unknown) => typeof v === "string";
  if (!t || typeof t !== "object" || Array.isArray(t) || !str(t.id) || !str(t.title) || !STATES.has(t.state) || !str(t.createdAt)) return null;
  if (OPTIONAL.some((k) => t[k] !== undefined && !str(t[k]))) return null;
  const r: TaskRecord = { id: t.id, title: t.title, state: t.state, createdAt: t.createdAt };
  for (const k of OPTIONAL) if (t[k] !== undefined) r[k] = t[k];
  return r;
};
// A record in a file but not in memory was written by an earlier process: what ran then was cut by the restart. now is memory only.
const settled = ({ now: _now, ...t }: TaskRecord): TaskRecord => (t.state === "queued" || t.state === "running" ? { ...t, state: "failed", reason: RESTARTED } : t);

// The delegate tool's handler and the per-parent "delegated tasks" record (memory while a call runs, <parent session>/tasks.json always).
export function createOrchestration(cfg: OrchestrationConfig, d: Deps) {
  const recs = new Map<string, Rec>();
  const flushing = new Map<string, Promise<void>>(); // last writes of records that left memory: a reload waits for them
  const unsaved = new Map<string, TaskRecord[]>(); // records whose last write failed: they stay here, so the next call keeps its count
  const warned = new Set<string>(); // records reported unreadable in the log (once per parent until it reads again)
  const calls = new Set<Promise<unknown>>(); // delegate calls in progress (server stop waits for them)
  const file = (profile: string, id: string) => path.join(d.sessionDir(profile, id), "tasks.json");
  // The record outside memory. A missing file is an empty record; anything else that cannot be read (not a regular file: a link is never
  // followed; not JSON; no tasks array) is `bad`, never an empty record that a write would then replace.
  const load = async (profile: string, id: string): Promise<{ tasks: TaskRecord[]; bad?: unknown }> => {
    const key = `${profile}/${id}`;
    await flushing.get(key);
    const kept = unsaved.get(key);
    if (kept) return { tasks: kept.map((t) => ({ ...t })) };
    try {
      const f = file(profile, id);
      if (!(await lstat(f)).isFile()) throw Object.assign(new Error("not a regular file"), { code: "ENOTREG" });
      const text = await readFile(f, "utf8");
      let j: any;
      try { j = JSON.parse(text); } catch { throw Object.assign(new Error("not JSON"), { code: "EJSON" }); } // the log gets a code, never the file's text
      if (!Array.isArray(j?.tasks)) throw Object.assign(new Error("no tasks array"), { code: "ENOTASKS" });
      warned.delete(key);
      return { tasks: j.tasks.map(parseRecord).filter((t: TaskRecord | null): t is TaskRecord => !!t).map(settled) };
    } catch (e: any) {
      if (e?.code === "ENOENT") return { tasks: [] };
      if (!warned.has(key)) { warned.add(key); d.log?.(`delegate: tasks record of ${key} cannot be read: ${e?.code ?? msg(e)}`); }
      return { tasks: [], bad: e };
    }
  };
  const opening = new Map<string, Promise<Rec>>();
  // Every concurrent call of one parent shares one Rec: the count check and the push run with no await between them.
  const open = (profile: string, id: string): Promise<Rec> => {
    const key = `${profile}/${id}`;
    const have = recs.get(key);
    if (have) { have.users++; return Promise.resolve(have); }
    let p = opening.get(key);
    if (!p) {
      p = load(profile, id).then(({ tasks, bad }) => {
        if (bad) throw status(500, UNREADABLE);
        let ended!: () => void;
        const done = new Promise<void>((res) => (ended = res));
        const r: Rec = { tasks, users: 0, running: 0, wake: [], writeQ: Promise.resolve(), halt: new AbortController(), done, ended, failed: false, lastAt: 0 };
        recs.set(key, r);
        return r;
      })
        .finally(() => opening.delete(key));
      opening.set(key, p);
    }
    return p.then((r) => { r.users++; return r; });
  };
  const save = (r: Rec, profile: string, id: string) => {
    r.writeQ = r.writeQ.then(() => writeJson(file(profile, id), { tasks: r.tasks.map(({ now: _now, ...t }) => t) })).then(
      () => { r.failed = false; },
      (e) => { r.failed = true; d.log?.(`delegate: tasks record of ${profile}/${id} not written: ${e?.code ?? msg(e)}`); });
  };
  const close = (r: Rec, profile: string, id: string) => {
    if (--r.users > 0) return;
    const key = `${profile}/${id}`;
    if (recs.get(key) === r) recs.delete(key);
    const w = r.writeQ.then(() => { if (r.failed) unsaved.set(key, r.tasks.map(({ now: _now, ...t }) => t)); else unsaved.delete(key); });
    flushing.set(key, w);
    void w.finally(() => { if (flushing.get(key) === w) flushing.delete(key); });
    r.ended();
  };
  // Waits for one of the parent's run slots; false when the signal ends the wait.
  const slot = async (r: Rec, signal: AbortSignal): Promise<boolean> => {
    while (r.running >= cfg.maxParallel) {
      if (signal.aborted) return false;
      await new Promise<void>((res) => { r.wake.push(res); signal.addEventListener("abort", () => res(), { once: true }); });
    }
    if (signal.aborted) return false;
    r.running++;
    return true;
  };
  const free = (r: Rec) => { r.running--; for (const w of r.wake.splice(0)) w(); };
  // A known error's text as it is; anything else (a file path in a file system error, say) is "internal error", the text goes to the log.
  const reasonOf = (e: unknown, where: string): string => {
    if (known(e)) {
      const detail = (e as { internalDetail?: unknown }).internalDetail; // log only, like http.ts: never in the reason or the tool result
      if (detail) d.log?.(`delegate: ${e.message} in ${where}: ${String(detail)}`);
      return e.message;
    }
    d.log?.(`delegate: ${INTERNAL} in ${where}: ${msg(e)}`);
    return INTERNAL;
  };
  // Slots are taken in task order (FIFO wake), and this runs right after one: children of one call get rising createdAt in task order.
  const stamp = (r: Rec) => { r.lastAt = Math.max(Date.now(), r.lastAt + 1); return new Date(r.lastAt).toISOString(); };

  async function runOne(r: Rec, parent: SessionMeta, e: TaskRecord, prompt: string, signal: AbortSignal): Promise<TaskResult> {
    const { profile, id } = parent;
    const end = (state: TaskState, reason?: string): TaskResult => {
      Object.assign(e, { state, endedAt: iso(), now: undefined }, reason ? { reason } : {});
      save(r, profile, id);
      return { title: e.title, state, ...(e.session ? { session: e.session } : {}), text: reason ?? "" };
    };
    // A child that never got its message goes away and the record keeps the task without a session; one that another server holds
    // or a person's turn uses stays, with its session in the record.
    const unsent = async (state: TaskState, reason: string): Promise<TaskResult> => {
      const child = e.session!;
      const gone = await d.discard(profile, child).then(
        (ok) => { if (!ok) d.log?.(`delegate: unsent child ${profile}/${child} kept: another server holds it or a request uses it`); return ok; },
        (err) => { d.log?.(`delegate: unsent child ${profile}/${child} not removed: ${err?.code ?? msg(err)}`); return false; });
      if (gone) delete e.session;
      return end(state, reason);
    };
    if (!(await slot(r, signal))) return end("stopped", NOT_STARTED);
    try {
      let child: SessionMeta;
      try {
        // The parent's working folder: its lot's, its workspace, else its own session folder (a free session's cwd).
        const where = parent.lot ? { lot: parent.lot } : { workspace: parent.workspace ?? d.sessionDir(profile, id) };
        child = await d.create({ profile, owner: parent.owner, ...where, ...(parent.group ? { group: parent.group } : {}), name: e.title, parent: id, task: e.title, createdAt: stamp(r) });
      } catch (err) { return signal.aborted ? end("stopped", NOT_STARTED) : end("failed", reasonOf(err, `${profile}/${id}`)); }
      e.session = child.id;
      d.log?.(`delegate profile=${profile} parent=${id} child=${child.id} owner=${encodeURIComponent(parent.owner)}`); // the gateway's audit never sees this session's creation
      if (signal.aborted) return await unsent("stopped", NOT_STARTED);
      Object.assign(e, { state: "running", startedAt: iso() });
      save(r, profile, id);
      let last = "", sent = false;
      try {
        const res = await d.send(profile, child.id, prompt, {
          timeoutSec: cfg.taskTimeoutSec, subject: parent.owner, signal, onSent: () => { sent = true; },
          onEvent: (ev) => {
            if (ev.type === "tool_start") { last = ""; e.now = `tool: ${ev.name}`; }
            else if (ev.type === "text") { last = tail(last + ev.delta, NOW_MAX); e.now = last; }
          },
        });
        end("done");
        return { title: e.title, state: "done", session: child.id, text: res.text };
      } catch (err) {
        const state = err instanceof TimeoutError ? "timeout" : signal.aborted || msg(err) === "run aborted" ? "stopped" : "failed";
        const reason = reasonOf(err, `${profile}/${child.id}`);
        // Not sent: any failure before the message reached the child's process (stopped while it started, no free slot, the server
        // draining or stopping, a start that failed).
        if (!sent) return await unsent(state, state === "stopped" ? NOT_STARTED : reason);
        return end(state, reason);
      } finally {
        if (e.session) await d.release(profile, child.id).catch(() => {});
      }
    } finally { free(r); }
  }

  // The tool call of one parent session: all tasks run (cfg.maxParallel at a time per parent), the answer is every task's result
  // (resultJson). An error the tool shows is a known one (statusCode) or "internal error".
  function handle(profile: string, parentId: string, args: { tasks?: unknown }, signal: AbortSignal): Promise<string> {
    const p = (async () => {
      try {
        const tasks = parseTasks(args);
        const parent = await d.get(profile, parentId);
        const r = await open(profile, parentId);
        try {
          const used = r.tasks.length;
          if (used + tasks.length > cfg.maxChildren) throw status(409, `at most ${cfg.maxChildren} tasks per session; ${used} already delegated`);
          const entries: TaskRecord[] = tasks.map((t) => ({ id: randomUUID(), title: t.title, state: "queued", createdAt: iso() }));
          r.tasks.push(...entries);
          save(r, profile, parentId);
          const sig = AbortSignal.any([signal, r.halt.signal]);
          return resultJson(await Promise.all(entries.map((e, i) => runOne(r, parent, e, tasks[i]!.prompt, sig))));
        } finally { close(r, profile, parentId); }
      } catch (e) {
        throw known(e) ? e : new Error(reasonOf(e, `${profile}/${parentId}`));
      }
    })();
    calls.add(p);
    const untrack = () => { calls.delete(p); };
    p.then(untrack, untrack);
    return p;
  }

  // Before a parent is deleted: its delegate calls stop (no new child is made), every task has ended and the record is written.
  async function halt(profile: string, id: string): Promise<void> {
    const key = `${profile}/${id}`;
    await opening.get(key)?.catch(() => {});
    const r = recs.get(key);
    if (r) { r.halt.abort(); await r.done; }
    await flushing.get(key);
  }

  // Server stop: every call stops now (halt of every parent); idle() then waits, at most ms, for them to end and their records to be written.
  const stopAll = () => { for (const r of recs.values()) r.halt.abort(); };
  async function idle(ms: number): Promise<void> {
    let t: NodeJS.Timeout | undefined;
    const all = (async () => { await Promise.allSettled([...calls]); await Promise.allSettled([...flushing.values()]); })();
    await Promise.race([all, new Promise<void>((res) => { t = setTimeout(res, ms); t.unref(); })]);
    clearTimeout(t);
  }

  // Memory while a call of this parent runs (now included) or after its write failed, else the file (an unreadable one: what could be
  // read, nothing, and a line in the log); never writes.
  async function list(profile: string, id: string): Promise<TaskRecord[]> {
    const r = recs.get(`${profile}/${id}`);
    return r ? r.tasks.map((t) => ({ ...t })) : (await load(profile, id)).tasks;
  }

  const forget = (profile: string, id: string) => { const key = `${profile}/${id}`; recs.delete(key); unsaved.delete(key); warned.delete(key); };

  return { handle, list, forget, halt, stopAll, idle };
}

// The [일 나눠 맡기기] block of the system prompt.
export function delegateBlock(cfg: OrchestrationConfig): string {
  const min = Math.round(cfg.taskTimeoutSec / 60), n = (x: number) => x.toLocaleString("en-US");
  return `
[일 나눠 맡기기]
delegate 도구로 큰 일을 태스크로 나눠 같은 프로파일의 새 세션들에 맡길 수 있다. 맡은 세션들은 동시에 돌고, 모두 끝나면 태스크마다 상태(done, failed, stopped, timeout)와 마지막 답을 돌려받는다.
- 서로 기다리지 않고 따로 할 수 있는 일이 여럿일 때만 나눈다. 작은 일이나 앞 태스크의 결과가 있어야 하는 일은 직접 한다.
- 동시에 돌릴 태스크는 한 번의 delegate 호출에 모두 넣는다.
- 맡은 세션은 이 대화를 보지 못한다. 태스크 글(prompt)은 그것만 읽고 일할 수 있게 쓴다: 배경, 읽을 파일의 경로, 할 일, 끝났을 때 답할 내용.
- 맡은 세션들은 이 세션과 같은 작업 폴더에서 일한다. 같은 파일을 두 태스크에 맡기지 않는다. 동시에 고치면 서로 덮어쓴다.
- 한 번에 ${cfg.maxParallel}개까지 동시에 돌고 나머지는 차례를 기다린다. 태스크 하나는 ${min}분까지 돈다. 이 세션이 맡길 수 있는 태스크는 모두 ${cfg.maxChildren}개까지다.
- 돌려받는 답이 길면 앞부분만 온다(태스크 하나에 ${n(TEXT_MAX)}자까지, 한 번의 호출에 모두 합쳐 ${n(RESULT_MAX)}자 안에서 태스크 수로 나눈다). 잘린 답의 전체는 그 세션에 남는다.
- 돌려받은 답을 확인하고 합쳐서 답한다. failed, stopped, timeout인 태스크가 있으면 그렇다고 밝힌다.
- 태스크들의 답이 서로 어긋나면 어느 쪽도 그대로 확정하지 않는다. 직접 확인하거나, 어긋난 점을 답에 밝힌다.
- 맡은 세션은 다시 나눠 맡기지 못한다.
`;
}

// The [맡은 태스크] block of the system prompt: only a session that another session started (meta.parent). The block stays for a
// person's later turns in that session, so it speaks of the task text, not of the whole session.
export const TASK_BLOCK = `
[맡은 태스크]
이 세션은 다른 세션이 맡긴 태스크로 시작했다. 맡긴 세션은 이 대화를 보지 못하고, 태스크에 대한 마지막 답만 받는다. 태스크 글에 답할 때:
- 되묻지 않는다. 태스크 글에 없는 것은 파일에서 찾는다. 찾지 못하면 가정을 밝히고 진행하거나, 그 때문에 하지 못했다고 답한다.
- 태스크 글이 시킨 일만 한다. 다음에 할 일을 권하지 않는다.
- 마지막 답에 한 일, 확인한 것과 그 근거(파일 경로와 줄), 하지 못한 것과 그 이유를 적는다.
- 필요한 도구나 권한이 없으면 다른 길로 돌아가지 않고 그렇다고 답한다.
`;
