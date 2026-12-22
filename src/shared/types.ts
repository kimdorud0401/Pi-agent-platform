import type { ExtraPath } from "./extra-paths.ts";

export type SessionMeta = {
  id: string; profile: string; owner: string; // old meta.json files may still carry kind/source: ignored
  lot?: string; name?: string;
  filesDir?: "pi"; // "pi": Pi files live in <session>/pi; absent: legacy sessions keep them in the session folder
  model?: string; // provider/id chosen in chat; absent: the profile default
  extraPaths?: ExtraPath[];
  workspace?: string; // as sent; the real path is resolved at every start
  group?: string; // 세션 묶음 id from the gateway's session-groups store; an id no longer there means no group
  contextPct?: number; // context window use after the last turn (Pi's estimate); absent: unknown
  parent?: string; task?: string; // a session made by another session's delegate tool: that session's id and the task title
  createdAt: string; lastUsedAt: string;
};
export type AgentEvent =
  | { type: "text"; delta: string }
  | { type: "tool_start"; name: string; args?: unknown }
  | { type: "tool_end"; name: string; ok: boolean; error?: string } // error: a failed tool's text, cut at 2000 chars plus "…"
  | { type: "card"; id: string; state: "open"; kind: "question"; expiresAt: string; questions: { question: string; options: string[]; multiple: boolean }[] }
  | { type: "card"; id: string; state: "open"; kind: "approval"; expiresAt: string; title: string; rows: { name: string; value: string }[]; note?: string }
  | { type: "card"; id: string; state: "answered"; answers: { picked: number[]; text: string }[] }
  | { type: "card"; id: string; state: "approved" | "no_answer" | "cancelled" }
  | { type: "card"; id: string; state: "rejected"; reason: string }
  | { type: "done"; text: string; at?: number; contextPct?: number | null }
  | { type: "error"; message: string };
// chat comes only from the user store (cookie logins); false blocks every /v1 route but /v1/admin/*.
export type Caller = { subject: string; profiles: string[]; admin: boolean; chat?: boolean };
