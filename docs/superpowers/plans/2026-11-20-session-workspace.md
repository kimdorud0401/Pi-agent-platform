# 세션 워크스페이스 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 프로파일이 허용하면 세션을 만들 때 워크스페이스 폴더를 지정해 그 폴더를 작업 폴더로 쓰고, 세션 목록을 폴더별로 묶는다.

**Architecture:** 워크스페이스는 "쓰기 추가 경로 하나 + 작업 폴더"다. 검사·허용 목록·마운트·시스템 지시는 기존 추가 경로 코드(`resolveExtraPaths`, `specFor`의 `extra` 목록)가 처리하고, 새로 바뀌는 것은 `cwd`뿐이다. 화면은 세션들의 `workspace` 값으로 묶음을 만든다(따로 저장하지 않는다).

**Tech Stack:** Node 22 + TypeScript(직접 실행), Fastify, `node:test`, React(web).

**Spec:** `docs/superpowers/specs/2026-11-20-session-workspace-design.md`

## Global Constraints

- 프로파일의 `sessionWorkspace`가 꺼져 있거나 요청에 `workspace`가 없으면 동작이 지금과 완전히 같아야 한다(`cwd`, 허용 목록, 마운트, 응답 모양).
- 워크스페이스 검사는 `resolveExtraPaths([{ path, write: true }], roots, forbidden)` 한 가지 길로만 한다. 새 경로 검사 코드를 쓰지 않는다. `src/shared/extra-paths.ts`와 `src/agent-server/path-guard.ts`는 고치지 않는다.
- `EXTRA_PATH_ROOTS`가 없으면 422 `extra paths are not enabled on this server`(기존 문구).
- 금지 구역(저장소의 `agent/` 전체, `LOG_ROOT`, `LOCAL_RUN_DIR`, 앱 설치 폴더)은 워크스페이스가 될 수 없다. lot 출력은 정리 서비스만 쓴다.
- 고정 문구: 400 `this profile does not take a workspace`, 400 `a workspace session cannot have a lot`, 422 `this profile no longer takes a workspace; create a new session`.
- `meta.json`에는 보낸 값 그대로 저장하고, 실제 경로는 시작할 때마다 푼다.
- MCP `create_session`은 `workspace`를 받지 않는다.
- 화면 용어는 "프로파일", "작업 폴더". 주석은 영어 한 줄, 화면 문구와 문서는 한국어.
- 문서에 비밀 값, 기기 이름, 사용자 이름, 실제 로컬 경로를 적지 않는다.
- 시험은 `node --test "test/<폴더>/*.test.ts"` 꼴로 돌리고 win32에서 통과해야 한다.

## Review Focus

1. 옵션이 꺼진 프로파일의 기존 세션(lot 세션, 컨테이너 세션 포함)의 `cwd`·허용 목록·마운트가 한 글자도 달라지지 않는다. (Task 1)
2. 워크스페이스가 프로파일 추가 경로와 같은 폴더일 때 마운트와 허용 목록에 두 번 들어가지 않고 쓰기가 이긴다. (Task 1)
3. 세션을 만든 뒤 옵션을 끄거나 폴더가 없어지면 시작이 422로 끝나고, 실행 폴더 복사 전에 거절된다. (Task 1)
4. 심볼릭 링크로 된 워크스페이스: `cwd`는 푼 실제 경로다(셸 검사가 실제 경로 기준이므로). (Task 1)
5. 화면 묶음: 경로 표기만 다른 같은 폴더(`D:/a`와 `D:\a`, 끝의 `/`)는 한 묶음이 된다. (Task 3)

## 모델 배정

| 작업 | 구현 | 검토 | 이유 |
|---|---|---|---|
| Task 1 에이전트 서버 | Sonnet 5.5 | Opus 5.5 | 보안 경계와 기존 동작 보존 |
| Task 2 관문 전달과 감사 기록 | Haiku 5.5 | Sonnet 5.5 | 값을 넘기는 배선 |
| Task 3 화면 | Sonnet 5.5 | Sonnet 5.5 | 목록 묶음과 생성 칸 |
| Task 4 문서와 설정 예시 | Haiku 5.5 | Sonnet 5.5 | 정해진 내용을 옮겨 적는다 |
| 전체 가지 검토 | | Opus 5.5 | 병합 전 한 번 |
| 조율, 판정, 브라우저 확인(Aside) | Fable 5.2 | | |

Task 1 → 2 → 3 → 4 순서로 한 번에 하나씩 한다.

---

### Task 1: 에이전트 서버

**Files:**
- Modify: `src/shared/profile.ts`, `src/shared/types.ts`, `src/agent-server/session-manager.ts`, `src/agent-server/http.ts`
- Test: `test/agent-server/session-manager.test.ts`(기존 `extraSetup`, `writeProfile`, `plain` 도우미를 쓴다), `test/agent-server/container-session.test.ts`, `test/agent-server/http.test.ts`, 프로파일 검증 시험이 있는 파일

**Interfaces:**
- Produces:
  - `Profile.sessionWorkspace: boolean`(기본 false; boolean이 아니면 `profile "<name>": sessionWorkspace must be a boolean`)
  - `SessionMeta.workspace?: string`
  - `SessionManager.create(input: { …기존…; workspace?: string })`
  - `SessionManager.extraPathInfo(profile)` → `{ roots, sessionPaths, container, workspace: boolean }` (`workspace`는 `roots.length > 0 && profile.sessionWorkspace`)
  - 내부 HTTP `POST /internal/sessions/:profile` 본문에 `workspace: string`(1~1024자)

- [ ] **Step 1: 실패하는 시험을 쓴다** (`session-manager.test.ts`, 폴더 `A`는 상한 안의 실제 폴더)
  - 옵션 꺼짐 + `workspace: A` → 400 `/does not take a workspace/`
  - 옵션 켜짐 + `lot`과 함께 → 400 `/cannot have a lot/`
  - 옵션 켜짐 + 상한 밖 / 없는 폴더 / 금지 구역 / 상대 경로 → 4xx(422, 모양 오류 포함)
  - 상한 없음(`extraPathRoots: []`) → 422 `/not enabled/`
  - 옵션 켜짐 + `workspace: A` → `meta.json`의 `workspace === A`; 시작 스펙의 `cwd`가 `realpathSync.native(A)`, `allowedRoots`와 `fileWriteRoots`에 그 경로와 세션 폴더가 모두 있다
  - `workspace`가 없는 세션: 스펙의 `cwd`, `allowedRoots`, `fileWriteRoots`가 옵션을 켜기 전과 `deepEqual`
  - 프로파일 `extraPaths: [{ path: A }]`(읽기) + `workspace: A` → `allowedRoots`에 한 번만, `fileWriteRoots`에 포함
  - 만든 뒤 `sessionWorkspace: false` → 시작 422 `/no longer takes a workspace/`, 실행 폴더가 만들어지지 않는다
  - `extraPathInfo` → `workspace` 값이 옵션과 상한에 따라 true/false
  - 컨테이너(`container-session.test.ts`): 마운트에 워크스페이스가 `readOnly: false`로 한 번, `cwd`가 그 경로
  - `http.test.ts`: 본문의 `workspace`가 `create`에 닿고, 문자열이 아니면 400
- [ ] **Step 2: 시험이 실패하는지 확인한다** — `node --test "test/agent-server/*.test.ts"`
- [ ] **Step 3: 구현한다**
  - `profile.ts`: `allowSessionPaths`와 같은 방식으로 `sessionWorkspace`.
  - `create`: `workspace`가 있으면 옵션 검사(400) → `lot` 검사(400) → `resolveExtra([{ path: workspace, write: true }])`(빠른 거절) → meta에 저장.
  - `specFor`: `meta.workspace`가 있으면 옵션 검사(422)를 기존 `own` 검사 옆에서 하고, `mergeExtraPaths(profile.extraPaths, own)`에 `{ path: meta.workspace, write: true }`를 합쳐 푼다. 푼 결과에서 워크스페이스 항목의 실제 경로를 `cwd`로 쓴다(`resolveExtraPaths`는 입력 순서를 지키므로 워크스페이스를 목록의 정해진 자리에 두고 그 자리에서 읽는다; 합칠 때 중복 제거로 자리가 바뀌지 않게 워크스페이스를 맨 앞에 둔다). `cwd`를 허용 목록 앞에 넣는 기존 줄(`allowedRoots.unshift(cwd)`)과 뒤의 `allowedRoots.push(...extra)`가 같은 경로를 두 번 넣지 않게 한다.
  - `http.ts`: `createBody.properties`에 `workspace`.
- [ ] **Step 4: 시험 통과 확인** — `node --test "test/agent-server/*.test.ts" "test/shared/*.test.ts"`, `npx tsc --noEmit -p .`
- [ ] **Step 5: 커밋** — `feat(agent-server): session workspace as the working folder`

### Task 2: 관문 전달과 감사 기록

**Files:**
- Modify: `src/gateway/ops.ts`, `src/gateway/http.ts`, `src/gateway/mcp.ts`
- Test: `test/gateway/ops.test.ts`, `test/gateway/http.test.ts`, `test/gateway/mcp.test.ts`

**Interfaces:**
- Consumes: Task 1의 내부 본문 `workspace`, 응답 meta의 `workspace`, `extraPathInfo`의 `workspace`.
- Produces: `POST /v1/sessions` 본문 `workspace: string`(1~1024자); `Ops.createSession(ctx, { …, workspace? })`.

- [ ] **Step 1: 실패하는 시험을 쓴다**
  - `ops`: `createSession(c, { profile: "p1", workspace: "/data/work/a" })` → 에이전트 서버 본문 `{ workspace: "/data/work/a" }`; 응답 meta에 `workspace`가 있으면 감사 항목 `extraWrite`에 그 경로가 들어간다(쓰기 추가 경로가 함께 있으면 워크스페이스가 앞, 같은 경로는 한 번).
  - `ops`: 에이전트 서버가 4xx를 주면 감사 항목에 `extraWrite`가 없다.
  - `http`: `workspace`가 문자열이 아니거나 1024자를 넘으면 400이고 에이전트 서버에 닿지 않는다; 성공하면 감사 사건이 `session_paths`.
  - `mcp`: `create_session` 입력 스키마에 `workspace`가 없고, 넣어 보내면 거절된다.
- [ ] **Step 2: 실패 확인** — `node --test "test/gateway/*.test.ts"`
- [ ] **Step 3: 구현한다** — `schemas.create.properties.workspace`; `createSession`이 넘기고, 감사 목록은 응답 body의 `workspace`와 쓰기 `extraPaths`로 만든다. `mcp.ts`는 `extraPaths`를 빼는 줄에서 `workspace`도 뺀다. `GET /v1/extra-paths`는 응답을 그대로 넘기므로 고치지 않는다(시험의 기대값에 `workspace`만 더한다).
- [ ] **Step 4: 통과 확인** — `node --test "test/gateway/*.test.ts"`, `npx tsc --noEmit -p .`
- [ ] **Step 5: 커밋** — `feat(gateway): pass and audit the session workspace`

### Task 3: 화면

**Files:**
- Create: `web/src/workspaces.ts`, `test/web/workspaces.test.ts`
- Modify: `web/src/Sessions.tsx`, `web/src/session-filter.ts`, `web/src/admin/Profiles.tsx`, `web/src/style.css`(필요한 만큼)
- Test: `test/web/session-filter.test.ts`(있으면 거기에)

**Interfaces:**
- Consumes: `GET /v1/extra-paths` → `{ roots, sessionPaths, container, workspace }`; 세션 meta의 `workspace?: string`; `joinUnder`, `softIsolationWarning`(`web/src/extra-paths.ts`).
- Produces:
  ```ts
  // web/src/workspaces.ts
  export type Group<T> = { path: string; name: string; sessions: T[] };
  export function groupByWorkspace<T extends { workspace?: string }>(list: T[]): { loose: T[]; groups: Group<T>[] };
  ```
  - `loose`: `workspace`가 없는 세션(입력 순서 유지).
  - `groups`: 같은 폴더끼리 묶는다. 같은 폴더 판정은 `\`를 `/`로 바꾸고 끝의 `/`를 뗀 뒤, 드라이브 문자로 시작하면 소문자로 비교한다. `path`는 그 묶음에서 처음 나온 세션의 원래 값, `name`은 마지막 구간. 묶음 순서는 처음 나온 순서, 묶음 안은 입력 순서.

- [ ] **Step 1: 실패하는 시험을 쓴다** (`workspaces.test.ts`)
  - `[{id:1}, {id:2, workspace:"D:/work/a"}, {id:3, workspace:"D:\\work\\a\\"}, {id:4, workspace:"/srv/b"}]` → `loose` 1개, `groups` 2개(`a`에 2·3, `path === "D:/work/a"`, `name === "a"`; `b`에 4).
  - `"/srv/A"`와 `"/srv/a"`는 다른 묶음, `"D:/x"`와 `"d:/x"`는 같은 묶음.
  - `matchSession`: 검색어가 `workspace`에 부분 일치하면 남는다.
- [ ] **Step 2: 실패 확인** — `node --test "test/web/*.test.ts"`
- [ ] **Step 3: 구현한다**
  - `groupByWorkspace`, `matchSession`에 `workspace` 추가.
  - `Sessions.tsx`: "내 세션"과 "다른 사용자 세션" 각각 `loose`를 먼저, 이어서 묶음마다 폴더 줄(이름, `title`에 전체 경로)과 그 아래 세션들. 내 세션의 폴더 줄에는 `[+]` 단추(`aria-label="<이름>에 새 세션"`)를 두고, 누르면 `POST /v1/sessions`에 `{ profile, workspace: 그 묶음의 path }`로 만든다. `xp.workspace`가 false면 `[+]`를 숨긴다.
  - 새 세션 칸: `xp.workspace && xp.roots.length`일 때 "작업 폴더" 입력(상한 폴더 select + 하위 경로 input, `joinUnder`, 잘못되면 기존 문구로 인라인 오류). 작업 폴더가 채워져 있으면 lot 입력을 `disabled`로 하고 값을 보내지 않는다. 컨테이너가 아니고 작업 폴더가 있으면 `softIsolationWarning`의 문구를 보여 준다(쓰기 경로 하나가 있는 것으로 넘긴다).
  - `Profiles.tsx`: 추가 경로 묶음에 체크 상자 "세션이 작업 폴더를 정함 (워크스페이스)". 저장 본문에 `sessionWorkspace`(`allowSessionPaths`와 같은 조건식 꼴). 기존 `isoWarn` 조건에 이 값도 넣는다. `ToolsForm`, `toolsOf`, 변경 감지에 포함.
- [ ] **Step 4: 통과 확인** — `node --test "test/web/*.test.ts"`, `cd web && npx tsc --noEmit`, `npm run build:web`
- [ ] **Step 5: 커밋** — `feat(web): group sessions by workspace and create sessions in one`

### Task 4: 문서와 설정 예시

**Files:**
- Modify: `single-node.env.example`, `docs/runbook.md`(19장 "추가 경로"에 절 하나, 3장 프로파일 항목), `docs/ops-manual.html`(추가 경로를 설명하는 곳에 같은 내용), `docs/profile-session-faq.md`(세션의 작업 폴더를 말하는 곳)

- [ ] **Step 1: `single-node.env.example`** — 포트 묶음 뒤에 넣는다:
  ```
  # 세션에 붙일 수 있는 폴더의 상한(추가 경로, 워크스페이스). 비우면 기능이 꺼진다. 여러 개는 Windows ; / Linux : 로 나눈다.
  # 저장소(NFS_ROOT), LOG_ROOT, 이 프로그램의 설치 폴더를 포함하거나 그 안에 있는 폴더는 쓸 수 없다(시작 실패).
  EXTRA_PATH_ROOTS=
  ```
  빈 값이 꺼짐으로 처리되는지 `src/agent-server/main.ts`에서 확인하고, 아니면 주석 처리된 줄(`#EXTRA_PATH_ROOTS=`)로 넣는다.
- [ ] **Step 2: 문서** — 설계 문서의 "설계"와 "한계"를 운영자 말로 옮긴다: 켜는 법(상한 설정 → 재시작 → 프로파일 옵션), 세션 만들기, 거절 코드와 문구 표(Global Constraints의 세 문구 + 기존 422), 한계 여섯 가지. 예시 경로는 `/data/work/...` 같은 가짜 값만 쓴다.
- [ ] **Step 3: 확인** — `node --test "test/tools/*.test.ts"`(설정 예시를 읽는 시험), 문서에 실제 로컬 경로·이름이 없는지 훑는다.
- [ ] **Step 4: 커밋** — `docs: session workspace`
