import { fmt } from "./time.ts";

export type ServerRow = { addr: string; active: number; max: number | null; ok: boolean; stale?: boolean; updatedAt?: string; draining?: boolean; clockSkewMs?: number; skillLibraryError?: string };
// Leases have 20 s of slack between two servers, so each may be 5 s off the storage clock before it is worth a warning.
export const CLOCK_WARN_MS = 5000;
const sec = (ms: number) => `${(Math.abs(ms) / 1000).toFixed(1)}초 ${ms > 0 ? "빠름" : "느림"}`;

// One Korean line per problem; empty means nothing to warn about.
export function serverWarnings(rows: ServerRow[]): string[] {
  const out: string[] = [];
  if (!rows.some((r) => !r.stale)) out.push("살아 있는 에이전트 서버가 없습니다");
  else if (!rows.some((r) => !r.stale && !r.draining)) out.push("새 세션을 받을 에이전트 서버가 없습니다(모두 내리는 중)");
  const skews = rows.filter((r) => !r.stale && typeof r.clockSkewMs === "number").map((r) => r.clockSkewMs!);
  const spread = skews.length > 1 ? Math.max(...skews) - Math.min(...skews) : 0;
  if (spread > 2 * CLOCK_WARN_MS) out.push(`에이전트 서버끼리 시계가 ${(spread / 1000).toFixed(1)}초 다름: 20초를 넘으면 세션을 서로 빼앗습니다. 시각 동기화를 확인하세요`);
  for (const r of rows) {
    if (r.stale) out.push(`${r.addr}: 중단된 것으로 보임, 마지막 신호 ${fmt(r.updatedAt)}`);
    else if (!r.ok) out.push(`${r.addr}: 응답 없음`);
    else if (r.max && r.active / r.max >= 0.8) out.push(`${r.addr}: 활성 한도 근접 ${r.active}/${r.max}`);
    if (!r.stale && typeof r.clockSkewMs === "number" && Math.abs(r.clockSkewMs) > CLOCK_WARN_MS) out.push(`${r.addr}: 시계가 저장소(NFS)보다 ${sec(r.clockSkewMs)}`);
    if (!r.stale && r.skillLibraryError) out.push(`${r.addr}: 스킬 보관함을 읽지 못합니다(${r.skillLibraryError}). 이 서버에서 시작하는 세션은 배정된 스킬 없이 뜹니다`);
  }
  return out;
}
