import { fmt } from "./time.ts";

export type ServerRow = { addr: string; active: number; max: number | null; ok: boolean; stale?: boolean; updatedAt?: string };

// One Korean line per problem; empty means nothing to warn about.
export function serverWarnings(rows: ServerRow[]): string[] {
  const out: string[] = [];
  if (!rows.some((r) => !r.stale)) out.push("살아 있는 에이전트 서버가 없습니다");
  for (const r of rows) {
    if (r.stale) out.push(`${r.addr}: 중단된 것으로 보임, 마지막 신호 ${fmt(r.updatedAt)}`);
    else if (!r.ok) out.push(`${r.addr}: 응답 없음`);
    else if (r.max && r.active / r.max >= 0.8) out.push(`${r.addr}: 활성 한도 근접 ${r.active}/${r.max}`);
  }
  return out;
}
