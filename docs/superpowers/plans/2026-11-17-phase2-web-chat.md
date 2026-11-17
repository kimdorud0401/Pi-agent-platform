# 2단계: 웹 채팅과 로그인 쿠키 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 브라우저 사용자가 로그인 쿠키로 프로파일·세션·대화를 쓰고, 관리자가 사용자 권한·인증키·프로파일을 화면에서 관리하게 한다. SAML은 붙일 자리만 만든다.

**Architecture:** 관문(`src/gateway/`)에 사용자 저장소(`users.json`), 서명 쿠키, 인증 단계(Bearer 또는 쿠키 → 같은 `Caller`), `/auth/*`와 관리자 API를 더한다. 화면은 `web/`의 React + Vite 앱이고, 빌드 결과(`web/dist`)를 관문이 `/`에서 제공한다. 화면은 기존 `/v1` API만 쓴다.

**Tech Stack:** TypeScript (Node ≥22.19, 실행 시 타입 제거), Fastify 5, `node --test`. 추가: `@fastify/static`(관문), 화면 `web/package.json`에 React 18, Vite, `react-markdown`.

**Spec:** `docs/superpowers/specs/2026-11-17-phase2-web-chat-saml-design.md` (상위: `2026-11-17-agent-server-design.md` 9·10장)

## Global Constraints

- 모든 기존 시험은 계속 통과. 실제 Pi 계약 시험은 `PI_CLI`를 설정해 돌린다(1단계 ledger의 값)
- 화면과 빌드 결과는 외부 주소(CDN, 글꼴, 분석 스크립트)를 참조하지 않는다. 폐쇄망
- 응답·이력 표시는 마크다운만, HTML은 그리지 않는다
- 이름(프로파일·세션·lot)은 파일 경로나 내부 URL을 만들기 전에 `assertName`으로 검사한다(1단계 규칙)
- 로그·응답 본문에 키 원문, 쿠키 값, `COOKIE_SECRET`, `models.json` 내용, 내부 주소(`ownerAddr`)가 나오지 않는다
- 쿠키: 이름 `agent_session`, `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure`는 `COOKIE_SECURE`(기본 true). 서명 HMAC-SHA256, 비밀값 `COOKIE_SECRET` 32바이트 이상
- 권한은 쿠키에 넣지 않고 요청마다 `users.json`에서 읽는다
- `ADMIN_SUBJECTS`의 사번은 항상 관리자이며 `disabled`가 적용되지 않는다
- 쿠키 인증 + GET/HEAD 외 요청은 `Origin`이 `PUBLIC_URL`의 origin과 같아야 한다(아니면 403). Bearer 요청은 검사 안 함
- 쓰기 방식은 기존 `writeJson`(원자적 이름 바꾸기). 잠금 없음(`shortcut:` 주석으로 기록, keys.json과 같은 한계)
- 새 의존성은 위 목록만. 커밋 메시지 끝에 지정된 두 줄(Co-Authored-By, Claude-Session)

## Review Focus

1. 쿠키와 Bearer가 함께 오면 Bearer만 본다 — 쿠키 사용자가 키 검사 실패로 다른 권한을 얻지 못함 (Task 2 시험)
2. 정지된 사용자·삭제된 사용자의 기존 쿠키 → 401 (Task 2 시험)
3. 다른 사이트에서 보낸 쿠키 POST(Origin 다름 또는 없음) → 403, 메시지 전송·세션 삭제 포함 (Task 2 시험)
4. `/admin/profiles` PUT에 도구 허용 규칙 위반 `profile.json` → 422, 저장 안 됨; GET 응답에 `models.json` 내용 없음 (Task 3 시험)
5. SPA 대체 응답이 `/v1/*`, `/auth/*`의 404를 `index.html`로 가리지 않음 (Task 4 시험)

---

### Task 1: 사용자 저장소 `UserStore`

**Files:**
- Create: `src/gateway/users.ts`
- Test: `test/gateway/users.test.ts`

**Interfaces:**
- Consumes: `readJson`/`writeJson` (`src/shared/json-file.ts`), `Caller` (`src/shared/types.ts`). 캐시 방식은 `KeyStore.load()`(`src/gateway/keys.ts`)와 같게(mtime·size·inode, 손상 파일은 예외)
- Produces:
```ts
export type UserRecord = { admin: boolean; profiles: string[]; canWriteBaseSession: boolean; disabled: boolean; createdAt: string; lastLoginAt?: string };
export type UserPatch = Partial<Pick<UserRecord, "admin" | "profiles" | "canWriteBaseSession" | "disabled">>;
export class UserStore {
  constructor(file: string, adminSubjects: string[]);
  resolve(subject: string): Promise<Caller | null>;            // 없음·disabled → null (ADMIN_SUBJECTS는 없거나 disabled여도 admin Caller)
  recordLogin(subject: string, seed?: UserPatch): Promise<void>; // 없으면 seed(없으면 권한 없음)로 등록, lastLoginAt 갱신
  list(): Promise<Array<{ subject: string } & UserRecord & { fixedAdmin: boolean }>>;
  put(subject: string, patch: UserPatch): Promise<UserRecord>;   // 없으면 권한 없음 기본값에 patch 적용해 등록
  remove(subject: string): Promise<boolean>;
}
```
파일 형식: `{ "users": { "<subject>": UserRecord } }`. `ADMIN_SUBJECTS` 사용자의 `resolve` 결과: `admin: true`, `profiles`는 기록이 있으면 그 값, 없으면 `[]`, `canWriteBaseSession: true`.

- [ ] **Step 1: 실패하는 시험 작성** — 각 시험은 새 임시 폴더:
  - `"처음 로그인한 사용자는 권한 없이 등록"`: `recordLogin("u1")` 후 `resolve("u1")` → `{ subject:"u1", profiles:[], admin:false, canWriteBaseSession:false }`, 파일에 `createdAt`, `lastLoginAt`
  - `"seed가 있으면 seed 권한으로 등록, 이미 있으면 seed 무시"`: `recordLogin("u2",{profiles:["p1"]})` → profiles `["p1"]`; 다시 `recordLogin("u2",{profiles:["p9"]})` → 여전히 `["p1"]`
  - `"disabled 사용자는 null"`, `"없는 사용자는 null"`
  - `"ADMIN_SUBJECTS는 기록 없이도, disabled여도 관리자"`
  - `"put은 없는 사용자를 미리 등록하고 patch만 바꿈"`, `"remove 후 resolve는 null"`, `"list에 fixedAdmin 표시"`
  - `"권한 변경은 같은 인스턴스에서 바로 보임"`(캐시가 이름 바꾸기 쓰기를 알아챔), `"다른 인스턴스가 쓴 변경도 보임"`
  - `"손상된 users.json은 예외(빈 사용자로 넘어가지 않음)"`
  - `"profiles가 문자열 배열이 아닌 기록은 null"`
- [ ] **Step 2:** `node --test test/gateway/users.test.ts` → 실패 확인
- [ ] **Step 3: 구현.** 쓰기 메서드에 `shortcut:` 주석(잠금 없음, 동시 관리자 수정 하나 손실 가능)
- [ ] **Step 4:** 시험 통과, `npm run typecheck`
- [ ] **Step 5: 커밋** `feat(gateway): users.json user store`

### Task 2: 로그인 쿠키, 인증 단계, `/auth/*`

**Files:**
- Create: `src/gateway/session-cookie.ts`
- Modify: `src/gateway/http.ts` (인증 훅, `/auth` 라우트, `GatewayConfig`), `src/gateway/main.ts` (환경변수)
- Test: `test/gateway/session-cookie.test.ts`, `test/gateway/auth.test.ts`

**Interfaces:**
- Consumes: `UserStore` (Task 1), `KeyStore.verify`
- Produces:
```ts
// session-cookie.ts
export const COOKIE_NAME = "agent_session";
export function signSession(secret: string, subject: string, now: number, ttlMs: number): string;   // 값: base64url(JSON{s,iat,exp}) + "." + base64url(HMAC)
export function verifySession(secret: string, value: string, now: number): { subject: string } | null; // 형식 오류·서명 불일치(timingSafeEqual)·만료 → null
export function readCookie(header: string | undefined, name: string): string | undefined;          // 의존성 없이 파싱
// http.ts
export type GatewayConfig = { /* 기존 */ users: UserStore; login?: { secret: string; publicUrl: string; ttlMs: number; secure: boolean; keyLogin: boolean } };
export async function establishLogin(cfg: GatewayConfig, reply: FastifyReply, subject: string, seed?: UserPatch): Promise<void>; // recordLogin + Set-Cookie. SAML이 나중에 부를 함수
```
`login`이 없으면 쿠키·`/auth/*`는 꺼지고(라우트 404) 1단계처럼 Bearer만 동작한다.

인증 순서(`/v1` 훅): `Authorization` 헤더가 있으면 그것만 본다(실패 401, 쿠키로 넘어가지 않음). 없으면 쿠키 → `verifySession` → `users.resolve(subject)`; null이면 401. 쿠키 인증이고 메서드가 GET/HEAD가 아니면 `Origin` === `new URL(publicUrl).origin` 아니면 403 `cross-site request`. 사용자 저장소 오류는 503 `user store unavailable`(키 저장소와 같음).

라우트(`/auth`, 접두어 `/v1` 아님):
- `POST /auth/key-login` `{ key }` (`keyLogin`이 false면 404). `keys.verify` 실패 401. 성공하면 `establishLogin(subject, seed=키의 권한)` → 204. Origin 검사 적용(이 요청도 쿠키를 만든다)
- `POST /auth/logout` → 쿠키 만료(`Max-Age=0`) 204
- `GET /auth/me` → 쿠키 또는 Bearer의 Caller `{ subject, admin, profiles, canWriteBaseSession }`, 없으면 401

환경변수(`main.ts`): `PUBLIC_URL`, `COOKIE_SECRET`(32바이트 미만이면 기동 거부), `ADMIN_SUBJECTS`, `SESSION_HOURS`(기본 8), `COOKIE_SECURE`(기본 true, `"false"`만 끔), `KEY_LOGIN`(기본 true). `COOKIE_SECRET`가 없으면 `login` 없이 기동. `COOKIE_SECRET`가 있는데 `PUBLIC_URL`이 없으면 기동 거부. `users`는 `<authDir>/users.json`.

- [ ] **Step 1: 시험 작성** — `session-cookie.test.ts`: 서명→검증 왕복, 한 글자 바꾸면 null, 다른 비밀값 null, 만료 null, 빈·이상한 값 null, `readCookie` 여러 쿠키·공백·없음. `auth.test.ts`(기존 `test/gateway/http.test.ts`의 가짜 에이전트 서버 준비 방식을 재사용):
  - `"키 로그인 → 쿠키로 /v1/profiles"`: 응답 `Set-Cookie`에 `HttpOnly`, `SameSite=Lax`, `Path=/`; 쿠키로 `GET /v1/profiles` 200
  - `"키 로그인은 users.json에 키 권한으로 등록, 이후 권한은 users.json이 정함"`: 관리자가 `put`으로 profiles를 비우면 다음 요청 403
  - `"disabled 사용자 쿠키 401"`, `"삭제된 사용자 쿠키 401"`, `"변조·만료 쿠키 401"`
  - `"Bearer가 있으면 쿠키 무시"`: 틀린 Bearer + 올바른 쿠키 → 401
  - `"쿠키 POST의 Origin이 다르거나 없으면 403"`: `POST /v1/sessions`, `POST /v1/sessions/:p/:id/messages`, `DELETE /v1/sessions/:p/:id`; 같은 Origin은 통과; Bearer POST는 Origin 없어도 통과
  - `"다른 관문 인스턴스(같은 비밀값)에서도 쿠키 유효"`
  - `"KEY_LOGIN=false면 /auth/key-login 404"`, `"login 설정이 없으면 /auth/* 404, Bearer는 동작"`
  - `"/auth/me"`: 쿠키 200 내용, 미로그인 401; `"logout은 Max-Age=0"`
  - `"감사 로그에 쿠키 값·키 원문이 없음"`(기존 감사 로그 시험 방식)
- [ ] **Step 2:** 실패 확인
- [ ] **Step 3: 구현.** `Secure` 속성은 `secure`가 true일 때만
- [ ] **Step 4:** `npm test`, `npm run typecheck`
- [ ] **Step 5: 커밋** `feat(gateway): login cookie, key login, auth routes`

### Task 3: 관리자 API — 사용자, 프로파일

**Files:**
- Modify: `src/shared/profile.ts` (검사 분리), `src/gateway/http.ts` (라우트; 길어지면 `src/gateway/admin.ts`로 `register` 분리)
- Test: `test/gateway/admin.test.ts`, `test/shared/profile.test.ts`(기존, 추가만)

**Interfaces:**
- Produces: `export function validateProfile(name: string, raw: unknown, dir: string): Profile` — `loadProfile`의 검사 부분을 그대로 옮김(같은 메시지). `loadProfile`은 읽기 + `validateProfile`.
- 라우트(`/v1/admin/*`, 기존 `adminOnly` 사용):
  - `GET /v1/admin/users` → `users.list()`
  - `PUT /v1/admin/users/:subject` body `{ admin?, profiles?, canWriteBaseSession?, disabled? }`(추가 속성 금지, subject는 `validSubject`) → 200 기록. 자기 자신에게 `admin:false` 또는 `disabled:true` → 400 `cannot remove your own admin access`
  - `DELETE /v1/admin/users/:subject` → 204 / 404. 자기 자신 → 400
  - `GET /v1/admin/profiles` → `[{ name, valid: boolean, error?: string }]` (`listProfiles` + `loadProfile` 결과)
  - `POST /v1/admin/profiles` `{ name, from }` → `from` 프로파일 폴더 전체를 `name`으로 복사(`fs.cp` recursive, `errorOnExist`); 이미 있으면 409, `from` 없으면 404. 201 `{ name }`
  - `GET /v1/admin/profiles/:name` → `{ profileJson: <profile.json 원문 객체>, systemPrompt: <agent/SYSTEM.md 내용 또는 "">, error?: string }` — `models.json`은 읽지도 않는다
  - `PUT /v1/admin/profiles/:name` `{ profileJson?, systemPrompt? }` → `profileJson`은 `validateProfile` 통과해야 저장(실패 422 + 메시지, 파일 그대로), `writeJson`으로 저장; `systemPrompt`(문자열, 최대 200 KB)는 임시 파일 + rename. 200
- 모든 이름은 `assertName("profile", …)` 먼저.

- [ ] **Step 1: 시험 작성** — `admin.test.ts`: 비관리자 403(모든 라우트), 사용자 put/list/delete, 자기 관리자 해제·정지·삭제 400, `ADMIN_SUBJECTS` 사용자 `fixedAdmin`; 프로파일 목록에 깨진 프로파일 `valid:false`; 복사 생성 201·중복 409·원본 없음 404·이름 `../x` 400; GET 응답 문자열에 시험용 `models.json`의 키 값이 없음; PUT `tools:["bash"]`(allowShell 없음) 422이고 파일 안 바뀜; PUT 정상 저장 후 `loadProfile`이 새 값; SYSTEM.md 저장·읽기. `profile.test.ts`: `validateProfile`이 `loadProfile`과 같은 메시지로 거부(대표 2건).
- [ ] **Step 2:** 실패 확인
- [ ] **Step 3: 구현**
- [ ] **Step 4:** `npm test`, typecheck
- [ ] **Step 5: 커밋** `feat(gateway): admin users and profiles API`

### Task 4: 화면 앱 뼈대와 관문의 정적 파일 제공

**Files:**
- Create: `web/package.json`, `web/vite.config.ts`, `web/tsconfig.json`, `web/index.html`, `web/src/main.tsx`, `web/src/api.ts`, `web/src/sse.ts`, `web/src/Login.tsx`, `web/src/App.tsx`
- Modify: `package.json`(루트: `@fastify/static` 의존성, 스크립트 `"build:web": "npm --prefix web ci && npm --prefix web run build"`), `src/gateway/http.ts`(정적 제공), `.gitignore`(`web/dist`, `web/node_modules`)
- Test: `test/web/sse.test.ts`, `test/gateway/static.test.ts`

**Interfaces:**
- `web/src/sse.ts`: `export function parseSse(onEvent: (e: unknown) => void): { push(chunk: string): void; end(): void }` — `\n\n`로 블록을 나누고 `data: ` 줄을 JSON으로 넘김, `: ping` 같은 주석 줄 무시. JSX 없음(루트 `node --test`가 직접 import)
- `web/src/api.ts`: `fetch` 래퍼, `credentials: "same-origin"`, JSON 오류 본문의 `error`를 예외 메시지로; 401이면 로그인 화면으로 보내는 콜백. 메시지 전송은 `stream: true`로 POST하고 `response.body` 읽기 → `parseSse`
- `GatewayConfig.webDir?: string` — 있으면 `@fastify/static`으로 `/`에 제공(`index: index.html`), 404 처리기: GET이고 경로가 `/v1/`·`/auth/`로 시작하지 않고 `accept`에 `text/html`이 있으면 `index.html`, 그 외는 기존 JSON 404. `main.ts`: `WEB_DIR` 환경변수, 기본 `<repo>/web/dist`가 있으면 그것
- 화면: `/auth/me`로 로그인 확인 → 미로그인이면 `Login`(인증키 입력 → `/auth/key-login`) → `App`(지금은 사용자 이름과 로그아웃만)

- [ ] **Step 1: 시험 작성** — `sse.test.ts`: 조각난 청크 재조립, 한 청크에 블록 여러 개, ping 무시, 깨진 JSON 블록은 건너뜀(예외 없음). `static.test.ts`(임시 `webDir`에 `index.html`, `assets/a.js`): `/` → index.html, `/assets/a.js` 200, `/sessions/x`(accept html) → index.html, `/v1/nope` → JSON 404(또는 401, HTML 아님), `/auth/nope` → HTML 아님, `/../package.json` 류 → index 아님·파일 노출 없음
- [ ] **Step 2:** 실패 확인
- [ ] **Step 3: 구현.** Vite 설정: `base: "/"`, 외부 글꼴·CDN 없음, 개발 서버 프록시 `/v1`·`/auth` → `http://127.0.0.1:8080`
- [ ] **Step 4:** `npm test`, typecheck, `npm run build:web` 성공
- [ ] **Step 5: 커밋** `feat(web): app skeleton, key login, gateway serves web/dist`

### Task 5: 사용자 화면 — 세션과 대화

**Files:**
- Create: `web/src/Sessions.tsx`, `web/src/Chat.tsx`, `web/src/history.ts`, 필요한 스타일 파일
- Modify: `web/src/App.tsx`, `web/package.json`(`react-markdown`)
- Test: `test/web/history.test.ts`

**Interfaces:**
- 사용 API: `GET /v1/profiles`, `GET/POST /v1/sessions`, `POST /v1/sessions/:p/:id/copy`, `GET/POST /v1/sessions/:p/:id/messages`, `POST .../abort`, `DELETE /v1/sessions/:p/:id`
- `web/src/history.ts`: `export function toChat(history: unknown[]): Array<{ role: "user" | "assistant" | "tool"; text: string }>` — `GET .../messages` 결과(Pi 세션 메시지 원형, 형식은 `test/fixtures/fake-pi.mjs`와 실제 Pi 계약 시험 `test/contract/service-pi.test.ts`에서 확인)를 화면 줄로 바꿈. 모르는 항목은 건너뜀
- 화면 동작(설계 6장 그림): 프로파일 선택(하나면 자동), lot 입력으로 세션 목록 거르기, 기준 세션과 내 세션 구분 표시, 새 세션(lot 선택 입력), 기준 세션 복사, 세션 선택 시 이력 불러오기, 메시지 전송(SSE `text`를 이어 붙여 실시간 표시, `tool_start`/`tool_end`는 접힌 줄, `done`에서 완료, `error`는 메시지와 상태 표시), 진행 중 중단 버튼, 내 세션 삭제(확인 대화상자는 화면 안의 요소로, `window.confirm` 쓰지 않음). 마크다운 표시는 `react-markdown` 기본(HTML 그리지 않음)
- 오류: 503이면 "잠시 후 다시 시도" 표시, 403 권한 없음 표시, 권한 없는 사용자(프로파일 0개)는 "관리자에게 프로파일 권한을 요청하세요"

- [ ] **Step 1:** `history.test.ts` — 가짜 Pi와 실제 Pi 형식 표본(사용자 글, 어시스턴트 글 조각 여러 개, 도구 호출)으로 `toChat` 결과 단언, 모르는 항목 무시
- [ ] **Step 2:** 실패 확인 → 구현 → 통과
- [ ] **Step 3:** 화면 구현, `npm run build:web`
- [ ] **Step 4: 브라우저 확인** — `tools/bench/local-stack.mjs`(가짜 Pi + 가짜 모델)에 Task 2 설정(`COOKIE_SECRET`, `PUBLIC_URL`, `COOKIE_SECURE=false`)과 `WEB_DIR`를 넣어 띄우고(필요하면 이 스크립트에 그 값 추가), 키 로그인 → 세션 생성 → 메시지 전송 → 실시간 표시 → 이력 다시 불러오기 → 복사 → 삭제를 확인. 결과를 보고서에 적음
- [ ] **Step 5: 커밋** `feat(web): sessions and chat`

### Task 6: 관리자 화면

**Files:**
- Create: `web/src/admin/Users.tsx`, `web/src/admin/Keys.tsx`, `web/src/admin/Profiles.tsx`
- Modify: `web/src/App.tsx`(관리자에게만 메뉴)

**Interfaces:** Task 3 API와 기존 `/v1/admin/keys`.
- 사용자: 표(사번, 관리자, 프로파일, 기준 세션 쓰기, 정지, 마지막 로그인), 고치기, 미리 등록, 삭제. `fixedAdmin`은 관리자·정지 칸 바꿀 수 없게
- 인증키: 목록, 발급(대상, 프로파일, 관리자, 기준 세션, 만료일) → 원문은 발급 직후 한 번만 표시하고 복사 버튼, 폐기
- 프로파일: 목록(깨진 것 오류 표시), 복사로 새로 만들기, `profile.json`(JSON 텍스트 편집, 저장 시 422 메시지 표시)과 `SYSTEM.md` 편집

- [ ] **Step 1:** 구현, `npm run build:web`
- [ ] **Step 2: 브라우저 확인** — local-stack에서 관리자 키로 로그인 → 사용자 권한 바꾸기 → 키 발급·폐기 → 잘못된 `profile.json` 저장 시 오류 표시 → 정상 저장. 보고서에 적음
- [ ] **Step 3: 커밋** `feat(web): admin screens`

### Task 7: 외부 참조 검사, 운영 안내서

**Files:**
- Create: `test/web/no-external.test.ts`
- Modify: `docs/runbook.md`

- [ ] **Step 1:** `no-external.test.ts` — `web/dist`가 있으면 그 안 `.html`/`.js`/`.css`에서 `http://`·`https://` 주소를 찾아, 허용 목록(`www.w3.org` 네임스페이스 문자열, `reactjs.org`/`react.dev` 오류 안내 문자열처럼 요청하지 않는 문자열)에 없는 것이 있으면 실패. `<script src=`·`<link href=`·CSS `url(`·`@import`가 외부를 가리키면 허용 목록과 관계없이 실패. `web/dist`가 없으면 skip(이유 출력)
- [ ] **Step 2:** `npm run build:web` 후 통과 확인
- [ ] **Step 3: 운영 안내서** — 관문 환경변수 표에 Task 2·4 값 추가, 화면 빌드 절차(`npm run build:web`, 사내 npm 미러), 최초 관리자 지정(`ADMIN_SUBJECTS`)과 첫 로그인 절차(관리자 키 발급 → 키 로그인), `users.json` 권한(`auth/`와 같게), `COOKIE_SECRET` 교체 시 모든 로그인 풀림, SAML 미연동(키 로그인 사용, 붙인 뒤 `KEY_LOGIN=false`)
- [ ] **Step 4:** `npm test`(PI_CLI), typecheck
- [ ] **Step 5: 커밋** `test(web): no external references; docs: phase 2 runbook`
