# 서버 설정 화면 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 단일 노드 설정 파일의 운영 값 23개를 관리 화면에서 고치고, 화면에서 서비스를 다시 시작하며, 시작이 실패하면 이전 설정으로 되돌린다.

**Architecture:** 설정 항목 표 하나(`src/shared/settings-table.ts`)가 종류·범위·기본값을 갖고, 관문은 그 표로 저장을 검사하며 화면은 관문이 준 표대로 그린다. 실행기(`tools/single-node.mjs`)가 관문에 설정 파일 경로·해시와 IPC 통로를 넘기고, 관문의 청으로 서비스를 내렸다가 파일을 다시 읽어 띄운다.

**Tech Stack:** Node 22 (TypeScript 그대로 실행), Fastify, React 18 + Vite, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-08-server-settings-screen-design.md`

## Global Constraints

- 종류가 `edit`이 아닌 키는 어떤 경로로도 저장되지 않는다. 표에 없는 키도 같다.
- 비밀 키 다섯 개(`INTERNAL_TOKEN`, `COOKIE_SECRET`, `BRIDGE_SEND_TOKEN`, `BRIDGE_KEY`, `BRIDGE_WEBHOOK_SECRET`)의 값은 응답, 로그, 감사 줄에 나오지 않는다.
- 저장해도 설정 파일의 주석, 줄 순서, 줄바꿈 형식(CRLF/LF)은 그대로다.
- 관문과 실행기 사이의 통로는 자식 프로세스 IPC다(Windows에서도 된다). 신호를 쓰지 않는다.
- 웹 화면(`web/`)과 앱 화면(`desktop/web/`)은 서로 코드를 가져다 쓰지 않는다. 같은 파일을 두 벌 둔다(ADR 0006).
- 데스크탑 주 프로세스(`desktop/lib/`)는 `src/`를 가져다 쓰지 않는다(ADR 0005).
- 화면 문구와 오류 문구는 이 계획에 적힌 그대로 쓴다.
- 커밋 메시지는 저장소의 관례(`feat(gateway): …`, `docs: …`)를 따른다.

## Review Focus

1. **손으로 고친 파일 + 화면의 다시 시작**: 파일 전용 키(예: 포트)를 손으로 틀리게 고친 뒤 화면에서 다시 시작해도, 서버가 죽은 채로 남지 않고 되돌려진다. (Task 3)
2. **주석 처리된 같은 키**: `# MAX_ACTIVE=50` 줄만 있는 파일에 `MAX_ACTIVE`를 저장하면 주석 줄은 그대로 두고 새 줄이 더해지며, 다시 읽으면 새 값이다. (Task 1)
3. **범위 밖의 값이 이미 있는 파일**: `MAX_ACTIVE=abc`인 파일에서 다른 키를 저장하면 성공하고, 읽기 응답의 그 항목에 `invalid`가 붙는다. (Task 4)
4. **두 관리자가 동시에 저장**: 서로 다른 키를 동시에 저장해도 둘 다 파일에 남는다(잠금 아래에서 읽고 쓴다). (Task 4)
5. **다시 시작 중 화면**: 관문이 내려가 있는 동안 화면이 오류로 끝나지 않고 기다리며, 60초가 지나도 돌아오지 않으면 문구로 알린다. (Task 5)

---

### Task 1: 설정 항목 표와 설정 파일 줄 고치기

**Files:**
- Create: `src/shared/settings-table.ts`
- Create: `src/shared/env-file.ts`
- Test: `test/shared/settings-table.test.ts`, `test/shared/env-file.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // settings-table.ts
  export type GroupId = "session" | "login" | "wiki" | "code" | "orch" | "messenger" | "place" | "guard" | "secret";
  export const GROUPS: { id: GroupId; label: string }[]; // 세션, 로그인, 위키·로그, 코드·스크립트, 일 나눠 맡기기, 메신저, 위치·주소, 보안·허용 범위, 비밀 값
  export type Setting = { key: string; group: GroupId; kind: "edit" | "file" | "secret"; label: string; help: string;
    type: "int" | "number" | "bool" | "name" | "text"; min?: number; max?: number; def?: number | string; shownDef?: string; unit?: string };
  export const SETTINGS: Setting[];
  export const settingOf: (key: string) => Setting | undefined;
  export function checkValue(s: Setting, raw: string): string | null; // null: 통과, 아니면 까닭(한국어)
  export const intRange: (key: string) => { def: number; min: number; max: number }; // 서비스가 쓴다. int가 아닌 키면 throw
  // env-file.ts
  export function readKeys(text: string): Record<string, string>; // BOM을 떼고 node:util parseEnv
  export function setKeys(text: string, values: Record<string, string>): string; // 값은 /^[A-Za-z0-9._-]+$/ 만. 아니면 throw
  export function removeKeys(text: string, keys: string[]): string;
  ```
- `edit` 항목 23개와 값 (def, min, max). 서비스 코드의 지금 값 그대로다:

  | key | group | type | def | min | max |
  |---|---|---|---|---|---|
  | MAX_ACTIVE | session | int | 50 | 1 | (없음) |
  | DRAIN_SEC | session | int | 60 (`shownDef: "10"`) | 0 | 3600 |
  | SESSION_RETENTION_DAYS | session | int | 0 (`shownDef: "지우지 않음"`) | 1 | 3650 |
  | SESSION_HOURS | login | number | 8 | 0 초과 | 없음 |
  | KEY_LOGIN | login | bool | "true" | | |
  | WIKI_PROFILE | wiki | name | "lot-wiki" | | |
  | WIKI_MAX_CONCURRENT | wiki | int | 2 | 1 | 100 |
  | WIKI_TIMEOUT_SEC | wiki | int | 1800 | 1 | 86400 |
  | RANGE_BYTES | wiki | int | 2097152 | 1048576 | 16777216 |
  | SCAN_INTERVAL_SEC | wiki | int | 60 | 1 | 86400 |
  | IDLE_STOP_DAYS | wiki | int | 7 | 1 | 36500 |
  | IDLE_SCAN_SEC | wiki | int | 3600 | 1 | 2592000 |
  | MAX_LOTS | wiki | int | 100 | 1 | (없음) |
  | CODE_FETCH_SEC | code | int | 300 | 1 | 86400 |
  | CODE_KEEP_DAYS | code | int | 30 | 1 | 3650 |
  | CODE_TIMEOUT_SEC | code | int | 300 | 1 | 3600 |
  | SCRIPT_TIMEOUT_SEC | code | int | 300 | 1 | 86400 |
  | ORCH_MAX_PARALLEL | orch | int | 4 | 1 | 64 |
  | ORCH_MAX_CHILDREN | orch | int | 20 | 1 | 1000 |
  | ORCH_TASK_TIMEOUT_SEC | orch | int | 1800 | 1 | 86400 |
  | DEFAULT_PROFILE | messenger | name | (없음) | | |
  | MAX_REPLY_CHARS | messenger | int | 4000 | 2 | (없음) |
  | REPLY_TIMEOUT_SEC | messenger | int | 600 | 1 | 3600 |

- max가 (없음)인 항목은 표에 `max`를 적지 않고, `intRange`가 `Number.MAX_SAFE_INTEGER`로 채워 돌려준다(화면에 큰 수가 보이지 않게).
- `file` 40개와 `secret` 5개의 키와 묶음은 Spec의 "항목의 세 종류" 표대로다(위치·주소는 `place`, 보안·허용 범위는 `guard`). `label`과 `help`는 `single-node.env.example`의 그 키 주석에서 한두 문장으로 옮긴다.

- [ ] **Step 1: 실패하는 테스트를 쓴다** (`test/shared/settings-table.test.ts`)
  - `"예시 파일의 키와 표의 키가 같음"`: `single-node.env.example`에서 `/^#? ?([A-Z][A-Z0-9_]+)=/gm`로 뽑은 키 집합 === `SETTINGS`의 키 집합(68개), 중복 없음.
  - `"종류별 개수"`: edit 23, file 40, secret 5.
  - `"checkValue"`: `MAX_ACTIVE` "0"·"1.5"·"abc"는 까닭, "1"은 null. `DRAIN_SEC` "0" null, "3601" 까닭. `SESSION_HOURS` "0.5" null, "0"·"-1"·"x" 까닭. `KEY_LOGIN` "true"·"false" null, "yes" 까닭. `WIKI_PROFILE` "lot-wiki" null, "../x" 까닭(`assertName("profile", …)`이 던지는 것). `RANGE_BYTES` "1048575" 까닭.
  - `"intRange"`: `intRange("DRAIN_SEC")` deepEqual `{ def: 60, min: 0, max: 3600 }`; `intRange("KEY_LOGIN")`은 throw.
- [ ] **Step 2: 실패하는 테스트를 쓴다** (`test/shared/env-file.test.ts`)
  - `"주석 처리된 같은 키는 두고 새 줄을 더함"`: `setKeys("# MAX_ACTIVE=50\nA=1\n", { MAX_ACTIVE: "80" })` === `"# MAX_ACTIVE=50\nA=1\nMAX_ACTIVE=80\n"`, `readKeys(...)`의 `MAX_ACTIVE` === "80".
  - `"있는 줄은 그 자리에서 바꾸고 다른 줄과 주석은 그대로"`, `"CRLF 유지"`, `"BOM을 뗌"`, `"removeKeys는 활성 줄만 지움"`, `"안전하지 않은 값은 throw"`(`setKeys("", { A: "a b" })`).
- [ ] **Step 3: 돌려서 실패를 확인한다.** `node --test test/shared/settings-table.test.ts test/shared/env-file.test.ts` → 모듈 없음으로 실패.
- [ ] **Step 4: 두 파일을 쓴다.** `env-file.ts`의 줄 규칙은 `desktop/lib/settings.mjs`의 `setKeys`·`removeKeys`와 같되 따옴표를 쓰지 않는다(값을 안전한 글자로 제한했으므로).
- [ ] **Step 5: 통과를 확인한다.** 같은 명령 → 모두 통과.
- [ ] **Step 6: 커밋.** `feat(shared): settings table and env file line editing`

### Task 2: 서비스가 범위와 기본값을 표에서 읽는다

**Files:**
- Modify: `src/agent-server/main.ts:34,37,58,67,73,92`, `src/log-structurer/main.ts:38,42-49`, `src/messenger-bridge/main.ts:32-33`

**Interfaces:**
- Consumes: `intRange(key)` (Task 1).

- [ ] **Step 1:** 세 파일에서 `edit` 항목의 `intEnv("<KEY>", <숫자…>)` 호출을 표의 값을 쓰도록 바꾼다. 각 파일의 `intEnv` 시그니처는 그대로 두고, 호출부에서 `const r = intRange("<KEY>")`의 `def`, `max`, `min`을 넘긴다(파일 안에 작은 도우미 하나를 둬도 된다). `PORT`와 그 밖의 항목은 건드리지 않는다. `RANGE_BYTES`의 1 MiB 미만 검사(`log-structurer/main.ts:45`)와 오류 문구는 그대로 둔다.
- [ ] **Step 2:** 세 파일에 `edit` 항목의 범위 숫자가 남지 않았는지 확인한다. `grep -nE 'intEnv\("(MAX_ACTIVE|DRAIN_SEC|SCRIPT_TIMEOUT_SEC|CODE_|ORCH_|SESSION_RETENTION_DAYS|SCAN_INTERVAL_SEC|WIKI_|RANGE_BYTES|IDLE_|MAX_LOTS|MAX_REPLY_CHARS|REPLY_TIMEOUT_SEC)[A-Z_]*", [0-9]' src` → 결과 없음.
- [ ] **Step 3:** `npm test` → 전과 같은 수가 통과(서비스 시작을 띄우는 `test/tools/single-node.test.ts` 포함).
- [ ] **Step 4: 커밋.** `refactor: services read editable ranges from the settings table`

### Task 3: 실행기 — 관문에 설정 파일을 알리고, 청하면 다시 시작하고, 실패하면 되돌린다

**Files:**
- Modify: `tools/single-node.mjs`
- Test: `test/tools/single-node.test.ts`

**Interfaces:**
- Produces (관문 자식 프로세스에게):
  - 환경 변수 `SETTINGS_FILE`(절대 경로), `SETTINGS_HASH`(실행기가 비밀 값을 채워 쓴 뒤의 파일 내용의 sha256 hex).
  - IPC 통로(관문의 `stdio`에 `"ipc"`). 관문이 보내는 메시지 `"restart-settings"`를 받으면 다시 시작한다.
  - 되돌림 표시 파일 `<SETTINGS_FILE>.rolledback`(내용 `{"at":"<ISO 시각>"}`), 실패한 설정 `<SETTINGS_FILE>.rejected`.
- 동작:
  - 설정을 읽어 서비스 목록을 만드는 부분을 함수로 묶어 다시 부를 수 있게 한다. 다시 시작 중의 설정 오류(지금의 `die`)는 프로세스를 끝내지 않고 "시작 실패"로 다룬다.
  - `lastGood`: 모든 서비스가 `QUICK_EXIT_MS`(5초)를 넘겨 떠 있을 때의 파일 내용. 그때 `.rolledback`도 지운다(화면이 청한 다시 시작이었을 때만).
  - 화면이 청한 다시 시작 뒤 시작 실패면: 지금 파일을 `.rejected`로 쓰고, 파일을 `lastGood`으로 되돌리고, `.rolledback`을 쓰고, 한 번 더 띄운다. 그것도 실패하면 지금처럼 1로 끝낸다. 로그 한 줄: `[start] settings rolled back: the saved settings did not start (kept as <파일>.rejected)`.
  - 손으로 띄운 시작(처음 실행)의 실패는 지금과 같다.
  - 다시 시작 로그: `[start] restarting all services (settings changed)`.
  - 다시 시작의 내리기는 지금의 `stop()`이 하는 정리(자기 에이전트 서버의 서버 파일 지우기 포함)를 그대로 쓴다. 프로세스만 끝내지 않는다.
  - 다시 시작하려고 일부러 내린 서비스의 종료는 "바로 죽음" 판정이나 5초 뒤 자동 재시작을 일으키지 않는다.
  - 다시 시작하는 중에 온 두 번째 `"restart-settings"`는 무시한다.

- [ ] **Step 1: 실패하는 테스트를 쓴다.** 테스트 파일의 `launch`·`relaunch`·`until`을 쓴다. 관문에 다시 시작을 청하는 것은 Task 4 전이므로, 테스트 이음매로 실행기 자신의 IPC 메시지 `"restart-settings"`도 받게 한다(이미 있는 `"stop"`과 같은 자리).
  - `"단일 노드: 다시 시작을 청하면 파일을 다시 읽어 새 값으로 띄움"`: `MAX_ACTIVE=5`로 띄우고, 파일을 `MAX_ACTIVE=7`로 고친 뒤 `"restart-settings"`를 보낸다. 출력에 `restarting all services`가 나오고, 관문 `/healthz`가 다시 200이 되며, 에이전트 서버의 `/internal/health`(헤더 `x-internal-token`)의 `max`가 7이다.
  - `"단일 노드: 다시 시작 뒤 서비스가 바로 죽으면 이전 설정으로 되돌리고 .rejected를 남김"`: 파일의 `LISTEN_HOST`를 `nonsense`로 고치고 청한다. 끝나지 않고(`exited`가 20초 안에 풀리지 않음) 관문이 다시 200, 파일 내용이 처음과 같고, `.rejected`에 `LISTEN_HOST=nonsense`가 있고, `.rolledback`이 있다. (Review Focus 1)
  - `"단일 노드: 잘못된 포트로 다시 시작해도 되돌림"`: `GATEWAY_PORT=0`으로 고치고 청한다 → 같은 결과.
  - `"단일 노드: 되돌린 뒤 제대로 된 설정으로 다시 시작하면 .rolledback을 지움"`.
  - `"단일 노드: 관문은 SETTINGS_FILE과 SETTINGS_HASH를 받고 해시는 비밀 값을 채운 뒤의 것"`: 실행기는 시작할 때 `[start] settings hash <sha256 앞 12자>`를 한 줄 낸다. 비밀 값이 빈 파일로 띄운 뒤, 그 줄의 12자가 지금 파일 내용(비밀 값이 채워진 것)의 sha256 앞 12자와 같은지 본다.
- [ ] **Step 2:** `node --test test/tools/single-node.test.ts` → 새 테스트만 실패.
- [ ] **Step 3: 구현한다.**
- [ ] **Step 4:** 같은 명령 → 전부 통과(기존 20개 포함).
- [ ] **Step 5: 커밋.** `feat(runner): restart on request, roll back settings that do not start`

### Task 4: 관문 — 읽기, 저장, 다시 시작 엔드포인트

**Files:**
- Create: `src/gateway/settings.ts`
- Modify: `src/gateway/http.ts`(`GatewayConfig`에 필드), `src/gateway/admin.ts:156` 근처(등록), `src/gateway/main.ts`(환경 변수와 통로를 설정으로)
- Test: `test/gateway/settings.test.ts`

**Interfaces:**
- Consumes: `SETTINGS`, `GROUPS`, `settingOf`, `checkValue`(Task 1), `readKeys`·`setKeys`·`removeKeys`(Task 1), `withLock`·`writeText`(`src/shared/json-file.ts`), `AdminHelpers`(`src/gateway/admin.ts:77`).
- Produces:
  ```ts
  // http.ts GatewayConfig
  settings?: { file: string; hash: string; restart: () => void }; // 실행기가 띄웠을 때만
  // settings.ts
  export function registerSettings(v1: FastifyInstance, h: AdminHelpers, s: GatewayConfig["settings"]): void;
  export type SettingsView = {
    managed: boolean; restartNeeded: boolean; drains: boolean; // drains: process.platform !== "win32"
    rolledBack?: { at: string; rejected: string }; // rejected: .rejected 파일의 경로
    groups: { id: string; label: string; items: (Setting & { value?: string; set?: boolean; invalid?: string })[] }[];
  };
  ```
  - `GET /v1/admin/settings` → `SettingsView`. 관리됨이 아니면 `{ managed: false, restartNeeded: false, drains, groups: [] }`. `secret` 항목은 `value` 없이 `set`만. `edit` 항목의 파일 값이 `checkValue`를 통과하지 못하면 `invalid`에 그 까닭.
  - `PUT /v1/admin/settings` 본문 `{ values: Record<string, string | null> }`(스키마: 키 1~68개, 값 문자열 200자까지 또는 null). 응답은 `SettingsView`. 오류: 관리됨이 아니면 409 `settings are not managed here`, `edit`이 아니거나 표에 없는 키는 400 `<KEY>: 화면에서 바꿀 수 없는 항목입니다`, 값이 틀리면 400 `<KEY>: <checkValue의 까닭>`. 틀린 키가 하나라도 있으면 아무것도 쓰지 않는다.
  - `POST /v1/admin/settings/restart` → 202 `{ ok: true }`, 응답을 보낸 뒤 `s.restart()`. 관리됨이 아니면 409.
  - 감사: 둘 다 `/v1/admin/*`의 GET 아닌 요청이라 `admin` 줄이 저절로 남는다. PUT은 `req.audit = { target: "<KEY>: <전> → <후>, …" }`(없던 값은 `(기본값)`).
  - `main.ts`: `env.SETTINGS_FILE`과 `env.SETTINGS_HASH`가 있고 `process.send`가 있으면 `settings: { file, hash, restart: () => process.send!("restart-settings") }`.

- [ ] **Step 1: 실패하는 테스트를 쓴다.** `test/gateway/env.ts`의 도우미로 앱을 만들고 `settings`에 임시 파일과 가짜 `restart`를 넣는다.
  - `"설정: 관리됨이 아니면 GET은 managed false, PUT과 restart는 409"`
  - `"설정: GET은 묶음 9개, 비밀 항목은 값이 없고 set만"`: 응답 JSON 글 전체에 파일에 적은 비밀 값이 없음.
  - `"설정: PUT은 그 줄만 바꾸고 주석을 유지, null은 줄을 지움"`
  - `"설정: 파일 전용·비밀·없는 키는 400이고 파일이 그대로"`: `ALLOW_FREE_PROFILES`, `COOKIE_SECRET`, `NOPE` 각각.
  - `"설정: 틀린 값이 하나라도 있으면 전체 거절"`: `{ MAX_ACTIVE: "80", DRAIN_SEC: "9999" }` → 400 `DRAIN_SEC: …`, 파일의 `MAX_ACTIVE`는 그대로.
  - `"설정: 파일에 범위 밖의 값이 있어도 다른 키 저장은 되고 그 항목에 invalid"` (Review Focus 3)
  - `"설정: 동시에 온 두 저장이 모두 남음"`: `Promise.all`로 서로 다른 키 둘. (Review Focus 4)
  - `"설정: restartNeeded는 파일 해시가 시작 때와 다를 때만 true"`
  - `"설정: .rolledback이 있으면 rolledBack에 at과 rejected 경로"`
  - `"설정: restart는 202를 보낸 뒤 restart()를 한 번 부름"`
  - `"설정: 감사 줄의 target에 전후 값, 비관리자는 403"`
  - `test/tools/single-node.test.ts`에 `"단일 노드: 화면의 저장과 다시 시작이 관문에서 실행기까지 이어짐"`: 실행기를 `MAX_ACTIVE=5`로 띄우고, 처음 설치의 관리자(`src/gateway/users.ts`의 `DEFAULT_ADMIN`)로 `/auth/login`해 쿠키를 얻는다. GET은 `managed: true, restartNeeded: false`. PUT `{ values: { MAX_ACTIVE: "7" } }` 뒤 `restartNeeded: true`. POST restart는 202, 그 뒤 `/healthz`가 다시 200이 되고 에이전트 서버 `/internal/health`의 `max`가 7이며 GET의 `restartNeeded`가 false다(실행기와 관문이 같은 해시를 낸다).
- [ ] **Step 2:** `node --test test/gateway/settings.test.ts` → 실패.
- [ ] **Step 3: 구현한다.** 저장은 `withLock(file)` 안에서 읽고 `removeKeys`(null인 키) → `setKeys`(나머지) → `writeText(file, text, 0o600)`.
- [ ] **Step 4:** 같은 명령 → 통과. `node --test "test/gateway/*.test.ts"` → 전부 통과.
- [ ] **Step 5:** 예제가 관리 엔드포인트를 쓰지 않는지 확인한다. `grep -rn "admin/settings" examples` → 결과 없음(고칠 것 없음을 커밋 메시지 본문에 적는다).
- [ ] **Step 6: 커밋.** `feat(gateway): server settings endpoints`

### Task 5: 웹 화면 — 서버 설정

**Files:**
- Create: `web/src/admin/ServerSettings.tsx`, `web/src/admin/server-settings-form.ts`
- Modify: `web/src/App.tsx:34-38`(VIEWS에 `settings: "서버 설정"`, GROUPS의 "운영 현황"에서 `servers` 다음, ICON은 `servers`와 같은 것), 화면을 고르는 곳
- Test: `test/web/server-settings-form.test.ts`

**Interfaces:**
- Consumes: Task 4의 세 엔드포인트와 `SettingsView`(화면 쪽에 같은 모양의 타입을 다시 적는다). `GET /v1/admin/servers`의 `active` 합. 탭 모양은 `style.css`의 `.ptabs`·`.tabpane`(프로파일 편집과 같은 것). `api`, `errText`(`web/src/api.ts`), `Confirm`(`web/src/admin/Confirm.tsx`), 저장 안 함 확인(`web/src/admin/unsaved.ts`).
- Produces (`server-settings-form.ts`, 순수 함수):
  ```ts
  export function changedValues(orig: Record<string, string>, cur: Record<string, string>): Record<string, string | null>; // 바뀐 키만. 빈 글은 null
  export function dirtyGroups(groups: { id: string; items: { key: string }[] }[], orig: Record<string, string>, cur: Record<string, string>): Set<string>;
  export function restartText(active: number, drains: boolean, drainSec: string): string;
  ```
- 문구(그대로):
  - 관리됨이 아닐 때: `이 설치에서는 서버 설정을 화면에서 관리하지 않습니다. 각 서비스의 환경 변수를 서버에서 고칩니다.`
  - 다시 시작 필요: `저장한 설정은 다시 시작해야 적용됩니다.` 단추 `다시 시작`
  - 확인: `서비스를 다시 시작합니다. 실행 중인 세션 N개는 최대 M초 기다린 뒤 중단됩니다.` / Windows 서버(`drains === false`): `서비스를 다시 시작합니다. 실행 중인 세션 N개는 바로 중단됩니다.`
  - 다시 시작 중: `다시 시작하는 중…` / 60초 넘음: `서버가 60초 안에 돌아오지 않았습니다. 서버의 로그를 확인하세요.`
  - 되돌려짐: `마지막 저장이 시작 실패로 되돌려졌습니다. 손으로 고친 내용도 함께 되돌렸습니다. 실패한 설정은 <rejected>에 있습니다.`
  - 파일 전용 항목: `서버의 설정 파일에서만 바꿉니다`
  - 비밀 항목: `설정됨` / `비어 있음`
  - 범위 밖: `범위 밖의 값입니다: <invalid>`
  - 항목 아래: `기본값 <shownDef ?? def>, <min>~<max>`(없는 쪽은 뺀다)
  - 저장 단추 `저장`, 저장 뒤 `저장했습니다. 다시 시작해야 적용됩니다.`

- [ ] **Step 1: 실패하는 테스트를 쓴다** (`test/web/server-settings-form.test.ts`): `changedValues({A:"1",B:"2"},{A:"1",B:""})` deepEqual `{B:null}`; `dirtyGroups`는 바뀐 키가 든 묶음 id만; `restartText(3, true, "10")`과 `restartText(0, false, "10")`이 위 문구와 같음.
- [ ] **Step 2:** `node --test test/web/server-settings-form.test.ts` → 실패.
- [ ] **Step 3: 구현한다.** 화면은 묶음마다 탭(저장 안 된 탭에 ●), 저장 단추 하나, 바뀐 키만 PUT. 다시 시작은 확인 뒤 POST, 그다음 1초마다 `GET /v1/admin/settings`를 불러 응답이 오면 새로 그린다(실패는 삼키고 계속, 60초까지). (Review Focus 5)
- [ ] **Step 4:** 같은 테스트 통과, `npm --prefix web run build` 통과.
- [ ] **Step 5: 화면에서 확인한다.** 임시 설정 파일로 실행기를 띄우고(`node tools/single-node.mjs <임시 env>`) 관리자로 들어가: 탭 전환, 값 저장 뒤 파일의 주석 유지, 다시 시작 뒤 화면 복귀, 파일 전용 항목이 잠겨 있음, 비밀 값이 보이지 않음. 브라우저를 쓸 수 없으면 그렇다고 보고한다(확인했다고 적지 않는다).
- [ ] **Step 6: 커밋.** `feat(web): server settings screen`

### Task 6: 앱 화면 — 서버 설정

**Files:**
- Create: `desktop/web/src/admin/ServerSettings.tsx`, `desktop/web/src/admin/server-settings-form.ts`
- Modify: `desktop/web/src/App.tsx`(메뉴와 화면 고르기; 구조가 웹 화면과 다르면 그 파일의 관례를 따른다)
- Test: `test/desktop-web/server-settings-form.test.ts`

**Interfaces:**
- Consumes: Task 5와 같다. 가져오는 것은 `desktop/web/src/` 안의 것만이다. 색 변수는 앱 화면의 것(`--line`, `--dim`, `--acc-soft`)이고 `.ptabs`는 이미 `desktop/web/src/style.css`에 있다.

- [ ] **Step 1:** Task 5의 테스트와 같은 내용을 `test/desktop-web/server-settings-form.test.ts`에 쓴다(가져오는 경로만 다르다). 돌려서 실패를 확인.
- [ ] **Step 2:** 구현한다. 문구는 Task 5와 글자까지 같다.
- [ ] **Step 3:** `node --test "test/desktop-web/*.test.ts"` 통과, `npm --prefix desktop/web run build` 통과.
- [ ] **Step 3b:** 데스크탑 주 프로세스(`desktop/lib/runner.mjs`와 준비 확인)가 다시 시작 중 관문이 잠깐 내려가는 것을 앱 종료나 오류 화면으로 다루지 않는지 코드를 읽어 확인한다. 다루면 고치고 `test/desktop/`에 테스트를 더한다. 확인한 파일과 줄을 보고에 적는다.
- [ ] **Step 4:** 데스크탑 앱이 켤 때 다시 쓰는 키(`desktop/lib/settings.mjs`의 `ownedSettings`)가 모두 `edit`이 아닌지 보는 테스트를 `test/shared/settings-table.test.ts`에 더한다: `ownedSettings("/d", 1, 2, "/w")`의 모든 키에 대해 `settingOf(k)?.kind !== "edit"`.
- [ ] **Step 5: 커밋.** `feat(desktop): server settings screen`

### Task 7: 예시 파일 정리와 문서

**Files:**
- Modify: `single-node.env.example`, `docs/runbook.md`, `docs/ops-manual.html`, `docs/desktop-app-cautions.md`, `desktop/web/docs/parity.md`
- Create: `docs/server-settings-cautions.md`

- [ ] **Step 1: 예시 파일.** 화면의 묶음 순서(세션, 로그인, 위키·로그, 코드·스크립트, 일 나눠 맡기기, 메신저, 위치·주소, 보안·허용 범위, 비밀 값)로 줄을 다시 배열하고 묶음마다 머리 줄 `# ===== <묶음 이름> =====`을 둔다. 맨 위 둘째 줄 다음에 `# 운영 값(세션, 로그인, 위키·로그, 코드·스크립트, 일 나눠 맡기기, 메신저 묶음의 일부)은 관리 화면의 "서버 설정"에서 고칠 수 있다.`를 더한다. 키, 값, 주석의 글은 바꾸지 않는다(옮기기만).
- [ ] **Step 2:** `node --test test/shared/settings-table.test.ts test/tools/single-node.test.ts` → 통과(키 집합이 같고, 실행기가 예시 파일로 뜬다).
- [ ] **Step 3: 운영 문서.** `docs/runbook.md`: "참고: 관리 화면별 안내"에 **서버 설정** 항목(고치는 23개의 이름, 파일 전용과 비밀의 표시, 저장과 다시 시작이 따로인 것, 되돌리기와 `.rejected`·`.rolledback` 파일, API 세 개와 오류 문구), "참고: 감사 로그"의 기록 목록에 설정 저장과 다시 시작, 설정 표가 있는 장에 "화면에서 고칠 수 있음" 표시. `docs/ops-manual.html`에 같은 내용. 이름, 기본값, 문구는 코드에서 찾아 대조한다.
- [ ] **Step 4: 주의사항 문서** `docs/server-settings-cautions.md`. 다른 `*-cautions.md`의 모양(무슨 일 / 알아차리는 법 / 할 일)을 따른다. 넣을 것: 시작 5초 뒤에 죽는 값은 되돌리지 못함, Windows에서는 다시 시작 때 답이 바로 중단됨, 되돌리기는 손으로 고친 줄도 되돌림, 파일 밖에서 정한 환경 변수는 화면에서 지워도 남음(`tools/single-node.mjs`의 `{ ...process.env, ...cfg }`), 관리자 계정이 뚫리면 운영 값으로 서비스를 방해할 수 있음, 확인하지 못한 것(실제 NFS, 여러 관리자의 동시 다시 시작, 화면에서 확인하지 못한 항목이 있으면 그것).
- [ ] **Step 5:** `docs/desktop-app-cautions.md`에 앱에서의 동작(앱이 다시 쓰는 키는 화면에서 못 고침, 다시 시작은 앱을 끄지 않고 서비스만 다시 띄움), `desktop/web/docs/parity.md`에 새 줄.
- [ ] **Step 6:** `npm test` 전체 통과.
- [ ] **Step 7: 커밋.** `docs: server settings screen`
