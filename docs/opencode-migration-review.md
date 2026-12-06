# Pi를 opencode로 바꿀 때의 작업 범위 (검토 기록)

날짜: 2026-12-06. 상태: 참고용 검토. 결정된 것은 없습니다.

이 문서는 "Pi 대신 opencode를 쓰게 되면 무엇을 바꿔야 하는가"를 조사한 기록입니다. 저장소 코드와 opencode 문서(`https://opencode.ai/docs/`, 당시 V2)를 읽고 썼습니다. opencode를 설치하거나 실행하지 않았으므로, 아래의 opencode 동작은 모두 문서나 소스 일부에서 읽은 것입니다. 크기는 코드를 써 보지 않은 어림입니다(S 하루 이내, M 며칠, L 한 주 이상).

## 결론

- 전부 갈아타면 한 사람 기준 2~3개월 규모입니다(어림).
- 경로 차단과 구독 로그인은 같은 수준으로 옮겨질지 문서만으로는 알 수 없습니다.
- 하게 된다면 Pi를 두고 opencode 프로파일을 옆에 추가하는 방식을 권합니다. 구독 없이, 읽기 전용 도구부터 시작해 경로 차단 계약 시험을 통과한 뒤 넓힙니다.
- 진행하기로 하면 맨 아래 "실제로 띄워 봐야 아는 것"부터 확인합니다.

## 먼저 알아 둘 것

1. **평가한 것은 opencode V2입니다.** npm 패키지는 `@opencode/cli`(조사 당시 2.4.5, MIT), 저장소는 `github.com/anomalyco/opencode`입니다. V1의 `auth.json`, `permission` 객체, `tool.execute.before`는 V2에서 SQLite 저장, `permissions` 배열, `ctx.tool.hook("execute.before")`로 바뀌었습니다.
2. **opencode의 HTTP API는 문서가 스스로 실험적이라고 적습니다.** 경로 166개 중 70개가 `/api/experimental/*`입니다. 끝날 때까지 기다리기, 끊기지 않는 사건 기록, 세션 내보내기·가져오기, 사용량 통계가 여기에 있습니다. 그래서 표준 입출력 방식(`opencode acp`)을 기준으로 판정했습니다.
3. **관문은 Pi의 세션 파일을 직접 읽지 않습니다.** 기록 보기는 살아 있는 Pi에 `get_messages`를 보내고(`src/agent-server/pi-adapter.ts`), 사용량은 `get_session_stats`의 차이를 플랫폼의 기록으로 적습니다. 그래서 세션 형식 문제는 파서가 아니라 저장 위치와 이어받기 문제입니다. 다만 Pi 메시지 객체가 공개 응답 `GET /v1/sessions/:profile/:id/messages`로 그대로 나가고, 화면 두 벌(`web/src/history.ts`, `desktop/web/src/history.ts`)이 그 모양을 해석합니다.
4. **어댑터 경계는 있지만 얇습니다.** 경계는 `AgentAdapter.start(spec) → AgentHandle`(`src/agent-server/adapter.ts`)이고 세션 관리자는 `cfg.adapters[profile.agent]`로 고릅니다. 새는 곳: `StartSpec`의 `cliPath`·`agentDir`·`guardPath`·`toolPath`, `pi-adapter.ts`의 오류 클래스를 가져다 쓰는 파일 5곳, `"pi"`만 받는 `profile.agent`(`src/shared/profile.ts`).

## Pi에 묶인 곳

| # | 묶임 | 어디 | 의존하는 것 |
|---|---|---|---|
| A1 | 프로세스와 RPC | `src/agent-server/pi-adapter.ts`, `jsonl-process.ts`, `adapter.ts` (547줄) | CLI 인자, 환경 변수, RPC 명령과 사건 |
| A2 | 경로 차단 | `path-guard.ts`, `confinement.ts`, `session-start.ts`의 허용 폴더 계산 (약 450줄) | Pi 확장 API(`tool_call`에서 차단), Pi 도구 이름과 인자, Pi의 경로 해석 규칙 |
| A3 | 서버 쪽 도구 | `code-tool.ts`, `script-tool.ts`, `pi-adapter.ts` 일부 | Pi 확장의 도구 등록과 `extension_ui_request` |
| A4 | 세션 준비 | `session-start.ts` | `agent/` 폴더 복사, `SYSTEM.md`·`APPEND_SYSTEM.md`, 런타임의 `cli.js` 경로 |
| A5 | 실행기·관리자·컨테이너 | `session-runner.ts`, `session-manager.ts`, `container.ts` (1083줄, 대부분 Pi와 무관) | 세션마다 프로세스 하나라는 전제, 컨테이너 안의 `node cli.js` |
| A6 | 구독 중계 | `subscription-inject.ts`, `subscription-relay.ts`, `src/shared/subscription.ts` | Pi의 `models.json`·`auth.json`에 가짜 토큰을 넣음. 요청 모양은 Pi가 만듦 |
| A7 | 구독 로그인 | `src/gateway/subscription-pi.ts` 외 4개 (571줄) | 설치된 Pi의 내부 모듈(`@earendil-works/pi-ai`)을 불러 OAuth 로그인·갱신과 모델 목록을 씀 |
| A8 | 모델 등록부 | `model-servers.ts`, `pi-providers.ts`, `pi-literal.ts`, `src/shared/models.ts` | Pi `models.json` 형식, 값 해석과 이스케이프 규칙, 내장 제공자 이름 |
| A9 | MCP 설정 | `mcp-registry.ts` | Pi `agent/mcp.json`, `--tools mcp__<server>__*` |
| A10 | 설정·프롬프트·명령·확장·스킬 | `pi-settings.ts`, `prompts.ts`, `commands.ts`, `extensions.ts`, `skills.ts`, `admin.ts` | Pi `settings.json` 키, 프롬프트 파일, `agent/skills/<이름>/SKILL.md` |
| A11 | 프로파일 형식·런타임 목록 | `src/shared/profile.ts`, `/v1/admin/runtimes` | `agent: "pi"` 고정, `runtimeVersion`, `pi*` 필드, 버전 분기(src 9, web 7, desktop/web 7개 파일) |
| A12 | lot 위키 | `src/log-structurer/wiki.ts` 외 | `piAdapter`를 직접 씀, Pi 오류 문구 판별 |
| A13 | 서브에이전트 확장 | `extensions/subagent/` (1809줄) | Pi 패키지 4개, 자식 Pi 프로세스 |
| A14 | 설치·배포 | `tools/pi-runtime/`, `tools/single-node.mjs`, `desktop/lib/pi-*.mjs`, `desktop/scripts/dist.mjs` | npm으로 Pi를 `runtime/pi/<버전>`에 설치, `cli.js`로 설치 판정 |
| A15 | 화면 | `web/src`, `desktop/web/src` | Pi 문구가 든 파일 34개, Pi 버전 화면, 프로파일 폼, 기록 해석 |
| A16 | 시험 | `test/` | 실제 Pi로 도는 계약 시험 14개, Pi를 언급하는 시험 72개 |
| A17 | 문서 | `docs/` | Pi를 언급하는 문서 66개 |

Pi를 모르는 곳: `src/messenger-bridge`, `src/review-bridge`, `examples/`(타입의 `filesDir?: "pi"`뿐), `skills/code-review`.

A1이 의존하는 것:
- CLI 인자: `--mode rpc --session-dir --session-id --tools --model --no-approve --no-context-files --no-extensions --no-mcp -e`
- 환경 변수: `PI_CODING_AGENT_DIR`, `PI_OFFLINE`, `PI_SKIP_VERSION_CHECK`, `PI_TELEMETRY`
- RPC 명령: `get_state`, `prompt`, `abort`, `get_messages`, `get_last_assistant_text`, `new_session`, `set_model`, `get_available_models`, `get_session_stats`
- 사건: `message_update/text_delta`, `tool_execution_start/end`, `message_end`, `agent_settled`, `extension_ui_request`

## opencode의 대응 기능 (문서에서 읽은 것)

**화면 없는 실행**
- `opencode acp`: 표준 입출력의 줄 단위 JSON-RPC(ACP v1). 자기만 쓰는 서버를 안에 띄우고 네트워크 포트를 열지 않습니다. 세션 만들기·불러오기·이어 하기·취소가 있고, 세션을 만들 때 작업 폴더, 추가 폴더, MCP 서버를 넘길 수 있습니다. 권한 요청에는 한 번, 항상, 거절로 답합니다. 응답에 토큰 사용량이 옵니다.
- `opencode serve`: HTTP와 SSE. 세션별 `permissions`를 줄 수 있지만, 사건 흐름은 느리면 끊기고 끊긴 동안의 사건을 잃습니다.
- `opencode run`: 한 번 실행. CLI는 기본으로 공유 백그라운드 서비스를 찾거나 띄우므로 따로 쓰려면 `--standalone`, `serve`, `acp`를 씁니다.

**저장·설정·자격**
- 세션은 SQLite 파일 하나에 둡니다(`OPENCODE_DB`, `XDG_DATA_HOME`으로 위치 변경). 자격(API 키, OAuth 토큰)도 같은 DB에 있습니다.
- 설정은 `opencode.json`이고 전역, 프로젝트(작업 폴더에서 위로), `.opencode/`, 시스템(`/etc/opencode`, `%ProgramData%\opencode`) 순으로 읽습니다. 시스템 설정은 사용자와 프로젝트가 덮어쓸 수 없습니다.
- 사내 OpenAI 호환 서버는 `providers.<id>`에 `baseURL`, 헤더, 모델을 적어 등록합니다.
- ChatGPT 구독은 OpenAI 제공자의 로그인으로 됩니다. Claude 구독은 Claude Code를 따로 설치해 그것이 모델을 부르는 방식(Claude Agent)입니다.

**권한·플러그인·도구**
- 권한은 `permissions` 배열(`action`, `resource`, `effect: allow/deny/ask`)이고 **기본은 전부 허용**입니다.
- 정책(`policies`)으로 도구, 제공자, MCP, 스킬, 플러그인 사용을 막을 수 있고, 시스템 설정의 정책은 풀 수 없습니다.
- 플러그인의 `execute.before` 훅에서 예외를 던지면 도구 호출이 실행 전에 거절됩니다(소스에서 확인).
- 사용자 정의 도구, MCP(로컬과 원격), 스킬(`SKILL.md`), 명령(`.opencode/commands/*.md`), 에이전트(`.opencode/agents/*.md`), 지시문 파일(`AGENTS.md`)을 지원합니다.
- 설정 폴더가 바뀌면 자동으로 다시 읽고, `.opencode/plugins/`의 파일은 자동으로 실립니다.
- 서브에이전트는 부모의 권한을 물려받지 않고 자기 권한을 씁니다.

**운영**
- 자동 업데이트는 설정 `"update": "disable"`로 끕니다.
- 모델 목록을 `models.dev`에서 받습니다. 끄는 스위치는 문서에 없고, 소스에는 빌드에 든 목록과 실패 시 로그만 남기는 처리가 있습니다.
- 배포 형태는 운영체제별 실행 파일입니다(Node로 돌리는 스크립트가 아님). Windows용 단독 실행 파일이 있습니다.
- 여러 버전을 나란히 두는 기능은 문서에 없습니다.

## 묶임별 판정

기준은 **세션마다 `opencode acp` 프로세스 하나**입니다. 지금 구조(줄 단위 JSON, 프로세스 종료, 세션별 설정, 가짜 토큰)가 모두 이 전제 위에 있습니다.

| # | 판정 | 할 일 | 크기 |
|---|---|---|---|
| A1 | 어댑터만 새로 씀 | ACP 어댑터. 권한 요청에는 "한 번"이나 "거절"로만 답함("항상"은 승인이 저장됨) | M |
| A2 | **다시 설계** | 플러그인 훅과 시스템 정책으로 다시 만듦. 아래 대조표 | L |
| A3 | 다시 설계(더 단순해짐) | 에이전트 서버가 세션별 HTTP MCP 서버를 열어 도구를 줌 | M |
| A4 | 다시 설계 | 세션별 설정 폴더(`opencode.json`, 에이전트, 스킬, 명령, 플러그인) | M |
| A5 | 대부분 그대로 | 오류 클래스를 경계로 옮김. 컨테이너 이미지를 실행 파일에 맞춤 | S~M |
| A6 | **대응 기능이 다름** | 요청 경로·헤더·압축이 Pi와 같은지 모름. Claude 구독은 Claude Code가 호출 | L, 불확실 |
| A7 | **대응 기능 없음** | 관문이 쓰던 OAuth 구현이 사라짐. 직접 짜거나, 로그인 용도로 Pi를 남기거나, opencode를 로그인 도우미로 띄움 | L |
| A8 | 어댑터만 새로 씀 | `models.json` 쓰기를 `opencode.json`의 `providers` 쓰기로 | M |
| A9 | 어댑터만 새로 씀 | `mcp.json`을 `mcp.servers`로. 도구 이름 규칙이 다름 | M |
| A10 | 일부 다시 설계 | 설정 키가 일대일이 아님. 프롬프트는 에이전트 `system`과 `instructions`로. 스킬은 거의 그대로 | S~M씩 |
| A11 | 그대로 + 넓은 손질 | `agent: "pi" \| "opencode"`, 버전 분기 23개 파일 | M |
| A12 | 어댑터 + 일부 다시 | 쓰기를 `.md`로 제한하는 것은 A2에 의존 | M |
| A13 | 버리고 대체 | 내장 서브에이전트와 `agents/*.md`로 | M |
| A14 | 다시 설계 | npm 설치를 실행 파일 받기로. 설치 파일의 검증을 다시 짬 | M~L |
| A15 | 다시 설계(두 벌) | 버전 화면, 프로파일 폼, 기록 해석 | L |
| A16 | 다시 씀 | 계약 시험, 가짜 에이전트, 기대값 | L |
| A17 | 다시 씀 | 운영 문서와 주의사항 문서 | M~L |

### 경로 차단 대조표

| 지금 가드가 하는 일 | opencode 수단 | 판정 |
|---|---|---|
| 도구 호출 전 차단 | `execute.before`에서 예외 | 됨 |
| 세션마다 다른 허용 폴더 | 세션마다 프로세스이면 플러그인이 환경 변수를 읽음 | 됨 |
| 심볼릭 링크를 풀어 비교 | 플러그인 안에서 지금 코드를 씀. 내장 권한은 확인 못 함 | 플러그인으로 됨 |
| 쓰기는 `.md`만, 점 폴더 금지 | 권한 패턴으로는 표현 못 함 | 플러그인으로만 |
| 셸 명령 글 검사 | 내장 검사는 "최선 노력". 훅에서 지금 검사를 다시 돌림 | 다시 맞춰야 함 |
| 도구별 인자 지식 | opencode 도구의 인자 이름이 다름(`patch`는 경로가 본문 안) | 다시 씀 |
| 가드 없이는 시작 안 함 | 플러그인이 안 실리면 차단 없이 돎. 준비 신호 확인과 시스템 정책이 필요 | 추가 설계 |
| 프로젝트 설정·확장 자동 적재 끄기 | 아래 | **가장 큰 구멍, 실측 필요** |
| 자식 에이전트도 같은 가드 | 훅이 자식 세션에도 걸릴 것으로 추정 | 실측 필요 |

가장 큰 구멍인 까닭: opencode는 작업 폴더에서 위로 `.opencode/`(설정, 플러그인, 에이전트, 명령, 스킬)를 읽고, 바뀌면 다시 읽습니다. 세션의 작업 폴더는 쓰기가 되므로, 에이전트가 `.opencode/plugins/x.ts`나 `opencode.json`을 써서 권한을 넓히거나 코드를 실행할 수 있을 것으로 보입니다(추정). 막는 수단은 시스템 정책(플러그인 허용 목록, `.opencode/` 쓰기 거절)과 플러그인 훅입니다. `OPENCODE_DISABLE_PROJECT_CONFIG`는 문서상 `AGENTS.md` 탐색만 끕니다.

### 서버 하나가 여러 세션을 맡는 방식

`opencode serve` 하나로 세션을 나누면 프로세스 수는 줄지만 격리가 약해지고 다음을 다시 설계해야 합니다(추정): 임대를 잃었을 때의 중단, 세션별 가짜 토큰(자격이 DB 하나에 섞임), 프로파일별 설정, 세션별 컨테이너, 사건 유실.

## 작업 덩어리

| 덩어리 | 포함 | 판정 | 크기(어림) |
|---|---|---|---|
| ① 실행 어댑터와 경계 정리 | A1, A5, A12, A11 일부 | 새로 씀 | 1~2주 |
| ② 경로 차단 | A2, A13의 권한 | 다시 설계 | 2주 이상(보안 검증 포함) |
| ③ 세션 준비와 서버 쪽 도구 | A3, A4 | 다시 설계 | 약 1주 |
| ④ 관문 설정 생성 | A8, A9, A10 | 일부 다시 설계 | 1~2주 |
| ⑤ 구독(중계와 로그인) | A6, A7 | 대응 기능이 다르거나 없음 | 불확실 |
| ⑥ 설치·데스크탑·컨테이너 이미지 | A14, A5의 컨테이너 | 다시 설계 | 1~2주 |
| ⑦ 화면 두 벌과 공개 응답 모양 | A15 | 다시 설계 | 1~2주 |
| ⑧ 시험과 문서 | A16, A17 | 다시 씀 | 2주 이상 |

구독을 opencode 프로파일에서 빼면 ⑤는 없어집니다.

## 가장 위험한 세 가지

1. **경로 차단을 같은 강도로 만들 수 있는가.** 호출 전 거절은 됩니다. 위험은 그 밖입니다: 기본이 전부 허용, 작업 폴더의 설정과 플러그인을 자동으로 읽음, 플러그인이 안 실리면 차단 없이 돎, 셸 검사는 최선 노력, 서브에이전트는 부모 권한을 물려받지 않음. `test/`의 경로 차단 계약 시험 수준을 opencode로 통과시키기 전에는 같은 강도라고 말할 수 없습니다.
2. **구독 토큰 중계.** 지금은 Pi가 구독 모양의 요청을 만들고 중계는 토큰만 바꿔 끼웁니다. opencode에서 Claude 구독은 Claude Code가 호출하므로 에이전트 서버와 컨테이너마다 Claude Code를 설치하고 관리해야 합니다. 관문의 로그인 코드는 Pi 내부 모듈에 묶여 있어, 전부 갈아타도 Pi를 지울 수 없습니다. "토큰은 중계 뒤에 둔다"(ADR 0007)를 지킬 수 있는지는 문서로 판단할 수 없습니다.
3. **세션 저장과 기존 기록.** Pi는 세션을 공유 저장소의 파일로 두어 다른 에이전트 서버가 이어받습니다. opencode는 SQLite 파일 하나에 세션과 자격을 함께 둡니다. DB를 공유 저장소에 두면 잠금 문제가 예상되고(추정), 로컬에 두면 서버를 옮길 때 실험적인 내보내기·가져오기에 기대야 합니다. 기존 Pi 대화를 옮기는 도구는 없습니다. 공개 응답 `messages`의 모양이 바뀌어 화면 두 벌과 API를 쓰는 바깥 프로그램이 함께 영향을 받습니다.

## 함께 두기와 전부 갈아타기

| | 프로파일별로 함께 두기 | 전부 갈아타기 |
|---|---|---|
| 구조 | `profile.agent`에 `"opencode"`를 더함(고르는 자리는 이미 있음) | Pi 어댑터, 가드, 확장, 설치기를 지움 |
| 기존 대화 | 그대로 Pi로 열림 | 변환기를 짜거나 버림 |
| 구독 | Pi 프로파일에만 둠 | ⑤를 반드시 풀어야 하고, 안 풀리면 기능을 잃음 |
| 관문 | 설정 생성이 두 갈래 | 한 갈래 |
| 화면 | 두 종류를 두 벌에, 사실상 네 번 고침 | 한 번 바꾸면 끝 |
| 시험·문서 | 두 묶음을 계속 유지 | 한 묶음 |
| 위험 | 낮음 | 높음 |
| 비용 | 처음은 작고 유지비가 계속 듦 | 처음이 크고 유지비가 줆 |

## 실제로 띄워 봐야 아는 것

1. 프로젝트 설정 자동 적재를 완전히 끌 수 있는가. 시스템 정책으로 `.opencode/` 쓰기를 막으면 충분한가.
2. `execute.before` 훅이 모든 도구(패치, 백그라운드 셸, 코드 모드, MCP 도구, 자식 세션)에 걸리는가. 훅이 받는 인자 이름은 무엇인가.
3. 내장 권한의 경로 비교가 심볼릭 링크를 푸는가. Windows의 드라이브 문자와 UNC를 어떻게 다루는가.
4. 바깥 폴더 거절과 세션별 추가 폴더 조합이 플러그인 없이도 바닥이 되는가.
5. ACP에서 권한 요청에 답하지 않으면 어떻게 되는가. 세션별 권한을 ACP로 넘길 수 있는가.
6. `opencode acp`의 내부 서버가 같은 프로세스인가. 종료하면 서버와 DB 잠금까지 끝나는가.
7. ACP의 종료 사유 값, 중단 뒤 정착 시점, 사용량에 캐시 토큰이 들어오는가.
8. 환경 변수로 세션별 격리(설정, 데이터, DB)가 되는가. Windows의 기본 데이터 경로는 어디인가.
9. SQLite DB를 공유 저장소의 세션 폴더에 두고 다른 서버가 이어받아도 되는가. 내보내기·가져오기에 손실이 없는가.
10. 오프라인에서 시작되는가. 모델 목록 가져오기 실패 때의 동작과 그 밖의 외부 호출.
11. 구독: OpenAI 제공자에 중계 주소와 가짜 자격을 줬을 때의 요청 모양. Claude Agent에 중계 주소와 토큰을 줬을 때 Claude Code가 보내는 요청. 읽기 전용 컨테이너에서 Claude Code가 도는가.
12. Windows에서 npm 설치가 되는가. 여러 버전이 같은 DB를 열 때 문제가 없는가.
13. 프로세스 시작 시간과 메모리(세션마다 내부 서버와 SQLite).
14. 사내 OpenAI 호환 서버에서 도구 호출과 스트리밍이 Pi와 같은 결과를 내는가.

## 확인하지 않은 것

- opencode 소스는 훅과 모델 목록 부분만 읽었습니다. 권한 평가 본문은 읽지 않았습니다.
- 저장소의 문서, 화면, 시험은 개수와 검색으로만 봤습니다.
- opencode의 버전과 문서 내용은 2026-12-06 기준입니다. 다시 볼 때는 문서를 새로 읽어야 합니다.
