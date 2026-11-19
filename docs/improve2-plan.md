# improve2 구현 계획 (12개 항목)

작성: Fable 5.2 (분석·정의·계획), 2026-11-19, 기준 main `0289c76`. 코드 읽기로 확인했고 실행·화면 확인은 하지 않았다. `docs/improve2.md` 상태 표는 조정자만 고친다.

## 0. 격차 확인 결과

| # | 판정 | 근거 |
|---|---|---|
| 1 | 없음 | 프로세스만 내리는 경로 없음. 새 runner API는 불필요(§1) |
| 2 | 없음 | `copy` 아이콘(`web/src/icons.tsx`)과 클립보드 폴백(`web/src/admin/Keys.tsx:49-50`)은 있어 재사용 |
| 3 | 없음 | 템플릿 목록은 `/v1/admin/profiles/:name/prompts`(관리자 전용)뿐, 스킬 목록 API는 보관함용뿐 |
| 4 | 없음 | `pi-settings.ts`의 `otherKeys`에 `packages` 키 이름만 나옴 |
| 5 | 없음 | runbook에 "백업"은 366행 한 번 |
| 6 | 부분 존재 | 수동 정리 있음(`AllSessions.tsx` "N일 넘게 안 쓴 것만" + 일괄 삭제). 자동만 새로 |
| 7 | 없음 | 사용량은 읽기만(`src/gateway/usage.ts`) |
| 8 | 부분 존재 | `/internal/health`, `/v1/admin/servers`, `/v1/admin/warnings` 있음. 관문 공개 주소와 현황 탭 경고만 없음 |
| 9 | 부분 존재 | 관리자 쪽은 이미 됨(`AllSessions.tsx` 검색). 사용자 목록 `Sessions.tsx`만 없음, 그 lot 칸은 서버 완전 일치 조회 |
| 10 | 부분 존재 | `errText`가 503·403만 바꿈. 웹 사용자의 전송은 줄을 서므로 409 busy는 안 나옴(`noWait` 에이전트 호출 전용) |
| 11, 12 | 없음 | |

## 1. 공통 규칙 (모든 구현자)

- 검증: `npm test`, `npm run typecheck`, 웹을 건드리면 `npm --prefix web run build`.
- 웹 시험은 순수 `.ts`만 import(DOM 없음). 로직은 순수 모듈로 빼서 `test/web/*.test.ts`.
- 관문·에이전트 서버 시험은 새 파일로(기존 큰 시험 파일 충돌 방지). 도우미: `test/gateway/env.ts`의 `mkEnv`, `addProfile`, `mkSession`.
- 충돌 허브:
  - `web/src/Chat.tsx`: 2·10 → 3 → 11 순서. 12는 `line()` 영역만이라 3과 병행 가능. 각 기능은 자기 파일(컴포넌트·순수 모듈)에 두고 Chat.tsx에는 몇 줄만.
  - `src/agent-server/session-manager.ts`·`http.ts`의 `Manager` Pick 줄: 1 → 6 → 11 순서.
  - `src/gateway/admin.ts`: 새 기능은 자기 파일의 `registerX(v1, p, helpers)`로, admin.ts에는 import와 호출 한 줄만(`registerMcpRegistry` 줄 아래). 겹치면 양쪽 줄 모두 살림.
  - `src/shared/paths.ts`, `web/src/icons.tsx`, `web/src/style.css`, `src/gateway/http.ts`의 register 줄: 한 줄 추가끼리 겹치면 양쪽 모두 살림.
  - `docs/runbook.md`: 항목마다 아래 적은 위치에만 쓴다.

## 2. 항목별 정의

### #1 설정 바로 적용 — S, sonnet
- 동작: 프로파일의 실행 중 Pi 프로세스 중 **유휴인 것만** 내린다. 다음 메시지에서 새 프로세스가 `agent/` 새 복사본으로 뜬다(유휴 종료와 같은 경로, 대화 유지).
- 에이전트 서버: `SessionManager.restartProfile(profile): { restarted, busy }`. `held` 중 `h.profile === profile && h.runner?.active`인 것만. `h.ops === 0`이면 `void this.drop(h)`(기다리지 않음, 새 요청은 `releasing`을 기다림), 아니면 `busy++`. `use()`가 턴 내내 `ops > 0`을 잡으므로 runner 변경 불필요. 라우트 `POST /internal/profiles/:profile/restart`(assertName, 토큰 훅은 기존). `Manager` Pick에 추가.
- 관문: `POST /v1/admin/profiles/:name/restart`(관리자, `dirOf`로 404). `liveServers(p)` 전부에 fetch(`/admin/servers`와 같은 방식, `dispatch` 아님): 토큰 헤더, `AbortSignal.timeout(5000)`, `redirect:"error"`. 응답 `{ restarted, busy, failed }`(`failed` = 응답 못 한 서버 수, 구버전 서버 404 포함). 감사 로그는 자동(admin 비-GET). admin.ts 프로파일 라우트 끝에 직접 추가.
- UI: `web/src/admin/Profiles.tsx` 편집 화면 머리에 버튼 "실행 중 세션에 바로 적용". 결과: "유휴 세션 N개를 내렸습니다(다음 메시지부터 새 설정). 응답 중 M개는 건너뜀 — 끝난 뒤 다시 누르세요." `failed > 0`이면 경고.
- 한계(문서): 응답 중 세션은 건너뜀. lot 위키(구조화 서비스)는 별도 프로세스라 대상 아님.
- 시험: `test/agent-server/restart.test.ts`(유휴는 내려감, 턴 중은 busy, 다른 프로파일 그대로), `test/gateway/restart.test.ts`(403, 404, 합산).
- 문서: runbook 3장 176행 "설정은 새로 뜨는 프로세스부터" 항목에 한 줄, 11장 "프로파일 편집" 문단에 한 줄.

### #2 답 복사·Markdown 내보내기 + #10 오류 문구·다시 시도 — M, sonnet (한 작업)
- 복사: 에이전트 답(`msg assistant`)마다 아이콘 버튼(`copy`, aria-label "답 복사"), 원문 Markdown 복사, Keys.tsx 폴백 패턴, 성공 시 2초간 "복사했습니다".
- 내보내기: 채팅 머리에 "내보내기" 버튼. 순수 함수 `toMarkdown(session, lines)`를 새 `web/src/export.ts`에. 형식: `# 이름`, 프로파일·lot·내보낸 시각, `## 사용자`/`## 에이전트` 블록, 도구 줄은 `> 도구: …` 한 줄, NOTES 줄은 기울임. Blob + `a[download]`로 `<이름>.md`(파일 이름의 `\/:*?"<>|`는 `_`). 응답 중(`busy`) 비활성.
- 오류: 새 순수 모듈 `web/src/chat-error.ts`의 `chatErr(e: {status?, message?}): { text, action: "retry" | "reload" | null }`. 채팅 전용이고 `errText`는 그대로(관리 화면 409 문구와 `test/web/login-error.test.ts` 고정 문자열).

| 조건 | 문구 | action |
|---|---|---|
| 503 | "서버가 바쁘거나 준비 중입니다. 잠시 후 다시 시도하세요" | retry |
| 429 (#7이 추가) | "오늘 사용 한도를 넘었습니다" | 없음 |
| fetch 실패(status 없음, TypeError) | "서버에 연결할 수 없습니다" | retry |
| 504 | "응답 시간이 초과되어 중단했습니다" | reload |
| 502 `run aborted` | "중단했습니다" | 없음 |
| 502 `model returned no answer` / `agent failed to start` | "모델이 답하지 못했습니다. 계속되면 관리자에게 알리세요" | reload |
| 502 그 밖(연결 끊김), "응답이 중간에 끊겼습니다" | "연결이 끊겼습니다. 작업은 계속되고 있을 수 있습니다" | reload |
| 413 | "메시지가 너무 깁니다" | 없음 |
| 404 | "세션이 없습니다(삭제되었을 수 있음)" | 없음 |
| 409 | "세션이 다른 요청을 처리 중입니다" | retry |
| 403, 422, 그 밖 | `errText` 결과 그대로 | 없음 |

  - 원칙: retry(같은 문장 재전송, 사용자 줄은 다시 추가하지 않음)는 턴이 돌지 않은 것이 확실할 때만. reload는 이력을 다시 불러옴(실행됐을 수 있으니 중복 전송 방지).
  - Chat.tsx: `err` 옆에 "다시 시도" 또는 "대화 다시 불러오기" 버튼. SSE `error` 이벤트와 `sendStream`의 throw 모두 `chatErr`를 거친다.
- 시험: `test/web/export.test.ts`, `test/web/chat-error.test.ts`(표의 각 행).
- 문서: runbook 11장 "채팅의 모델 선택" 문단 바로 뒤에 "채팅의 복사·내보내기·오류 안내" 문단.

### #9 세션 이름 검색 — S, haiku
- `web/src/Sessions.tsx`만: 조회는 `?profile=`만(`lot` 쿼리 제거, 키 입력마다 요청 안 함). 검색 칸 하나("이름·lot 검색")로 `name`·`lot`·`id`를 소문자 부분 일치로 클라이언트에서 거름(`AllSessions.tsx` 28-29행과 같은 식). 선택된 세션은 걸러져도 선택 유지. 서버 API(`lot` 쿼리)는 그대로(MCP·메신저가 씀).
- 시험: 거름 식을 `web/src/session-filter.ts`로 빼고 `test/web/session-filter.test.ts`.
- 문서: runbook 11장 "로컬 개발" 문단 바로 앞에 한 줄.

### #8 관문 /healthz + 현황 경고 — M, sonnet
- `GET /healthz`: 인증 없음, `src/gateway/http.ts`의 app 수준(/v1 밖). `liveServers(p)` ≥1이면 200 `{ok:true}`, 0이면 503 `{ok:false, reason:"no agent server"}`, 읽기 오류 503 `{ok:false, reason:"storage unavailable"}`. 주소·대수 미노출. `req.selfLog = true`로 요청 로그 제외.
- 서버 다운 판정: `src/gateway/route.ts`에 `listServers(p)`(전체 + `updatedAt`), `liveServers`는 그 필터로. `/v1/admin/servers`는 30초 넘고 24시간 이내인 것을 `{addr, active, max:null, ok:false, stale:true, updatedAt}`으로 함께 준다(24시간 넘은 파일 무시).
- 경고: 순수 모듈 `web/src/admin/server-warnings.ts`의 `serverWarnings(rows): string[]` — 살아 있는 서버 0대, `stale`("중단된 것으로 보임, 마지막 신호 …"), `ok:false`("응답 없음"), `max && active/max >= 0.8`("활성 한도 근접 n/max"). `Status.tsx` 맨 위 "경고" 카드(30초 갱신에 `/v1/admin/servers` 추가, 없으면 "이상 없음"). `Servers.tsx`는 stale 행에 "중단됨" 배지.
- 시험: `test/gateway/healthz.test.ts`(인증 없이 200/503, 주소 미노출, stale 행), `test/web/server-warnings.test.ts`.
- 문서: runbook 7장 끝에 "외부 감시" 문단.

### #7 사용 한도 — L, opus
- 결정: 하루는 UTC(사용량 탭과 같음). 토큰 = `inputTokens + outputTokens`, 비용 = `cost`(USD). 저장 `<NFS>/agent/auth/limits.json` `{ userDefault?: L, users?: {subject: L}, profiles?: {name: L} }`, `L = { tokens?: int, cost?: number }`. 없으면 무제한, 사용자별 값이 `userDefault`보다 우선.
- 집행: `src/gateway/ops.ts`의 `openMessage` 한 곳(`loadSession` 뒤 `dispatch` 앞, HTTP·SSE·MCP·메신저 공통). 넘으면 `fail(429, "daily usage limit reached")`, 본문에 `scope: "user" | "profile"`.
- 새 `src/gateway/limits.ts`: `createLimiter(p, opts?: {now?, ttlMs?})` — 오늘 치를 `readUsage(usageDir, {from: today, to: today, groupBy})`로 subject·profile 두 번 읽어 60초 캐시(`shortcut: 60초마다 월 파일 꼬리를 통째로 읽는다(최대 64MiB), 파일이 커지면 오프셋 증분 읽기로`). limits.json은 `UserStore.load`처럼 mtime 바뀔 때만 다시 읽음. 읽기 실패 시 통과 + 경고 로그(비용 장치이지 보안 경계 아님). `registerLimits(v1, p, helpers)`: `GET|PUT /v1/admin/limits`(PUT은 문서 전체, 스키마 검증 `additionalProperties:false`, tokens 1~1e12, cost 0 초과 1e6 이하, 키 200자, 항목 2000개 이하, subject 키 `validSubject`, profile 키 `assertName`).
- UI: `web/src/admin/Usage.tsx` 아래 "하루 한도" 카드(기본 사용자 한도, 프로파일별·사용자별 행 추가·삭제, 저장). 문구: "UTC 기준 하루. 진행 중인 턴이 끝난 뒤 집계되므로 조금 넘을 수 있습니다."
- 한계(문서): 무른 한도(턴 종료 후 기록 + 60초 캐시라 동시 턴만큼 초과). 모델 서버가 사용량을 안 주면 토큰 한도, 단가가 없으면 비용 한도가 걸리지 않음. 구조화 서비스는 대상 아님. 메신저는 `BRIDGE_KEY`의 subject 하나로 합산. 에이전트 간 호출은 호출 키 subject와 대상 프로파일로 합산(프로파일 한도가 연쇄 비용을 막음).
- 시험: `test/gateway/limits.test.ts`(사용자·프로파일 초과 429, 어제 치 무시, 사용자별 우선, 한도 없음 통과, 캐시 TTL `now` 주입, 읽기 실패 통과, PUT 검증과 403, 429 때 에이전트 서버 `hits` 0).
- 문서: runbook 11장 "사용량" 문단 뒤 "사용 한도" 문단, 1장 표 `auth/` 행에 `limits.json`.

### #3 `/` 자동완성 — M, sonnet (2·10 병합 뒤)
- API: `GET /v1/profiles/:profile/commands`. 새 `src/gateway/commands.ts`의 `registerCommands(v1, p)`를 `http.ts`의 `registerWiki` 아래 한 줄로. 권한: /v1 훅(채팅 권한) + `admin || caller.profiles.includes(profile)`, 아니면 403. 응답 `[{ name, description, kind: "prompt" | "skill" }]`(본문 없음), Pi 1.5 미만 `[]`. 템플릿: `prompts.ts`의 `names`·`folder`·`describe`를 모듈 수준 `listPrompts(dir)`로 꺼내 관리자 라우트와 공유(심볼릭 링크·예약 이름 규칙 유지). 스킬: `agent/skills/*/SKILL.md`를 `parseSkillMd`로 읽어 ok인 것만 `name: "skill:<이름>"`(`lstat`으로 일반 폴더·파일만). `shortcut: 파일만 읽는다(확장·패키지가 등록한 명령은 안 나옴), 필요하면 Pi RPC get_commands로`.
- UI: Chat 마운트 때 한 번 조회(실패는 조용히 빈 목록). 순수 함수 `slashMatches(input, cmds)`를 `web/src/composer.ts`에: 입력이 `/`로 시작하고 공백이 없을 때만, 접두 일치(없으면 부분 일치) 최대 8개. 새 `web/src/SlashMenu.tsx`: 입력칸 위 listbox(`role="listbox"`, `aria-activedescendant`), ↑↓, Enter/Tab 선택(`/<name> `로 채움), Esc 닫기. 메뉴가 열려 있으면 Enter는 전송 안 함, IME 조합 중(`isComposing`) 키 무시.
- 시험: `test/gateway/commands.test.ts`(403, 템플릿+스킬, 1.5 미만 빈 목록, 심볼릭 링크 제외), `test/web/composer.test.ts`에 `slashMatches`.
- 문서: runbook 3장 프롬프트 템플릿 API 항목(183행)에 새 주소 한 줄.

### #4 확장 목록 보기 — M, sonnet
- API: `GET /v1/admin/profiles/:name/extensions`(관리자, 읽기 전용). 새 `src/gateway/extensions.ts`, `readSettings`를 `pi-settings.ts`에서 export해 씀.
- 응답 `{ autoLoad, files: [{name, kind: "file"|"dir"|"other"}], packages: [{source, kind: "npm"|"git"|"local", installed: true|false|null, warning?: "relative"|"missing"}], extensions: [같은 모양] }`.
  - `autoLoad`: profile.json `piExtensions !== false`이고 1.5 이상.
  - `files`: `agent/extensions/`를 `lstat`으로, 심볼릭 링크는 `other`.
  - `packages`: settings.json `packages`(문자열 또는 `{source}` 객체). `npm:`은 버전 떼고(`@scope/name@ver` 주의) `agent/npm/node_modules/<이름>` 존재 여부. `git:`은 `installed: null`. 그 밖은 로컬 경로: `path.isAbsolute` 또는 `^[A-Za-z]:[\\/]`가 아니면 `warning: "relative"`, 절대 경로면 존재 여부(없으면 `"missing"`).
  - `extensions`: settings.json `extensions` 키, `builtin:` 접두는 그대로 표시·검사 안 함. 각 배열 200개까지.
- UI: 새 `web/src/admin/ProfileExtensions.tsx`, `Profiles.tsx`의 `<ProfilePrompts>` 아래 한 줄. 표: 출처 / 종류 / 상태(설치됨·미설치·확인 불가). 상대 경로 경고 "상대 경로는 세션이 agent 폴더를 복사하면 깨집니다. 절대 경로로 적으세요", 미설치 경고 "오프라인 모드라 자동 설치되지 않습니다", `autoLoad` 꺼짐이면 "확장 자동 로드가 꺼져 있어 아래 항목은 읽히지 않습니다".
- 시험: `test/gateway/extensions.test.ts`(npm 설치/미설치, 상대·절대·없는 경로, 객체 형태, 깨진 settings.json 422, 403).
- 문서: `docs/guide-extensions.md` "적용 확인" 장에 화면 확인 방법, runbook 11장 "프로파일 편집" 문단 끝에 한 줄.

### #6 오래된 세션 자동 정리 — M, sonnet (#1 병합 뒤)
- 결정: `sessions/`는 `agent` 계정 소유라 에이전트 서버가 지운다(`pruneUsage`와 같은 자리). 환경변수 `SESSION_RETENTION_DAYS`(정수 1~3650, 없으면 끔, 기본 끔). 프로파일별 예외 없음.
- `SessionManager.pruneSessions(days, now = Date.now()): Promise<number>`: `paths.ts`에 `sessionsBase` 추가, 프로파일 폴더마다 `list(profile)`. 기준 `lastUsedAt`(없거나 못 읽으면 건너뜀) < cutoff. cutoff = `min(now - days, 전체에서 가장 최근 lastUsedAt - days)`(시계 앞섬 보호, `pruneAudit` 방식). `this.held`에 있는 키는 건너뜀. 나머지는 `this.remove(profile, id)`, `NotOwnerError` 포함 모든 오류는 건너뛰고 계속. `meta.json` 없는 폴더는 건드리지 않음. `shortcut: 확인과 삭제 사이에 온 메시지는 막지 못한다(N일 묵은 세션), 문제 되면 임대를 잡은 뒤 meta를 다시 읽기`.
- `src/agent-server/main.ts`: `intEnv`로 읽고 기동 시와 24시간마다, 지운 수 info 로그.
- 영향: 메신저는 지워진 세션에 404 안내가 이미 있음(`messenger-bridge/text.ts`). #11 첨부 파일은 세션과 함께 지워짐.
- 시험: `test/agent-server/prune-sessions.test.ts`(오래된 것만, held 건너뜀, 시계 앞섬 보호, 다른 서버 임대 건너뜀, meta 없는 폴더 유지).
- 문서: runbook 4장 에이전트 서버 변수 표에 한 행(권장 90, 수동 정리는 세션 탭, "켜기 전에 세션 탭에서 대상 확인"), 1장 표 `sessions/` 행에 "보관 기간 정리도".

### #12 답 평가 — M, sonnet (2·10 병합 뒤)
- 결정: 저장 `<NFS>/agent/feedback/<YYYY-MM-DD>-<관문 인스턴스>.jsonl`(관문 소유, `audit/`와 같은 권한 700). 줄 `{at, subject, profile, id, rating: "up"|"down", comment?, question?, answer?}`(발췌 200자). 보관 400일. `src/gateway/audit.ts`의 `createAudit`/`readAudit`/`pruneAudit`를 폴더만 바꿔 재사용(줄 타입만 제네릭). 답 식별은 발췌로(`shortcut: 메시지 id가 없어 발췌로 식별하고 눌렀던 표시는 새로고침하면 사라진다, 필요하면 Pi 메시지 timestamp를 toChat에 살리기`).
- API: `POST /v1/sessions/:profile/:id/feedback` `{rating, comment?(≤200), question?(≤200), answer?(≤200)}` → 204(`Ops.feedback(ctx, a)`, `loadSession(canUse)` 뒤 기록, MCP에는 노출 안 함). `GET /v1/admin/feedback?from&to&rating&limit`(관리자, `dayRange(…, 30, 366)`, 응답 `{entries, truncated}` 최신순). `main.ts`의 일일 정리에 `pruneAudit(feedbackDir, now, 400)`, `paths.ts`에 `feedbackDir`.
- UI: 채팅 답마다 좋아요/싫어요 버튼(`icons.tsx`에 `up`·`down`, 복사 버튼과 같은 줄, 새 `web/src/Feedback.tsx`). 싫어요는 한 줄 의견(선택) 뒤 전송. 누른 뒤 눌린 상태, 다시 누르면 바꿔 보냄. 관리자: `App.tsx` `VIEWS`에 `feedback: "답 평가"`("운영 현황" 그룹, `ICON`도), 새 `web/src/admin/Feedback.tsx`(기간·평가 필터, 표, 좋아요/싫어요 수 요약).
- 시험: `test/gateway/feedback.test.ts`(남의 세션 403, 기록·조회·필터, 길이 초과 400, 관리자 전용).
- 문서: runbook 1장 mkdir·chown 줄과 표에 `feedback/`, 11장 "감사 로그" 문단 뒤 "답 평가" 문단.

### #11 파일 첨부 — L, opus (1·6·3·12 병합 뒤)

| 정할 것 | 값 |
|---|---|
| 저장 위치 | `<NFS>/agent/sessions/<profile>/<id>/uploads/<이름>` |
| 쓰는 쪽 | 에이전트 서버(`sessions/`가 `agent` 소유) |
| 크기 | 파일당 5 MiB, 세션당 20개·합계 50 MiB |
| 종류 | 텍스트만(NUL 바이트가 있으면 415 "text files only") |
| 보관 | 세션과 함께 삭제. 개별 삭제·목록 API 없음 |
| 이름 | NFC 정규화 뒤 `[\p{L}\p{N}._-]` 밖은 `_`, 100자, 맨 앞 `.` 금지, Windows 장치 이름(`skills.ts`의 `DEVICE_RE`) 금지, 빈 결과는 `file`, 같은 이름은 덮어씀 |

- 경로 차단: 계정 격리는 `sessionDir`가 이미 `allowedRoots`에 있음. 컨테이너는 `specFor`에서 `uploads`를 `allowedRoots`에 넣고 읽기 전용 mount 추가(폴더가 있을 때만). 쓰기 전 `uploads`를 `lstat`해 실제 폴더가 아니면 409, 쓰기는 임시 파일 + rename(`shortcut: lstat과 쓰기 사이는 원자적이지 않다(wiki.ts와 같은 한계)`).
- 에이전트 서버: `POST /internal/sessions/:profile/:id/files` `{name, content(base64)}`, `bodyLimit` 8 MiB. `manager.upload(profile, id, name, data)`는 `use(profile, id, false, …)` 안(임대 보유자만). 이름 정리는 `src/shared/names.ts`의 `uploadName(raw)`. 응답 `{name, bytes}`.
- 관문: `POST /v1/sessions/:profile/:id/files`(같은 본문, 8 MiB), `Ops.upload`: `loadSession(canUse)` → `dispatch`, `req.auditEvent = "upload"`. 메시지 스키마에 `files?: string[]`(≤10). `openMessage`가 각 이름을 `uploadName`으로 재검증·`lstat`(일반 파일, 없으면 400) 뒤 메시지 끝에 `\n\n[첨부 파일]\n<절대 경로>` 줄들을 붙임. 에이전트 서버 본문에는 `files`를 넘기지 않음(구버전 거절 방지). MCP `send_message` 스키마는 그대로.
- 웹: 입력칸 첨부 버튼(여러 개), 칩 표시·삭제, 전송 시 `files`, 5 MiB 초과는 올리기 전에 막음. `web/src/history.ts`에서 `[첨부 파일]` 블록을 "첨부: 이름"으로(경로 숨김, 순수 함수 + 시험). 새 `web/src/Attach.tsx`.
- 시험: `test/agent-server/upload.test.ts`(이름 정리, 한도, NUL 거부, 심볼릭 링크 409, 세션 삭제 시 함께 삭제), `test/gateway/upload.test.ts`(남의 세션 403, 경로 첨부, 없는 파일 400, `../x` 무해화), `test/shared/names.test.ts`에 `uploadName`, `test/web/history.test.ts`에 표시 변환, 계약 시험 `test/contract/upload-pi.test.ts`(실제 Pi가 `read`로 읽고, 다른 세션 uploads는 막힘).
- 문서: runbook 11장 "SAML" 문단 앞 "파일 첨부"(한도·위치·보관), 1장 표 `sessions/` 행, 13장 "연결되는 폴더"에 uploads(읽기 전용).

### #5 백업·복구 장 — 문서만, sonnet (마지막)
- runbook 끝에 "18. 백업과 복구"(코드로 확인하며):
  - 대상: `auth/`(keys·users·model-servers·mcp-servers·limits), `profiles/`(models.json에 접속 키), `sessions/`(uploads 포함), `skill-library/`, `systems.json`, `lots/`, `bridge/`, `audit/`, `usage/`, `feedback/`.
  - 불필요: `servers/`, `LOCAL_RUN_DIR`, `runtime/`(재설치 가능, 단 `runtime/pi-packages` 등 공용 설치 폴더는 필요).
  - NFS 밖 비밀값: `INTERNAL_TOKEN`, `COOKIE_SECRET`(바뀌면 로그인이 풀리고 키 원문을 볼 수 없음), `BRIDGE_KEY`, `CONTAINER_*`.
  - 복구 순서: 모든 서비스 정지 → 폴더 복원 + 1장 소유·ACL 재적용 → 환경변수 → 런타임 확인 → 에이전트 서버 → 관문 → 확인(`/healthz`, 로그인, 서버 탭, 메시지 한 번).
  - 주의: 가동 중 복사는 스냅샷 권장, 복원된 `lease.json.*`은 TTL 30초 뒤 무시.
- 366행의 "`auth/` 백업" 언급에서 18장으로 연결.

## 3. 우선순위와 병렬 묶음

| 묶음 | 작업 (각자 worktree) | 공유 파일과 주의 |
|---|---|---|
| 1 | A #1 (sonnet) · B #2+#10 (sonnet) · C #9 (haiku) · D #8 (sonnet) · E #7 (opus) | admin.ts: A 프로파일 라우트 끝, D `/admin/servers`, E register 한 줄. runbook 11장은 B·C·E가 서로 다른 문단 위치 |
| 2 | F #3 (sonnet) · G #4 (sonnet) · H #6 (sonnet) · I #12 (sonnet) | Chat.tsx: F 입력칸, I `line()`. http.ts: F `registerWiki` 아래, I 메시지 라우트 아래. Profiles.tsx는 G 한 줄(A 뒤). paths.ts는 H·I 한 줄씩 |
| 3 | J #11 (opus) · K #5 (sonnet) | J는 묶음 2 전체 병합 뒤. K는 runbook 18장만 |

- 의존: #6은 #1 뒤. #3·#12는 #2+#10 뒤. #11은 1·6·3·12 뒤. #5는 7·11·12 뒤. #10의 429 문구는 #7과 문자열만 맞춤(`daily usage limit reached`).
- 병합 순서: 작은 것부터(C → A → D → B → E, G → H → F → I). 병합마다 `npm test`, typecheck, 웹 빌드.

## 4. 위험과 기본값

1. #7은 무른 한도(턴 종료 후 기록 + 60초 캐시). 정확한 차단은 별도 작업.
2. #7 읽기 비용: 월 파일이 커지면 60초마다 읽는 비용이 큼. `shortcut`으로 남기고 증분 읽기는 뒤로.
3. #6은 기본 꺼짐. `SESSION_RETENTION_DAYS=90`을 넣어야 지움. 켜는 순간 오래된 세션이 한꺼번에 지워지므로 문서에 "먼저 세션 탭에서 대상 확인".
4. #11 미확인: 5 MiB 로그를 Pi `read`가 자르는 방식, 컨테이너 읽기 전용 mount, 구형 세션(Pi 파일이 `sessionDir`에 직접 있음)에서 `uploads/` 하위 폴더 영향. 계약 시험으로 확인. 문제면 구형 세션 업로드는 422.
5. #11 관문과 에이전트 서버의 `NFS_ROOT` 경로가 같아야 함(4장이 이미 요구). 문서에 한 줄.
6. #2 Blob 다운로드가 CSP(`default-src 'self'`)에서 되는지 미확인. 막히면 `data:` URL로. 구현자가 화면에서 확인.
7. #1 순차 배포 중 구버전 서버는 404 → `failed`로 셈.
8. #12 질문·답 발췌 200자가 `feedback/`에 남음(관리자는 이미 모든 세션을 읽을 수 있어 새 노출은 아님).
