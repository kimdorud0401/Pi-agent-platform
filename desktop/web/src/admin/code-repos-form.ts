// Pure helpers for the 코드 저장소 admin screen; the gateway's 422 message is the final word on every rule.
export type CodeRepo = { name: string; url: string; branch: string };
export type CodeReposView = { source: "file" | "registry"; file: string; repos: CodeRepo[]; local: boolean; error: string | null; servers: { id: string; code: string }[] };

export const MAX_REPOS = 50;
export const SAVED = "저장했습니다. 새 세션부터 적용됩니다. 프로파일의 코드 저장소 칸에 이름을 적어야 그 프로파일이 읽습니다.";
export const removedNote = (name: string) => `받아 둔 사본 폴더(agent/code/${name || "<이름>"})는 남습니다. 같은 이름을 다른 주소로 다시 쓰려면 그 폴더를 지워야 합니다.`;
// No "scheme://" written out: the built screen is checked for absolute addresses (no-external test).
export const urlHelp = (local: boolean) => local
  ? "원격 저장소 주소(소문자 https·http·ssh 주소 또는 사용자@호스트:경로, ?·# 없이)나 이 서버의 절대 경로 폴더(C:/… 또는 /…, 드라이브 뒤에 : 없이). 비밀번호나 토큰은 주소에 넣지 않고 서버 계정의 git 설정에 둡니다."
  : "원격 저장소 주소(소문자 https·http·ssh 주소 또는 사용자@호스트:경로, ?·# 없이). 비밀번호나 토큰은 주소에 넣지 않고 서버 계정의 git 설정에 둡니다.";

// One line per state worth telling, in the order the screen shows them.
export function statusLines(v: CodeReposView): string[] {
  const out: string[] = [];
  if (v.source === "file") out.push("서버 설정 파일의 CODE_REPOS_FILE로 관리합니다. 이 화면에서는 고칠 수 없습니다.");
  for (const s of v.servers) {
    if (s.code === "no-git") out.push(`서버 ${s.id}에 git이 없어 코드 읽기가 꺼져 있습니다.`);
    else if (s.code === "file" && v.source === "registry") out.push(`서버 ${s.id}는 자신의 CODE_REPOS_FILE을 읽습니다. 이 목록이 적용되지 않습니다.`);
  }
  if (v.error) out.push(v.error);
  return out;
}

// The saved names the PR 리뷰 연결 section offers; null (not loaded) when the list could not be read, so its saved values show plainly.
export const savedNames = (v: CodeReposView | null): string[] | null => (v && !v.error ? v.repos.map((r) => r.name) : null);

export const trimmed = (rows: CodeRepo[]): CodeRepo[] => rows.map((r) => ({ name: r.name.trim(), url: r.url.trim(), branch: r.branch.trim() }));

// Quick checks before saving.
export function checkRows(rows: CodeRepo[]): string {
  if (rows.length > MAX_REPOS) return `저장소는 ${MAX_REPOS}개까지입니다`;
  const seen = new Set<string>();
  for (const [i, r] of trimmed(rows).entries()) {
    const n = r.name || `${i + 1}번째 줄`;
    if (!r.name) return `${n}: 이름을 입력하세요`;
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(r.name) || r.name.includes("..")) return `${n}: 이름은 영문자나 숫자로 시작하고 영문자·숫자·.·_·-로 64자까지입니다(..은 안 됨)`;
    if (seen.has(r.name)) return `저장소 이름이 중복됩니다: ${r.name}`;
    seen.add(r.name);
    if (!r.url) return `${n}: 주소를 입력하세요`;
    if (!r.branch) return `${n}: 브랜치를 입력하세요`;
  }
  return "";
}
