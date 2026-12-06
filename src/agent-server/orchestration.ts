import { randomUUID } from "node:crypto";
import path from "node:path";
import { readJson, writeJson } from "../shared/json-file.ts";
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

export const TEXT_MAX = 30_000, NOW_MAX = 200, PROMPT_MAX = 1_000_000;
export const RESTARTED = "agent server restarted", NOT_STARTED = "stopped before it started";
const iso = () => new Date().toISOString();
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

type Deps = {
  sessionDir: (profile: string, id: string) => string;
  get: (profile: string, id: string) => Promise<SessionMeta>;
  create: (input: { profile: string; owner: string; lot?: string; workspace?: string; group?: string; name: string; parent: string; task: string }) => Promise<SessionMeta>;
  send: (profile: string, id: string, message: string, opts: SendOptions) => Promise<SendResult>;
  release: (profile: string, id: string) => Promise<void>; // the child's process goes down; session and conversation stay
  log?: (line: string) => void;
};
// The live state of one parent: its record (the file's list), its users (delegate calls in progress) and its run slots.
type Rec = { tasks: TaskRecord[]; users: number; running: number; wake: (() => void)[]; writeQ: Promise<void> };

function parseTasks(a: { tasks?: unknown }): { title: string; prompt: string }[] {
  const bad = () => new Error(`tasks must be a non-empty array of { title, prompt } (title up to ${NAME_MAX} characters, prompt not empty)`);
  if (!Array.isArray(a.tasks) || !a.tasks.length) throw bad();
  return a.tasks.map((t: any) => {
    const title = typeof t?.title === "string" ? cleanName(t.title, NAME_MAX) : "";
    if (!title || typeof t.prompt !== "string" || !t.prompt.trim() || t.prompt.length > PROMPT_MAX) throw bad();
    return { title, prompt: t.prompt };
  });
}

const cut = (text: string) => (text.length > TEXT_MAX ? `${text.slice(0, TEXT_MAX)}\n[잘림: 전체 ${text.length}자 중 앞 ${TEXT_MAX}자]` : text);
// A record in a file but not in memory was written by an earlier process: what ran then was cut by the restart.
const settled = (t: TaskRecord): TaskRecord => (t.state === "queued" || t.state === "running" ? { ...t, state: "failed", reason: RESTARTED, now: undefined } : t);

// The delegate tool's handler and the per-parent "delegated tasks" record (memory while a call runs, <parent session>/tasks.json always).
export function createOrchestration(cfg: OrchestrationConfig, d: Deps) {
  const recs = new Map<string, Rec>();
  const flushing = new Map<string, Promise<void>>(); // last writes of records that left memory: a reload waits for them
  const file = (profile: string, id: string) => path.join(d.sessionDir(profile, id), "tasks.json");
  const readFile = async (profile: string, id: string): Promise<TaskRecord[]> => {
    await flushing.get(`${profile}/${id}`);
    const j = await readJson<{ tasks?: unknown }>(file(profile, id)).catch(() => null);
    return Array.isArray(j?.tasks) ? (j.tasks as TaskRecord[]).map(settled) : [];
  };
  const opening = new Map<string, Promise<Rec>>();
  // Every concurrent call of one parent shares one Rec: the count check and the push run with no await between them.
  const open = (profile: string, id: string): Promise<Rec> => {
    const key = `${profile}/${id}`;
    const have = recs.get(key);
    if (have) { have.users++; return Promise.resolve(have); }
    let p = opening.get(key);
    if (!p) {
      p = readFile(profile, id).then((tasks) => { const r: Rec = { tasks, users: 0, running: 0, wake: [], writeQ: Promise.resolve() }; recs.set(key, r); return r; })
        .finally(() => opening.delete(key));
      opening.set(key, p);
    }
    return p.then((r) => { r.users++; return r; });
  };
  const save = (r: Rec, profile: string, id: string) => {
    r.writeQ = r.writeQ.then(() => writeJson(file(profile, id), { tasks: r.tasks })).catch((e) => d.log?.(`delegate: tasks record of ${profile}/${id} not written: ${e?.code ?? msg(e)}`));
  };
  const close = (r: Rec, profile: string, id: string) => {
    if (--r.users > 0) return;
    const key = `${profile}/${id}`;
    if (recs.get(key) === r) recs.delete(key);
    const w = r.writeQ;
    flushing.set(key, w);
    void w.finally(() => { if (flushing.get(key) === w) flushing.delete(key); });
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

  async function runOne(r: Rec, parent: SessionMeta, e: TaskRecord, prompt: string, signal: AbortSignal): Promise<TaskResult> {
    const { profile, id } = parent;
    const end = (state: TaskState, reason?: string): TaskResult => {
      Object.assign(e, { state, endedAt: iso(), now: undefined }, reason ? { reason } : {});
      save(r, profile, id);
      return { title: e.title, state, ...(e.session ? { session: e.session } : {}), text: reason ?? "" };
    };
    if (!(await slot(r, signal))) return end("stopped", NOT_STARTED);
    try {
      let child: SessionMeta;
      try {
        // The parent's working folder: its lot's, its workspace, else its own session folder (a free session's cwd).
        const where = parent.lot ? { lot: parent.lot } : { workspace: parent.workspace ?? d.sessionDir(profile, id) };
        child = await d.create({ profile, owner: parent.owner, ...where, ...(parent.group ? { group: parent.group } : {}), name: e.title, parent: id, task: e.title });
      } catch (err) { return end("failed", msg(err)); }
      e.session = child.id;
      d.log?.(`delegate profile=${profile} parent=${id} child=${child.id} owner=${encodeURIComponent(parent.owner)}`); // the gateway's audit never sees this session's creation
      if (signal.aborted) return end("stopped", NOT_STARTED);
      Object.assign(e, { state: "running", startedAt: iso() });
      save(r, profile, id);
      let tail = "";
      try {
        const res = await d.send(profile, child.id, prompt, {
          timeoutSec: cfg.taskTimeoutSec, subject: parent.owner, signal,
          onEvent: (ev) => {
            if (ev.type === "tool_start") { tail = ""; e.now = `tool: ${ev.name}`; }
            else if (ev.type === "text") { tail = (tail + ev.delta).slice(-NOW_MAX); e.now = tail; }
          },
        });
        end("done");
        return { title: e.title, state: "done", session: child.id, text: cut(res.text) };
      } catch (err) {
        return end(err instanceof TimeoutError ? "timeout" : signal.aborted || msg(err) === "run aborted" ? "stopped" : "failed", msg(err));
      } finally {
        await d.release(profile, child.id).catch(() => {});
      }
    } finally { free(r); }
  }

  // The tool call of one parent session: all tasks run (cfg.maxParallel at a time per parent), the answer is every task's result.
  async function handle(profile: string, parentId: string, args: { tasks?: unknown }, signal: AbortSignal): Promise<string> {
    const tasks = parseTasks(args);
    const parent = await d.get(profile, parentId);
    const r = await open(profile, parentId);
    try {
      const used = r.tasks.length;
      if (used + tasks.length > cfg.maxChildren) throw new Error(`at most ${cfg.maxChildren} tasks per session; ${used} already delegated`);
      const entries: TaskRecord[] = tasks.map((t) => ({ id: randomUUID(), title: t.title, state: "queued", createdAt: iso() }));
      r.tasks.push(...entries);
      save(r, profile, parentId);
      const results = await Promise.all(entries.map((e, i) => runOne(r, parent, e, tasks[i]!.prompt, signal)));
      return JSON.stringify({ tasks: results }, null, 2);
    } finally { close(r, profile, parentId); }
  }

  // Memory while a call of this parent runs (now included), else the file; never writes.
  async function list(profile: string, id: string): Promise<TaskRecord[]> {
    const r = recs.get(`${profile}/${id}`);
    return r ? r.tasks.map((t) => ({ ...t })) : readFile(profile, id);
  }

  const forget = (profile: string, id: string) => { recs.delete(`${profile}/${id}`); };

  return { handle, list, forget };
}

// The [일 나눠 맡기기] block of the system prompt.
export function delegateBlock(cfg: OrchestrationConfig): string {
  const min = Math.round(cfg.taskTimeoutSec / 60);
  return `
[일 나눠 맡기기]
delegate 도구로 큰 일을 태스크로 나눠 같은 프로파일의 새 세션들에 맡길 수 있다. 맡은 세션들은 동시에 돌고, 모두 끝나면 태스크마다 상태(done, failed, stopped, timeout)와 마지막 답을 돌려받는다.
- 서로 기다리지 않고 따로 할 수 있는 일이 여럿일 때만 나눈다. 작은 일이나 앞 태스크의 결과가 있어야 하는 일은 직접 한다.
- 동시에 돌릴 태스크는 한 번의 delegate 호출에 모두 넣는다.
- 맡은 세션은 이 대화를 보지 못한다. 태스크 글(prompt)은 그것만 읽고 일할 수 있게 쓴다: 배경, 읽을 파일의 경로, 할 일, 끝났을 때 답할 내용.
- 맡은 세션들은 이 세션과 같은 작업 폴더에서 일한다. 같은 파일을 두 태스크에 맡기지 않는다. 동시에 고치면 서로 덮어쓴다.
- 한 번에 ${cfg.maxParallel}개까지 동시에 돌고 나머지는 차례를 기다린다. 태스크 하나는 ${min}분까지 돈다. 이 세션이 맡길 수 있는 태스크는 모두 ${cfg.maxChildren}개까지다.
- 돌려받은 답을 확인하고 합쳐서 답한다. failed, stopped, timeout인 태스크가 있으면 그렇다고 밝힌다.
- 맡은 세션은 다시 나눠 맡기지 못한다.
`;
}
