import path from "node:path";
import type { AgentAdapter, AgentHandle, StartSpec, TurnUsage } from "./adapter.ts";
import { containerArgs, containerName, removeContainer } from "./container.ts";
import { JsonlProcess } from "./jsonl-process.ts";
import { runtimeAtLeast15 } from "../shared/profile.ts";
import { SUB_USER_TEXT } from "../shared/subscription.ts";
import type { AgentEvent } from "../shared/types.ts";

export class ModelError extends Error {
  statusCode = 502;
}
// What Pi reported for a failed send (ModelError.piDetail).
export type PiDetail = { stopReason: string | undefined; errorMessage: string | undefined; emptyText: boolean };

// Start failures answer 502 with a fixed message; paths, stderr and Pi's own error text stay in internalDetail (log only).
export class AgentStartError extends Error {
  statusCode = 502;
  internalDetail: string;
  constructor(cause: unknown) {
    super("agent failed to start", { cause });
    const c = cause as any;
    this.internalDetail = [c instanceof Error ? c.message : String(c), c?.internalDetail].filter(Boolean).join("\n");
  }
}

// Text the child wrote (stderr, Pi's error words) goes to the log and into error answers; a process given secret values may echo
// them there. Every occurrence (raw or JSON-escaped; overlapping ones merge into one) becomes SECRET_MASK, and so does a value's tail at the very start
// of the text, where the 4096-character stderr tail can cut one (from 4 characters on: a shorter tail would mask ordinary words).
export const SECRET_MASK = "[secret]";
export function secretMask(secrets: Record<string, string> | undefined): (text: string) => string {
  const vals = [...new Set(Object.values(secrets ?? {}).filter(Boolean).flatMap((v) => [v, JSON.stringify(v).slice(1, -1)]))].sort((a, b) => b.length - a.length);
  if (!vals.length) return (t) => t;
  return (t) => {
    // Ranges of all values on the original text, merged, then masked once each: no value is matched inside a marker or leaves a tail.
    const ranges: [number, number][] = [];
    for (const v of vals) for (let i = t.indexOf(v); i >= 0; i = t.indexOf(v, i + 1)) ranges.push([i, i + v.length]);
    ranges.sort((a, b) => a[0] - b[0]);
    let s = "", at = 0;
    for (let k = 0; k < ranges.length;) {
      let end = ranges[k]![1];
      const start = ranges[k]![0];
      for (k++; k < ranges.length && ranges[k]![0] < end; k++) end = Math.max(end, ranges[k]![1]);
      s += t.slice(at, start) + SECRET_MASK;
      at = end;
    }
    s += t.slice(at);
    const c = s[0];
    if (c !== undefined) for (const v of vals) {
      for (let i = v.indexOf(c, 1); i > 0 && v.length - i >= 4; i = v.indexOf(c, i + 1)) if (s.startsWith(v.slice(i))) { s = SECRET_MASK + s.slice(v.length - i); break; }
      if (s[0] !== c) break;
    }
    return s;
  };
}

export const CODE_TOOL_PATH =path.resolve(import.meta.dirname, "code-tool.ts");
// Title of the extension_ui_request the code_at extension raises; code-tool.ts repeats it (it imports nothing).
export const CODE_AT_TITLE = "agent-server:code_at";
export const CODE_PR_TITLE = "agent-server:code_pr";
export const SCRIPT_TOOL_PATH = path.resolve(import.meta.dirname, "script-tool.ts");
export const RUN_SCRIPT_TITLE = "agent-server:run_script"; // script-tool.ts repeats it
export const DELEGATE_TOOL_PATH = path.resolve(import.meta.dirname, "delegate-tool.ts");
export const DELEGATE_TITLE = "agent-server:delegate"; // delegate-tool.ts repeats it
export const ASK_TOOL_PATH = path.resolve(import.meta.dirname, "ask-tool.ts");
export const ASK_TITLE = "agent-server:ask_user"; // ask-tool.ts repeats both
export const ASK_TURN_TITLE = "agent-server:ask_user_turn";

export function piArgs(spec: StartSpec, extra: string[] = []): string[] {
  const pr = spec.profile;
  // The D-2 flags are Pi 1.5 options: a hand-edited profile below 1.5 never passes them (an older Pi may reject them).
  const v15 = runtimeAtLeast15(pr.runtimeVersion);
  // Pi's --no-extensions also drops the built-in MCP/codemode/tool-search extensions: load them explicitly (the path guard loads unless the spec is unconfined).
  const builtin = !v15 || pr.piExtensions || !pr.piMcp ? [] : ["builtin:mcp", ...(pr.mcpTools.includes("codemode") ? ["builtin:codemode"] : []), ...(pr.mcpTools.includes("tool_search") ? ["builtin:tool-search"] : [])];
  // Unconfined: "*" turns on every registered tool (Pi's default without --tools is only read, bash, edit, write); no guard.
  return ["--mode", "rpc", "--session-dir", spec.sessionDir, "--session-id", spec.sessionId,
    "--tools", spec.unconfined ? "*" : [...pr.tools, ...(pr.piMcp ? pr.mcpTools : []), ...(spec.codeAt ? ["code_at"] : []), ...(spec.codeAt?.handlePr ? ["code_pr"] : []), ...(spec.runScript ? ["run_script"] : []), ...(spec.askUser ? ["ask_user"] : [])].join(","), "--model", spec.model ?? pr.model, "--no-approve",
    ...(!v15 || pr.piContextFiles ? [] : ["--no-context-files"]), ...(!v15 || pr.piExtensions ? [] : ["--no-extensions"]),
    ...builtin.flatMap((b) => ["-e", b]), ...(!v15 || pr.piMcp ? [] : ["--no-mcp"]), ...(spec.unconfined ? [] : ["-e", spec.guardPath]), ...(spec.codeAt ? ["-e", spec.codeAt.toolPath] : []), ...(spec.runScript ? ["-e", spec.runScript.toolPath] : []),
    ...(spec.delegate ? ["-e", spec.delegate.toolPath] : []), ...(spec.askUser ? ["-e", spec.askUser.toolPath] : []), ...(spec.extensions ?? []).flatMap((e) => ["-e", e]),
    // Always on Pi 1.5+, even without spec.skills: skills in the server account's home or settings.json must not load (ADR 0010).
    ...(v15 ? ["--no-skills", ...(spec.skills ?? []).flatMap((s) => ["--skill", s])] : []), ...extra];
}

export function piEnv(spec: StartSpec): Record<string, string> {
  // The guard splits these lists on the separator, so a root holding it would become two roots; an NFS root or session folder with ":" on Linux fails here on purpose.
  // Wiki runs confine writes; an unconfined spec with write roots is a caller bug, never a silently unguarded wiki run.
  if (spec.unconfined && spec.writeRoots) throw new Error("an unconfined session cannot have write roots");
  if (!spec.unconfined && [...spec.allowedRoots, ...(spec.writeRoots ?? []), ...(spec.fileWriteRoots ?? [])].some((r) => r.includes(path.delimiter))) throw new Error("a root contains the path separator");
  // Unconfined: none of the guard's variables, so a child Pi of extensions/subagent loads no guard either (with roots but no guard path it would refuse to start).
  const guard: Record<string, string> = spec.unconfined ? {} : {
    AGENT_ALLOWED_ROOTS: spec.allowedRoots.join(path.delimiter),
    AGENT_GUARD_PATH: spec.guardPath, // a Pi that an extension spawns (extensions/subagent) loads the same guard
    ...(spec.container ? {} : { AGENT_SHELL_CHECK: "1" }), // a container's mounts confine the shell; elsewhere the guard checks the command text
    // An empty list must still reach the guard (deny all writes): a lone delimiter, since an empty value may not survive on Windows.
    ...(spec.writeRoots ? { AGENT_WRITE_ROOTS: spec.writeRoots.join(path.delimiter) || path.delimiter } : {}),
    ...(spec.fileWriteRoots ? { AGENT_FILE_WRITE_ROOTS: spec.fileWriteRoots.join(path.delimiter) || path.delimiter } : {}),
  };
  // The profile's variables first: the name rule keeps them off every name set below, and a secret wins over a hand-edited plain one.
  const env: Record<string, string> = {
    ...spec.profile.env, ...spec.secretEnv,
    PI_CODING_AGENT_DIR: spec.agentDir, PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1", PI_TELEMETRY: "0",
    ...guard,
    ...(spec.codeAt?.handlePr ? { AGENT_CODE_PR: "1" } : {}), // code-tool.ts registers code_pr only then
  };
  const keys = ["PATH", ...(process.platform === "win32" ? ["SystemRoot", "USERPROFILE", "TEMP", "TMP"] : [])];
  for (const k of keys) if (process.env[k] !== undefined) env[k] = process.env[k]!;
  if (spec.pathDirs?.length) env.PATH = [...spec.pathDirs, ...(env.PATH ? [env.PATH] : [])].join(path.delimiter);
  // The relay is http://127.0.0.1:<port>; a Pi settings httpProxy would otherwise carry the call (and the dummy token) to that proxy.
  if (spec.profile.subscriptionRefs?.length) env.NO_PROXY = env.no_proxy = "127.0.0.1";
  return env;
}

type Handle = (args: any, signal: AbortSignal) => Promise<string>;
const ABORT_WAIT_MS = 10_000;
// After a kill the container must go well inside the lease fence margin (about 4 s with the default 30 s lease).
const FORCED_RM_MS = 2000;
const safe = (fn: () => void) => { try { fn(); } catch {} };
// A failed tool's text parts (Pi puts a thrown error's message there), cut as the app screen's history.ts cuts them.
const TOOL_ERR_MAX = 2000;
const toolError = (result: any): string => {
  const c = result?.content;
  const t = Array.isArray(c) ? c.map((p: any) => (p?.type === "text" && typeof p.text === "string" ? p.text : "")).join("\n").trim() : "";
  return t.length > TOOL_ERR_MAX ? `${t.slice(0, TOOL_ERR_MAX)}…` : t;
};

async function spawnPi(spec: StartSpec) {
  const c = spec.container;
  if (!c) return new JsonlProcess(process.execPath, [spec.cliPath, ...piArgs(spec)], { cwd: spec.cwd, env: piEnv(spec) });
  const config = c.config;
  const name = containerName(config, spec.profile.name, spec.sessionId);
  const warn = (w: string | undefined) => { if (w) c.log?.(w); };
  warn(await removeContainer(config, [name])); // a leftover of the same name would make `run` fail
  // Secrets go as a bare `-e NAME` (containerArgs): the runtime client takes the value from its own environment, so no command line holds it.
  const env = { ...Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => typeof e[1] === "string")), ...spec.secretEnv };
  return new JsonlProcess(config.runtime[0], [...config.runtime.slice(1), ...containerArgs(spec, config, piEnv(spec), ["node", spec.cliPath, ...piArgs(spec)])],
    { cwd: process.cwd(), env, afterKill: async () => warn(await removeContainer(config, [name], FORCED_RM_MS)) });
}

async function getState(proc: JsonlProcess, mask: (t: string) => string) {
  try {
    const r = await proc.request({ type: "get_state" });
    if (!r.success) throw new Error(`get_state failed: ${mask(String(r.error ?? "unknown error"))}`);
  } catch (e) {
    // Operators need Pi's own words (bad model, broken install); they go to the server log, never to a response.
    if (e instanceof Error && proc.stderr) Object.defineProperty(e, "internalDetail", { value: mask(proc.stderr).slice(-2048), enumerable: false });
    await proc.stop();
    throw e;
  }
}

async function launch(spec: StartSpec) {
  try {
    const proc = await spawnPi(spec);
    await getState(proc, secretMask(spec.secretEnv)); // a bad model or broken install fails here, not on the first message
    return proc;
  } catch (e) {
    throw new AgentStartError(e);
  }
}

class PiHandle implements AgentHandle {
  readonly pid: number;
  private proc: JsonlProcess;
  private running = 0;
  private runSettled = false;
  private abortAsked = false; // abort() was called during the current send
  private exited = false;
  private userExitCbs: (() => void)[] = [];
  // Waiters of in-flight send/abort calls; each removes itself, so nothing accumulates on the process.
  private exitWaiters = new Set<() => void>();

  lastStop?: string; // stopReason of the last assistant message of the latest send
  private lastModel?: string; // provider/id of the latest send's last assistant message
  exitDetail?: string;

  // Tool calls in flight (code_at, code_pr, run_script, delegate; controller -> request id); an entry leaves the map exactly when its one response is written or dropped.
  private codeCalls = new Map<AbortController, unknown>();
  private mask: (t: string) => string; // child text that leaves this handle (errors, the exit tail)

  // The running send's event sink: a card's events go down the same path as the turn's other events, in order.
  private turnEmit?: (e: AgentEvent) => void;

  constructor(proc: JsonlProcess, spec: Pick<StartSpec, "codeAt" | "runScript" | "delegate" | "askUser" | "secretEnv"> = {}) {
    this.proc = proc;
    this.pid = proc.pid;
    this.mask = secretMask(spec.secretEnv);
    // RPC title -> [handle, fixed phrase]; code_pr is listed with codeAt even without handlePr (answered "unknown repository").
    const tools = new Map<unknown, [Handle | undefined, string]>();
    if (spec.codeAt) tools.set(CODE_AT_TITLE, [spec.codeAt.handle, "repository not available"]).set(CODE_PR_TITLE, [spec.codeAt.handlePr, "pull request not available"]);
    if (spec.runScript) tools.set(RUN_SCRIPT_TITLE, [spec.runScript.handle, "script not available"]);
    if (spec.delegate) tools.set(DELEGATE_TITLE, [spec.delegate.handle, "delegate not available"]);
    const ask = spec.askUser;
    // The turn question: "on" turns the tool on; any other answer (the fixed phrase included) reads as off in ask-tool.ts.
    // A card belongs to the turn that asked it: a request read once this send's abort began (user stop or turn timeout; Pi may have
    // sent it before reading abort) opens no card and gets the abort's answer.
    if (ask) tools.set(ASK_TITLE, [(args, signal) => (this.abortAsked ? Promise.reject(new Error("cancelled")) : ask.handle(args, signal, (e) => this.turnEmit?.(e))), "confirmation card not available"])
      .set(ASK_TURN_TITLE, [async () => (ask.offered() ? "on" : "off"), "confirmation card not available"]);
    if (tools.size) proc.onEvent((ev) => {
      const t = ev.type === "extension_ui_request" && ev.method === "input" ? tools.get(ev.title) : undefined;
      if (t) void this.answerCodeAt(t[0], t[1], ev.id, ev.placeholder);
    });
    // The only onExit registration on the process (JsonlProcess cannot unsubscribe).
    proc.onExit((code, tail) => {
      this.exited = true;
      this.exitDetail = `exit code ${code}${tail.trim() ? `, stderr: ${this.mask(tail.trim()).slice(-2048)}` : ""}`;
      this.abortCodeCalls(false);
      for (const w of [...this.exitWaiters]) safe(w);
      for (const cb of this.userExitCbs.splice(0)) safe(cb);
    });
  }

  private reply(id: unknown, value: object) { safe(() => this.proc.write({ type: "extension_ui_response", id, value: JSON.stringify(value) })); }

  // Aborts every pending call; answer: also tells Pi "cancelled" now, so a handle that ignores its signal cannot leave Pi waiting.
  private abortCodeCalls(answer: boolean) {
    for (const [ctl, id] of [...this.codeCalls]) {
      this.codeCalls.delete(ctl); // answered: a late result of handle is dropped
      ctl.abort();
      if (answer) this.reply(id, { ok: false, error: "cancelled" });
    }
  }

  private async answerCodeAt(handle: Handle | undefined, fallback: string, id: unknown, placeholder: unknown) {
    let value: object;
    const ctl = new AbortController();
    this.codeCalls.set(ctl, id);
    try {
      let args: any;
      try { args = JSON.parse(String(placeholder)); } catch {}
      if (!handle) value = { ok: false, error: "unknown repository" };
      else if (args === null || typeof args !== "object" || Array.isArray(args)) value = { ok: false, error: "bad request" };
      else {
        const text = await handle(args, ctl.signal);
        value = typeof text === "string" ? { ok: true, text } : { ok: false, error: fallback };
      }
    } catch (e) {
      // Only an Error carries text meant for the session; anything else gets the fixed phrase.
      value = { ok: false, error: e instanceof Error ? e.message : fallback };
    }
    if (this.codeCalls.delete(ctl)) this.reply(id, value);
  }

  // test-only: callbacks registered on the underlying process
  get _exitListenerCount(): number { return (this.proc as any).exitCbs.length; }

  // Must not be called concurrently on one handle (the session runner serializes).
  async send(message: string, onEvent: (e: AgentEvent) => void): Promise<string> {
    const emit = (e: AgentEvent) => safe(() => onEvent(e));
    let lastStop: string | undefined, lastError: string | undefined, lastEmpty = false;
    this.lastStop = undefined;
    this.lastModel = undefined;
    this.abortAsked = false;
    let settle!: () => void, fail!: (e: Error) => void;
    const settled = new Promise<void>((res, rej) => { settle = res; fail = rej; });
    settled.catch(() => {}); // may reject while we are still awaiting the prompt response
    const onProcExit = () => fail(new Error("agent process exited"));
    this.exitWaiters.add(onProcExit);
    this.runSettled = false;
    this.turnEmit = emit;
    // Subscribe before sending the prompt so no event of this run is missed.
    const off = this.proc.onEvent((ev) => {
      if (ev.type === "message_update" && ev.assistantMessageEvent?.type === "text_delta") emit({ type: "text", delta: String(ev.assistantMessageEvent.delta ?? "") });
      else if (ev.type === "tool_execution_start") emit({ type: "tool_start", name: ev.toolName, ...(ev.args === undefined ? {} : { args: ev.args }) });
      else if (ev.type === "tool_execution_end") {
        const error = ev.isError ? toolError(ev.result) : "";
        emit({ type: "tool_end", name: ev.toolName, ok: !ev.isError, ...(error ? { error } : {}) });
      }
      else if (ev.type === "message_end" && ev.message?.role === "assistant") {
        lastStop = ev.message.stopReason ?? "";
        const { provider, model } = ev.message;
        this.lastModel = typeof provider === "string" && provider && typeof model === "string" && model ? `${provider}/${model}` : undefined;
        lastError = typeof ev.message.errorMessage === "string" ? this.mask(ev.message.errorMessage).slice(0, 500) : undefined;
        const c = ev.message.content;
        lastEmpty = Array.isArray(c) && !c.some((x: any) => x?.type === "text" && typeof x.text === "string" && x.text.trim());
      }
      else if (ev.type === "agent_settled") { this.runSettled = true; settle(); }
    });
    this.running++;
    try {
      const r = await this.proc.request({ type: "prompt", message });
      if (!r.success) throw new Error(r.error ? this.mask(String(r.error)) : "prompt rejected");
      if (r.data?.disposition === "handled") {
        emit({ type: "done", text: "" });
        return "";
      }
      await settled;
      const t = await this.proc.request({ type: "get_last_assistant_text" });
      // A last reply without text (e.g. a "length" stop) is no answer: Pi 1.8.0 skips such a reply (stopReason not "stop", no text; #12119, 1.6.0) and returns an older one here. 1.5.2 was not re-checked.
      const text: string = !lastEmpty && t.success && typeof t.data?.text === "string" ? t.data.text : "";
      // lastStop undefined means no assistant message ended in this run, so `text` would be an older answer.
      this.lastStop = lastStop;
      if (lastStop === undefined || lastStop === "error" || lastStop === "aborted" || !text) {
        const sub = lastStop === "error" && lastError ? Object.keys(SUB_USER_TEXT).find((k) => lastError!.includes(k)) : undefined;
        const err = new ModelError(lastStop === "aborted" || (lastStop === "error" && this.abortAsked) ? "run aborted" : sub ? SUB_USER_TEXT[sub]! : "model returned no answer");
        // For the lot wiki's failure handling only; non-enumerable so no log or response ever carries it.
        Object.defineProperty(err, "piDetail", { value: { stopReason: lastStop, errorMessage: lastError, emptyText: !text } satisfies PiDetail });
        throw err;
      }
      emit({ type: "done", text });
      return text;
    } catch (e) {
      emit({ type: "error", message: e instanceof Error ? e.message : String(e) });
      throw e;
    } finally {
      this.running--;
      this.exitWaiters.delete(onProcExit);
      if (this.turnEmit === emit) this.turnEmit = undefined;
      off();
    }
  }

  async abort(): Promise<void> {
    if (this.exited) return this.abortCodeCalls(false);
    this.abortAsked = true;
    let wake!: () => void;
    const woken = new Promise<boolean>((r) => (wake = () => r(true)));
    const off = this.proc.onEvent((ev) => ev.type === "agent_settled" && wake());
    this.exitWaiters.add(wake);
    let timer: NodeJS.Timeout | undefined;
    try {
      // request() writes at once: Pi reads abort first, then the cancelled answers, so the run ends aborted (the other order lets it start another model call).
      // Pi reports an abort that hits its model call as stopReason "error" ("This operation was aborted") about half the time, so send() also checks abortAsked.
      const aborted = this.proc.request({ type: "abort" }).catch(() => {});
      this.abortCodeCalls(true);
      await aborted;
      if (this.running === 0 || this.runSettled) return; // nothing left to settle
      const timedOut = new Promise<boolean>((r) => (timer = setTimeout(() => r(false), ABORT_WAIT_MS)));
      if (!(await Promise.race([woken, timedOut]))) await this.proc.stop(0); // Pi ignored abort: force kill
    } finally {
      clearTimeout(timer);
      this.exitWaiters.delete(wake);
      off();
    }
  }

  // Pi also returns non-chat entries (e.g. tool results), so callers must not assume two entries per turn.
  async history(): Promise<unknown[]> {
    const r = await this.proc.request({ type: "get_messages" });
    if (!r.success) throw new Error(r.error ? this.mask(String(r.error)) : "get_messages failed");
    // Real Pi (1.5.2, 1.8.0) prepends a role:"system" entry to get_messages, and 1.8.0 adds another when it resumes a 1.5.2 session; neither is conversation history.
    return ((r.data?.messages ?? []) as any[]).filter((m) => m?.role !== "system");
  }

  // Fresh conversation in the same process (lot wiki: one per chunk). Pi resets its session totals, so usage takes a new baseline.
  async newSession(): Promise<void> {
    const r = await this.proc.request({ type: "new_session" });
    if (!r.success || r.data?.cancelled) throw new Error(r.error ? this.mask(String(r.error)) : "new_session failed");
    this.base = (await this.stats())?.t ?? null;
  }

  async models(): Promise<{ provider: string; id: string; baseUrl?: string }[]> {
    const r = await this.proc.request({ type: "get_available_models" });
    if (!r.success) throw new Error(r.error ? this.mask(String(r.error)) : "get_available_models failed");
    return (r.data?.models ?? []) as { provider: string; id: string; baseUrl?: string }[];
  }

  async setModel(provider: string, modelId: string): Promise<void> {
    const r = await this.proc.request({ type: "set_model", provider, modelId });
    if (!r.success) throw Object.assign(new Error("model switch failed"), { statusCode: 502, internalDetail: this.mask(String(r.error ?? "unknown error")) });
  }

  // Pi reports session-cumulative totals (a respawn starts with the inherited ones): usage() returns deltas against `base`.
  private base: Totals | null = null;
  private baseWarned = false;
  log?: (warning: string) => void;

  private async stats(): Promise<{ t: Totals; pct: number | null } | null> {
    try {
      const r = await this.proc.request({ type: "get_session_stats" }, _stats.ms);
      if (!r.success) return null;
      const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : 0);
      const tk = r.data?.tokens ?? {}, pct = r.data?.contextUsage?.percent;
      return {
        t: { input: num(tk.input) + num(tk.cacheRead) + num(tk.cacheWrite), output: num(tk.output), cost: num(r.data?.cost) },
        pct: typeof pct === "number" && Number.isFinite(pct) ? Math.round(pct * 10) / 10 : null,
      };
    } catch { return null; }
  }

  // At start; a failure is never a start failure: usage() then takes the baseline at the end of the first turn (that turn is not counted).
  async initUsage(): Promise<void> { this.base = (await this.stats())?.t ?? null; }

  async usage(): Promise<TurnUsage | null> {
    if (this.exited) return null;
    const s = await this.stats();
    if (!s) return null; // base unchanged: this turn rolls into the next delta
    const b = this.base;
    if (!b) {
      this.base = s.t;
      if (!this.baseWarned) { this.baseWarned = true; this.log?.(`usage: no stats baseline at process start (pid ${this.pid}); the turns before this one are not counted`); }
      return null;
    }
    this.base = s.t;
    const d = (k: keyof Totals) => Math.max(0, s.t[k] - b[k]);
    return { inputTokens: d("input"), outputTokens: d("output"), cost: Math.round(d("cost") * 1e9) / 1e9, contextPct: s.pct, ...(this.lastModel ? { model: this.lastModel } : {}) };
  }

  stop(graceMs?: number) { return this.proc.stop(graceMs); }
  onExit(cb: () => void) { if (this.exited) safe(cb); else this.userExitCbs.push(cb); }
}

type Totals = { input: number; output: number; cost: number };
// Stats answer in about 1 ms (P8-E8); a stalled Pi adds at most this to a turn result and a start. ms: test seam.
export const _stats = { ms: 2000 };

export const piAdapter: AgentAdapter = {
  async start(spec) {
    const h = new PiHandle(await launch(spec), spec);
    h.log = spec.log;
    await h.initUsage();
    return h as AgentHandle;
  },
};
