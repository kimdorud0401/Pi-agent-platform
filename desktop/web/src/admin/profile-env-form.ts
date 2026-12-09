// Profile environment variables, secret environment variables and run paths: the checks the screen makes before it sends.
// The gateway decides in the end (src/shared/profile-env.ts); these only save the round trip and turn its answers into Korean.
export const ENV_MAX = 20, ENV_VALUE_MAX = 4096, PATH_DIRS_MAX = 10, PATH_DIR_MAX = 1024;

export type EnvRow = { name: string; value: string };
export type EnvForm = { rows: EnvRow[]; dirs: string[] };

const NAME_RE = /^[A-Z_][A-Z0-9_]*$/;
// A copy of the gateway's reserved names (test/shared/profile-env.test.ts fails when they differ).
export const ENV_DENY = ["PATH", "HOME", "NO_PROXY", "NODE_OPTIONS", "NODE_PATH", "SYSTEMROOT", "USERPROFILE", "TEMP", "TMP",
  "BASH_ENV", "ENV", "SHELLOPTS", "BASHOPTS", "PS4", "COMSPEC", "PROGRAMFILES", "REGISTRY_AUTH_FILE", "TMPDIR", "SSL_CERT_FILE", "SSL_CERT_DIR", "SSH_AUTH_SOCK"];
export const ENV_DENY_PREFIX = ["PI_", "AGENT_", "LD_", "DYLD_", "DOCKER_", "CONTAINER_", "CONTAINERS_", "PODMAN_", "BUILDAH_", "XDG_"];
const DENY = new Set(ENV_DENY), DENY_PREFIX = ENV_DENY_PREFIX;

export const emptyForm: EnvForm = { rows: [], dirs: [] };

/** The saved profile.json fields as form rows; anything that is not a string value is left out. */
export function formOf(p: { env?: unknown; pathDirs?: unknown } | null | undefined): EnvForm {
  const env = p?.env && typeof p.env === "object" && !Array.isArray(p.env) ? Object.entries(p.env as Record<string, unknown>) : [];
  return {
    rows: env.filter((e): e is [string, string] => typeof e[1] === "string").map(([name, value]) => ({ name, value })),
    dirs: Array.isArray(p?.pathDirs) ? p.pathDirs.filter((d): d is string => typeof d === "string") : [],
  };
}

/** The body of PUT .../env: names and folders trimmed, empty folder rows dropped, order kept. */
export const toEnvBody = (f: EnvForm) => ({
  env: Object.fromEntries(f.rows.map((r) => [r.name.trim(), r.value])),
  pathDirs: f.dirs.map((d) => d.trim()).filter(Boolean),
});

/** null: the name may be used (the same rule as the gateway). */
export function nameError(name: string): string | null {
  if (!name || name.length > 64 || !NAME_RE.test(name)) return `이름 "${name}"은 영문 대문자·숫자·_ 1~64자여야 하고 숫자로 시작할 수 없습니다`;
  const n = name.toUpperCase();
  return DENY.has(n) || DENY_PREFIX.some((p) => n.startsWith(p)) ? `이름 "${name}"은 서버가 쓰거나 모든 세션에서 코드를 실행시킬 수 있어 쓸 수 없습니다` : null;
}

export const valueError = (name: string, v: string): string | null =>
  v.length > ENV_VALUE_MAX ? `${name}의 값은 ${ENV_VALUE_MAX}자까지입니다` : /[\r\n\0]/.test(v) ? `${name}의 값에는 줄바꿈을 넣을 수 없습니다` : null;

/** First problem in the form (names, values, repeats, the other list, limits), or null. secrets: the profile's secret names. */
export function formError(f: EnvForm, secrets: string[]): string | null {
  if (f.rows.length > ENV_MAX) return `환경 변수는 ${ENV_MAX}개까지입니다`;
  const seen = new Set<string>();
  for (const r of f.rows) {
    const n = r.name.trim();
    const bad = nameError(n) ?? valueError(n, r.value);
    if (bad) return bad;
    if (seen.has(n)) return `환경 변수 ${n}이(가) 두 번 있습니다`;
    if (secrets.includes(n)) return `${n}은(는) 이미 이 프로파일의 비밀 환경 변수입니다`;
    seen.add(n);
  }
  const dirs = f.dirs.map((d) => d.trim()).filter(Boolean);
  if (dirs.length > PATH_DIRS_MAX) return `실행 경로는 ${PATH_DIRS_MAX}개까지입니다`;
  if (new Set(dirs).size !== dirs.length) return "실행 경로에 같은 폴더가 두 번 있습니다";
  const long = dirs.find((d) => d.length > PATH_DIR_MAX);
  return long === undefined ? null : `실행 경로는 ${PATH_DIR_MAX}자까지입니다`;
}

/** Problem with a new or changed secret (value required, never trimmed), or null. env: the plain variable names. */
export function secretError(name: string, value: string, env: string[], secrets: string[], isNew: boolean): string | null {
  const n = name.trim();
  const bad = nameError(n) ?? (value === "" ? `${n}의 값을 입력하세요` : valueError(n, value));
  if (bad) return bad;
  if (env.includes(n)) return `${n}은(는) 이미 이 프로파일의 환경 변수입니다. 환경 변수에서 먼저 지우세요`;
  return isNew && secrets.includes(n) ? `${n}은(는) 이미 비밀 환경 변수입니다. 그 줄의 바꾸기를 쓰세요` : null;
}

/** Whether "비밀 환경 변수 추가" may send: never while the names could not be listed (listed false), since a PUT of a name that is
 * already there replaces its value without the screen showing it; and not past the limit. */
export const canAddSecret = (name: string, value: string, secrets: string[], listed: boolean): boolean =>
  listed && name.trim() !== "" && value !== "" && secrets.length < ENV_MAX;

/** A failed secret list as the screen shows it: the text, and whether "모두 지우기" repairs it (the gateway's 422 for this profile's entry). */
export const listFailure = (e: unknown, errText: (e: unknown) => string): { text: string; clear: boolean } =>
  ({ text: envErrOf(e, errText), clear: (e as { status?: unknown } | null)?.status === 422 });

/** The gateway's English answer as Korean text; an answer this does not know stays as it is. */
export function envErrText(m: string): string {
  const name = /^(?:profile "[^"]*": )?env name "([^"]*)"/.exec(m)?.[1];
  if (name !== undefined && m.includes("is reserved")) return `이름 "${name}"은 서버가 쓰거나 모든 세션에서 코드를 실행시킬 수 있어 쓸 수 없습니다`;
  if (name !== undefined && m.includes("must be 1-64")) return `이름 "${name}"은 영문 대문자·숫자·_ 1~64자여야 하고 숫자로 시작할 수 없습니다`;
  const dup = /^(\S+) is already a (secret|plain) environment variable/.exec(m);
  if (dup) return dup[2] === "plain" ? `${dup[1]}은(는) 이미 이 프로파일의 환경 변수입니다. 환경 변수에서 먼저 지우세요` : `${dup[1]}은(는) 이미 이 프로파일의 비밀 환경 변수입니다`;
  if (/must have at most \d+ variables/.test(m)) return `환경 변수는 ${ENV_MAX}개까지입니다`;
  if (/must have at most \d+ items/.test(m)) return `실행 경로는 ${PATH_DIRS_MAX}개까지입니다`;
  if (/value (of \S+ )?must be a string/.test(m)) return `값은 ${ENV_VALUE_MAX}자까지이고 줄바꿈을 넣을 수 없습니다`;
  if (m.startsWith("variable name ")) return "이름은 영문 대문자·숫자·_ 1~64자여야 하고 숫자로 시작할 수 없으며 예약된 이름은 쓸 수 없습니다";
  if (m.includes("pathDirs must not repeat")) return "실행 경로에 같은 폴더가 두 번 있습니다";
  if (m.includes("pathDirs items must be absolute")) return "실행 경로는 절대 경로여야 하고 1024자까지이며, 제어 문자나 경로 구분자(: 또는 ;)를 넣을 수 없습니다";
  if (m.includes("at most 20 secret environment variables")) return `비밀 환경 변수는 프로파일당 ${ENV_MAX}개까지입니다`;
  if (m.includes("-character hand-off")) return "비밀 환경 변수의 값이 너무 길어 세션에 넘길 수 없습니다. 값을 줄이거나 다른 비밀 환경 변수를 지우세요";
  if (m.includes("profile secrets file cannot be read")) return "비밀 환경 변수 저장 파일을 읽을 수 없습니다. 서버 운영자에게 알리세요";
  if (m.startsWith("the secret environment variables of this profile are not valid")) return "이 프로파일의 비밀 환경 변수가 저장 파일에서 규칙에 맞지 않습니다(손으로 고친 이름이나 새로 예약된 이름일 수 있습니다). 모두 지운 뒤 다시 넣으세요";
  return m;
}

/** The text for a failed call: an answer envErrText knows (also a 503, which errText alone turns into "try later"), else errText's. */
export function envErrOf(e: unknown, errText: (e: unknown) => string): string {
  const m = (e as { message?: unknown } | null)?.message;
  const t = typeof m === "string" ? envErrText(m) : undefined;
  return t !== undefined && t !== m ? t : envErrText(errText(e));
}
