# 3단계 설계: MCP 접점

상위 설계: `2026-11-17-agent-server-design.md` 10장("MCP: 관문의 `/mcp`(streamable HTTP). 위 API와 같은 처리기를 도구로 노출한다: 프로파일 목록, 세션 목록·생성·복사, 메시지 전송, 이력 조회"). 1·2단계 결과 위에서 3단계에 필요한 것만 정한다.

2026-11-25에 코드(커밋 `d19df15`)와 대조해 고쳤다. 바뀐 것: 세션 복사를 없애면서 `copy_session` 도구와 `create_session`의 `base` 입력이 빠져 **도구는 6개**다. `list_profiles`의 결과에는 채팅에서 고를 수 있는 모델 목록 `models`가 더해졌다(모델을 바꾸는 도구는 없다).

## 1. 목적과 범위

사람(MCP를 쓰는 사내 AI 도구)과 외부 시스템이 MCP로 같은 기능을 쓰게 한다. 상위 설계 1장의 "사람은 MCP 기반 대응 매뉴얼, 시스템도 MCP 기반 조치 방법"을 받는 접점이다.

- 포함: 관문의 `/mcp` 경로, 도구 6개(아래. 처음 설계는 `copy_session`을 포함한 7개), 인증키 인증, 감사 로그
- 제외: 관리자 기능(키·사용자·프로파일 관리)은 MCP로 열지 않는다. 쿠키 로그인은 MCP에 쓰지 않는다. MCP 리소스·프롬프트 기능, 서버→클라이언트 요청(sampling 등)
- 실패로 보는 것: MCP로 REST보다 넓은 권한을 얻음, 긴 응답 중 연결이 끊기면 같은 메시지가 두 번 처리됨, 관문 여러 대에서 MCP 세션이 특정 관문에 묶여 동작이 깨짐

## 2. 접근 방식

**[내 판단] 상태 없는 streamable HTTP.** 공식 TypeScript SDK(`@modelcontextprotocol/sdk`)의 streamable HTTP 서버를 세션 ID 없이(stateless) 쓴다. 요청마다 새 서버 인스턴스를 만들어 처리한다. 관문은 상태가 없어야 하고(상위 설계 4장) 여러 대로 띄우므로, MCP 세션을 관문 메모리에 두지 않는다.

버린 것: 상태 있는 MCP 세션(관문 고정 필요), REST를 다시 호출하는 별도 MCP 서비스(서비스가 하나 늘고 같은 검사를 두 번 구현).

**처리기 공유**: REST 경로의 몸통(권한 검사, 이름 검사, 담당 서버로 전달)을 함수로 빼서 REST와 MCP가 같은 함수를 부른다. MCP 쪽에 권한 규칙을 새로 쓰지 않는다.

## 3. 인증

`Authorization: Bearer <인증키>`만 받는다. 판단은 REST의 Bearer와 같다(키 권한, `users.json`에서 정지된 subject는 거부). 실패는 HTTP 401(MCP 요청 자체를 거부). 쿠키는 보지 않으므로 CSRF 검사도 필요 없다.

## 4. 도구

| 도구 | 입력 | 결과 | REST 대응 |
|---|---|---|---|
| `list_profiles` | 없음 | 프로파일 목록 `[{name, agent, model, models}]` | `GET /v1/profiles` |
| `list_sessions` | `profile`, `lot?` | 세션 목록 | `GET /v1/sessions` |
| `create_session` | `profile`, `lot?`, `name?` | 세션 정보 | `POST /v1/sessions` |
| `send_message` | `profile`, `id`, `message`, `timeoutSec?`(1~3600, 생략하면 600) | 최종 답변 `text`, 있으면 `structured` | `POST .../messages`(완료까지 대기) |
| `get_history` | `profile`, `id` | 대화 이력 | `GET .../messages` |
| `abort` | `profile`, `id` | 확인 | `POST .../abort` |

- **[내 판단]** 상위 설계 목록에 `abort`를 더한다. 긴 작업을 MCP 쪽에서 멈출 방법이 없으면 클라이언트가 연결을 끊는 수밖에 없는데, 연결을 끊어도 서버 작업은 계속되기 때문이다(1단계 동작). 세션 삭제는 MCP로 열지 않는다(되돌릴 수 없는 작업이라 REST·화면에만 둔다).
- 입력은 JSON Schema로 정의하고 REST와 같은 길이·형식 제한을 쓴다.
- 결과는 `content`에 사람이 읽을 글(JSON 문자열 또는 답변 본문), `structuredContent`에 같은 내용의 객체. 프로파일에 `responseSchema`가 있으면 `send_message`의 `structuredContent`가 그 검사를 통과한 값이다.
- 오류(403, 404, 409, 503, 504 등)는 MCP 도구 오류(`isError: true`)로 돌려주고 글에 상태와 이유를 적는다. 503·504는 "다시 시도" 안내를 붙인다.

## 5. 긴 응답

`send_message`는 답변이 끝날 때까지 기다린다(REST의 비스트림과 같음). 기다리는 동안:
- **[내 판단]** 클라이언트가 진행 토큰(progressToken)을 보냈으면 에이전트의 글 조각·도구 시작을 진행 알림(`notifications/progress`)으로 보낸다. 안 보냈으면 보내지 않는다. 구현은 알림을 250ms마다 묶어 보내고 쌓인 글의 마지막 2,000자만 담는다(답 전체는 결과에 온다)
- 연결이 끊겨도 서버 작업은 계속된다(1단계와 같음). 같은 메시지를 다시 보내지 않도록 결과는 `get_history`로 확인하라고 도구 설명에 적는다. **[바뀜, 2026-11-28 확인]** 에이전트가 부른 호출(`X-Agent-Call` 머리말)은 예외다: 연결이 끊기거나 취소되면 그 세션의 차례를 멈추고, 바쁜 세션에는 기다리지 않고 409로 답한다(`src/gateway/mcp.ts`, 도구 설명에도 적혀 있다)
- 재시도 규칙은 1단계 관문과 같다: 전달이 안 됐음이 확실할 때만 다른 서버로 다시 보낸다

## 6. 감사 로그

REST와 같은 한 줄 형식에 `route: "mcp"`, `tool: <이름>`, 검사를 통과한 `profile`·`id`·`lot`을 남긴다. 메시지 본문·키는 남기지 않는다.

## 7. 설정

추가 환경변수 없음. `/mcp`는 항상 켜진다(인증키가 있어야 쓸 수 있으므로). **[내 판단]** 끄는 설정이 필요해지면 그때 더한다.

## 8. 시험

- 공식 SDK 클라이언트로 관문 `/mcp`에 붙어 도구 목록 확인, 6개 도구를 가짜 Pi 스택에서 실행
- 권한: 키에 없는 프로파일 → 도구 오류(403), 정지된 subject → 401, 키 없음 → 401
- `send_message`: `responseSchema` 프로파일에서 `structuredContent`, 시간 초과 → 504 오류, 진행 토큰이 있으면 진행 알림 수신
- 관문 두 대: 요청마다 다른 관문으로 보내도 동작(상태 없음 확인)
- REST와 MCP가 같은 처리기를 쓰는지: 같은 입력에 같은 권한 결과
- 감사 로그에 메시지 본문·키가 없음
- 실제 Pi 계약 시험 1건: MCP로 세션 생성 → 메시지 → 이력

## 9. 구현자에게 맡기는 것

SDK 버전 선택(2주 이상 지난 안정판, 사내 미러 확인 필요. 지금은 `@modelcontextprotocol/sdk` 1.32.2로 고정), 처리기 추출 방식, 도구 설명 문구.

## 10. 미확인

- 사내 npm 미러에 `@modelcontextprotocol/sdk`가 있는지
- 사내에서 쓰는 MCP 클라이언트가 streamable HTTP와 진행 알림을 지원하는지
