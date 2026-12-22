import type { Line } from "./history.ts";

// Same keys as the gateway's REASONS (src/gateway/feedback.ts), in the order shown.
export const REASONS = { wrong: "사실이 틀림", no_source: "근거가 없음", not_found: "자료를 못 찾음", misread: "질문을 잘못 이해함", slow: "너무 느림", other: "기타" } as const;
export type Reason = keyof typeof REASONS;

// The time that names the turn of an answer line: its own, or for a text before a tool call the turn's next stamped line. None while the turn runs.
export function answerAt(lines: readonly Pick<Line, "role" | "at">[], i: number): number | undefined {
  for (const l of lines.slice(i)) {
    if (l.role === "user") return undefined;
    if (l.at !== undefined) return l.at;
  }
  return undefined;
}

export type Group = { key: string; profile: string; model?: string; system?: string; platform?: number; answers: number; up: number; down: number; reasons: Partial<Record<Reason | "none", number>>; firstAt?: string; lastAt?: string };
const FEW = 10;
// "82%" and whether there are too few ratings to trust it; null without ratings.
export const upRate = (g: Pick<Group, "up" | "down">) => { const n = g.up + g.down; return n ? { text: `${Math.round((g.up / n) * 100)}%`, few: n < FEW } : null; };
// The most frequent reason with its count; "이유 없음" only when no reason was picked at all.
export function topReason(g: Pick<Group, "reasons">): string {
  const picked = (Object.keys(REASONS) as Reason[]).filter((k) => g.reasons[k]).sort((a, b) => g.reasons[b]! - g.reasons[a]!);
  return picked.length ? `${REASONS[picked[0]!]} ${g.reasons[picked[0]!]}건` : g.reasons.none ? `이유 없음 ${g.reasons.none}건` : "-";
}
