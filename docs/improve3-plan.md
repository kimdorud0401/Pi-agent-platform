# improve3 구현 계획 (A1~A3, B1~B3, B5, B6)

작성: Fable 5.2, 2026-11-20. 코드 읽기로만 확인했고 실행·화면 확인은 하지 않았다.

## 0. 코드에서 확인한 사실

| 사실 | 근거 | 영향 |
|---|---|---|
| 웹 전송은 409 busy를 받지 않는다. 실행 중에 또 보내면 줄을 서서 **두 번 실행**된다 | `src/agent-server/session-runner.ts:105` (409는 `noWait` 에이전트 호출만) | A2가 막을 것은 이중 실행 |
| 기록 조회(GET messages)도 실행 중인 턴 뒤에 줄을 선다 | `session-runner.ts:109-111`, `src/gateway/ops.ts:98-99` | 새로고침하면 기록 요청이 턴이 끝날 때까지 안 돌아온다. messages 응답에 `running`을 넣어도 소용없다 |
| 세션 목록은 소유 서버가 아닌 아무 서버가 meta.json으로 답한다 | `ops.ts` `listSessions`의 `dispatch(profile, null, …)` | 실행 중 표시는 세션 단위 호출(임대 소유 서버로 감)에서만 맞다 |
| 응답 헤더는 첫 이벤트나 15초 ping 때 나간다 | `src/agent-server/http.ts:120-128` | 그 전에 끊기면 브라우저는 `TypeError`를 받고 지금은 그대로 다시 보낸다(`web/src/chat-error.ts:21`). A2의 실제 구멍 |
| 설치된 문법 강조 도구는 없다 | `web/package.json` | B1은 의존성 하나를 넣는다 |
| CSP는 `style-src 'self' 'unsafe-inline'; script-src 'self'` | `src/gateway/http.ts:37` | 클래스 기반 강조는 CSP를 바꾸지 않는다 |
| 가짜 Pi 기록 항목은 `{role, content}`뿐 | `test/fixtures/fake-pi.mjs` | 시각·토큰 필드는 실제 Pi에서 확인 |
| `md.ts`는 `.ts`이고 시험이 직접 불러온다 | `test/web/markdown.test.ts` | `md.ts`에서 `.tsx`를 import하면 시험이 깨진다 |

## 1. 먼저 확인할 것 (실제 Pi)

1. 기록 항목에 `timestamp`와 assistant `usage`가 있는가 → B3
2. 턴 실행 중 `get_messages`가 바로 답하는가 → A1b(선택)
3. 마지막 턴을 지우는 RPC가 있는가 → B2 (없다고 보고 계획)

## 2. 공통 규칙

- 검증: `npm test`, `npm run typecheck`, 웹을 건드리면 `npm --prefix web run build`.
- 웹 로직은 순수 `.ts` 모듈로 빼고 `test/web/*.test.ts`에서 시험한다.
- `Chat.tsx`에는 호출 몇 줄만 둔다. `style.css`는 끝에 추가만 한다.

## 3. 항목별 결정

### A1 실행 중 표시 (M)
- 에이전트 서버: `SessionManager`에 `sending` 카운터(`send()` 시작 +1, `finally` -1)와 `running(profile,id)`. `GET /internal/sessions/:profile/:id` 응답에 `running`. meta.json에는 쓰지 않는다. `session-runner.ts`는 건드리지 않는다.
- 관문: `ops.status` = `loadSession(canUse)` + 소유 서버로 dispatch → `{ running }`. 라우트 `GET /v1/sessions/:profile/:id`. 임대를 잡거나 Pi를 띄우지 않는다. 필드가 없으면 false.
- 화면: 세션을 열면 status 먼저. running이면 기록 GET을 보내지 않고 "답을 생성하고 있습니다. 끝나면 대화가 나타납니다" + 입력 잠금 + 중단 버튼. 3초 `setTimeout` 연쇄 폴링, false가 되면 기록 한 번 로드, 연속 3회 실패면 오류와 "대화 다시 불러오기". 상태 이름 `remote`, 잠금은 `busy || remote`.
- 하지 않음: 실시간 스트림 이어받기, 세션 목록 배지.
- 시험: `test/agent-server/running.test.ts`, `test/gateway/status.test.ts`(403/404/전달/필드 없음=false).

### A2 다시 시도 이중 실행 방지 (M)
- 선택: 보내기 전 서버 상태 확인(클라이언트). 멱등 키는 쓰지 않는다(재시작·임대 이동 뒤 기억 필요, 구버전 서버가 모르는 본문 필드 거부).
- `chatErr` action을 `"check" | null`로. `recover(mayResend)`: status → running이면 A1 대기, 아니면 기록을 불러 `web/src/retry.ts`의 `afterFailure(server, sent, usersBefore, prevLastUser)` → `delivered | resend | unsure`.
  - 사용자 줄 수 증가 → delivered. 안 늘었고 마지막 사용자 줄 ≠ 보낸 글 → resend. 마지막 = 보낸 글이고 직전은 달랐음 → delivered(요약으로 줄 수 감소). 그 밖 → unsure.
  - delivered: 서버 기록 표시. resend: mayResend면 재전송, 아니면 "다시 시도" 버튼. unsure: 기록 표시 + 글·첨부를 입력창에 되돌림 + "전송 여부를 확인할 수 없습니다. 대화를 확인한 뒤 필요하면 다시 보내세요".
  - 실패 직후 `recover(false)` 자동 1회. 자동 재전송 없음. 버튼은 `recover(true)`.
  - 확인 전(`unsynced`) 새로 보내면 기록을 먼저 불러오고 실패하면 보내지 않는다.
- 오류별: fetch 실패·중간 끊김·502 연결 끊김·504·503·409·502 no answer/failed to start → check. 502 run aborted, 429, 413, 404 → 없음.
- 시험: `test/web/retry.test.ts`, `test/web/chat-error.test.ts` 갱신.

### A3 자동 스크롤 (S)
- `.lines`에서 `scrollHeight - scrollTop - clientHeight <= 80`이면 바닥. 바닥이면 따라가고 아니면 "새 내용 ↓" 버튼. 내가 보낼 때·처음 로드 때는 항상 아래로.
- `web/src/scroll.ts`의 `nearBottom(el, px=80)`. 시험 `test/web/scroll.test.ts`.

### B1 코드 복사·문법 강조 (S~M)
- `md.ts`의 `Pre`가 코드 블록을 `div.code`로 감싸고 글자 버튼 "복사"(createElement, `.tsx` import 금지). 클립보드 로직은 `web/src/clipboard.ts`의 `copyText`로 빼고 `CopyBtn.tsx`도 사용.
- `block()`의 글자 추출을 재귀로(강조 뒤 span 자식).
- `rehype-highlight` 7.x 버전 고정, `detect:false`, `plainText:["svg","mermaid"]`. 색은 `style.css`에 `.hljs-*` 규칙을 기존 토큰으로. CSP 변경 없음.
- 확인: `test/web/no-external.test.ts` 통과, gzip 60KB 넘게 늘면 언어 10개만 등록.
- 시험: `test/web/diagram.test.ts` 갱신, 새 `test/web/code-block.test.ts`.

### B2 고쳐 다시 보내기·다시 생성 (S, 범위 축소)
- 진짜 되돌리기는 하지 않는다(Pi 세션 선형, fork 비쌈).
- 마지막 사용자 메시지 연필 버튼: 글을 입력창에 채움, **새 메시지로** 나감. 마지막 답 "다시 답변 받기": 마지막 질문을 새 턴으로 재전송. 이전 질문·답은 대화에 남는다고 title에 적는다. `busy || remote`이면 숨김.
- `history.ts`에 `splitAttach(text)`(`attachNote`의 반대). 첨부는 같은 화면의 `lastMsg`와 글이 같을 때만 다시 붙인다.
- 시험: `test/web/history.test.ts`에 `splitAttach` 왕복.

### B3 메시지 시각·턴별 토큰 (S~M)
- 지난 대화: Pi 항목의 `timestamp`·assistant `usage`를 있으면 읽음. `Line`에 `at?`, `usage?:{input,output}`(값 있을 때만 키). input = input+cacheRead+cacheWrite, 턴 합산을 마지막 답 줄에.
- 방금 답: `src/agent-server/http.ts`의 done 이벤트에 `usage`를 더함(있을 때만). 시각은 `Date.now()`. 비용은 보내지 않음.
- 표시: `14:32 · 입력 12.3k · 출력 850`. 오늘이면 `HH:mm`, 아니면 `M/D HH:mm`, title에 전체. `web/src/stamp.ts`(`fmtAt`, `fmtTokens`), `web/src/MsgMeta.tsx`. 내보내기는 그대로.
- 시험: `test/web/stamp.test.ts`, `test/web/history.test.ts`, 에이전트 서버 done usage 시험.

### B5 끌어다 놓기·붙여넣기 (S)
- `AttachButton`의 `pick`을 훅 `useAttach`로 올려 버튼·drop·paste가 공유. drop은 `section.chat`(파일일 때만 preventDefault, 강조 클래스), paste는 `clipboardData.files.length > 0`일 때만. `busy || remote`이면 받지 않음.
- 한도 사전 검사 `web/src/attach-limit.ts`의 `takeFiles(list, have)`. 시험 `test/web/attach.test.ts`.

### B6 쓰다 만 글 보존 (S)
- `sessionStorage`, 키 `draft:<profile>/<id>`. `web/src/draft.ts`의 `loadDraft`/`saveDraft`(빈 글이면 삭제, try/catch). 첨부는 저장 안 함.
- 시험 `test/web/draft.test.ts`.

## 4. 작업 묶음과 순서

| 묶음 | 작업 | 항목 | 모델 | `Chat.tsx`에서 건드리는 곳 |
|---|---|---|---|---|
| 1 | W1 | A1 + A2 | Opus 5.5 | 기록 불러오기 효과, `send`, 오류 줄 |
| 1 | W2 | B1 | Sonnet 5.5 | 없음 |
| 2 | W3 | A3 + B5 + B6 | Sonnet 5.5 | 스크롤 효과, 바깥 JSX, `input` 상태 |
| 2 | W4 | B3 + B2 | Sonnet 5.5 | `line()`, `onEvent` done, `Line` 타입 |

순서: 묶음 1(W1 ‖ W2) → main 반영 → 묶음 2(W3 ‖ W4), W3 먼저 합치고 W4가 맞춘다.

## 위험

- A1만으로는 실행 중 새로고침 시 이전 대화가 턴이 끝날 때까지 안 보인다(A1b가 되어야 보임).
- A2에는 확인과 재전송 사이 짧은 경합이 남는다(코드에 shortcut 주석).
