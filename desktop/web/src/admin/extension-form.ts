// Client side of the extension library screen: the same limits as src/gateway/extension-library.ts (the server re-checks everything).
export const MAX_FILE = 1_048_576;
const NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.(ts|js|mjs)$/;
const DEVICE_RE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
const PKG_RE = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;
const VER_RE = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$/;

export type Install = { state: "idle" } | { state: "running" | "done" | "failed"; name: string; package: string; version: string; startedAt: string; endedAt?: string; error?: string };

// Lowercase letters, digits and single hyphens, at most 64 characters: the library name rule. "" when nothing usable is left.
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64).replace(/-+$/, "");

/** Default library name for an uploaded file: the file name without its extension, made to fit the name rule. */
export const defaultFileName = (file: string) => slug(file.replace(/\.[^.]*$/, ""));
/** Default library name for an npm package: "@" and "/" become hyphens (@scope/pkg gives scope-pkg). */
export const defaultPackageName = (pkg: string) => slug(pkg.trim().replace(/[@/]/g, "-"));

const nameProblem = (name: string) => (NAME_RE.test(name) && name.length <= 64 ? null : "보관함 이름은 소문자·숫자·하이픈으로 64자까지 입력하세요");

/** null when the upload may be sent; otherwise the sentence for the screen. */
export function fileProblem(file: { name: string; size: number } | null, name: string): string | null {
  if (!file) return "파일을 선택하세요";
  if (!FILE_RE.test(file.name) || DEVICE_RE.test(file.name)) return "파일 이름은 영문·숫자·._- 로 된 .ts, .js, .mjs 파일이어야 합니다";
  if (file.size > MAX_FILE) return "파일이 1MiB를 넘습니다";
  return nameProblem(name);
}

/** null when the install may be sent; otherwise the sentence for the screen. Exact x.y.z only, as the server. */
export function packageProblem(pkg: string, version: string, name: string): string | null {
  if (!PKG_RE.test(pkg) || pkg.length > 214) return "npm 패키지 이름이 올바르지 않습니다(소문자, 예: @scope/name)";
  if (!VER_RE.test(version)) return "버전은 정확한 x.y.z로 입력하세요(^1.0.0 같은 범위와 latest 같은 태그는 받지 않습니다)";
  return nameProblem(name);
}

const WARN = "확장은 경로 차단 밖에서 코드로 실행됩니다. 믿을 수 있는 것만 설치하세요.";
/** The confirmation before an install: always the warning, for npm the carried skills and prompts, and a replacement when the name exists. */
export const installConfirm = (kind: "file" | "npm", name: string, replace: boolean) =>
  `${WARN}${kind === "npm" ? " 패키지에 든 스킬과 프롬프트도 함께 읽힙니다." : ""}${replace ? ` 같은 이름(${name})이 이미 있어 교체됩니다. 쓰는 프로파일에는 다음에 시작하는 세션부터 반영됩니다.` : ""} 설치할까요?`;

/** The line for the install state: null for idle; failed shows the server's error as it is. */
export function installText(i: Install): string | null {
  if (i.state === "idle") return null;
  const what = `${i.name} (${i.package}@${i.version})`;
  if (i.state === "running") return `설치하는 중입니다: ${what}. 몇 분 걸릴 수 있습니다.`;
  if (i.state === "done") return `설치했습니다: ${what}`;
  return `설치하지 못했습니다: ${what}${i.error ? ` — ${i.error}` : ""}`;
}

/** What the list says a package carries: "스킬, 프롬프트" or "-". */
export const carriesText = (c: { skills: boolean; prompts: boolean }) => [c.skills && "스킬", c.prompts && "프롬프트"].filter(Boolean).join(", ") || "-";

/** Why a library extension cannot be deleted now, or null. */
export const deleteBlock = (usedBy: string[]) => (usedBy.length ? `프로파일 ${usedBy.join(", ")}가 쓰고 있습니다. 먼저 프로파일에서 빼세요.` : null);
