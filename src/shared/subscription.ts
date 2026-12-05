// Subscription login: the provider table, the hand-off value the gateway sends to the agent server, and the chat texts.
// Shared by the gateway, the agent server and the log structurer; imports nothing but node: modules.
import { Buffer } from "node:buffer";

export type SubProviderId = "anthropic" | "openai-codex";
export type SubProvider = {
  id: SubProviderId; label: string; flow: "copy_code" | "device_code";
  providerFile: string; providerExport: string; // inside pi-ai; <that function>().auth.oauth is the OAuth object
  modelsFile: string; modelsExport: string; // catalog: an object keyed by model id
  method: "POST"; target: string; upstream: string;
  fakeToken(secret: string): string;
};

const CODEX_CLAIM = Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "session" } })).toString("base64");

export const SUBSCRIPTION_PROVIDERS: readonly SubProvider[] = [
  {
    id: "anthropic", label: "Anthropic (Claude Pro/Max)", flow: "copy_code",
    providerFile: "dist/providers/anthropic.js", providerExport: "anthropicProvider",
    modelsFile: "dist/providers/anthropic.models.js", modelsExport: "ANTHROPIC_MODELS",
    method: "POST", target: "/v1/messages?beta=true", upstream: "https://api.anthropic.com/v1/messages?beta=true",
    fakeToken: (secret) => `sk-ant-oat01-${secret}`,
  },
  {
    id: "openai-codex", label: "OpenAI (ChatGPT Plus/Pro)", flow: "device_code",
    providerFile: "dist/providers/openai-codex.js", providerExport: "openaiCodexProvider",
    modelsFile: "dist/providers/openai-codex.models.js", modelsExport: "OPENAI_CODEX_MODELS",
    method: "POST", target: "/codex/responses", upstream: "https://chatgpt.com/backend-api/codex/responses",
    fakeToken: (secret) => `x.${CODEX_CLAIM}.${secret}`,
  },
];

export const subProvider = (id: string): SubProvider | undefined => SUBSCRIPTION_PROVIDERS.find((p) => p.id === id);

export const isSubRef = (ref: string): boolean => {
  if (typeof ref !== "string") return false;
  const i = ref.indexOf("/");
  return i > 0 && i < ref.length - 1 && subProvider(ref.slice(0, i)) !== undefined;
};

export const subProvidersOf = (refs: readonly string[]): SubProviderId[] =>
  SUBSCRIPTION_PROVIDERS.filter((p) => refs.some((r) => r.startsWith(`${p.id}/`))).map((p) => p.id);

// The next `rev` of a credential entry. Time-based so a deleted file cannot lower it below what an agent server remembers.
export const nextRev = (prev: number | undefined, now: number = Date.now()): number => Math.max((prev ?? 0) + 1, now);

export const LOGIN_REQUIRED = "subscription-login-required", TOKEN_EXPIRED = "subscription-token-expired";
export const SUB_USER_TEXT: Record<string, string> = {
  [LOGIN_REQUIRED]: "구독 로그인이 필요합니다. 관리자에게 알려 주세요.",
  [TOKEN_EXPIRED]: "구독 로그인 토큰이 만료됐습니다. 다시 보내 주세요.",
};

export const HANDOFF_HEADER = "x-subscription", HANDOFF_MAX = 8192;
export type HandoffItem = { rev: number; access?: string; expires?: number; accountId?: string };
export type Handoff = Partial<Record<SubProviderId, HandoffItem>>;

export function encodeHandoff(h: Handoff): string | null {
  const v = Buffer.from(JSON.stringify(h)).toString("base64");
  return v.length > HANDOFF_MAX ? null : v;
}

// A token or account id goes into an HTTP header: printable ASCII without spaces, or https.request throws.
export const headerSafe = (v: unknown): v is string => typeof v === "string" && /^[\x21-\x7e]+$/.test(v);

// Exactly { rev } clears; a full value replaces; anything in between is ignored, so it can neither clear a token nor take a rev.
function parseItem(id: SubProviderId, raw: any): HandoffItem | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  if (!Number.isInteger(raw.rev) || raw.rev < 0) return null;
  if (Object.keys(raw).length === 1) return { rev: raw.rev };
  if (!headerSafe(raw.access) || typeof raw.expires !== "number" || !Number.isFinite(raw.expires)) return null;
  if (raw.accountId !== undefined ? !headerSafe(raw.accountId) : id === "openai-codex") return null;
  return { rev: raw.rev, access: raw.access, expires: raw.expires, ...(raw.accountId !== undefined ? { accountId: raw.accountId } : {}) };
}

// Never throws: a bad header must not fail the message that carries it.
export function decodeHandoff(v: string): { items: Handoff; ignored: SubProviderId[] | "all" } {
  let raw: any;
  try { raw = JSON.parse(Buffer.from(v, "base64").toString("utf8")); } catch { return { items: {}, ignored: "all" }; }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { items: {}, ignored: "all" };
  const items: Handoff = {}, ignored: SubProviderId[] = [];
  for (const p of SUBSCRIPTION_PROVIDERS) {
    if (!(p.id in raw)) continue;
    const item = parseItem(p.id, raw[p.id]);
    if (item) items[p.id] = item; else ignored.push(p.id);
  }
  return { items, ignored };
}

// Fastify logs a malformed request at trace with err.rawPacket, the bytes that came in (a pasted code, an x-subscription header).
// Both services' loggers drop that field and nothing else; pino redacts after the err serializer.
// A caller's own redact is kept: its paths (array or { paths, censor, remove }) gain err.rawPacket and its other fields stay, so a censor-style redact censors that field too instead of removing it.
export const withoutRawPacket = <T>(logger: T): T => {
  if (!logger) return logger;
  const o: any = logger === true ? {} : logger, r = o.redact;
  const redact = r === undefined ? { paths: ["err.rawPacket"], remove: true } : Array.isArray(r) ? [...r, "err.rawPacket"] : { ...r, paths: [...(r.paths ?? []), "err.rawPacket"] };
  return { ...o, redact } as T;
};
