export type SessionKind = "base" | "copy" | "plain";
export type SessionMeta = {
  id: string; profile: string; kind: SessionKind; owner: string;
  lot?: string; source?: string; name?: string;
  filesDir?: "pi"; // "pi": Pi files live in <session>/pi; absent: legacy sessions keep them in the session folder
  model?: string; // provider/id chosen in chat; absent: the profile default
  contextPct?: number; // context window use after the last turn (Pi's estimate); absent: unknown
  createdAt: string; lastUsedAt: string;
};
export type AgentEvent =
  | { type: "text"; delta: string }
  | { type: "tool_start"; name: string }
  | { type: "tool_end"; name: string; ok: boolean }
  | { type: "done"; text: string; contextPct?: number | null }
  | { type: "error"; message: string };
// chat comes only from the user store (cookie logins); false blocks every /v1 route but /v1/admin/*.
export type Caller = { subject: string; profiles: string[]; admin: boolean; canWriteBaseSession: boolean; chat?: boolean };
