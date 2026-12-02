// The 예약 form: what GET /v1/admin/schedules gives, what POST/PUT take, and the list's Korean texts.
export type Wake = { kind: "daily"; at: string } | { kind: "every"; minutes: number } | { kind: "wiki"; category: string };
export type Run = { at: string; ok: boolean; slot?: string; item?: string; manual?: true; missed?: number; skipped?: "late" | "running"; session?: string; error?: string; sendError?: string };
export type StoredSchedule = {
  id: string; name: string; enabled: boolean; profile: string; wake: Wake; message: string; conversation?: string; owner: string; armedAt: string; createdAt: string; updatedAt: string;
  state: { runs: Run[]; running?: { at: string; item?: string }; unreadable?: true }; // unreadable: its state file is broken (runbook 24)
};
export type ScheduleForm = { name: string; enabled: boolean; profile: string; kind: Wake["kind"]; at: string; minutes: string; category: string; message: string; conversation: string };

export const formOf = (s: StoredSchedule | null, profiles: string[]): ScheduleForm => ({
  name: s?.name ?? "", enabled: s?.enabled ?? true, profile: s?.profile ?? profiles[0] ?? "", kind: s?.wake.kind ?? "daily",
  at: s?.wake.kind === "daily" ? s.wake.at : "09:00", minutes: s?.wake.kind === "every" ? String(s.wake.minutes) : "60",
  category: s?.wake.kind === "wiki" ? s.wake.category : "", message: s?.message ?? "", conversation: s?.conversation ?? "",
});

// The body the gateway takes, or the first problem in the screen's words (the gateway checks again).
export function bodyOf(f: ScheduleForm): { body: Record<string, unknown> } | { error: string } {
  if (!f.name.trim()) return { error: "이름을 적으세요" };
  if (!f.profile) return { error: "프로파일을 고르세요" };
  if (!f.message.trim()) return { error: "보낼 글을 적으세요" };
  let wake: Wake;
  if (f.kind === "daily") {
    if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(f.at)) return { error: "시각은 00:00~23:59 형식입니다" };
    wake = { kind: "daily", at: f.at };
  } else if (f.kind === "every") {
    const n = Number(f.minutes.trim());
    if (!Number.isInteger(n) || n < 5 || n > 1440) return { error: "간격은 5~1440분 정수입니다" };
    wake = { kind: "every", minutes: n };
  } else {
    if (!f.category) return { error: "카테고리를 고르세요" };
    wake = { kind: "wiki", category: f.category };
  }
  const c = f.conversation.trim();
  return { body: { name: f.name.trim(), enabled: f.enabled, profile: f.profile, wake, message: f.message, ...(c ? { conversation: c } : {}) } };
}

export const wakeText = (w: Wake) => (w.kind === "daily" ? `매일 ${w.at}` : w.kind === "every" ? `${w.minutes}분마다` : `위키 갱신: ${w.category}`);

const ERRORS: Record<string, string> = {
  "owner account missing or disabled": "만든 사람의 계정이 없거나 정지됨",
  "owner is no longer an admin": "만든 사람이 더는 관리자가 아님",
  interrupted: "중단됨 (관문이 멈췄거나 임대를 잃음)",
  "daily usage limit reached": "하루 사용 한도에 닿음",
};
export const errorText = (e?: string) => (e ? ERRORS[e] ?? e : "알 수 없는 오류");
// One run as the list shows it; undefined: never ran.
export function runText(r: Run | undefined, running?: boolean): string {
  if (running) return "실행 중";
  if (!r) return "아직 없음";
  if (r.skipped) return r.skipped === "late" ? "건너뜀 (10분 넘게 늦음)" : "건너뜀 (앞 실행이 도는 중)";
  if (!r.ok) return `실패: ${errorText(r.error)}`;
  return r.sendError ? `성공, 메신저 보내기 실패 (${r.sendError})` : "성공";
}
// The list's "last run" cell.
export const lastRunText = (st: StoredSchedule["state"]) => (st.unreadable ? "실행 기록을 읽지 못함 (기록 파일이 깨짐)" : runText(st.runs.at(-1), !!st.running));
