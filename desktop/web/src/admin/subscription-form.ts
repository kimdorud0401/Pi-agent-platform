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

export const asServers = (v: SubsView | null): StoredServer[] =>
  v?.supported ? v.providers.map((p) => ({ name: p.id, label: p.label, baseUrl: "", api: "", hasKey: false, keyNeedsReview: false, headerNames: [], models: p.models, updatedAt: "", usedBy: [] })) : [];

export const pickedRefs = (d: { modelRefs: string[]; subscriptionRefs?: string[] }): string[] => [...new Set([...d.modelRefs, ...(d.subscriptionRefs ?? [])])];
