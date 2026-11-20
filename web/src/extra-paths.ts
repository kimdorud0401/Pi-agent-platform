export type ExtraPath = { path: string; write?: boolean };
export const MAX_EXTRA_PATHS = 8;

export function joinUnder(root: string, sub: string): string | null {
  if (sub.startsWith("/") || sub.startsWith("\\") || sub.split(/[\/]/).includes("..")) return null;
  const parts = sub.split(/[\/]/).filter(Boolean);
  return [root.replace(/\/+$/, ""), ...parts].join("/");
}

export function softIsolationWarning(container: boolean, paths: ExtraPath[], allowSessionPaths: boolean): string {
  if (container || !(allowSessionPaths || paths.some((p) => p.write))) return "";
  return "이 프로필은 컨테이너가 아니어서 명령 실행이 격리되지 않습니다. 서버 계정이 닿는 곳은 어디든 고칠 수 있습니다. 명령에 적힌 경로만 검사합니다.";
}
