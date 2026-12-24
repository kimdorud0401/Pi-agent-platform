import type { ContainerConfig, Mount } from "./container.ts";
import type { Profile } from "../shared/profile.ts";
import type { AgentEvent } from "../shared/types.ts";

export type StartSpec = {
  profile: Profile; cliPath: string; agentDir: string; sessionDir: string; sessionId: string;
  cwd: string; allowedRoots: string[]; guardPath: string;
  prompts?: string; // chat sessions: the platform's prompt blocks written into the prompt file, plus "tools" when one of its tools is loaded, with their versions ("lot@1;material@1;tools@1"); absent when there is none. Goes into every usage line of the session
  system?: string; // chat sessions: hash of the profile's own system prompt (system-prompt.ts); absent when it has none. Goes into every usage line like prompts
  messageGuide?: string; // the profile's message guide (agent/MESSAGE.md), put before every message by session-runner.ts; only session-start.ts sets it (a lot wiki run gets none)
  writeRoots?: string[]; // lot wiki runs: write/edit only inside these (AGENT_WRITE_ROOTS); absent: chat sessions, unchanged
  fileWriteRoots?: string[]; // chat sessions: write/edit only inside these (AGENT_FILE_WRITE_ROOTS); bash and MCP unaffected
  unconfined?: true; // a free profile's session where the server allows it (decided only in confinement.ts, copied here by session-start.ts): no path guard, every tool; the roots above are not passed
  model?: string; // the session's chosen provider/id; absent: profile.model
  log?: (warning: string) => void; // operator-facing warnings of the running process (e.g. usage unavailable)
  // code_at session tool: toolPath is the Pi extension; handle answers one call with the result text, failures throw Error(message shown to the session)
  // handlePr: the code_pr tool for profiles with codePullRequests; absent: the tool is not offered
  codeAt?: { toolPath: string; handle: (args: { repo?: unknown; time?: unknown }, signal: AbortSignal) => Promise<string>;
    handlePr?: (args: { repo?: unknown; number?: unknown; base?: unknown; head?: unknown }, signal: AbortSignal) => Promise<string> };
  // run_script session tool: toolPath is the Pi extension (script-tool.ts); handle runs one prepared script, failures throw Error(message shown to the session)
  runScript?: { toolPath: string; handle: (args: { bundle?: unknown; file?: unknown; args?: unknown }, signal: AbortSignal) => Promise<string> };
  // delegate session tool (orchestration.ts): only an unconfined spec gets it, so --tools is already "*"; failures throw Error(message shown to the session)
  delegate?: { toolPath: string; handle: (args: { tasks?: unknown }, signal: AbortSignal) => Promise<string> };
  // ask_user session tool (confirm-cards.ts): handle answers one card with the result text, failures throw Error(message shown to the session);
  // emit sends the card's events down the running turn's event path. offered: whether the running turn's client takes cards (the tool is on only then).
  askUser?: { toolPath: string; handle: (args: Record<string, unknown>, signal: AbortSignal, emit: (e: AgentEvent) => void) => Promise<string>; offered: () => boolean };
  // The profile's secret environment variables as the gateway last handed them over (memory only, never written anywhere); only session-manager.ts sets it.
  secretEnv?: Record<string, string>;
  pathDirs?: string[]; // run paths as real paths, checked at this start (confinement.ts); only session-start.ts sets it (a lot wiki run gets none)
  extensions?: string[]; // absolute paths of the profile's extension library entries, each passed with -e; only session-start.ts sets it (a lot wiki run copies the profile but not this)
  skills?: string[]; // absolute skill folders, each passed with --skill after --no-skills (Pi 1.5+): the run copy's agent/skills, then assigned library skills; set by session-start.ts and wiki.ts
  container?: { config: ContainerConfig; mounts: Mount[]; log?: (warning: string) => void }; // log: failed runtime calls
};
// One turn's usage: deltas of Pi's session-cumulative totals; inputTokens includes cache read/write. contextPct null: unknown (e.g. right after a compaction).
export type TurnUsage = { inputTokens: number; outputTokens: number; cost: number; contextPct: number | null;
  model?: string; // provider/id of the turn's last assistant message; absent when Pi did not say
};
export interface AgentHandle {
  send(message: string, onEvent: (e: AgentEvent) => void): Promise<string>; // final answer text; throws on failure
  abort(): Promise<void>;
  history(): Promise<unknown[]>;
  stop(graceMs?: number): Promise<void>; // graceMs 0: kill at once (lease lost)
  onExit(cb: () => void): void;
  setModel?(provider: string, modelId: string): Promise<void>; // between turns only
  usage?(): Promise<TurnUsage | null>; // since the previous successful call (or the process start); null: unknown. Never throws.
  newSession?(): Promise<void>; // fresh conversation in the same process (between turns only)
  models?(): Promise<{ provider: string; id: string; baseUrl?: string }[]>; // Pi's get_available_models
  lastStop?: string; // stopReason of the latest send's last assistant message
  exitDetail?: string; // once the process has exited: its exit code and stderr tail, for the log only
}
export interface AgentAdapter {
  start(spec: StartSpec): Promise<AgentHandle>;
}
