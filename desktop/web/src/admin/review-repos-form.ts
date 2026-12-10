// Pure helpers for the PR 리뷰 연결 section of the 코드 저장소 screen; the gateway's 422 message is the final word on every rule.
export type ReviewRepo = { github: string; repo: string; profile: string; comments: "summary" | "inline" };
export type ReviewReposView = { file: string; items: ReviewRepo[]; error: string | null; warnings: { github: string; why: string }[] };

export const MAX_REVIEW_REPOS = 200;
export const REVIEW_DESC = "GitHub 저장소의 PR을 어느 프로파일로 리뷰할지 정합니다. 리뷰 연결 서비스가 읽습니다.";
export const REVIEW_NOTE = "리뷰 연결 서비스에 REVIEW_REPOS_FILE을 적어 두었다면 이 목록은 쓰이지 않습니다.";
export const REVIEW_SAVED = "저장했습니다. 리뷰 연결 서비스의 다음 요청부터 적용됩니다.";
export const COMMENTS = [["summary", "요약 댓글"], ["inline", "줄별 댓글"]] as const;

// Select options: the known names; a value not among them (a removed repository or profile) stays, shown as "(없음) <값>".
// known null: the list is not loaded (or failed), so a value is shown plainly instead of as removed.
export function choices(known: string[] | null, value: string): { value: string; label: string }[] {
  const out = (known ?? []).map((n) => ({ value: n, label: n }));
  if (!value) return [{ value: "", label: "고르세요" }, ...out];
  return known?.includes(value) ? out : [{ value, label: known ? `(없음) ${value}` : value }, ...out];
}

// The gateway's warning for the saved item with this github, in screen words; "" when there is none.
export function warningText(v: ReviewReposView, github: string): string {
  const key = github.trim().toLowerCase(), w = v.warnings.find((x) => x.github.toLowerCase() === key), it = v.items.find((x) => x.github.toLowerCase() === key);
  if (!w || !it) return "";
  if (w.why === "profile not found") return `프로파일 ${it.profile}이 없습니다.`;
  if (w.why === "profile does not read this repository") return `프로파일 ${it.profile}의 코드 저장소 칸에 ${it.repo}가 없습니다.`;
  if (w.why === "profile does not read pull requests") return `프로파일 ${it.profile}의 PR(병합 전 코드) 읽기가 꺼져 있습니다.`;
  if (w.why === "repository is not registered") return `코드 저장소 ${it.repo}가 위 목록에 없습니다.`;
  return w.why;
}

// After the 코드 저장소 table is saved its warnings may change: the fresh view, keeping rows that hold unsaved edits.
export function refreshed(old: ReviewReposView | null, fresh: ReviewReposView, rows: ReviewRepo[]): { view: ReviewReposView; rows: ReviewRepo[] } {
  const edited = !!old && JSON.stringify(trimmedReview(rows)) !== JSON.stringify(old.items);
  return { view: fresh, rows: edited ? rows : fresh.items };
}

export const trimmedReview = (rows: ReviewRepo[]): ReviewRepo[] => rows.map((r) => ({ ...r, github: r.github.trim() }));

// Quick checks before saving.
export function checkReviewRows(rows: ReviewRepo[]): string {
  if (rows.length > MAX_REVIEW_REPOS) return `연결은 ${MAX_REVIEW_REPOS}개까지입니다`;
  const seen = new Set<string>();
  for (const [i, r] of trimmedReview(rows).entries()) {
    const n = r.github || `${i + 1}번째 줄`;
    if (!r.github) return `${n}: GitHub 저장소를 입력하세요`;
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(r.github)) return `${n}: GitHub 저장소는 owner/저장소 꼴로 적습니다`;
    if (seen.has(r.github.toLowerCase())) return `GitHub 저장소가 중복됩니다: ${r.github}`;
    seen.add(r.github.toLowerCase());
    if (!r.repo) return `${n}: 코드 저장소를 고르세요`;
    if (!r.profile) return `${n}: 프로파일을 고르세요`;
  }
  return "";
}
