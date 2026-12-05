// Pure helpers for the 구독 로그인 section and the subscription models in the profile's model picker (tested in test/web/subscription-form.test.ts).
import type { StoredServer } from "./model-form.ts";

export type SubModel = { id: string; name: string; reasoning: boolean; contextWindow: number };
export type AttemptStatus = { status: "pending" | "done" | "failed" | "gone"; error?: string };
export type SubProviderView = { id: string; label: string; flow: "copy_code" | "device_code"; state: "none" | "ok" | "expired"; loggedInAt?: string; attempt?: AttemptStatus; models: SubModel[] };
export type SubsView = { supported: boolean; providers: SubProviderView[] };
// Only the login-start response carries url and userCode; the screen keeps them in state, never in storage.
export type Attempt = { provider: string; attempt: string; flow: "copy_code" | "device_code"; url: string; userCode?: string; expiresAt: string };

export const RESTART = "로그인을 다시 시작하세요.";
const ERRORS: Record<string, string> = {
  rejected: "로그인이 거절됐습니다. 다시 로그인하세요.",
  bad_code: "코드가 맞지 않습니다. 로그인을 다시 시작하세요.",
  timeout: "시간이 지났습니다. 로그인을 다시 시작하세요.",
  failed: "로그인하지 못했습니다. 잠시 뒤 다시 하세요.",
};

export const badge = (s: SubProviderView["state"]): { text: string; cls: "ok" | "warn" | "" } =>
  s === "ok" ? { text: "로그인됨", cls: "ok" } : s === "expired" ? { text: "만료됨", cls: "warn" } : { text: "로그인 안 됨", cls: "" };

export const errorText = (code: string | undefined): string => ERRORS[code ?? ""] ?? ERRORS.failed;

export const subsUrl = (o: { runtime?: string; attempt?: string } = {}): string => {
  const q = [o.runtime ? `runtime=${encodeURIComponent(o.runtime)}` : "", o.attempt ? `attempt=${encodeURIComponent(o.attempt)}` : ""].filter(Boolean);
  return `/v1/admin/subscriptions${q.length ? `?${q.join("&")}` : ""}`;
};

export function afterPoll(mine: Attempt, v: SubsView): { mine: Attempt | null; msg?: string; err?: string } {
  const a = v.providers.find((p) => p.id === mine.provider)?.attempt;
  if (a?.status === "pending") return { mine };
  if (a?.status === "done") return { mine: null, msg: "로그인했습니다" };
  if (a?.status === "failed") return { mine: null, err: errorText(a.error) };
  return { mine: null, err: RESTART };
}

export const asServers = (v: SubsView | null | undefined): StoredServer[] =>
  v?.supported ? v.providers.map((p) => ({ name: p.id, label: p.label, baseUrl: "", api: "", hasKey: false, keyNeedsReview: false, headerNames: [], models: p.models, updatedAt: "", usedBy: [] })) : [];

// The gateway's subscription providers (src/shared/subscription.ts). A subscription model is only ever in subscriptionRefs:
// a hand-written modelRefs entry naming one of these providers points at a hand-made provider entry, so it is never ticked in that catalogue group.
const SUB_PROVIDERS = ["anthropic", "openai-codex"];
const isSubProvider = (r: string) => SUB_PROVIDERS.includes(r.slice(0, r.indexOf("/")));
export const pickedRefs = (d: { modelRefs: string[]; subscriptionRefs?: string[] }): string[] => [...new Set([...d.modelRefs.filter((r) => !isSubProvider(r)), ...(d.subscriptionRefs ?? [])])];
// The "프로파일 전용 설정" models: hand-made providers, and the hand-made entries that such a hand-written ref names (a default only).
export const ownRefs = (d: { modelRefs: string[]; models: { ref: string; managed: boolean }[] }): string[] =>
  d.models.filter((m) => !m.managed || (isSubProvider(m.ref) && d.modelRefs.includes(m.ref))).map((m) => m.ref);

// Login attempts are kept per provider, so a second provider's login start never replaces the first one's.
export type Attempts = Record<string, Attempt>;
export const withAttempt = (m: Attempts, a: Attempt): Attempts => ({ ...m, [a.provider]: a });
// With `attempt` given, a newer attempt of the same provider is left alone.
export const withoutAttempt = (m: Attempts, provider: string, attempt?: string): Attempts => {
  if (!m[provider] || (attempt !== undefined && m[provider].attempt !== attempt)) return m;
  const { [provider]: _, ...rest } = m;
  return rest;
};
export const canConfirm = (code: string, submitting: boolean): boolean => !submitting && code.trim() !== "";

// The profile's stored subscription models that the catalogue does not list; the picker shows them so they can be unticked.
// v is undefined while loading (nothing shown) and null when the call failed: then, as with a pi that does not support it, every stored one shows.
// Never a hand-written or registry ref.
export const staleSubRefs = (picked: string[], stored: string[], v: SubsView | null | undefined): string[] => {
  if (v === undefined) return [];
  const cat = asServers(v);
  return picked.filter((r) => stored.includes(r) && !cat.some((s) => s.models.some((m) => `${s.name}/${m.id}` === r)));
};
// The direct-input editor opens only when the profile has no registry or subscription model.
export const legacyOpenFor = (d: { modelRefs: string[]; subscriptionRefs?: string[] }): boolean => pickedRefs(d).length === 0;
// New-profile form: with no model server, or once something is typed, "직접 입력" stays; the admin switches by hand.
export const defaultDirect = (serverCount: number, typed: boolean): boolean => serverCount === 0 || typed;

// A cancel the gateway answered 409 to: the login already finished (its text says so) or the attempt is gone; either way it leaves the screen.
export const ALREADY_DONE = "이미 끝난 로그인입니다.";
export const afterCancel = (status: number | undefined, text: string): { keep: boolean; err: string } =>
  status === 409 ? { keep: false, err: text === ALREADY_DONE ? ALREADY_DONE : RESTART } : { keep: true, err: text };
