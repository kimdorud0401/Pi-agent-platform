export type ExtraPath = { path: string; write?: boolean };
export const MAX_EXTRA_PATHS = 8;

export function joinUnder(root: string, sub: string): string | null {
  const parts = sub.split(/[\\/]/);
  if (/^[\\/]/.test(sub) || /^[A-Za-z]:/.test(sub) || parts.includes("..")) return null;
  const sep = root.includes("\\") && !root.includes("/") ? "\\" : "/";
  return [root.replace(/[\\/]+$/, ""), ...parts.filter(Boolean)].join(sep);
}

// Adds a path; a duplicate is not added twice, but a read-only entry becomes write if the new one is write.
export function withPath(list: ExtraPath[], p: ExtraPath): ExtraPath[] {
  if (!list.some((x) => x.path === p.path)) return [...list, p];
  return p.write ? list.map((x) => (x.path === p.path ? { ...x, write: true } : x)) : list;
}

export function softIsolationWarning(container: boolean, paths: ExtraPath[], allowSessionPaths: boolean): string {
  if (container || !(allowSessionPaths || paths.some((p) => p.write))) return "";
  return "이 프로파일은 컨테이너가 아니어서 명령 실행이 격리되지 않습니다. 서버 계정이 닿는 곳은 어디든 고칠 수 있습니다. 명령에 적힌 경로만 검사합니다.";
}

// Shown text of profile.json's codeRepos; anything but an array reads as empty.
export const reposText = (pj: unknown): string => {
  const v = (pj && typeof pj === "object" ? (pj as Record<string, unknown>).codeRepos : null);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").join(", ") : "";
};

// Comma-separated names to a list: trimmed, no empties, no duplicates, order kept.
export const parseRepos = (text: string): string[] => [...new Set(text.split(",").map((s) => s.trim()).filter(Boolean))];

// Assigned script bundles of profile.json's scripts; anything but an array reads as empty.
export const scriptsOf = (pj: unknown): string[] => {
  const v = (pj && typeof pj === "object" ? (pj as Record<string, unknown>).scripts : null);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
};

// Checkbox rows: the bundle folders the agent servers report, then assigned names without a folder (shown checked, marked missing, so
// they can be removed). null: the list could not be fetched.
export const scriptRows = (bundles: string[] | null, assigned: string[]): { name: string; missing: boolean }[] | null =>
  bundles === null ? null : [...bundles.map((name) => ({ name, missing: false })), ...assigned.filter((n) => !bundles.includes(n)).map((name) => ({ name, missing: true }))];

// Fragment for the saved profile.json. Without a fetched list nothing is written, so the current assignment stays as it is.
export const withScripts = (o: Record<string, unknown>, assigned: string[], fetched: boolean): { scripts?: string[] } =>
  !fetched ? {} : assigned.length || "scripts" in o ? { scripts: assigned } : {};

// Fragment to spread into the saved profile.json: written when non-empty or already in the file, so other profiles stay byte-for-byte.
export const withRepos = (o: Record<string, unknown>, text: string): { codeRepos?: string[] } => {
  const l = parseRepos(text);
  return l.length || "codeRepos" in o ? { codeRepos: l } : {};
};

// profile.json's orchestrate: only a free profile can have it on (the server reads it as off otherwise); written when on or already in the file.
export const withOrchestrate = (o: Record<string, unknown>, on: boolean, free: boolean): { orchestrate?: boolean } =>
  on && free ? { orchestrate: true } : "orchestrate" in o ? { orchestrate: false } : {};
