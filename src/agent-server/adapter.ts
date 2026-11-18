import type { ContainerConfig, Mount } from "./container.ts";
import type { Profile } from "../shared/profile.ts";
import type { AgentEvent } from "../shared/types.ts";

export type StartSpec = {
  profile: Profile; cliPath: string; agentDir: string; sessionDir: string; sessionId: string;
  cwd: string; allowedRoots: string[]; guardPath: string;
  model?: string; // the session's chosen provider/id; absent: profile.model
  container?: { config: ContainerConfig; mounts: Mount[]; log?: (warning: string) => void }; // log: failed runtime calls
};
export interface AgentHandle {
  send(message: string, onEvent: (e: AgentEvent) => void): Promise<string>; // final answer text; throws on failure
  abort(): Promise<void>;
  history(): Promise<unknown[]>;
  stop(graceMs?: number): Promise<void>; // graceMs 0: kill at once (lease lost)
  onExit(cb: () => void): void;
  setModel?(provider: string, modelId: string): Promise<void>; // between turns only
}
export interface AgentAdapter {
  start(spec: StartSpec): Promise<AgentHandle>;
  fork(spec: StartSpec & { sourceFile: string }): Promise<void>; // creates the copy's session file in sessionDir
}
