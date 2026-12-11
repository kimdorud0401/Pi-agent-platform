import { assertName } from "./names.ts";
import { SAFE } from "./env-file.ts";
import { parseRegistry } from "./registry-url.ts";

export type GroupId = "session" | "login" | "wiki" | "code" | "orch" | "messenger" | "place" | "guard" | "secret";
export const GROUPS: { id: GroupId; label: string }[] = [
  { id: "session", label: "세션" },
  { id: "login", label: "로그인" },
  { id: "wiki", label: "위키·로그" },
  { id: "code", label: "코드·스크립트" },
  { id: "orch", label: "일 나눠 맡기기" },
  { id: "messenger", label: "메신저" },
  { id: "place", label: "위치·주소" },
  { id: "guard", label: "보안·허용 범위" },
  { id: "secret", label: "비밀 값" },
];

export type Setting = {
  key: string; group: GroupId; kind: "edit" | "file" | "secret"; label: string; help: string;
  type: "int" | "number" | "bool" | "name" | "url" | "text"; min?: number; max?: number; def?: number | string; shownDef?: string; unit?: string;
};

type Edit = Pick<Setting, "type" | "min" | "max" | "def" | "shownDef" | "unit">;
const edit = (key: string, group: GroupId, label: string, help: string, e: Edit): Setting => ({ key, group, kind: "edit", label, help, ...e });
const file = (key: string, group: GroupId, label: string, help: string): Setting => ({ key, group, kind: "file", label, help, type: "text" });
const secret = (key: string, label: string, help: string): Setting => ({ key, group: "secret", kind: "secret", label, help, type: "text" });
const int = (def: number, min: number, max?: number, unit?: string, shownDef?: string): Edit => ({ type: "int", def, min, ...(max === undefined ? {} : { max }), ...(unit ? { unit } : {}), ...(shownDef ? { shownDef } : {}) });

export const SETTINGS: Setting[] = [
  edit("MAX_ACTIVE", "session", "동시 세션 상한", "동시에 띄우는 Pi 프로세스(대화 중인 세션)의 상한입니다. 넘으면 새 요청은 503을 받습니다. 서버 메모리에 맞춰 정합니다.", int(50, 1, undefined, "개")),
  edit("DRAIN_SEC", "session", "끌 때 기다리는 시간", "서비스를 끌 때 진행 중인 답을 기다리는 최대 초입니다. 0이면 기다리지 않고 바로 끕니다.", int(60, 0, 3600, "초", "10")),
  edit("SESSION_RETENTION_DAYS", "session", "세션 보관 일수", "이 일 수 동안 쓰지 않은 세션을 시작할 때와 하루마다 지웁니다. 비우면 지우지 않습니다.", int(0, 1, 3650, "일", "지우지 않음")),
  edit("CONFIRM_WAIT_MIN", "session", "확인 카드 대기 시간", "확인 카드의 답을 기다리는 최대 분입니다. 지나면 답 없음으로 턴이 이어집니다.", int(30, 1, 240, "분")),
  edit("SESSION_HOURS", "login", "로그인 유지 시간", "로그인을 유지하는 시간입니다. 소수도 됩니다.", { type: "number", def: 8, unit: "시간" }),
  edit("KEY_LOGIN", "login", "인증키로 로그인", "false로 두면 화면의 \"인증키로 로그인\"을 끕니다.", { type: "bool", def: "true" }),
  edit("WIKI_PROFILE", "wiki", "위키 프로파일", "로그 구조화 서비스가 쓰는 프로파일 이름입니다. 그 프로파일이 있을 때만 서비스를 띄웁니다.", { type: "name", def: "lot-wiki" }),
  edit("WIKI_MAX_CONCURRENT", "wiki", "위키 동시 실행 수", "동시에 띄우는 Pi 수입니다(모든 카테고리 합).", int(2, 1, 100, "개")),
  edit("WIKI_TIMEOUT_SEC", "wiki", "위키 턴 시간 제한", "턴 하나의 시간 제한입니다.", int(1800, 1, 86400, "초")),
  edit("RANGE_BYTES", "wiki", "한 턴의 원본 크기", "한 턴에 넘기는 원본 바이트 합입니다(1~16 MiB).", int(2097152, 1048576, 16777216, "바이트")),
  edit("SCAN_INTERVAL_SEC", "wiki", "새 로그 확인 주기", "새 로그를 확인하는 주기입니다. 끝나지 않은 마지막 줄은 이 값의 5배를 기다립니다.", int(60, 1, 86400, "초")),
  edit("IDLE_STOP_DAYS", "wiki", "감시 멈춤 일수", "이 일 수 동안 변화가 없는 lot은 감시를 멈춥니다.", int(7, 1, 36500, "일")),
  edit("IDLE_SCAN_SEC", "wiki", "멈춘 lot 확인 주기", "멈춘 lot을 다시 보는 주기입니다.", int(3600, 1, 2592000, "초")),
  edit("MAX_LOTS", "wiki", "맡는 lot 수 상한", "이 서비스 하나가 맡는 lot 수의 상한입니다.", int(100, 1, undefined, "개")),
  edit("CODE_FETCH_SEC", "code", "코드 다시 받기 간격", "마지막으로 받아 온 뒤 이 초가 지나면 코드 저장소를 다시 받습니다.", int(300, 1, 86400, "초")),
  edit("CODE_KEEP_DAYS", "code", "코드 폴더 보관 일수", "쓰지 않은 커밋 폴더를 지우기까지의 일 수입니다.", int(30, 1, 3650, "일")),
  edit("CODE_TIMEOUT_SEC", "code", "코드 도구 시간 제한", "code_at·code_pr 한 번의 시간 제한입니다.", int(300, 1, 3600, "초")),
  edit("SCRIPT_TIMEOUT_SEC", "code", "스크립트 시간 제한", "run_script 한 번의 시간 제한입니다.", int(300, 1, 86400, "초")),
  edit("ORCH_MAX_PARALLEL", "orch", "동시 태스크 수", "한 세션에서 동시에 도는 태스크 수입니다.", int(4, 1, 64, "개")),
  edit("ORCH_MAX_CHILDREN", "orch", "맡길 태스크 합계", "한 세션이 맡길 수 있는 태스크 합계입니다.", int(20, 1, 1000, "개")),
  edit("ORCH_TASK_TIMEOUT_SEC", "orch", "태스크 시간 제한", "태스크 하나의 시간 제한입니다.", int(1800, 1, 86400, "초")),
  edit("DEFAULT_PROFILE", "messenger", "기본 프로파일", "메신저로 들어온 대화가 쓰는 프로파일 이름입니다.", { type: "name" }),
  edit("MAX_REPLY_CHARS", "messenger", "답을 나누는 글자 수", "메신저 답을 이 글자 수로 나눕니다.", int(4000, 2, undefined, "글자")),
  edit("REPLY_TIMEOUT_SEC", "messenger", "관문 응답 대기 시간", "관문 응답을 기다리는 최대 초입니다.", int(600, 1, 3600, "초")),

  file("ALLOW_FREE_PROFILES", "guard", "자유 프로파일 허용", "1이면 자유 프로파일 세션이 경로 차단과 도구 제한 없이 서버 계정 권한으로 돕니다."),
  file("ALLOW_ORCHESTRATION", "guard", "일 나눠 맡기기 허용", "1이면 orchestrate 프로파일이 delegate 도구로 태스크를 맡깁니다. ALLOW_FREE_PROFILES=1과 함께여야 합니다."),
  file("MCP_COMMAND_SERVERS", "guard", "명령 MCP 서버 허용", "true이면 관리 화면에서 명령(stdio) MCP 서버를 등록할 수 있습니다."),
  file("SCRIPT_ROOT", "guard", "스크립트 뿌리", "준비된 스크립트 묶음 폴더들이 있는 절대 경로입니다."),
  file("EXTRA_PATH_ROOTS", "guard", "추가 경로 상한", "세션에 붙일 수 있는 폴더의 상한입니다. 비우면 기능이 꺼집니다."),
  file("RUN_PATH_ROOTS", "guard", "실행 경로 상한", "프로파일의 실행 경로가 있을 수 있는 폴더의 상한입니다. 추가 경로 상한과 겹칠 수 없고, 비우면 실행 경로가 꺼집니다."),
  file("LIBRARY_ROOTS", "guard", "라이브러리 원본 상한", "자료 라이브러리 카테고리의 원본 폴더가 있을 수 있는 상한입니다."),
  file("LIBRARY_ANY_SOURCE", "guard", "라이브러리 원본 제한 해제", "데스크탑 앱 전용입니다. true이면 원본 폴더가 LIBRARY_ROOTS 밖이어도 됩니다."),
  file("CODE_LOCAL_REPOS", "guard", "코드 저장소 로컬 폴더 허용", "데스크탑 앱 전용입니다. true이면 관리 화면 코드 저장소에 이 서버의 절대 경로 폴더도 적을 수 있습니다."),
  file("LIBRARY_SOURCE_VIEW", "guard", "라이브러리 원본 보기", "true이면 관문이 LIBRARY_ROOTS를 읽어 위키 없는 카테고리의 원본 파일을 보여 줍니다."),
  file("ADMIN_SUBJECTS", "guard", "관리자 목록", "관리자로 보는 사용자 목록입니다."),
  file("ALLOWED_USERS", "guard", "메신저 허용 사용자", "메신저로 들어올 수 있는 사람의 목록입니다."),
  file("CONTAINER_RUNTIME", "guard", "컨테이너 실행 명령", "docker, podman 같은 명령 하나 또는 문자열 JSON 배열입니다."),
  file("CONTAINER_IMAGE", "guard", "컨테이너 이미지", "컨테이너 격리 프로파일이 쓰는 이미지입니다."),
  file("CONTAINER_NETWORK", "guard", "컨테이너 네트워크", "컨테이너 격리 프로파일이 쓰는 네트워크입니다."),
  file("CONTAINER_USER", "guard", "컨테이너 사용자", "컨테이너 안에서 실행할 사용자 <uid>:<gid>입니다."),
  file("CONTAINER_MEMORY", "guard", "컨테이너 메모리", "컨테이너 메모리 상한입니다(예: 512m, 1g)."),
  file("CONTAINER_PIDS", "guard", "컨테이너 프로세스 수", "컨테이너 프로세스 수의 상한입니다."),
  file("CONTAINER_EXTRA_ARGS", "guard", "컨테이너 추가 인자", "컨테이너 실행 명령에 더할 인자의 문자열 JSON 배열입니다."),
  edit("EXTENSION_NPM_REGISTRY", "guard", "npm 레지스트리", "관리 > 확장에서 npm 패키지를 설치할 레지스트리 주소입니다. 폐쇄망이면 내부 미러 주소를 적습니다.", { type: "url", shownDef: "https://registry.npmjs.org/" }),
  file("NPM_CLI_PATH", "guard", "npm-cli.js 경로", "npm 설치에 쓰는 npm-cli.js의 경로입니다."),
  file("NFS_ROOT", "place", "저장소 폴더", "프로파일과 세션을 두는 저장소입니다. 비우면 Windows는 C:/nfs, Linux는 data/nfs입니다."),
  file("LOG_ROOT", "place", "로그 폴더", "구조화할 로그가 있는 폴더입니다."),
  file("RUN_LOG_DIR", "place", "실행 로그 폴더", "서비스의 실행 로그를 두는 폴더입니다."),
  file("LOCAL_RUN_DIR", "place", "에이전트 임시 폴더", "에이전트 프로세스가 임시로 쓰는 폴더입니다. 절대 경로를 적습니다."),
  file("WIKI_RUN_DIR", "place", "위키 임시 폴더", "위키 에이전트가 쓰는 로컬 임시 폴더입니다. NFS_ROOT 안은 안 됩니다."),
  file("LOT_WIKI_ROOT", "place", "lot 위키 폴더", "lot 위키를 두는 폴더입니다. 비우면 NFS_ROOT/agent/lots입니다."),
  file("LIBRARY_WIKI_ROOT", "place", "라이브러리 위키 폴더", "자료 라이브러리 위키를 두는 폴더입니다. 비우면 NFS_ROOT/agent/library입니다."),
  file("WEB_DIR", "place", "웹 화면 폴더", "웹 화면 파일 폴더입니다(index.html이 있어야 합니다). 비우면 저장소의 web/dist입니다."),
  file("CODE_REPOS_FILE", "place", "코드 저장소 목록 파일", "code_at 도구가 쓰는 저장소 JSON 배열 파일입니다. 비우면 관리 화면 코드 저장소에서 등록한 목록을 씁니다."),
  file("GATEWAY_PORT", "place", "관문 포트", "밖에서 접속하는 관문의 포트입니다."),
  file("AGENT_PORT", "place", "에이전트 서버 포트", "에이전트 서버의 포트입니다."),
  file("BRIDGE_PORT", "place", "메신저 연결 포트", "메신저 연결의 포트입니다."),
  file("LISTEN_HOST", "place", "듣는 IP 주소", "서비스가 듣는 IP 주소입니다. 비우면 0.0.0.0입니다."),
  file("PUBLIC_URL", "place", "접속 주소", "브라우저 주소입니다. 여럿이면 쉼표로 나눕니다. 비우면 http://localhost:<GATEWAY_PORT>입니다."),
  file("COOKIE_SECURE", "place", "쿠키 Secure", "비우면 PUBLIC_URL이 모두 https일 때만 켜집니다."),
  file("BRIDGE_URL", "place", "메신저 연결 주소", "예약의 답을 메신저로 보낼 주소입니다. http://<호스트>:<포트>만 적습니다."),
  file("BRIDGE_REPLY_URL", "place", "메신저 답 주소", "webhook 메신저가 답을 받는 주소입니다(http 또는 https)."),
  file("BRIDGE_ADAPTER", "place", "메신저 종류", "메신저 종류입니다. 지금은 webhook만 있습니다."),
  file("INSTANCE_ID", "place", "서비스 구분 이름", "한 컴퓨터에 구조화 서비스를 둘 띄울 때만 다르게 줍니다."),
  file("LOG_ENCODINGS", "place", "로그 인코딩 후보", "인코딩 후보를 쉼표로 적습니다. 비우면 utf-8,euc-kr입니다."),
  file("LOG_ENCODING", "place", "로그 인코딩(예전)", "후보 맨 앞에 두는 인코딩 하나입니다. 보통은 쓰지 않습니다."),

  secret("INTERNAL_TOKEN", "내부 토큰", "서비스끼리 확인하는 비밀 값입니다. 비어 있으면 처음 실행할 때 무작위로 채웁니다."),
  secret("COOKIE_SECRET", "쿠키 비밀 값", "쿠키 서명에 쓰는 비밀 값입니다. 비어 있으면 처음 실행할 때 무작위로 채웁니다."),
  secret("BRIDGE_SEND_TOKEN", "메신저 발송 토큰", "예약의 답을 보낼 때 관문과 메신저 연결만 아는 비밀 값입니다(32바이트 이상)."),
  secret("BRIDGE_KEY", "메신저 연결 키", "관리 화면에서 발급한 키입니다. 비어 있으면 메신저 연결을 띄우지 않습니다."),
  secret("BRIDGE_WEBHOOK_SECRET", "메신저 webhook 비밀 값", "webhook 메신저가 쓰는 비밀 값입니다(32바이트 이상)."),
];

const BY_KEY = new Map(SETTINGS.map((s) => [s.key, s]));
export const settingOf = (key: string): Setting | undefined => BY_KEY.get(key);

/** null: the value passes; otherwise the reason (Korean). */
export function checkValue(s: Setting, raw: string): string | null {
  if (s.type === "int") {
    const min = s.min ?? 0, max = s.max ?? Number.MAX_SAFE_INTEGER;
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) return "정수만 쓸 수 있습니다.";
    const n = Number(raw);
    if (n < min || n > max) return s.max === undefined ? `${min} 이상이어야 합니다.` : `${min}~${max} 사이여야 합니다.`;
    return null;
  }
  if (s.type === "number") return /^\d+(\.\d+)?$/.test(raw) && Number(raw) > 0 ? null : "0보다 큰 수여야 합니다.";
  if (s.type === "bool") return raw === "true" || raw === "false" ? null : "true 또는 false여야 합니다.";
  if (s.type === "name") {
    try { assertName("profile", raw); return null; } catch { return "영문자·숫자·점·밑줄·붙임표만 쓸 수 있고 64자까지입니다."; }
  }
  if (s.type === "url") {
    return !parseRegistry(raw) ? "http:// 또는 https:// 주소여야 하고 사용자, 비밀번호, ?, #은 넣을 수 없습니다." : SAFE.test(raw) ? null : "이 주소는 화면에서 저장할 수 없습니다(공백, 따옴표, IPv6 주소, 한글 도메인 등). 설정 파일에서 적습니다.";
  }
  return null;
}

/** What is written for a value that passed checkValue: a url is saved as the gateway reads it (lower-case host, trailing "/"). */
export const normalizeValue = (s: Setting, raw: string): string => (s.type === "url" ? parseRegistry(raw) ?? raw : raw);

/** The range an int setting runs with (services read it instead of their own numbers). Throws for a non-int key. */
export function intRange(key: string): { def: number; min: number; max: number } {
  const s = settingOf(key);
  if (!s || s.type !== "int") throw new Error(`not an int setting: ${key}`);
  return { def: s.def as number, min: s.min ?? 0, max: s.max ?? Number.MAX_SAFE_INTEGER };
}
