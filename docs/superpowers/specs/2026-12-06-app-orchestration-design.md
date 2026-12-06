# 일 나눠 맡기기(오케스트레이션) 설계

날짜: 2026-12-06. 상태: 승인됨, 구현됨. 구현과 다른 곳은 코드에 맞춰 고쳤습니다. 기준 코드는 `src/agent-server/orchestration.ts`, `delegate-tool.ts`, `session-start.ts`, `session-manager.ts`, `session-runner.ts`, `confinement.ts`, `src/gateway/admin.ts`, `ops.ts`이고, 화면은 `desktop/web/src/Tasks.tsx`, `tasks.ts`, `Chat.tsx`, `Sessions.tsx`, `session-groups.ts`, `admin/Profiles.tsx`입니다. 남은 위험과 확인하지 않은 것은 `docs/orchestration-cautions.md`에 있습니다.

## 무엇을, 왜

자유 프로파일의 한 세션(오케스트레이터)이 큰 일을 태스크로 나누고, 태스크마다 같은 프로파일의 세션을 만들어 맡긴 뒤 결과를 모아 답합니다. 사용자는 맡긴 일들의 진행 상태와 결과를 화면에서 봅니다.

지금 있는 서브에이전트 확장(`extensions/subagent`)은 자식 Pi 프로세스를 띄울 뿐이라 화면에는 도구 호출 하나로만 보이고, 맡긴 일의 대화를 열어 볼 수 없습니다. 이 기능은 맡긴 일을 **실제 세션**으로 만듭니다.

데스크탑 앱에서 쓰려는 기능입니다. 서버 코드는 플랫폼(`src/`)에 들어가지만 기본은 꺼져 있고, 앱이 자기 서버를 띄울 때 켭니다. 화면은 앱 화면(`desktop/web`)에만 만듭니다.

## 목표와 목표가 아닌 것

- 목표: 에이전트가 도구 하나로 여러 태스크를 동시에 맡기고 결과를 받는다. 사용자는 태스크별 상태와 결과를 보고, 자식 세션을 열어 읽고, 하나씩 또는 전부 멈춘다.
- 목표가 아님: 자유 프로파일이 아닌 프로파일, 다른 프로파일의 세션에 맡기기, 자식이 다시 나눠 맡기기, 사람 승인 단계, 흐름을 화면에서 미리 그려 두기, 웹 화면, 여러 대 배치에서의 동작 보장.
- 하면 실패인 것: 설정을 켜지 않은 서버의 동작이 달라지는 것, 세션이 저절로 끝없이 불어나는 것, 오케스트레이터를 멈췄는데 자식이 계속 도는 것.

## 정해진 것 (소유자 결정)

| 번호 | 결정 |
|---|---|
| Q1 | 따로 시작 화면을 두지 않는다. 보통 채팅에서 에이전트가 도구로 일을 나눈다. 프로파일에 스위치를 둔다 |
| Q2 | 자식 세션은 보통 세션이다. 목록에서 부모 아래에 보이고, 열어 읽고, 끝난 뒤 이어서 말할 수 있다 |
| Q3 | 맡긴 일이 모두 끝날 때까지 그 턴이 기다렸다가 결과를 모은다. 맡긴 일들은 동시에 돈다. 태스크 하나의 제한은 30분 |
| Q4 | 동시에 4개, 오케스트레이터 하나당 모두 합쳐 20개, 한 단계만(자식은 나누지 못함). 숫자는 서버 설정으로 바꾼다 |
| Q5 | 자식은 부모와 같은 작업 폴더에서 일한다. 같은 파일의 동시 수정은 막지 않고 도구 설명과 문서로 알린다 |
| Q6 | 오케스트레이터를 멈추면 돌고 있는 자식도 멈춘다. 자식 하나만 멈출 수도 있다 |
| Q7 | 화면은 앱 화면에만 만든다(소유자: 데스크탑 앱에서만 필요) |
| Q8 (승인됨) | 서버는 "앱인지"를 가리지 않는다. 설정을 켠 플랫폼 서버에서도 동작하되 화면은 앱에만 있다 |

## 접근 방식

1. **관문의 `/mcp`를 프로파일에 MCP 서버로 등록**(이미 되는 길, `docs/runbook.md`의 "에이전트가 다른 세션에 묻기"). 서버 코드를 바꾸지 않아도 되지만 작업 폴더와 부모 표시를 줄 수 없고, 호출당 600초이며, 프로파일마다 키를 등록해야 합니다. 버림.
2. **관문에 오케스트레이션 엔진을 새로 만들기**(계획을 세우는 턴과 실행을 관문이 조율). 새 장치가 많고 Q1(보통 채팅에서 에이전트가 판단)과 맞지 않습니다. 버림.
3. **에이전트 서버가 처리하는 도구 `delegate`.** `code_at`, `run_script`와 같은 틀입니다. 에이전트 서버의 세션 관리자가 자식 세션을 직접 만들고(`create`), 태스크를 보내고(`send`), 멈춥니다. **채택.**

## 켜는 방법

- 서버 설정 `ALLOW_ORCHESTRATION=1`(에이전트 서버만 읽습니다). 정확히 `1`일 때만 켜집니다. 없으면 도구를 싣지 않습니다. `ALLOW_FREE_PROFILES=1`도 있어야 쓸모가 있습니다. 없으면 에이전트 서버가 시작할 때 로그에 `ALLOW_ORCHESTRATION=1 has no effect without ALLOW_FREE_PROFILES=1: only free profiles delegate`를 남깁니다.
- 숫자 설정은 `ALLOW_ORCHESTRATION=1`일 때만 읽고 검사합니다: `ORCH_MAX_PARALLEL`(기본 4, 1~64), `ORCH_MAX_CHILDREN`(기본 20, 1~1000), `ORCH_TASK_TIMEOUT_SEC`(기본 1800, 1~86400). 범위 밖이거나 정수가 아니면 에이전트 서버가 `<이름> must be an integer between <최소> and <최대>, got "<값>"`으로 시작하지 않습니다.
- 앱은 자기 서버의 설정에 이 값을 넣습니다(`desktop/lib/settings.mjs`의 `ownedSettings`, `ALLOW_ORCHESTRATION: "1"`).
- 프로파일의 `profile.json`에 `"orchestrate": true`. 불리언이 아니면 422 `profile "<이름>": orchestrate must be a boolean`, `"free": true` 없이 켜면 422 `profile "<이름>": orchestrate needs free: true`입니다(`src/shared/profile.ts`).
- 관문은 에이전트 서버의 설정을 모르므로, 관리 API(`PUT /v1/admin/profiles/<이름>`)로 `orchestrate`를 **켜는** 저장(저장된 값이 `true`가 아니었는데 `true`로 보냄)일 때만 등록된 살아 있는 에이전트 서버마다 `GET /internal/health`를 2초 제한으로 묻습니다. 답한 서버가 하나 이상이고 답한 서버가 모두 `orchestration: true`이면 받고, 아니면 422 `orchestration is not allowed on this server (ALLOW_ORCHESTRATION)`입니다. 답하지 않은 서버는 세지 않습니다. 이미 켜진 프로파일의 다른 수정과 프로파일 복사(`POST /v1/admin/profiles {"name","from"}`)는 이 검사를 하지 않습니다.
- 에이전트 서버의 `GET /internal/health`는 설정이 켜진 서버에서만 `orchestration: true`를 더합니다. 꺼진 서버의 답은 전과 같습니다.

## 도구

- 이름 `delegate`. 인자 `{ tasks: [{ title, prompt }] }`(1개 이상). 한 번의 호출이 여러 태스크를 받고, 서버가 부모 세션마다 `ORCH_MAX_PARALLEL`개까지 동시에 돌립니다. 나머지는 `queued`로 차례를 기다립니다. 도구를 여러 번 동시에 부르는 방식에 기대지 않습니다(Pi가 그것을 받아 주는지 확인하지 못했습니다. 같은 부모의 동시 호출은 기록과 실행 자리를 함께 써서 한도는 부모 단위로 지켜집니다).
- 도구 파일은 `src/agent-server/delegate-tool.ts`(Pi 확장, `-e`로 실음)입니다. 도구는 인자를 Pi의 RPC 입력 요청(제목 `agent-server:delegate`)으로 에이전트 서버에 넘기고, 에이전트 서버의 처리기(`orchestration.ts`의 `handle`)가 답합니다. `code_at`, `run_script`와 같은 길입니다.
- 인자 검사: `tasks`가 비었거나 배열이 아니거나, `title`이 비었거나, `prompt`가 비었거나 1,000,000자를 넘으면 아무것도 만들지 않고 도구 오류 `tasks must be a non-empty array of { title, prompt } (title up to 100 characters, prompt not empty)`입니다. `title`은 한 줄로 고치고 100자를 넘으면 잘라 "…"을 붙입니다(거절하지 않습니다).
- 합계 한도: 이 부모 세션의 기록에 이미 있는 태스크 수와 새 태스크 수의 합이 `ORCH_MAX_CHILDREN`을 넘으면 아무것도 만들지 않고 도구 오류 `at most <한도> tasks per session; <이미 맡긴 수> already delegated`입니다. 기록의 모든 태스크(실패하거나 멈춘 것 포함)를 셉니다.
- 결과는 JSON 글 `{ "tasks": [{ "title", "state", "session"?, "text" }] }`(두 칸 들여쓰기)입니다. 태스크 순서는 부른 순서입니다. `state`는 `done`, `failed`, `stopped`, `timeout`입니다. `session`은 자식 세션을 만든 뒤에만 있습니다.
  - `done`이면 `text`는 자식의 마지막 답입니다. 30,000자를 넘으면 앞 30,000자 뒤에 줄을 바꿔 `[잘림: 전체 <글자 수>자 중 앞 30000자]`를 붙입니다.
  - 그 밖에는 `text`가 까닭(아래 "멈추기와 시간"과 "진행 상태")입니다.
- 도구는 **부모가 없는 세션에만** 실립니다(`session-start.ts`). 자식 세션(`meta.parent`가 있음)에는 싣지 않으므로 한 단계에서 멈춥니다. 조건은 넷입니다: 서버 설정, 자유 프로파일이 그 서버에서 풀림(`ALLOW_FREE_PROFILES=1`), 프로파일의 `orchestrate`, 부모 없음. 판단은 `confinement.ts`의 `orchestrates` 한 곳에서 합니다.
- 시스템 지시 끝에 `[일 나눠 맡기기]` 묶음이 붙습니다(`orchestration.ts`의 `delegateBlock`). 언제 나눌지, 동시에 돌릴 태스크는 한 번의 호출에 넣을 것, 태스크 글은 그것만 읽고도 일할 수 있게 쓸 것, 같은 파일을 두 태스크에 맡기지 말 것, 설정한 세 숫자, 실패한 태스크는 밝힐 것, 맡은 세션은 다시 나누지 못함을 적습니다. Pi 1.5 미만이고 `agent/SYSTEM.md`가 없는 프로파일은 이 묶음을 붙일 곳이 없어 도구를 싣지 않고, 에이전트 서버 로그에 `profile <이름>: delegate tool skipped, runtime below Pi 1.5 without SYSTEM.md cannot carry the [일 나눠 맡기기] instructions`를 남깁니다.

## 자식 세션

- 세션 관리자의 `create`로 만듭니다. 소유자, 프로파일, 묶음은 부모의 것을 씁니다. 이름은 태스크 제목입니다. 세션 정보(`meta.json`)에 `parent`(부모 세션 id)와 `task`(태스크 제목)를 적습니다. 이 두 칸은 도구만 적고, 내부 HTTP 본문으로는 줄 수 없습니다.
- 작업 폴더: 부모에 lot이 있으면 같은 lot, 부모에 워크스페이스가 있으면 같은 워크스페이스, 둘 다 없으면 부모 세션 폴더를 워크스페이스로 줍니다(자유 프로파일 세션의 작업 폴더가 세션 폴더이기 때문입니다). 마지막 경우 자식의 `workspace`에 부모 세션 폴더의 절대 경로가 적힙니다.
- 모델은 따로 주지 않습니다. 자식은 프로파일의 기본 모델로 돕니다(부모가 모델을 바꿨어도 따라가지 않습니다).
- 자식에게 보내는 글은 관문을 거치지 않고 세션 관리자의 `send`로 바로 보냅니다. 사용량은 부모의 소유자(`subject`) 앞으로 적힙니다. 태스크 하나의 시간 제한은 `ORCH_TASK_TIMEOUT_SEC`입니다.
- 관문의 감사 로그는 자식이 만들어지는 것을 보지 못합니다. 대신 에이전트 서버 로그에 `delegate profile=<프로파일> parent=<부모 id> child=<자식 id> owner=<URL 인코딩한 소유자>` 한 줄을 남깁니다.
- 답을 끝낸 자식의 Pi 프로세스는 그 자리에서 내립니다(다른 요청이 그 세션을 쓰고 있지 않을 때만). 유휴 종료(기본 10분)까지 동시 실행 자리(`MAX_ACTIVE`)를 쥐지 않게 하기 위해서입니다. 세션과 대화는 남고, 사용자가 이어서 말하면 다시 뜹니다.
- 동시 실행 자리가 없으면 그 태스크는 `failed`와 까닭 `server is at its active process limit`으로 돌아옵니다.

## 멈추기와 시간

- 처리기는 Pi의 도구 호출마다 받는 중단 신호를 자식의 턴에 넘깁니다(`session-runner.ts`의 `SendOptions.signal`). 신호가 오면 그 턴만 멈춥니다. 줄을 서 있거나 Pi 프로세스가 뜨는 중이어도 멈춥니다.
- 사용자가 오케스트레이터를 멈추거나(세션 중단) 그 턴이 시간 제한에 걸리면, 에이전트 서버가 Pi의 도구 호출을 취소하면서 이 신호가 옵니다. 돌고 있는 자식은 모두 `stopped`(까닭 `run aborted`)가 되고, 아직 시작하지 않은 태스크는 시작하지 않고 `stopped`(까닭 `stopped before it started`)가 됩니다.
- 자식 하나만 멈추기는 기존 세션 중단(`POST /v1/sessions/<프로파일>/<자식 id>/abort`)을 그대로 씁니다. 그 태스크는 `stopped`(까닭 `run aborted`)로 돌아오고 나머지는 계속됩니다.
- 태스크 하나가 `ORCH_TASK_TIMEOUT_SEC`을 넘으면 `timeout`(까닭 `request timed out after <초>s`)입니다.
- 그 밖의 실패는 `failed`이고 까닭은 오류 문구 그대로입니다(예: 구독 모델에서 토큰이 없으면 `구독 로그인이 필요합니다. 관리자에게 알려 주세요.`).
- 오케스트레이터의 턴 제한: 관문이 받는 `timeoutSec`의 최대는 3600초이고 보내지 않으면 600초입니다. 앱 화면은 `GET /v1/extra-paths`의 `orchestrate`가 `true`이고 부모가 없는 세션에서 `timeoutSec: 3600`을 보냅니다(`tasks.ts`의 `turnLimit`). 그래서 한 번의 답 안에서 맡긴 일 전체는 한 시간 안에 끝나야 합니다. 값을 보내지 않는 클라이언트에서는 600초입니다.

## 진행 상태

- 에이전트 서버가 부모 세션마다 "맡긴 일" 기록을 둡니다: 태스크 `id`, `title`, 자식 세션 `session`, `state`(`queued`, `running`, `done`, `failed`, `stopped`, `timeout`), `createdAt`, `startedAt`, `endedAt`, `now`(지금 하는 일), `reason`(까닭).
- `now`는 자식이 도구를 시작하면 `tool: <도구 이름>`, 글을 내면 답의 끝 200자입니다. 도구 호출이 도는 동안 메모리에서만 바뀌고, 상태가 바뀔 때만 파일에 씁니다. 그래서 파일에서 읽은 기록에는 `now`가 맞지 않거나 없을 수 있습니다(서버가 다시 뜬 뒤 읽으면 돌던 태스크의 `now`는 지웁니다).
- 기록은 부모 세션 폴더의 `tasks.json`에 상태가 바뀔 때마다 씁니다. 화면을 다시 열거나 서버가 다시 떠도 목록이 남습니다. 메모리에 없는 기록을 파일에서 읽을 때 `queued`나 `running`인 것은 앞 프로세스가 돌리다 끊긴 것으로 보고 `failed`(까닭 `agent server restarted`)로 답합니다. 파일 쓰기에 실패하면 에이전트 서버 로그에 `delegate: tasks record of <프로파일>/<id> not written: <오류 코드>`만 남기고 일은 계속합니다.
- 새 엔드포인트 `GET /v1/sessions/<프로파일>/<id>/tasks`. 관문이 그 세션을 맡은 에이전트 서버의 `GET /internal/sessions/<프로파일>/<id>/tasks`로 넘깁니다. 권한은 세션 사용 권한과 같습니다(소유자와 관리자). 답은 `{ "tasks": [...] }`이고, 맡긴 적이 없는 세션은 `{ "tasks": [] }`입니다. 서버에 설정이 없어도 답합니다(설정이 켜져 있을 때 쓴 기록을 읽습니다).
- 세션 정보 응답(`GET /v1/sessions`, MCP `list_sessions` 등)에 `parent`와 `task`가 더해집니다(있을 때만).
- `GET /v1/extra-paths?profile=<프로파일>`은 `ALLOW_ORCHESTRATION=1`인 서버에서만 `orchestration: true`(서버 설정)와 `orchestrate`(이 프로파일의 세션이 도구를 받는지)를 더합니다. 꺼진 서버의 답은 전과 같습니다.
- 부모 세션을 지우면 그 기록도 메모리에서 잊습니다. 자식 세션은 지우지 않습니다.

## 화면 (앱 화면만)

- **채팅**: 세션을 열 때 `GET /v1/extra-paths`를 읽어 `orchestrate`가 `true`이고 그 세션에 `parent`가 없으면 "맡긴 일" 목록을 둡니다. 목록은 열 때 한 번, 그 세션이 답을 만드는 동안 2초마다, 답이 끝나면 한 번 더 읽습니다. 읽기에 실패하면 다음 차례에 다시 읽습니다. 맡긴 일이 없으면 목록을 보이지 않습니다.
  - 머리: `맡긴 일 <수>개`, 진행 중인 것이 있으면 ` · 진행 중 <수>`. 태스크가 6개 이하이면 펼쳐 둡니다.
  - 줄마다 제목, 상태(`대기`, `진행 중`, `끝`, `실패`, `멈춤`, `시간 초과`), 걸린 시간(`<초>초`, `<분>분 <초>초`, `<시간>시간 <분>분`. 진행 중이면 1초마다 흐름), **열기**(자식 세션이 있을 때), **멈춤**(진행 중일 때만, 누르면 `멈추는 중`), 그리고 진행 중이면 지금 하는 일(`도구 <이름> 실행 중` 또는 답의 마지막 줄), 실패·멈춤·시간 초과이면 까닭.
  - 까닭은 서버가 영어로 보냅니다. 화면은 아는 문장을 한국어로 옮깁니다: `agent server restarted` → "에이전트 서버가 다시 시작되어 멈췄습니다", `stopped before it started` → "시작하기 전에 멈췄습니다", `run aborted` → "중단되었습니다", `server is at its active process limit` → "서버가 동시에 돌릴 수 있는 수에 이르러 시작하지 못했습니다", `request timed out after <초>s` → "<초>초 안에 끝나지 않았습니다". 모르는 문장(구독 안내 등 이미 한국어인 것 포함)은 그대로 보입니다.
  - **열기**는 세션 목록을 새로 읽어 그 자식을 엽니다. 목록에 없으면 "세션을 찾을 수 없습니다"입니다.
- **세션 목록**: 자식 세션은 부모 바로 아래에 들여 써서 보입니다. 부모가 같은 목록(같은 묶음, 또는 묶음 없음)에 있을 때만 그렇고, 아니면 보통 줄로 보입니다. 채팅의 "맡긴 일" 목록이 처음 보는 자식 세션을 알게 되면 세션 목록을 한 번 새로 읽습니다(주기적으로 읽지 않습니다).
- **자식 세션**: 대화 위에 `<부모 이름>이(가) 맡긴 일`과 **부모 세션 열기**가 보입니다. 부모가 목록에 없으면 "맡긴 일"만 보이고 단추는 없습니다. 자식 세션에는 "맡긴 일" 목록이 없고, 턴 제한을 보내지 않습니다.
- **프로파일 편집**: "도구·실행 설정"의 "자유 프로파일" 아래에 "일 나눠 맡기기 허용" 체크 상자와 "에이전트가 일을 태스크로 나눠 같은 프로파일의 새 세션들에 맡깁니다. 맡은 세션들은 같은 작업 폴더에서 동시에 돕니다."가 있습니다. 자유 프로파일이 아니거나 서버 설정이 꺼져 있으면 잠깁니다. 꺼져 있다고 알면(`GET /v1/extra-paths`에 `orchestration`이 없음) "이 서버에서는 일 나눠 맡기기가 꺼져 있습니다(ALLOW_ORCHESTRATION)."를 보입니다. "자유 프로파일"을 끄면 이 상자도 꺼집니다. 저장은 켜면 `"orchestrate": true`, 끄면 파일에 그 칸이 있을 때만 `false`를 씁니다.

## AGENTS.md 규칙

공개 엔드포인트가 하나 늘고 세션 응답에 칸이 둘 늘어납니다. 예제(`examples/*`)의 세션 타입에 `parent`, `task`를 선택 칸으로 더하고 README에 적었습니다. 새 엔드포인트를 쓰는 예제 코드는 더하지 않았습니다. 운영 문서에 엔드포인트를 적었습니다. 웹 화면은 고치지 않았습니다(앱 전용 화면).

## 알려진 한계

`docs/orchestration-cautions.md`에 적었습니다. 요점은 이렇습니다.

- 자식에게 보내는 글은 관문을 거치지 않아 하루 사용량 한도 검사를 거치지 않습니다. 자유 세션 감사 줄(ADR 0004의 `session_paths`)이 자식에게는 남지 않고 에이전트 서버 로그에 남습니다.
- 여러 자식이 같은 작업 폴더의 같은 파일을 동시에 고치면 서로 덮어씁니다.
- 한 번의 답 안에서 맡긴 일 전체는 턴 제한(앱 화면 3600초, 보내지 않으면 600초) 안에 끝나야 합니다.
- 구독 모델로 도는 프로파일에서 자식은 서버가 쥔 토큰을 씁니다. 토큰은 사용자 메시지 때만 넘어오므로 긴 맡김 도중 만료되면 그 자식은 실패합니다.
- 에이전트 서버가 다시 뜨면 돌던 맡긴 일은 모두 끊깁니다.
- 여러 대 배치(에이전트 서버 여러 대, 관문 여러 대)에서는 시험하지 않았습니다.
- 자유 프로파일의 위험(`docs/free-profile-cautions.md`)이 자식 세션에도 그대로 적용됩니다.

## 문서

`docs/runbook.md`, `docs/ops-manual.html`, `docs/design-overview.html`, `single-node.env.example`, `docs/orchestration-cautions.md`, `docs/free-profile-cautions.md`(한 절), ADR 0004에 덧붙임(자식 세션의 감사 줄), `desktop/README.md`, `desktop/web/README.md`, `desktop/web/docs/parity.md`, `docs/desktop-app-cautions.md`, 예제 README.

## 시험

- 에이전트 서버(`test/agent-server/orchestration.test.ts`): 도구가 실리는 조건(설정, 자유 프로파일, `orchestrate`, 부모 없음), 설정이 없으면 시작 명세·시스템 지시·세션 정보가 전과 같음, 자식의 소유자·묶음·작업 폴더와 사용량의 소유자, 답한 자식의 프로세스 내리기, 인자 검사와 합계 한도, 동시 실행 한도, 30,000자 자르기, 부모 중단(신호)의 전파(자식 프로세스가 뜨는 중일 때 포함), 태스크 시간 제한, 자식 하나 중단, 자리가 없을 때, 기록 파일과 재시작 뒤 상태, 부모 세션을 지울 때.
- 관문(`test/gateway/orchestration.test.ts`): 새 엔드포인트의 권한(소유자, 관리자, 남의 세션 403, 쓸 수 없는 프로파일 403, 없는 세션 404, 인증 없음 401), 세션 목록의 `parent`·`task`, `/v1/extra-paths`의 새 칸, 프로파일 저장의 검사.
- 실제 Pi 계약 시험(`test/contract/orchestration-pi.test.ts`, 가짜 모델): 자유 프로파일 세션에서 `delegate`가 보이고 자식 세션에서는 보이지 않으며, 태스크 둘을 맡기면 자식 둘이 생기고 답이 도구 결과로 돌아온다. 부모를 멈추면 도는 자식 둘이 `stopped`로 남는다. 구독 모델에서는 가짜 제공자와 중계기로, 토큰이 없을 때 자식이 로그인 안내로 `failed`이고 토큰을 넘긴 뒤에는 자식이 서버가 쥔 토큰으로 중계기를 지나 답한다.
- 앱 화면(`test/desktop-web/tasks.test.ts` 등): 상태 문구, 걸린 시간, 까닭 옮기기, 지금 하는 일, 새 자식 알아보기, 보낼 턴 제한, 요약과 부모 표시, 목록의 부모·자식 묶기(`session-groups.test.ts`), `withOrchestrate`(`extra-paths.test.ts`).
- 앱 설정(`test/desktop/settings.test.ts`): `ownedSettings`가 새 값을 넣는다.
- 화면에서 끝까지 돌려 본 기록은 `docs/orchestration-cautions.md`의 "확인 기록"에 둡니다.
