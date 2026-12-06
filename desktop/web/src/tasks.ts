// The "맡긴 일" (delegated tasks) of an orchestrator session: GET /v1/sessions/<profile>/<id>/tasks. Pure helpers for the screen.
export type TaskState = "queued" | "running" | "done" | "failed" | "stopped" | "timeout";
export type Task = { id: string; title: string; session?: string; state: TaskState; createdAt: string; startedAt?: string; endedAt?: string; now?: string; reason?: string };

export const ORCH_TURN_SEC = 3600; // the most the server takes; the default 600 s would cut a delegating turn short

const STATE: Record<string, string> = { queued: "대기", running: "진행 중", done: "끝", failed: "실패", stopped: "멈춤", timeout: "시간 초과" };
export const stateText = (s: string): string => STATE[s] ?? s;
export const stateClass = (s: string): string => (s === "running" ? "badge warn" : s === "done" ? "badge success" : s === "failed" || s === "timeout" ? "badge err" : "badge");

export const spanText = (sec: number): string => {
  const s = Math.max(0, Math.floor(sec));
  return s < 60 ? `${s}초` : s < 3600 ? `${Math.floor(s / 60)}분 ${s % 60}초` : `${Math.floor(s / 3600)}시간 ${Math.floor((s % 3600) / 60)}분`;
};

// Running: from the start to now (the caller ticks nowMs); ended: start to end. Nothing before a start or when an end time is missing.
export const elapsedText = (t: Pick<Task, "state" | "startedAt" | "endedAt">, nowMs: number): string => {
  const from = Date.parse(t.startedAt ?? "");
  if (Number.isNaN(from)) return "";
  const to = t.state === "running" ? nowMs : Date.parse(t.endedAt ?? "");
  return Number.isNaN(to) ? "" : spanText((to - from) / 1000);
};

// The server's reasons are English sentences (src/agent-server/orchestration.ts, session-runner.ts); unknown ones show as they are.
export const reasonText = (r: string | undefined): string => {
  if (!r) return "";
  const m = /^request timed out(?: after (\d+)s)?$/.exec(r);
  if (m) return m[1] ? `${m[1]}초 안에 끝나지 않았습니다` : "시간 안에 끝나지 않았습니다";
  return ({
    "agent server restarted": "에이전트 서버가 다시 시작되어 멈췄습니다",
    "stopped before it started": "시작하기 전에 멈췄습니다",
    "run aborted": "중단되었습니다",
    "server is at its active process limit": "서버가 동시에 돌릴 수 있는 수에 이르러 시작하지 못했습니다",
  } as Record<string, string>)[r] ?? r;
};

// `tool: <name>` while a tool runs, else the tail of the child's answer: shown as its last line.
export const nowText = (now: string | undefined): string => {
  if (!now) return "";
  if (now.startsWith("tool: ")) { const n = now.slice(6).trim(); return n ? `도구 ${n} 실행 중` : "도구 실행 중"; }
  return now.split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean).pop() ?? "";
};

// A task still to end: the list is read again while one is left.
export const pending = (tasks: { state: string }[]): boolean => tasks.some((t) => t.state === "queued" || t.state === "running");
// Read again while the parent's turn runs or the last list read has a task to end, also after a failed read; a 404 (the parent was
// deleted) ends it.
export const keepReading = (active: boolean, last: { state: string }[], err?: unknown): boolean =>
  (err as { status?: number } | undefined)?.status === 404 ? false : active || pending(last);

// The child a task's 멈춤 may stop: only while that task still runs in the list just read (after it ended a person may be talking to it).
export const runningChild = (tasks: { id: string; state: string; session?: string }[], task: string): string | undefined => {
  const t = tasks.find((x) => x.id === task);
  return t?.state === "running" ? t.session : undefined;
};
// 멈추는 중: the button stays off for this long after a stop was asked, then may be pressed again if the task still runs.
export const STOP_RETRY_MS = 10_000;
export const stopLocked = (at: number | undefined, now: number): boolean => at !== undefined && now - at < STOP_RETRY_MS;

// Session ids not seen before (the list of sessions must be read again for them).
export const freshChildren = (known: ReadonlySet<string>, tasks: { session?: string }[]): string[] => [...new Set(tasks.flatMap((t) => (t.session && !known.has(t.session) ? [t.session] : [])))];

// An orchestrator turn (the profile gives the session the tool, and it is not itself a child) asks for the longest turn the server takes.
export const turnLimit = (orchestrate: boolean, parent: string | undefined): { timeoutSec?: number } => (orchestrate && !parent ? { timeoutSec: ORCH_TURN_SEC } : {});

export const summaryText = (tasks: { state: string }[]): string => {
  const run = tasks.filter((t) => t.state === "running").length;
  return `맡긴 일 ${tasks.length}개${run ? ` · 진행 중 ${run}` : ""}`;
};

// Above a child session's conversation; without the parent in the list only the plain words.
export const parentNote = (p: { id: string; name?: string; lot?: string } | undefined): string => (p ? `맡긴 세션: ${p.name || p.lot || p.id.slice(0, 8)}` : "맡긴 일로 만든 세션");
