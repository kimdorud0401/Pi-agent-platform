// Pi settings.json form (D-7): text fields, blank = Pi default (null on the server).
export type Loaded = { reserveTokens: number | null; keepRecentTokens: number | null; maxRetries: number | null; httpIdleTimeoutMs: number | null; defaultThinkingLevel: string | null; httpProxy: string | null; otherKeys: string[]; httpProxyHasAuth?: boolean; compactionOverrides?: boolean };
export type SettingsForm = { reserveTokens: string; keepRecentTokens: string; maxRetries: string; httpIdleTimeoutMs: string; idleOff: boolean; defaultThinkingLevel: string; httpProxy: string };

const s = (n: number | string | null) => (n === null ? "" : String(n));
export const formOf = (l: Loaded): SettingsForm => ({
  reserveTokens: s(l.reserveTokens), keepRecentTokens: s(l.keepRecentTokens), maxRetries: s(l.maxRetries),
  idleOff: l.httpIdleTimeoutMs === 0, httpIdleTimeoutMs: l.httpIdleTimeoutMs ? String(l.httpIdleTimeoutMs) : "",
  defaultThinkingLevel: s(l.defaultThinkingLevel), httpProxy: s(l.httpProxy),
});

// Only the fields that differ from what was loaded; a blank field becomes null (and is omitted when it was already unset).
export function toSettingsBody(f: SettingsForm, l: Loaded): Record<string, number | string | null> {
  const num = (t: string) => (t.trim() === "" ? null : Number(t));
  const next: Record<string, number | string | null> = {
    reserveTokens: num(f.reserveTokens), keepRecentTokens: num(f.keepRecentTokens), maxRetries: num(f.maxRetries),
    httpIdleTimeoutMs: f.idleOff ? 0 : num(f.httpIdleTimeoutMs),
    defaultThinkingLevel: f.defaultThinkingLevel === "" ? null : f.defaultThinkingLevel,
    httpProxy: f.httpProxy.trim() === "" ? null : f.httpProxy.trim(),
  };
  const out: Record<string, number | string | null> = {};
  for (const k of Object.keys(next) as (keyof typeof next & keyof Loaded)[]) if (next[k] !== l[k]) out[k] = next[k]!;
  return out;
}

// Pi defaults: reserveTokens 16384, keepRecentTokens 20000.
export function compactionWarning(f: Pick<SettingsForm, "reserveTokens" | "keepRecentTokens">, contextWindow: number | undefined): string {
  if (!contextWindow) return "";
  const r = f.reserveTokens.trim() === "" ? 16384 : Number(f.reserveTokens), k = f.keepRecentTokens.trim() === "" ? 20000 : Number(f.keepRecentTokens);
  return r + k >= contextWindow ? "컨텍스트 크기보다 커서 요약이 매 턴 일어납니다" : "";
}
