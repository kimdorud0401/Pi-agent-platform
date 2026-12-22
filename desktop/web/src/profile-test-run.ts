// 시험 실행 (프로파일 시험): the counts per item and profile, and the words for what the gateway answers.
import type { TestItem } from "./profile-test-form.ts";

export type Miss = { rule: "must" | "mustNot" | "files"; text: string };
export type Answer = { item: string; profile: number; n: number; at: string; ms: number; text?: string; files?: string[]; ok?: boolean; miss?: Miss[]; error?: string; session?: string };
export type Sum = { ok: number; wrong: number; unmarked: number; failed: number };
export type RunProfile = { name: string; model: string; system?: string; platform: number; changed?: true };
type RunBase = { id: string; name: string; by: string; at: string; repeats: number; profiles: RunProfile[]; planned: number; state: "running" | "done" | "stopped" | "interrupted"; reason?: string; endedAt?: string; sums?: Sum[] };
export type RunRow = RunBase & { items: number; done: number };
export type Run = RunBase & { items: TestItem[]; answers: Answer[] };
export type Testable = { name: string; error?: string; mcp?: true };

export const MAX_ANSWERS = 600;
export const STATE = { running: "실행 중", done: "끝남", stopped: "멈춤", interrupted: "중단됨" } as const;
export const RULE = { must: "들어가야 할 말이 없음", mustNot: "들어가면 안 되는 말이 있음", files: "읽지 않은 파일" } as const;

export function tally(answers: Answer[], profiles: number): Sum[] {
  const out: Sum[] = Array.from({ length: profiles }, () => ({ ok: 0, wrong: 0, unmarked: 0, failed: 0 }));
  for (const a of answers) { const s = out[a.profile]; if (s) s[a.error !== undefined ? "failed" : a.ok === undefined ? "unmarked" : a.ok ? "ok" : "wrong"]++; }
  return out;
}

// "2/3 · 실패 1": right of those marked; a failed answer is neither right nor wrong.
export const sumText = (s: Sum) => [s.ok + s.wrong && `${s.ok}/${s.ok + s.wrong}`, s.unmarked && `채점 안 함 ${s.unmarked}`, s.failed && `실행 실패 ${s.failed}`].filter(Boolean).join(" · ") || "-";

// diff: how the second profile did against the first. small: one answer apart, which chance alone gives.
export type ItemRow = { item: TestItem; sums: Sum[]; diff: "better" | "worse" | null; small: boolean };
// The items the two profiles differ on come first (the clear ones before the small ones), then the ones with a wrong or failed answer.
export function rowsOf(r: Run): ItemRow[] {
  const rows = r.items.map((item): ItemRow => {
    const sums = tally(r.answers.filter((a) => a.item === item.id), r.profiles.length), [a, b] = sums;
    const na = a ? a.ok + a.wrong : 0, nb = b ? b.ok + b.wrong : 0;
    const d = na && nb ? b!.ok / nb - a!.ok / na : 0;
    return { item, sums, diff: d > 0 ? "better" : d < 0 ? "worse" : null, small: d !== 0 && Math.abs(d) * Math.max(na, nb) < 1.5 };
  });
  const rank = (x: ItemRow) => (x.diff ? (x.small ? 1 : 0) : x.sums.some((s) => s.wrong || s.failed) ? 2 : 3);
  return rows.map((x, i) => ({ x, i })).sort((a, b) => rank(a.x) - rank(b.x) || a.i - b.i).map(({ x }) => x);
}

export const versionText = (p: RunProfile) => `모델 ${p.model} · 시스템 프롬프트 ${p.system ?? "없음"} · 플랫폼 프롬프트 ${p.platform}`;

// The gateway's English reasons in the admin's words; one that is not known here is shown as it came.
const REASONS: [RegExp, string][] = [
  [/it is a free profile$/, "자유 프로파일"], [/it has tools other than read, grep, find and ls \((.*)\)$/, "읽기 전용이 아닌 도구가 있음 ($1)"], [/it has script bundles$/, "스크립트 묶음이 있음"],
  [/it can make pull requests$/, "풀 리퀘스트를 올릴 수 있음"], [/it has extensions$/, "확장 기능이 붙어 있음"], [/it has extensions in its own folder$/, "프로파일 폴더에 직접 놓은 확장 기능이 있음"],
  [/its settings\.json is broken$/, "settings.json이 깨져 있음"], [/^daily usage limit reached$/, "하루 사용 한도에 닿음"], [/^the admin who started it is no longer an admin$/, "시작한 사람이 이제 관리자가 아님"],
  [/^(\d+) answers in a row failed: (.*)$/, "답 $1개가 잇달아 실패함: $2"], [/^another test run is going on$/, "다른 시험이 도는 중입니다. 끝난 뒤 다시 시작하세요"], [/^test set is running$/, "도는 시험이 있습니다. 멈춘 뒤 다시 하세요"],
  [/^test runs need an admin with a user account$/, "사용자 계정이 있는 관리자만 시험을 돌릴 수 있습니다"], [/^test set has no items$/, "문항이 없습니다"],
];
export function reasonText(m: string): string {
  const name = /^profile "([^"]+)" cannot be tested: /.exec(m)?.[1], hit = REASONS.find(([re]) => re.test(m));
  const said = hit ? m.slice(m.search(hit[0])).replace(hit[0], hit[1]) : name ? m.slice(m.indexOf(": ") + 2) : m;
  return name ? `${name}: ${said}` : said;
}
