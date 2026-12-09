# 자유 프로파일 주의사항

자유 프로파일은 세션을 가두는 제약이 하나도 없는 프로파일입니다. `profile.json`에 `"free": true`를 적고 에이전트 서버에 `ALLOW_FREE_PROFILES=1`을 주면, 그 프로파일의 세션은 경로 차단 없이 Pi의 모든 도구로 서버 계정 권한 그대로 돕니다.

설정 방법은 `docs/runbook.md` 19장 "자유 프로파일"과 `docs/ops-manual.html` 7.16절, 설계는 `docs/superpowers/specs/2026-11-30-free-profile-design.md`, 결정의 이유는 `docs/adr/0004-free-profile-runs-without-the-path-guard.md`에 있습니다. 이 문서는 운영에 올리기 전에 알아야 할 것만 모았습니다. 각 항목은 "무슨 일이 생길 수 있는지, 어떻게 알아차리는지, 어떻게 하는지" 순서로 적었습니다.

## 용어 풀이

| 용어 | 뜻 |
|---|---|
| 서버 계정 | 에이전트 서버를 실행하는 OS 계정입니다. 세션의 Pi도 이 계정으로 돕니다. |
| 경로 차단 | 세션의 읽기·쓰기 도구와 셸 명령 글이 허용된 폴더 밖으로 나가지 못하게 막는 Pi 확장(`src/agent-server/path-guard.ts`)입니다. 자유 프로파일의 세션에는 실리지 않습니다. |
| 배정 | 프로파일에 MCP 서버와 스크립트 묶음을 적어 두는 일입니다. 자유 프로파일도 배정한 것만 씁니다. |

## 받아들인 위험: 세션이 닿는 곳

- **서버 계정이 읽고 쓰는 모든 곳에 세션이 닿습니다.**
  - *무슨 일:* 자유 프로파일의 세션(그리고 그 세션이 띄우는 `extensions/subagent`의 자식 Pi)은 다음을 읽고 고칠 수 있습니다. 관문의 키 저장소와 사용자 정보(`<NFS>/agent/auth/`: `keys.json`, `users.json`, `model-servers.json`과 `mcp-servers.json`의 접속 키와 토큰, 구독 로그인의 `subscriptions.json`에 든 접근 토큰과 갱신용 토큰, 모든 프로파일의 비밀 환경 변수가 든 `profile-secrets.json`), 모든 프로파일의 설정과 모델 접속 키(`<NFS>/agent/profiles/`), 다른 사용자의 세션 대화와 첨부 파일(`<NFS>/agent/sessions/`), 실행 폴더(`LOCAL_RUN_DIR`, 접속 키가 든 프로파일 복사본), 스크립트 뿌리(`SCRIPT_ROOT`), 서버 설치 폴더(경로 차단 확장 자체 포함), lot 결과와 위키, 원본 로그(`LOG_ROOT`), 자료 라이브러리, 서버 계정이 읽을 수 있는 환경 파일(`INTERNAL_TOKEN`, `COOKIE_SECRET` 등). 셸로 네트워크와 호스트의 다른 프로그램에도 닿습니다. 키 저장소를 고치면 관리자 키를 스스로 만들 수 있고, 스크립트를 고치면 다른 프로파일의 세션이 그 스크립트를 부를 때 바뀐 내용이 돕니다.
  - *알아차리는 법:* 세션이 시작할 때마다 에이전트 서버 로그에 `session <프로파일>/<id> started as a free profile: no path guard, every tool`이 남습니다. 세션을 만들면 감사 로그에 `session_paths` 이벤트(`"free": "1"`)가 남습니다. 세션이 무엇을 읽고 고쳤는지는 대화 기록의 도구 호출로만 볼 수 있습니다.
  - *할 일:* 아래 "운영자가 할 일"을 따릅니다.
- **시스템 지시의 "읽기 전용"은 지켜지지 않습니다.**
  - *무슨 일:* 세션의 시스템 지시에는 지금처럼 lot 자료, 자료 라이브러리, 코드 폴더가 "읽기 전용"이라고 적힙니다. 자유 프로파일에서는 이것이 모델에 대한 안내일 뿐이고 막는 장치는 없습니다. 모델이 잘못 판단하면 lot 결과, 위키, 원본 로그를 고치거나 지울 수 있습니다.
  - *할 일:* 원본 로그와 위키를 따로 백업합니다(`docs/runbook.md`의 백업 절).
- **위키 실행은 갇힌 채로 돕니다.**
  - *무슨 일:* 로그 구조화 서비스가 띄우는 위키 실행은 시작 명세를 따로 만들므로, 위키 프로파일이 `"free": true`여도 경로 차단과 쓰기 제한을 그대로 받습니다. 의도한 동작입니다.

## 받아들인 위험: 세션을 만드는 길

- **웹, HTTP API, MCP, 메신저 연결 모두에서 만들 수 있습니다.**
  - *무슨 일:* 그 프로파일을 쓸 수 있는 키나 사용자는 웹 화면, `POST /v1/sessions`, MCP `create_session`, 메신저 연결 어디서든 자유 프로파일의 세션을 만듭니다. 다른 에이전트가 MCP로 이 관문을 부르는 경우에도 같습니다. MCP `create_session`은 지금처럼 작업 폴더를 받지 않지만 세션은 어디든 닿습니다.
  - *알아차리는 법:* 감사 로그의 `session_paths`(`"free": "1"`) 줄. MCP로 만든 것은 `route`가 `mcp`입니다.
  - *할 일:* 이 프로파일을 키와 사용자에게 줄 때 그 키가 어디에 쓰이는지(다른 에이전트, 메신저 연결) 확인합니다.
- **자유 프로파일로 바꾸기 전의 세션에는 감사 줄이 없습니다.**
  - *무슨 일:* 일반 프로파일을 자유 프로파일로 바꾸면, 이미 있는 세션은 다음 시작부터 갇히지 않지만 그 세션의 `free` 감사 줄은 없습니다. 프로파일을 바꾼 것은 관리 변경(`admin`)으로 남습니다.
  - *할 일:* 바꾸기 전에 관리 화면 **세션**에서 그 프로파일의 세션을 확인하고, 필요하면 지웁니다.

- **자유 프로파일을 일반으로 되돌려도 이미 떠 있는 Pi 프로세스는 풀린 채로 남습니다.**
  - *무슨 일:* 프로파일을 고치면 새로 뜨는 Pi 프로세스부터 적용됩니다. `"free"`를 끄고 저장해도, 그 전에 뜬 Pi 프로세스는 내려갈 때까지 경로 차단 없이 돕니다.
  - *할 일:* 저장한 뒤 편집 화면 머리의 **실행 중 세션에 바로 적용**을 누릅니다. 이 버튼은 쉬고 있는 Pi 프로세스만 내리므로, 답을 만드는 중인 세션은 그 답이 끝난 뒤 다시 누릅니다.

## 받아들인 위험: 일 나눠 맡기기의 자식 세션

- **자식 세션도 자유 프로파일의 세션입니다.**
  - *무슨 일:* 프로파일에 `"orchestrate": true`가 있고 에이전트 서버에 `ALLOW_ORCHESTRATION=1`(그리고 이 문서의 `ALLOW_FREE_PROFILES=1`)이 있으면, 세션이 `delegate` 도구로 같은 프로파일의 자식 세션을 만들어 돌립니다(`docs/runbook.md` 19장 "일 나눠 맡기기"). 자식도 경로 차단 없이 모든 도구로 서버 계정 권한 그대로 돕니다. 이 문서의 위험이 모두 그대로 적용되고, 오케스트레이터 하나가 동시에 여러 개(`ORCH_MAX_PARALLEL`, 기본 4)를 돌립니다.
  - *알아차리는 법:* 자식은 관문을 거치지 않고 에이전트 서버가 직접 만듭니다. 그래서 감사 로그에 `session_paths`(`"free": "1"`) 줄이 없습니다. 대신 에이전트 서버 로그에 자식마다 `delegate profile=<프로파일> parent=<부모 id> child=<자식 id> owner=<URL 인코딩한 소유자>` 한 줄이 남고, 자식이 시작할 때 `session <프로파일>/<id> started as a free profile: no path guard, every tool`도 남습니다. 세션 정보의 `parent`로 자식을 가려냅니다.
  - *할 일:* 자유 프로파일 세션의 감사를 볼 때 에이전트 서버 로그의 `delegate` 줄도 모읍니다. 이 기능이 필요 없으면 `ALLOW_ORCHESTRATION`을 지웁니다. 부모 세션을 지우면 자식 세션도 함께 지워집니다. 남은 위험은 `docs/orchestration-cautions.md`에 있습니다.

## 받아들인 위험: 데스크탑 앱이 붙이는 패키지

- **데스크탑 앱의 자유 프로파일에는 남의 패키지 superpowers가 기본으로 붙습니다. pi-subagents는 설치 파일에 들어 있지만 기본으로 꺼져 있습니다.**
  - *무슨 일:* 앱이 시작할 때 `profile.json`이 `free: true`인 프로파일의 `agent/settings.json` `packages`에 설치 폴더의 경로(기본은 superpowers 하나)를 적고 `piExtensions`를 한 번 켭니다(superpowers의 확장이 읽히려면 필요). 남의 확장과 지시문이 이 문서의 모든 권한(경로 차단 없음, 모든 도구)으로 돕고, Pi 내장 도구(`codemode`, `tool_search`)와 `agent/extensions`에 손으로 넣은 확장도 읽힙니다. 첫 요청 본문과 세션 시작 시간이 늘어납니다. pi-subagents를 켜는 것(표식 파일의 `"on": true`, `desktop/README.md`)은 사용자의 책임입니다. 플랫폼이 모르는 부모 턴이 생깁니다(`docs/subagent-cautions.md`). 서버로 운영하는 플랫폼과 다른 프로파일에는 적용되지 않습니다.
  - *범위:* 코드는 이름이 `free`인 프로파일 폴더만 보고(`profile.json`이 `free: true`여야 함), 그 프로파일이 나중에 자유 프로파일이 아니게 되어도 적힌 항목과 `piExtensions: true`는 남습니다.
  - *알아차리는 법·할 일·비용 수치:* `docs/desktop-app-cautions.md`와 `desktop/README.md`의 "기본 제공 패키지".
## 운영자가 할 일

- 단일 노드 실행기(`tools/single-node.mjs`)는 설정 파일에 `ALLOW_FREE_PROFILES=1`이 있으면 처음 켤 때 자유 프로파일 `free`를 `default`와 함께 만듭니다(`<NFS>/agent/profiles/`가 비어 있고 `<NFS>/agent/.default-profiles`가 없을 때만, runbook 16장). 그 설정을 켠 사람이 자유 프로파일을 받는 것이 아니면 켜기 전에 확인합니다. 모델은 아직 없는 `internal/unset`이라 모델을 고르기 전에는 Pi가 뜨지 못합니다. 세션을 열거나 메시지를 보내면 502 `agent failed to start`이고, 까닭은 에이전트 서버 로그의 `Model "internal/unset" not found`에만 있습니다(데스크탑 앱에서 확인, runbook 25장).
- 서버 계정의 OS 권한을 줄입니다. 관리자 권한(root, Administrators)으로 돌리지 않습니다. 스크립트 뿌리와 설치 폴더는 관리자 계정 소유로 두고 서버 계정에는 읽기와 실행만 줍니다. 서버 계정이 꼭 써야 하는 곳(`<NFS>/agent/`, `LOCAL_RUN_DIR`)은 막을 수 없다는 것을 받아들입니다.
- 이 프로파일은 믿을 수 있는 키와 사용자에게만 줍니다. 그 사람은 사실상 서버 계정을 쓰는 것과 같습니다.
- `ALLOW_FREE_PROFILES`는 에이전트 서버마다 읽습니다. 모든 서버에 같은 값을 줍니다. 값이 다르면 같은 세션이 어느 서버가 맡느냐에 따라 시작되거나 422로 거절됩니다.
- 쓰지 않으면 `ALLOW_FREE_PROFILES`를 지웁니다. 지우고 에이전트 서버를 다시 시작하면 자유 프로파일의 세션은 만들 때와 시작할 때 422 `free profiles are not allowed on this server (ALLOW_FREE_PROFILES)`로 거절되고, 이미 돌던 Pi 프로세스도 서버와 함께 내려갑니다.

## 확인한 것과 확인하지 않은 것

- 확인함(실제 Pi 1.5.2, `tools/pi-runtime/node_modules/@earendil-works/pi-coding-agent/package.json`의 버전): 자유 프로파일의 시작 인자로 띄운 Pi에서 `read`, `bash`, `powershell`, `edit`, `write`, `grep`, `find`, `ls`, `code_at`, `code_pr`, `run_script`가 모두 켜지고(확장 자동 로드를 켠 프로파일은 `codemode`, `tool_search`도), 경로 차단 확장과 그 환경 변수가 없습니다. 가짜 모델로 허용 밖 파일의 `read`와 `ls`가 성공했습니다(`test/contract/path-guard-pi.test.ts`).
- 확인함(임시 단일 노드 스택과 브라우저): 관리 화면의 자유 프로파일 체크 상자와 확인 문구(아니오로 취소, 예로 저장), 도구·추가 경로 칸 비활성, 채팅의 "자유" 표시와 작업 폴더 절대 경로 입력, 금지 폴더를 작업 폴더로 잡은 세션 만들기, 감사 로그의 `session_paths`(`"free": "1"`) 줄.
- 확장 자동 로드를 끈 프로파일(`piExtensions: false`)에서는 `codemode`·`tool_search`가 MCP 화면에서 그것을 고른 경우에만 실립니다. 지금처럼 `mcpTools`를 따릅니다.
- 확인하지 않음: 실제 MCP 서버의 도구가 `--tools *`에서 모두 켜지는지(Pi 도움말의 "목록 항목이 `mcp__`로 시작하지 않으면 MCP 도구를 유지한다"에 기댐), 자식 Pi(`extensions/subagent`)를 실제로 띄워 경로 차단이 없는지(단위 시험만), 실제 모델로 돌린 세션, Linux와 여러 서버 구성, 셸 명령이 서버 밖 폴더를 고치는 경우, 실제 Pi로 띄운 자유 세션의 대화(모델 서버 없이 확인해 Pi 시작 인자와 도구 목록까지만 봄).
