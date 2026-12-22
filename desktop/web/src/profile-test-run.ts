// 시험 실행 (프로파일 시험): the counts per item and profile, and the words for what the gateway answers.
import type { TestItem } from "./profile-test-form.ts";

export type Miss = { rule: "must" | "mustNot" | "files"; text: string };
export type Answer = { item: string; profile: number; n: number; at: string; ms: number; text?: string; files?: string[]; ok?: boolean; miss?: Miss[]; error?: string; session?: string };
export type Sum = { ok: number; wrong: number; unmarked: number; failed: number };
export type RunProfile = { name: string; model: string; system?: string; platform: number; changed?: true };
type RunBase = { id: string; name: string; by: string; at: string; repeats: number; profiles: RunProfile[]; planned: number; state: "running" | "done" | "stopped" | "interrupted"; reason?: string; endedAt?: string; sums?: Sum[] };
export type RunRow = RunBase & { items: number; done: number };
// marks: who marked an item without rules; what they said is in the answers' ok.
export type Run = RunBase & { items: TestItem[]; answers: Answer[]; marks: Record<string, { by: string; at: string }> };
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

// sums: one per profile, or with a previous run its counts and then this run's. diff: how the second did against the first.
// small: one answer apart, which chance alone gives. changed/fresh: the previous run had other words or rules for it, or not the item at all.
export type ItemRow = { item: TestItem; sums: Sum[]; diff: "better" | "worse" | null; small: boolean; changed?: true; fresh?: true };
export type Prev = { run: Run; profile: number }; // the previous run and which of its profiles is the one compared
const NONE: Sum = { ok: 0, wrong: 0, unmarked: 0, failed: 0 };
const asked = (i: TestItem) => JSON.stringify([i.question, i.lot ?? "", i.must, i.mustNot, i.files]); // the note changes no answer
// The items that differ come first (the clear ones before the small ones), then those with a wrong or failed answer, then those waiting for a person.
export function rowsOf(r: Run, prev?: Prev): ItemRow[] {
  const rows = r.items.map((item): ItemRow => {
    const now = tally(r.answers.filter((a) => a.item === item.id), r.profiles.length);
    const old = prev?.run.items.find((i) => i.id === item.id), changed = !!old && asked(old) !== asked(item);
    const sums = prev ? [old && !changed ? tally(prev.run.answers.filter((a) => a.item === item.id), prev.run.profiles.length)[prev.profile]! : NONE, now[0]!] : now, [a, b] = sums;
    const na = a ? a.ok + a.wrong : 0, nb = b ? b.ok + b.wrong : 0;
    const d = na && nb ? b!.ok / nb - a!.ok / na : 0;
    return { item, sums, diff: d > 0 ? "better" : d < 0 ? "worse" : null, small: d !== 0 && Math.abs(d) * Math.max(na, nb) < 1.5, ...(changed ? { changed: true } : {}), ...(prev && !old ? { fresh: true } : {}) };
  });
  const rank = (x: ItemRow) => { const s = x.sums.at(-1)!; return x.diff ? (x.small ? 1 : 0) : (prev ? [s] : x.sums).some((s) => s.wrong || s.failed) ? 2 : x.sums.some((s) => s.unmarked) ? 3 : 4; };
  return rows.map((x, i) => ({ x, i })).sort((a, b) => rank(a.x) - rank(b.x) || a.i - b.i).map(({ x }) => x);
}

// The run a one-profile run is compared with: the last one before it that went to its end with the same profile. runs: newest first.
export function prevOf(runs: RunRow[], r: Pick<Run, "id" | "at" | "profiles">): { id: string; profile: number } | null {
  if (r.profiles.length !== 1) return null;
  for (const x of runs) {
    const profile = x.profiles.findIndex((p) => p.name === r.profiles[0]!.name);
    if (x.id !== r.id && x.at < r.at && x.state === "done" && profile >= 0) return { id: x.id, profile };
  }
  return null;
}

export const byRules = (i: TestItem) => i.must.length + i.mustNot.length + i.files.length > 0;
// The answers a person marks, mixed: the order says nothing of the profile, and stays the same when the item is opened again.
export function toMark(r: Run, item: TestItem): Answer[] {
  if (r.state === "running" || byRules(item)) return [];
  const mix = (a: Answer) => { let h = 2166136261; for (const c of `${r.id}:${item.id}:${a.profile}:${a.n}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619); h = Math.imul(h ^ (h >>> 15), 2246822507); return (h ^ (h >>> 13)) >>> 0; };
  return r.answers.filter((a) => a.item === item.id && a.error === undefined).sort((a, b) => mix(a) - mix(b));
}
export const waiting = (r: Run) => r.items.filter((i) => !r.marks[i.id] && toMark(r, i).length).length;

export const versionText = (p: RunProfile) => `모델 ${p.model} · 시스템 프롬프트 ${p.system ?? "없음"} · 플랫폼 프롬프트 ${p.platform}`;

// The gateway's English reasons in the admin's words; one that is not known here is shown as it came.
const REASONS: [RegExp, string][] = [
  [/it is a free profile$/, "자유 프로파일"], [/it has tools other than read, grep, find and ls \((.*)\)$/, "읽기 전용이 아닌 도구가 있음 ($1)"], [/it has script bundles$/, "스크립트 묶음이 있음"],
  [/it can make pull requests$/, "풀 리퀘스트를 올릴 수 있음"], [/it has extensions$/, "확장 기능이 붙어 있음"], [/it has extensions in its own folder$/, "프로파일 폴더에 직접 놓은 확장 기능이 있음"],
  [/its settings\.json is broken$/, "settings.json이 깨져 있음"], [/^daily usage limit reached$/, "하루 사용 한도에 닿음"], [/^the admin who started it is no longer an admin$/, "시작한 사람이 이제 관리자가 아님"],
  [/^(\d+) answers in a row failed: (.*)$/, "답 $1개가 잇달아 실패함: $2"], [/^another test run is going on$/, "다른 시험이 도는 중입니다. 끝난 뒤 다시 시작하세요"], [/^test set is running$/, "도는 시험이 있습니다. 멈춘 뒤 다시 하세요"],
  [/^test run is running$/, "아직 도는 중입니다. 끝난 뒤 채점하세요"], [/^mark every answer of the item once$/, "이 문항의 답을 모두 채점해야 저장됩니다"],
  [/^test runs need an admin with a user account$/, "사용자 계정이 있는 관리자만 시험을 돌릴 수 있습니다"], [/^test set has no items$/, "문항이 없습니다"],
];
export function reasonText(m: string): string {
  const name = /^profile "([^"]+)" cannot be tested: /.exec(m)?.[1], hit = REASONS.find(([re]) => re.test(m));
  const said = hit ? m.slice(m.search(hit[0])).replace(hit[0], hit[1]) : name ? m.slice(m.indexOf(": ") + 2) : m;
  return name ? `${name}: ${said}` : said;
}
