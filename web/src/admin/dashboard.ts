import { runText, type StoredSchedule } from "./schedule-form.ts";

// The summary at the top of 현황: pure logic. Days are UTC, like the usage lines and the daily limits.
export type UsageRow = { key: string; turns: number; inputTokens: number; outputTokens: number; cost: number };
export type Limit = { tokens?: number; cost?: number };
export type Limits = { userDefault?: Limit; users?: Record<string, Limit>; profiles?: Record<string, Limit> };
export type Day = { day: string; turns: number; tokens: number; cost: number };

export const TREND_DAYS = 14, LIMIT_WARN = 0.8, MAX_LIMIT_LINES = 10;
export const usd = (x: number) => `$${x.toFixed(x > 0 && x < 0.01 ? 6 : 2)}`;
export const compact = (x: number) => x.toLocaleString("ko-KR", x >= 10_000 ? { notation: "compact", maximumFractionDigits: 1 } : { maximumFractionDigits: 2 });

// The last n days, oldest first, today last.
export const lastDays = (n: number, now: number) => Array.from({ length: n }, (_, i) => new Date(now - (n - 1 - i) * 86_400_000).toISOString().slice(0, 10));

// One entry per day; a day without a usage line is 0 (the API leaves it out).
export function fillDays(rows: UsageRow[], days: string[]): Day[] {
  const by = new Map(rows.map((r) => [r.key, r]));
  return days.map((day) => { const r = by.get(day); return { day, turns: r?.turns ?? 0, tokens: r ? r.inputTokens + r.outputTokens : 0, cost: r?.cost ?? 0 }; });
}

// The top of a chart's axis: the next 1, 2 or 5 times a power of ten.
export function niceMax(v: number): number {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return Number((([1, 2, 5].find((m) => m * p >= v) ?? 10) * p).toPrecision(1)); // toPrecision: float noise such as 0.30000000000000004
}

const own = (m: Record<string, Limit> | undefined, k: string) => (m && Object.hasOwn(m, k) ? m[k] : undefined);
export const hasLimits = (l: Limits) => !!l.userDefault || !!Object.keys(l.users ?? {}).length || !!Object.keys(l.profiles ?? {}).length;

// Who is at 80% or more of today's limit, fullest first. Same rule as src/gateway/limits.ts: a user's own entry replaces the default whole.
export function limitWarnings(l: Limits, bySubject: UsageRow[], byProfile: UsageRow[]): string[] {
  const hit = (who: string, lim: Limit | undefined, r: UsageRow) => {
    const tokens = lim?.tokens ? (r.inputTokens + r.outputTokens) / lim.tokens : 0, cost = lim?.cost ? r.cost / lim.cost : 0;
    const share = Math.max(tokens, cost);
    return share < LIMIT_WARN ? [] : [{ share, text: `${who}: 오늘 ${tokens >= cost ? "토큰" : "비용"} 한도의 ${Math.floor(share * 100)}%를 썼습니다${share >= 1 ? "(새 메시지가 막힘)" : ""}` }];
  };
  const all = [
    ...bySubject.flatMap((r) => hit(`사용자 ${r.key}`, own(l.users, r.key) ?? l.userDefault, r)),
    ...byProfile.flatMap((r) => hit(`프로파일 ${r.key}`, own(l.profiles, r.key), r)),
  ].sort((a, b) => b.share - a.share).map((x) => x.text);
  return all.length > MAX_LIMIT_LINES ? [...all.slice(0, MAX_LIMIT_LINES), `한도에 가까운 사용자·프로파일이 ${all.length - MAX_LIMIT_LINES}개 더 있습니다`] : all;
}

// Switched-on schedules whose last finished run did not do its work (failed, skipped, or the answer was not delivered).
export function scheduleWarnings(list: StoredSchedule[]): string[] {
  return list.filter((s) => s.enabled).flatMap((s) => {
    if (s.state.unreadable) return [`예약 ${s.name}: 실행 기록을 읽지 못함`];
    const r = s.state.runs.at(-1);
    return r && (!r.ok || r.skipped || r.sendError) ? [`예약 ${s.name}: ${runText(r)}`] : [];
  });
}
