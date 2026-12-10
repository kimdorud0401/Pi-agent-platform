# 확인 카드 설계

상태: 2026-12-11 승인, 구현됨

날짜: 2026-12-11 · 브랜치: `feat/confirm-cards`

## 왜 하는가

세션의 에이전트는 일하다가 사용자에게 물을 방법이 글밖에 없다. 글로 물으면 그 턴이 끝나고, 사용자는 선택지를 다시 글로 적어 보내야 하며, 에이전트는 하던 자리를 잃는다. 지우기나 바깥으로 보내기처럼 되돌리기 어려운 일 앞에서 "이대로 해도 되는가"를 묻는 정해진 모양도 없다.

에이전트가 턴을 끝내지 않고 채팅 안의 카드로 묻고, 답을 받아 그 자리에서 이어 가게 한다.

## 목표

- 에이전트가 **질문 카드**(선택지에서 고르기)와 **승인 카드**(요약한 일을 승인·거절)를 띄운다. 둘을 합쳐 **확인 카드**라 부른다.
- 카드가 떠 있는 동안 턴은 열려 있고, 답이 오면 같은 턴이 이어진다.
- 화면을 다시 열어도 답을 기다리는 카드가 보인다. 답한 카드는 대화에 접힌 모양으로 남는다.
- 카드를 다룰 수 있다고 밝힌 클라이언트의 턴에서만 생긴다. 그 밖의 호출은 지금과 같다.
- 웹 화면과 앱 화면이 같다(ADR 0006).

## 하지 않는 것

- **플랫폼이 강제하는 승인.** 승인 카드는 에이전트가 스스로 묻는 대화 형식이다. 플랫폼은 도구 호출을 가로채지 않으므로, 에이전트가 묻지 않고 일을 하거나 거절을 무시해도 막지 못한다. **안전장치가 아니다.** 도구 호출을 플랫폼이 붙잡는 승인은 다음 단계의 일이다(아래 "살펴본 방법" D).
- 운영체제 알림과 트레이. 이번에는 창 제목과 작업 표시줄 깜빡임(앱), 탭 제목(웹)뿐이다.
- 메신저 연결, MCP 엔드포인트, 예약, 리뷰 연결 서비스, 로그·위키 실행에서 카드를 보여 주기.
- 일을 맡은 세션(delegate로 만든 세션)이 묻기.
- 턴 도중에 사용자가 끼어들어 글을 보내기.
- 답한 카드를 따로 저장하기(대화 기록에서 다시 그린다).
- 답한 사람을 감사 로그에 남기기(메시지 보내기와 같이 대화 기록에만 남는다).

## 해서는 안 되는 것

- 카드를 다룬다고 밝히지 않은 턴(메신저, MCP, 예약, 리뷰, 옛 클라이언트)에서 에이전트가 답 없는 카드를 기다리며 멈추는 것.
- 카드의 글이 화면에서 마크다운이나 HTML로 그려지는 것(시각 요소의 그리기를 거치지 않는다).
- 다른 사용자의 세션에 답할 수 있는 것.
- 문서나 화면이 승인 카드를 안전장치처럼 말하는 것.

## 지금 동작 (코드로 확인)

- 에이전트 서버는 Pi를 `--mode rpc`로 띄운다(`src/agent-server/pi-adapter.ts`의 `piArgs`). 도구 목록은 프로세스를 띄울 때 `--tools`로 한 번 정해지고(갇힌 프로파일은 이름 목록, 자유 프로파일은 `*`), 프로세스는 턴이 끝나도 프로파일의 `idleTimeoutSec`(기본 600초)까지 살아 여러 턴을 받는다(`session-runner.ts`의 `armIdle`).
- 플랫폼 자신의 도구(`code_at`·`code_pr`, `run_script`, `delegate`)는 아무것도 import하지 않는 Pi 확장 파일(`code-tool.ts`, `script-tool.ts`, `delegate-tool.ts`)이 `ctx.ui.input(<제목>, JSON)`으로 요청을 올리고, `PiHandle`이 제목으로 처리기를 찾아 `{ ok, text | error }`를 JSON 문자열로 답한다(`answerCodeAt`). 중단하면 걸려 있는 요청에 `cancelled`로 답한다(`abortCodeCalls`).
- 턴에는 시간 제한이 있다. `SessionRunner.execute`가 `timeoutSec ?? 600`초에 턴을 중단하고 504 `request timed out after <n>s`를 낸다. 메시지 본문의 `timeoutSec`은 1~3600이다(`src/gateway/ops.ts`의 `schemas.message`). 웹 화면은 이 값을 보내지 않고, 앱 화면은 일을 나눠 맡기는 세션에서만 3600을 보낸다(`desktop/web/src/tasks.ts`의 `turnLimit`).
- 스트림 사건은 `text`, `tool_start`, `tool_end`, `done`, `error`다(`src/shared/types.ts`의 `AgentEvent`). 도는 답에 붙는 스트림(`GET /v1/sessions/<profile>/<id>/stream`)은 그 턴의 사건 기록(최대 2 MiB, `session-manager.ts`의 `logEvent`)을 다시 보내고 `gap`, `end`를 더한다. `done`·`error`는 기록에 넣지 않는다.
- `GET /v1/sessions/<profile>/<id>`는 `{ running }`만 준다. `running`은 임대를 가진 에이전트 서버의 메모리에만 있고(`SessionManager.running`), 관문의 `ops.status`가 본문을 `{ running }`으로 줄인다. 세션 목록은 `meta.json`을 읽은 것이라 도는 중인지 알지 못하고, 두 화면의 목록에도 도는 표시가 없다.
- 메시지 본문은 두 구간 모두 `additionalProperties: false`다(관문의 `schemas.message`, 에이전트 서버의 `messageBody`). 그래서 `noWait`은 본문이 아니라 질의에 싣는다(`ops.ts`의 주석: 옛 에이전트 서버가 모르는 본문 칸을 거절한다).
- 세션 엔드포인트의 권한은 한 규칙이다: `loadSession`이 프로파일 허용(403 `profile not allowed`), 세션 있음(404 `session not found`), 주인이거나 관리자(403 `forbidden`)를 본다.
- 화면은 기록을 `history.ts`의 `toChat`으로 줄(`Line`)로 바꾼다. `toolCall`은 도구 줄이 되고 `toolResult`는 실패했을 때만 "<도구> 실패" 줄이 된다. 도는 턴을 다시 볼 때는 기록을 마지막 사용자 줄에서 자르고 그 뒤는 스트림의 사건으로 그린다(`reattach.ts`의 `follow`).
- 앱 창의 제목은 고정이다. `desktop/main.mjs`가 `page-title-updated`를 막으므로 화면의 `document.title`이 창 제목에 닿지 않는다.
- 로그·위키 실행은 자기 `StartSpec`을 직접 만든다(`src/log-structurer/wiki.ts`). 세션 시작(`session-start.ts`)을 거치지 않는다.

### Pi에서 확인한 것 (저장소의 Pi 1.8.0, 가짜 모델로 직접 돌림)

| 확인한 것 | 결과 |
|---|---|
| 도구의 `execute` 첫 인자 | 도구 호출 id(`call_1`)다 |
| 기록(`get_messages`)의 모양 | 호출은 `assistant` 메시지의 `{ type: "toolCall", id, name, arguments }`, 결과는 `{ role: "toolResult", toolCallId, toolName, isError, content }` |
| 카드가 기다리는 중의 기록 읽기 | 호출은 있고 결과는 없다 |
| 기다리는 중에 중단 | 결과가 `isError: true`, 글 `cancelled`로 남고 그 뒤 `assistant`가 `stopReason: "aborted"` |
| 기다리는 중에 프로세스가 죽음 | 호출만 남고 결과가 없다. 다음 턴은 정상으로 돈다 |
| `ctx.ui.input(제목, 값, { timeout })` | 요청에 `timeout`이 실린다. 시간이 지나면 Pi가 **아무것도 알리지 않고** 스스로 `undefined`로 끝낸다(`dist/modes/rpc/rpc-mode.js`의 `createDialogPromise`) |
| `before_agent_start`에서 `ctx.ui.input`으로 묻고 `pi.setActiveTools()` | 그 턴의 모델 요청부터 도구가 빠지거나 다시 들어간다. `--tools *`에서도 같다 |
| 도구의 `promptGuidelines` | 도구가 켜진 턴에만 Pi 기본 프롬프트에 들어간다. `SYSTEM.md`(대체 방식)에 글이 있으면 들어가지 않는다 |

기록은 화면까지 그대로 간다: `PiHandle.history()`는 `role: "system"` 항목만 빼고, 에이전트 서버와 관문의 기록 읽기는 본문을 고치지 않는다(`session-runner.ts`의 `history`, `ops.ts`의 `messages`). 그래서 오류가 아닌 `toolResult`의 글과 `toolCallId`도 화면에 닿는다(지금 화면은 읽지 않을 뿐이다).

프로파일의 프롬프트 방식: 관리 화면과 실행기는 프로파일을 만들 때 `agent/SYSTEM.md`를 함께 만든다(`src/gateway/admin.ts`, `tools/single-node.mjs`. 실행기의 것은 빈 파일이다). 세션 시작은 `SYSTEM.md`가 있으면 거기에 `[코드]` 같은 묶음을 적는다. Pi는 `SYSTEM.md`에 글이 있을 때만 그것으로 기본 프롬프트를 대신한다(1.8.0의 `dist/core/system-prompt.js`를 읽음. 빈 파일은 돌려 보지 않았다). 곧 설치의 프로파일 대부분은 대체 방식이고, Pi 기본 프롬프트의 규칙 자리는 프롬프트가 비어 있고 묶음도 없는 프로파일과 덧붙이기 방식(`APPEND_SYSTEM.md`) 프로파일에만 있다.

Pi 안의 하위 에이전트(`extensions/subagent`)가 띄우는 자식 Pi는 `--no-extensions`와 경로 가드만 싣고, 도구는 부모의 켜진 내장 도구 안에서만 받는다(`extensions/subagent/gateway-args.ts`의 `confinementArgs`, `childTools`). 플랫폼의 확장 도구는 자식에게 가지 않는다.

Pi 1.5.2는 저장소에 없어 확인하지 못했다(아래 "확인하지 않은 것").

## 소유자가 정한 것 (2026-12-11, 다시 열지 않는다)

1. 한 가지 방식으로 둘 다: 도구 하나, 스트림 사건 하나. 종류는 질문 카드와 승인 카드. 자유 글은 질문의 "직접 입력" 칸으로만.
2. 승인 카드는 에이전트가 스스로 묻는다(프롬프트 규칙 + 도구). 안전장치가 아니다.
3. 기다리는 동안 턴은 열려 있다. 기다리는 한도는 기본 30분이고, 지나면 "답 없음"으로 턴이 이어진다. 화면을 다시 열면 기다리는 카드가 다시 보인다.
4. 프로파일 설정 "확인 카드"(켬·끔, 새 프로파일과 기존 프로파일 모두 기본 켬, 자유 프로파일도). 도움말: "에이전트가 일하다가 선택지나 승인을 카드로 묻습니다." 화면이 없는 경로는 도구를 받지 않는다.
5. 용어: 확인 카드, 질문 카드, 승인 카드. 쓰지 않는 말: 다이얼로그, 프롬프트, 팝업.
6. 질문 카드는 질문 4개까지, 질문마다 선택지 2~5개와 "직접 입력" 칸. 승인 카드는 하나만 묻는다.
7. 질문마다 하나 고르기(기본) 또는 여럿 고르기. 에이전트가 정한다.
8. 승인 카드의 모양은 고정: 제목 한 줄, "이름: 값" 줄 8개까지, 짧은 메모 한 줄(선택), 단추 승인 / 거절(에이전트가 바꾸지 못함). 거절하면 까닭 칸이 열린다(선택).
9. 결과를 가려서 알린다: 답함, 거절(까닭과 함께, 턴은 이어짐), 한도까지 답 없음(도구 결과가 그렇게 말하고, 규칙은 "추측하지 말고 무엇을 기다리는지 말한 뒤 끝낸다"), 사용자가 중단(지금의 중단 동작, 카드는 취소됨).
10. 답한 카드는 대화에 접힌 모양(질문과 고른 답 한 줄씩)으로 남고 누를 수 없다. 따로 저장하지 않고 Pi의 세션 기록(도구 호출 + 결과)에서 다시 그린다.
11. 메시지를 보낸 클라이언트가 카드를 다룰 수 있다고 밝힌 턴에서만 도구를 준다. 웹 화면과 앱 화면이 밝힌다. `examples/agent-api`와 `examples/web-client`는 카드를 다루고, `examples/mcp-client`의 README는 지원하지 않는다고 적는다.
12. 알림은 창 제목 + 작업 표시줄 깜빡임(앱), 탭 제목(웹)뿐.
13. 에이전트에게 주는 행동 규칙(도구 설명 + 기본 프롬프트) 여섯 가지(아래 "에이전트에게 주는 글").
14. 설정 항목 이름은 "확인 카드", 기본 켬.
15. 기다리는 한도는 서버 설정 하나(기본 30분, 1~240). 서버 설정 화면에서 고친다. 프로파일마다 두지 않는다.
16. 일을 맡은 세션은 도구를 받지 않는다.

## 살펴본 방법

### 묻고 기다리는 방식

| 방법 | 장점 | 단점 |
|---|---|---|
| A. Pi의 `ctx.ui` 요청으로 턴 안에서 기다린다 (고름) | 에이전트가 하던 자리에서 답을 받아 이어 간다. 답이 도구 결과로 기록에 남아 다시 그릴 수 있다. 이미 쓰는 통로다(`code_at` 등) | 기다리는 동안 Pi 프로세스와 `MAX_ACTIVE` 한 칸을 잡는다. 서버를 다시 시작하면 카드가 사라진다. 턴 시간 제한과 부딪힌다(아래 "턴 시간 제한") |
| B. 질문을 답으로 내고 턴을 끝낸 뒤, 다음 메시지로 잇는다 | 프로세스를 잡지 않고 다시 시작에도 남는다 | 에이전트가 하던 도구 흐름을 잃는다. "답 없음이면 턴이 이어진다"(정한 것 3)를 할 수 없다. 답이 도구 결과가 아니라서 모델의 글을 읽어 카드로 바꾸는 약속이 따로 필요하고 깨지기 쉽다 |
| C. 관문의 `/mcp`에 묻는 도구를 두고 에이전트가 MCP로 부른다 | Pi 확장이 없다 | Pi의 MCP 시간 제한은 서버마다 600초까지다(관리 화면 MCP 서버의 `timeoutSec`). 프로파일마다 MCP 설정과 에이전트 호출 인증이 필요하다. 카드 사건은 에이전트 서버의 턴 스트림에 실려야 하는데 관문에는 그 길이 없다 |
| D. 플랫폼이 도구 호출을 붙잡아(`pi.on("tool_call")`) 스스로 승인을 띄운다 | 진짜 안전장치가 된다 | 이번 범위가 아니다(정한 것 2). 무엇을 붙잡을지의 규칙, 셸 명령 해석, 자유 프로파일이 따로 필요하다. A의 카드와 답 통로를 그대로 쓸 수 있다 |

### 턴마다 도구를 주고 빼는 방식

도구 목록은 프로세스를 띄울 때 정해지고 프로세스는 여러 턴을 받는다. 같은 세션에 카드를 다루는 화면과 그렇지 않은 호출(메신저, MCP)이 번갈아 올 수 있다.

| 방법 | 장점 | 단점 |
|---|---|---|
| P1. 도구를 늘 주고, 밝히지 않은 턴에서 부르면 바로 "쓸 수 없음"을 답한다 | 가장 작다 | 화면 없는 턴에서도 모델이 도구와 규칙을 본다. "지금과 같다"(정한 것 11), "받지 않는다"(정한 것 4)와 글자 그대로는 어긋난다. 헛호출이 한 번 생긴다 |
| P2. 확장이 턴이 시작될 때 서버에 묻고 `pi.setActiveTools()`로 도구를 켜고 끈다 (고름) | 밝히지 않은 턴의 모델 요청에 도구도 규칙도 없다(1.8.0에서 확인) | 턴마다 왕복이 한 번 더 있다(프로세스 안, 밀리초). 한 프로세스에서 밝힘이 바뀌면 Pi가 프롬프트를 고쳐 보내므로 그때 한 번 캐시를 잃는다. 1.5.2에서 확인하지 못했다 |
| P3. 밝힘이 바뀌면 프로세스를 다시 띄운다 | Pi 기능에 기대지 않는다 | 화면이 세션을 열 때의 기록 읽기가 프로세스를 띄우므로(밝힘이 없다) 거의 모든 첫 메시지에서 다시 띄우게 된다 |

P2를 쓰고 P1의 답을 안전망으로 함께 둔다: 끄기가 듣지 않는 Pi에서 모델이 도구를 불러도 서버가 그 턴이 밝히지 않았음을 알고 바로 오류 결과를 준다.

## 이름

| 무엇 | 이름 |
|---|---|
| 도구 | `ask_user` |
| 확장 파일 | `src/agent-server/ask-tool.ts`(아무것도 import하지 않는다) |
| 확장의 요청 제목 | `agent-server:ask_user`(카드 하나), `agent-server:ask_user_turn`(이 턴에 도구를 줄지) |
| 카드의 규칙과 상태 | `src/agent-server/confirm-cards.ts` |
| 스트림 사건 | `card` |
| 답 엔드포인트 | `POST /v1/sessions/<profile>/<id>/card` |
| 메시지 요청의 칸 | `cards: true` |
| 프로파일의 칸 | `confirmCards`(없으면 켬) |
| 서버 설정 | `CONFIRM_WAIT_MIN` |
| 화면의 순수 모듈과 부품 | `confirm-card.ts`, `ConfirmCard.tsx`(두 화면에 같은 내용) |

앱 화면의 시작 카드가 이미 `Card`, `readCards`, `cowork:read-cards`라는 이름을 쓴다(`desktop/web/src/bridge.ts`, `desktop/preload.cjs`). 새 코드는 파일과 타입 이름에 `confirm`을 붙여 섞이지 않게 한다.

## 동작

### 1. 도구 `ask_user`

인자(모델이 보는 스키마. 단순하게 두고 서버가 검사한다):

```json
{
  "kind": "question",
  "questions": [
    { "question": "어느 브랜치를 기준으로 볼까요?", "options": ["main", "release/2.4"], "multiple": false }
  ]
}
```

```json
{
  "kind": "approval",
  "title": "임시 폴더의 파일 12개를 지웁니다",
  "rows": [{ "name": "폴더", "value": "D:/work/tmp" }, { "name": "되돌리기", "value": "안 됨" }],
  "note": "지운 뒤에는 복구할 수 없습니다."
}
```

한도(에이전트 서버의 `parseCard`가 검사한다. `orchestration.ts`의 `parseTasks`와 같은 자리):

| 칸 | 규칙 |
|---|---|
| `kind` | `"question"` 또는 `"approval"` |
| `questions` | 1~4개 |
| `questions[].question` | 1~300자 |
| `questions[].options` | 2~5개, 각 1~100자, 한 질문 안에서 서로 달라야 한다 |
| `questions[].multiple` | 불리언. 없으면 `false`(하나 고르기) |
| `title` | 1~120자 |
| `rows` | 0~8개. `name` 1~40자, `value` 1~200자 |
| `note` | 없거나 1~200자 |

- 모든 글은 한 줄이다. 줄바꿈과 제어 문자는 빈칸으로 바꾸고 앞뒤 빈칸을 뗀 뒤 길이를 센다. 그 뒤 비면 틀린 호출이다.
- 종류에 맞지 않는 칸(질문 카드의 `title` 등)과 모르는 칸은 틀린 호출이다. 승인 카드의 단추 글은 인자에 없다.
- 길이를 넘는 글은 자르지 않고 거절한다. 에이전트가 줄여 다시 묻는다.

틀린 호출은 카드를 만들지 않고 오류 결과(`isError`)로 답한다. 글은 `ask_user: <까닭>`이고 까닭은 영어 한 문장이다(다른 도구의 오류와 같은 말투). 예:

- `ask_user: kind must be "question" or "approval"`
- `ask_user: a question card takes 1 to 4 questions`
- `ask_user: question 2: options must be 2 to 5 different texts of 1 to 100 characters`
- `ask_user: question 1: question must be 1 to 300 characters on one line`
- `ask_user: an approval card takes title (1 to 120 characters), up to 8 rows of { name (1 to 40), value (1 to 200) } and an optional note (up to 200)`
- `ask_user: unknown field "<이름>"`

카드 없이 바로 끝나는 그 밖의 오류 결과:

| 경우 | 글 |
|---|---|
| 이 턴이 카드를 밝히지 않았다(P1 안전망) | `confirmation cards are not available in this conversation` |
| 이 세션에 이미 기다리는 카드가 있다(한 답에서 `ask_user`를 둘 부름) | `another card is waiting for an answer: ask one card at a time` |
| 이 턴에서 앞의 카드가 답 없음으로 끝났다 | `the user did not answer the last card: do not ask again in this turn` |
| 중단됨(지금의 `abortCodeCalls`) | `cancelled` |
| 서버가 답을 만들지 못함(확장의 고정 문구) | `confirmation card not available` |

결과(오류가 아닌 결과. 한 줄 JSON이고, 화면도 이 글을 읽어 접힌 카드를 그린다):

| 결과 | 도구 결과의 글 |
|---|---|
| 질문에 답함 | `{"outcome":"answered","answers":[{"question":"어느 브랜치를 기준으로 볼까요?","selected":["main"],"text":""}]}` |
| 승인 | `{"outcome":"approved"}` |
| 거절 | `{"outcome":"rejected","reason":"<까닭 또는 빈 글>","note":"사용자가 승인하지 않았다. 그 일을 하지 않는다. 추측으로 다른 길을 택하지 말고, 무엇을 바꾸면 될지 묻거나 이번 답을 끝낸다."}` |
| 답 없음 | `{"outcome":"no_answer","waitedMinutes":30,"note":"사용자가 기다리는 시간 안에 답하지 않았다. 추측으로 진행하지 않는다. 무엇을 기다리는지 한두 문장으로 말하고 이번 답을 끝낸다."}` |

- `answers`는 질문 순서대로다. `selected`는 고른 선택지의 **글**, `text`는 직접 입력한 글(없으면 빈 글)이다. 스트림 사건과 답 엔드포인트는 같은 것을 선택지 **번호**로 싣고 칸 이름이 `picked`다(아래 4, 5). 이름을 달리해 둘을 섞지 않게 한다.
- 중단은 결과가 아니라 위의 오류(`cancelled`)이고 턴이 지금처럼 `run aborted`로 끝난다.

### 2. 에이전트에게 주는 글

정한 것 13은 규칙을 "도구 설명 + 기본 프롬프트"에 두라고 한다. 정한 것 11(밝힌 턴에만)과 함께 놓으면 둘이 부딪힌다: 플랫폼이 프롬프트에 글을 넣는 자리는 세션을 시작할 때 프롬프트 파일에 적는 묶음(`[코드]`, `[스크립트]` 같은 것)뿐이고, 그것은 프로세스마다 한 번 적혀 턴마다 바꿀 수 없다. 거기에 규칙을 적으면 밝히지 않은 턴(메신저, MCP, 예약)의 프롬프트에도 없는 도구의 규칙이 보인다.

이 문서는 규칙을 도구에 붙였다(아래 "결정한 것" 2):

- **도구 설명.** 어느 프롬프트 방식에서나 도구와 함께 가고, 도구가 꺼진 턴에는 함께 빠진다. 설치의 프로파일 대부분(대체 방식)에서 규칙이 닿는 길은 이것 하나다.
- **도구의 `promptGuidelines`.** Pi 기본 프롬프트를 쓰는 프로파일에서만, 도구가 켜진 턴에만 규칙 자리에 들어간다.
- 프롬프트 파일의 묶음은 쓰지 않는다. 그래서 "Pi 1.5 미만이고 `SYSTEM.md`가 없으면 건너뛴다"는 기존 규칙도 이 도구에는 필요 없다.

도구 설명:

> 사용자에게 카드로 묻고 답을 기다린다. kind "question"은 질문 1~4개를 선택지(2~5개)로 묻는 질문 카드이고(사용자는 선택지 대신 직접 입력할 수도 있다), kind "approval"은 하려는 일 하나를 제목과 "이름: 값" 줄로 요약해 승인·거절을 받는 승인 카드다. 한 번에 카드 하나만 띄운다. 결과는 JSON의 outcome으로 온다: answered, approved, rejected, no_answer.
> 규칙: (1) 결과를 바꾸고 대화나 파일에서 찾을 수 없는 것만 묻는다. (2) 이미 정해진 것은 다시 묻지 않는다. (3) 스스로 정한 중요한 선택은 묻지 않고 한 줄 근거와 함께 밝힌다. (4) 되돌리기 어려운 일(지우기, 바깥으로 보내기, 덮어쓰기) 앞에서는 승인 카드를 띄운다. 사용자가 바로 그 일을 이미 시켰으면 띄우지 않는다. (5) 승인받은 것이 바뀌면(대상, 범위) 달라진 점을 보여 주고 다시 묻는다. (6) rejected나 no_answer면 추측으로 진행하지 않는다.

`promptGuidelines`는 같은 여섯 규칙을 한 줄씩, 줄마다 `ask_user`를 이름으로 적는다(Pi가 규칙을 도구 이름 없이 한데 늘어놓기 때문이다). 예: `ask_user는 결과를 바꾸고 대화나 파일에서 찾을 수 없는 것을 물을 때만 쓴다.`

### 3. 확장과 에이전트 서버

확장 `ask-tool.ts`(Pi가 `-e`로 읽는다. 컨테이너에는 이 파일 하나를 읽기 전용으로 붙인다. `code-tool.ts`와 같다):

- 도구 `ask_user`를 등록한다. 부르면 `ctx.ui.input("agent-server:ask_user", JSON.stringify(인자))`로 올리고, 답 `{ ok: true, text }`의 `text`를 그대로 결과 글로, `{ ok: false, error }`는 그 글의 오류로 돌려준다(다른 세 확장과 같은 모양).
- `ctx.ui.input`에 `timeout`을 주지 않는다. Pi의 시간 제한은 지났다는 것을 서버에 알리지 않으므로, 그것을 쓰면 서버가 카드를 닫지도 늦은 답을 거절하지도 못한다. 시계는 에이전트 서버 하나다.
- `before_agent_start`에서 `ctx.ui.input("agent-server:ask_user_turn", "{}")`로 묻는다. 답의 `text`가 `"on"`이면 `ask_user`를 켜고, 아니면 끈다(`pi.getActiveTools()`와 다를 때만 `pi.setActiveTools()`). 이 처리에서 무엇이 실패해도 그대로 두고 지나간다(안전망이 받는다).

`pi-adapter.ts`:

- `ASK_TOOL_PATH`, `ASK_TITLE`, `ASK_TURN_TITLE`을 더하고, `StartSpec.askUser = { toolPath, handle, offered }`가 있으면 두 제목을 처리기 표에 넣는다(고정 문구는 `confirmation card not available`과, 턴 물음에는 끔으로 읽히는 값).
- `piArgs`: `spec.askUser`가 있으면 `--tools` 목록에 `ask_user`를, `-e`에 확장 경로를 더한다.
- `handle`에 그 턴의 사건을 내보내는 함수를 함께 넘긴다(지금 처리기는 `(args, signal)`이다). 카드 사건이 다른 사건과 같은 길(어댑터 → 실행기 → 관리자)로 흘러 순서가 지켜지고, 실행기가 그 사건을 보고 시간 제한을 멈춘다.

`session-start.ts`: `profile.confirmCards`가 켜져 있고 `meta.parent`가 없으면 `spec.askUser`를 넣는다. 자유 프로파일도 같다. 컨테이너 세션에는 확장 파일을 마운트에 더한다. 로그·위키 실행은 이 길을 지나지 않으므로 받지 않는다.

`confirm-cards.ts`(새 모듈. `orchestration.ts`처럼 관리자가 하나 만들어 쓴다):

- `parseCard(args)`: 위 한도 검사. 통과하면 정리한 카드, 아니면 `ask_user: <까닭>`을 던진다.
- 세션마다(`profile/id`) 기억하는 것: 이 턴이 카드를 밝혔는지, 기다리는 카드 하나, 이 턴에서 마지막으로 닫힌 카드의 id와 결과, 이 턴에 답 없음이 있었는지. 모두 메모리이고 턴이 끝나면 지운다.
- 카드 하나의 흐름: 검사 → 카드 id(`randomUUID()`)와 `expiresAt`(지금 + `CONFIRM_WAIT_MIN`분)을 정함 → 열림 사건을 내보냄 → 답, 시간, 중단 가운데 먼저 온 것으로 끝남 → 닫힘 사건을 내보내고 결과 글을 돌려줌. 답과 시간이 겹치면 먼저 처리된 쪽이 이기고 다른 쪽은 버린다(한 프로세스의 한 줄 실행이라 둘이 함께 이길 수 없다).
- 처리기의 중단 신호(`signal`)가 오면(사용자 중단, 프로세스 종료, 세션 삭제, 서버 종료) 카드를 `cancelled`로 닫는다.

`session-manager.ts`:

- `send`의 옵션에 `cards`를 더하고, 턴이 시작될 때(`prepare`에서 `begin()`을 부르는 자리) 그 턴의 밝힘을 적는다. 끝나면 지운다. 턴은 세션마다 하나씩 돌므로 확장이 묻는 때의 값은 늘 도는 턴의 것이다.
- `answerCard(profile, id, body)`: 메모리만 본다. 임대를 잡지 않고 실행기의 줄에도 서지 않는다(`running`, `attach`와 같다).
- `pendingCard(profile, id)`: 기다리는 카드의 열림 사건, 없으면 없음.

`session-runner.ts`: **카드가 열려 있는 동안 턴 시간 제한이 흐르지 않는다.** 열림 사건을 보면 남은 시간을 적어 두고 타이머를 끄고, 닫힘 사건을 보면 남은 시간으로 다시 건다(아래 "턴 시간 제한").

`main.ts`: `CONFIRM_WAIT_MIN`을 `editInt`로 읽어 관리자에 넘긴다. 다른 고침 항목처럼 서비스를 다시 시작해야 반영된다.

### 4. 스트림 사건 `card`

메시지 스트림과 붙는 스트림에 같은 모양으로 실린다. 턴의 사건 기록에도 다른 사건처럼 들어가 뒤에 붙은 클라이언트가 다시 받는다.

열림:

```json
{ "type": "card", "id": "<uuid>", "state": "open", "kind": "question", "expiresAt": "2026-12-11T05:30:00.000Z",
  "questions": [{ "question": "…", "options": ["…", "…"], "multiple": false }] }
```

```json
{ "type": "card", "id": "<uuid>", "state": "open", "kind": "approval", "expiresAt": "…",
  "title": "…", "rows": [{ "name": "…", "value": "…" }], "note": "…" }
```

닫힘(같은 `id`, 한 번):

```json
{ "type": "card", "id": "<uuid>", "state": "answered", "answers": [{ "picked": [0], "text": "" }] }
```

| `state` | 뜻 | 더 실리는 것 |
|---|---|---|
| `open` | 답을 기다린다 | 카드의 내용, `expiresAt` |
| `answered` | 질문 카드에 답했다 | `answers`(질문 순서. `picked`는 선택지 번호 0부터, `text`는 직접 입력) |
| `approved` | 승인 카드를 승인했다 | 없음 |
| `rejected` | 승인 카드를 거절했다 | `reason`(빈 글일 수 있다) |
| `no_answer` | 한도까지 답이 없었다 | 없음 |
| `cancelled` | 턴이 중단되거나 프로세스가 끝났다 | 없음 |

- 카드 id는 에이전트 서버가 만든다. Pi의 도구 호출 id는 모델 서버에 따라 세션 안에서 겹칠 수 있어(가짜 모델도 `call_<번호>`다) 쓰지 않는다.
- `ask_user`의 `tool_start`·`tool_end`도 지금처럼 나간다. 카드를 다루는 화면은 이 두 사건을 그리지 않는다(아래 "화면").
- 카드를 밝히지 않은 클라이언트도 같은 세션의 붙는 스트림에서는 `card` 사건을 받는다. 모르는 사건은 넘기면 된다(두 화면과 예제의 지금 코드는 모르는 `type`을 그냥 지나친다).
- `expiresAt`은 에이전트 서버의 시계다. 화면은 보여 주기만 하고 스스로 닫지 않는다. 닫힘은 늘 서버의 사건으로 안다.

### 5. 답 엔드포인트

`POST /v1/sessions/<profile>/<id>/card`

```json
{ "id": "<카드 id>", "answers": [{ "picked": [0], "text": "" }] }
{ "id": "<카드 id>", "approve": true }
{ "id": "<카드 id>", "approve": false, "reason": "다른 폴더입니다" }
```

- 본문 검사(스키마): `id` 1~200자, `answers` 1~4개(`picked`는 0~4의 정수 0~5개, `text`는 1000자까지), `approve` 불리언, `reason` 500자까지. 모르는 칸은 400.
- 카드와 맞는지(에이전트 서버): 질문 카드는 `answers`만, 승인 카드는 `approve`(와 거절일 때 `reason`)만 받는다. 질문 수가 같아야 하고, 번호가 선택지 안이어야 하며 겹치지 않아야 한다. 하나 고르기 질문은 선택지 하나 **또는** 직접 입력 가운데 하나만, 여럿 고르기 질문은 선택지와 직접 입력을 합쳐 하나 이상이다. 모든 질문에 답이 있어야 한다. `text`와 `reason`도 한 줄로 정리한다.
- 권한: 세션의 주인만 답할 수 있다. 관리자도 다른 사람 세션의 카드에는 답하지 못한다. `moveSession`처럼 `loadSession(…, (c, m) => m.owner === c.subject)`를 쓴다(`src/gateway/ops.ts`). 주인이 아니면 `loadSession`이 403 `forbidden`을 낸다(`ops.ts`의 `loadSession`). 다른 세션 엔드포인트의 `canUse`(주인이거나 관리자)와 다르다. 쿠키 호출의 Origin 검사(403 `cross-site request`)도 그대로 지난다.
- 관문은 임대를 가진 서버로 넘긴다: `POST /internal/sessions/<profile>/<id>/card`(본문 그대로). 사용량 한도는 보지 않고 감사 로그에도 남기지 않는다.
- 성공은 204다. 닫힘은 스트림의 `card` 사건으로 모든 클라이언트에 간다.

| 경우 | 응답 |
|---|---|
| 프로파일이 허용되지 않음 | 403 `profile not allowed` |
| 세션이 없음 | 404 `session not found` |
| 세션의 주인이 아님(관리자도 같다) | 403 `forbidden` |
| 본문이 스키마에 맞지 않음 | 400(Fastify의 검사 문구) |
| 답이 카드와 맞지 않음 | 400 `answer does not match the card` |
| 그 id의 카드가 없음(없던 id, 턴이 끝남, 중단됨, 서버가 다시 시작됨, 임대를 가진 서버가 아님) | 404 `card not found` |
| 이미 답하거나 거절한 카드(턴이 아직 도는 동안) | 409 `card already answered` |
| 한도가 지나 닫힌 카드(턴이 아직 도는 동안) | 410 `card expired` |

503은 쓰지 않는다. 관문의 `dispatch`가 503을 받으면 다른 서버로 다시 보내기 때문이다(멈추는 중인 서버의 503은 지금처럼 다른 서버로 가고, 거기서 404 `card not found`가 된다). 이 기능이 없는 옛 에이전트 서버는 Fastify의 404를 답한다.

### 6. 밝히기: 메시지 요청의 `cards`

- `POST /v1/sessions/<profile>/<id>/messages` 본문에 `cards: true`를 더한다(불리언, 선택). 이 턴에서 `card` 사건을 그리고 답할 수 있다는 뜻이다.
- `cards`는 `stream: true`와 함께만 받는다. 아니면 400 `cards needs stream: true`(한 번에 받는 응답에는 카드를 실을 자리가 없다).
- 에이전트의 호출(`X-Agent-Call`)에서는 `cards`를 버린다.
- 관문 → 에이전트 서버: 본문이 아니라 질의에 싣는다. `…/messages?cards=1`(`noWait`과 같은 까닭: 옛 에이전트 서버는 모르는 질의는 넘기고 모르는 본문 칸은 거절한다). 옛 에이전트 서버에서는 도구가 없으므로 지금과 같다.
- MCP의 `send_message`, 예약, 메신저 연결, 리뷰 연결 서비스는 이 칸을 보내지 않는다. 코드를 고치지 않는다.
- 이 칸을 모르는 옛 관문은 400으로 거절한다(`additionalProperties: false`). 두 화면은 같은 관문이 내보내므로 어긋나지 않는다. 예제의 README에 적는다.

### 7. 다시 열었을 때와 세션 목록

- 에이전트 서버의 `GET /internal/sessions/<profile>/<id>`가 `running` 옆에 `card`(기다리는 카드의 열림 사건)를 더하고, 관문의 `ops.status`가 그것을 지나가게 한다: `{ "running": true, "card": { … } }`. 카드가 없으면 칸이 없다. `card`는 `running`이 참일 때만 있다.
- 화면은 세션을 열 때 지금처럼 상태를 먼저 읽는다. `card`가 있으면 바로 그린다. 이어서 붙는 스트림이 같은 열림 사건을 다시 보내면 `id`로 같은 카드임을 안다. 사건 기록의 앞이 잘렸거나(`gap`) 붙을 자리가 없어(204) 3초마다 상태를 읽는 경우에도 상태의 `card`로 카드가 보이고, 닫힌 것은 다음 상태 읽기에서 `card`가 없어진 것으로 안다(그 뒤 기록에서 접힌 모양을 그린다).
- **세션 목록에는 아무것도 더하지 않는다.** 목록은 `meta.json`이고 지금도 도는 표시가 없다. 알림(제목, 깜빡임)은 그 세션의 채팅이 화면에 열려 있을 때만 생긴다(아래 "결정한 것" 4).

### 8. 턴 시간 제한

기다리는 한도(기본 30분, 240분까지)는 턴 시간 제한(기본 600초, 3600초까지)보다 길다. 그대로 두면 웹 화면에서 띄운 카드는 10분에 504로 끝나고 한도의 대부분은 닿을 수 없다. 그래서 카드가 열려 있는 시간은 턴 시간 제한에 넣지 않는다.

- 턴 하나가 열려 있을 수 있는 가장 긴 시간은 `timeoutSec` + 그 턴의 카드들이 기다린 시간이다.
- 사람이 없는 채로 기다리는 시간은 턴마다 한도 한 번이다: 답 없음이 한 번 나오면 그 턴의 다음 `ask_user`는 바로 오류다.
- 관문과 에이전트 서버 사이의 스트림은 15초마다 ping이 가므로 60초 침묵 제한(`STREAM_IDLE_MS`)에 걸리지 않는다.

### 9. 지금 있는 동작과 만나는 곳

| 무엇 | 어떻게 되는가 |
|---|---|
| 중단(`POST …/abort`) | 지금과 같다. 걸려 있는 카드는 `cancelled`로 닫히고 턴은 `run aborted`로 끝난다. 기록에는 `cancelled` 오류 결과가 남아 취소됨으로 그려진다 |
| 세션마다 턴 하나 | 카드가 기다리는 동안 그 세션에 온 다른 메시지는 지금처럼 그 턴 뒤에 줄을 선다(기다리는 한도까지 걸릴 수 있다). 에이전트의 호출은 지금처럼 409다. 두 화면은 턴이 도는 동안 입력 칸을 잠근다 |
| 쉬는 프로세스 정리(`idleTimeoutSec`) | 턴이 열려 있는 동안은 쉬는 시간이 흐르지 않는다(지금 규칙). 카드를 기다리는 프로세스는 정리되지 않는다 |
| `MAX_ACTIVE` | 기다리는 턴은 한 칸을 잡고 있다. 한도가 길고 기다리는 세션이 많으면 새 요청이 503을 받는다 |
| 서버 종료와 `DRAIN_SEC` | 기다리는 턴은 도는 답과 같다. `DRAIN_SEC`(기본 60초)이 지나면 끊긴다. 다시 시작한 뒤 기록에는 결과 없는 호출만 남아 취소됨으로 그려지고, 다음 턴은 정상으로 돈다(1.8.0에서 확인) |
| 임대와 서버 여러 대 | 카드는 임대를 가진 서버의 메모리에 있다. 관문은 상태 읽기·붙는 스트림과 같은 길로 그 서버에 닿는다: `dispatch`의 `pickServer`가 세션의 임대 파일(`lease.json`)에 적힌 주소를 먼저 고른다. 카드가 기다리는 턴은 도는 턴이라 임대가 살아 있다. 답 경로는 임대를 잡지 않으므로 409 `ownerAddr` 넘김은 생기지 않고, 임대를 갖지 않은 서버에 닿으면 404 `card not found`다(붙는 스트림이 204를 주는 것과 같다) |
| Pi 안의 하위 에이전트(`extensions/subagent`) | 자식 Pi는 확장을 싣지 않고 내장 도구만 받으므로 `ask_user`가 없다. 고칠 것이 없다 |
| 프로파일 다시 시작(`restartProfile`), 세션 보관 정리 | 도는 턴은 건드리지 않는다(지금 규칙) |
| 세션 지우기 | 프로세스가 멈추고 카드는 닫힌다 |
| 사용량 | 턴이 끝날 때 지금처럼 적는다. 기다린 시간은 토큰을 쓰지 않는다. 하루 한도는 메시지를 받을 때만 본다 |
| 기록 읽기(`GET …/messages`) | 모양이 바뀌지 않는다. 카드는 `ask_user`의 도구 호출과 그 결과다. `?live=1`은 기다리는 중에도 답한다 |
| 한 세션에 여러 클라이언트 | 붙은 모두가 카드를 받고, 권한이 있으면 누구나 답할 수 있다. 먼저 온 답이 이기고 나머지는 닫힘 사건과 409를 받는다 |
| 일 나눠 맡기기 | 맡긴 쪽(부모) 세션은 카드를 띄울 수 있다. 맡은 세션은 도구가 없다 |
| 예약, 메신저, MCP, 리뷰, 로그·위키 | 밝히지 않으므로 도구가 없다. 지금과 같다 |
| 응답 스키마가 있는 프로파일 | 형식이 틀려 다시 보내는 두 번째 요청도 같은 턴이라 밝힘이 같다 |
| 시각 요소 | 카드의 글은 글자 그대로 그린다. `Md`를 거치지 않으므로 이미지, HTML, 링크가 되지 않는다 |
| 모델 바꾸기 | 지금처럼 턴 뒤에 줄을 선다. 화면은 도는 동안 고르기를 잠근다 |

### 10. 화면 (웹 화면과 앱 화면 양쪽)

바꾸는 파일(두 벌): `api.ts`, `history.ts`, `Chat.tsx`, `export.ts`, `style.css`, 새 `confirm-card.ts`와 `ConfirmCard.tsx`, `admin/Profiles.tsx`. `api.ts`와 `export.ts`는 두 화면의 파일이 같은 바이트여야 한다(`test/desktop-web/visual-parity.test.ts`). `confirm-card.ts`도 그 목록에 넣는다. 앱 화면은 여기에 `bridge.ts`, 그리고 화면 밖의 `desktop/preload.cjs`, `desktop/main.mjs`를 더 고친다.

**보내기와 받기**

- `Chat.tsx`의 `sendStream` 본문에 `cards: true`를 더한다.
- `onEvent`: `card` 사건은 카드 줄을 더하거나(열림) `id`가 같은 줄을 고친다(닫힘). 이름이 `ask_user`인 `tool_start`·`tool_end`는 줄을 만들지 않는다. 다만 열린 카드 없이 온 `ask_user`의 실패(`tool_end`의 `ok: false`)는 지금의 도구 실패 줄로 보인다(틀린 호출을 볼 수 있게).
- 상태 읽기의 `card`는 위 7처럼 쓴다.
- 답은 `POST …/card`. 보내는 동안 카드의 입력을 잠그고 단추 글을 `보내는 중…`으로 바꾼다. 204 뒤에는 닫힘 사건을 기다려 접는다.

**기록에서 다시 그리기(`history.ts`의 `toChat`)**

- 이름이 `ask_user`인 `toolCall`은 도구 줄이 아니라 카드 줄이 된다. 내용은 `arguments`에서 서버와 같은 정리(한 줄, 길이)를 거쳐 읽고, 모양이 맞지 않으면 지금의 도구 줄로 둔다.
- 짝은 `toolResult.toolCallId`와 `toolCall.id`로 맞춘다.

| 결과 | 그리는 것 |
|---|---|
| 오류가 아니고 글이 `outcome`을 가진 JSON | 그 결과의 접힌 카드 |
| 오류이고 글이 `cancelled` | 취소됨 |
| 그 밖의 오류 | 카드가 아니다. 지금처럼 `ask_user 실패` 줄과 까닭 |
| 결과가 없음 | 그 세션에 살아 있는 카드가 있으면(상태나 스트림) 그 카드가 이 자리이므로 따로 그리지 않는다. 없으면 취소됨 |

**열린 카드**

- 자리: 대화 흐름 안, 그 턴의 마지막 줄 다음. 카드가 열리면 화면이 맨 아래를 따라간다(지금의 따라가기 규칙).
- 질문 카드: `<section role="group" aria-labelledby=…>` 안에 제목 `질문 카드`, 질문마다 `<fieldset>`과 `<legend>`(질문 글), 하나 고르기는 라디오, 여럿 고르기는 체크박스와 도움말 `여러 개 고를 수 있습니다`, 그 아래 글 칸(레이블 `직접 입력`). 하나 고르기에서 직접 입력에 글을 쓰면 고른 라디오가 풀리고, 라디오를 고르면 직접 입력이 비워진다. 맨 아래 단추 `답 보내기`(모든 질문에 답이 있어야 켜진다)와 `<시:분>까지 기다립니다`(`expiresAt`).
- 승인 카드: 제목 `승인 카드`, 에이전트가 준 제목 한 줄, "이름: 값" 줄은 `<dl>`, 메모 한 줄, 단추 `승인`과 `거절`. `거절`을 누르면 글 칸(레이블 `거절 까닭 (선택)`)과 단추 `거절 보내기`, `돌아가기`가 열린다. 단추 아래 작은 글: `에이전트가 스스로 묻는 확인입니다. 거절해도 플랫폼이 그 일을 막지는 않습니다.`(아래 "결정한 것" 6)
- 초점: 카드가 열리면 카드의 제목(`tabIndex={-1}`)으로 옮긴다. 승인 단추에 바로 두지 않는다(Enter 한 번으로 승인되지 않게). 알림 영역(`role="status"`)에 `질문 카드가 열렸습니다` 또는 `승인 카드가 열렸습니다`를 낸다. 카드가 닫히고 턴이 끝나면 초점은 지금처럼 입력 칸으로 돌아간다.
- 키보드: 라디오·체크박스·단추는 브라우저 기본 동작이다. 직접 입력에서 Enter는 답을 보내되 한글 조합 중에는 보내지 않는다(`composer.ts`의 `sendsOnKey`와 같은 검사). 답이 모자라면 보내지 않는다.
- 카드가 열려 있는 동안 입력 칸은 지금처럼 잠겨 있고 중단 단추는 그대로다. 입력 칸 위 도움말: `에이전트가 답을 기다리고 있습니다`. 점 세 개 표시(`.typing`, `aria-label="응답 생성 중"`)는 내지 않는다.
- 답 보내기의 오류: 409는 `이미 답한 카드입니다`, 410은 `기다리는 시간이 지났습니다`, 404는 `카드가 닫혔습니다`, 그 밖은 지금의 `errText`. 카드 아래에 `role="alert"`로 보인다.

**접힌 카드**(답한 뒤와 기록에서. 누를 수 없고 입력이 없다)

| 결과 | 한 줄 |
|---|---|
| 질문에 답함(질문마다 한 줄) | `<질문> — <고른 답>, <고른 답>` 직접 입력이 있으면 뒤에 ` · 직접 입력: <글>` |
| 승인 | `<제목> — 승인함` |
| 거절 | `<제목> — 거절함` 까닭이 있으면 `: <까닭>` |
| 답 없음 | `<질문 또는 제목> — 답 없음` |
| 취소됨 | `<질문 또는 제목> — 취소됨` |

앞에 작은 표시 `질문 카드` 또는 `승인 카드`를 둔다. 승인 카드의 "이름: 값" 줄은 접힌 모양에서 `<details>`로 펼쳐 볼 수 있다(무엇을 승인했는지 남게).

**내보내기와 복사**: 대화 내보내기(`export.ts`)는 카드 줄을 `> [질문 카드] <접힌 한 줄>` 인용 줄로 적는다. "원문 복사"와 "글 복사"는 에이전트의 답 줄에만 있으므로 바뀌지 않는다.

**알림**

- 웹 화면: 그 세션의 카드가 열려 있는 동안 `document.title`을 `확인 필요 · <원래 제목>`으로 바꾸고, 닫히거나 그 채팅을 떠나면 되돌린다.
- 앱 화면: 창 제목은 화면이 바꿀 수 없으므로 preload에 `attention(on: boolean)`(`cowork:attention`)을 더한다. 주 프로세스는 다른 처리기처럼 관문의 출처에서 온 요청만 받는다. 켜면 창 제목을 `확인 필요 · <원래 제목>`으로 바꾸고, 창에 초점이 없으면 `win.flashFrame(true)`를 부른다. 끄거나 창이 초점을 얻으면 깜빡임을 끄고, 끄면 제목을 되돌린다.

**프로파일 화면**(`admin/Profiles.tsx`의 도구·격리 묶음): 체크박스 `확인 카드`, 도움말 `에이전트가 일하다가 선택지나 승인을 카드로 묻습니다.` 저장하면 `profile.json`의 `confirmCards`가 된다. 없는 프로파일은 켠 것으로 보인다. 일을 맡은 세션과 화면 없는 호출에는 켜도 생기지 않는다는 한 줄을 도움말 뒤에 붙인다: `웹 화면과 앱 화면의 대화에서만 생깁니다.`

### 11. 프로파일과 서버 설정

- `src/shared/profile.ts`: `Profile.confirmCards: boolean`. `raw.confirmCards`가 불리언이 아니면 422 `profile "<이름>": confirmCards must be a boolean`, 없으면 `true`. 반영은 다음 프로세스 시작부터다(프로파일을 프로세스마다 다시 읽는다). 쉬는 프로세스는 지금의 "실행 중 세션에 바로 적용"으로 바꿀 수 있다.
- `src/shared/settings-table.ts`: `edit("CONFIRM_WAIT_MIN", "session", "확인 카드 대기 시간", "확인 카드의 답을 기다리는 최대 분입니다. 지나면 답 없음으로 턴이 이어집니다.", int(30, 1, 240, "분"))`. 서버 설정 화면은 이 표를 그리므로 화면 코드는 바뀌지 않는다.
- `single-node.env.example`에 `# CONFIRM_WAIT_MIN=30`을 더한다.

## 함께 고칠 것 (AGENTS.md)

공개 엔드포인트가 바뀐다: 메시지 요청의 `cards`, 스트림 사건 `card`(두 스트림), `POST …/card`(새), `GET /v1/sessions/<profile>/<id>`의 `card`.

| 곳 | 고칠 것 |
|---|---|
| `examples/agent-api/client.ts` | `MessageRequest.cards`, `AgentEvent`와 `AttachEvent`에 `card` 사건 타입, 답 본문 타입, `answerCard(s, answer)`, `status(s)`(`{ running, card? }`. 지금은 상태를 읽는 함수가 없다) |
| `examples/agent-api/chat.ts` | 터미널이 사람에게 붙어 있을 때만 `cards: true`를 보내고, 카드가 열리면 선택지를 번호로 보여 주고 한 줄을 읽어 답한다 |
| `examples/agent-api/README.md` | 메시지 JSON 형식에 `cards`와 `card` 사건, 답 엔드포인트와 오류 표, "밝히지 않으면 지금과 같다", 붙는 스트림에서는 밝히지 않아도 `card`가 온다는 것, 옛 관문은 `cards`를 400으로 거절한다는 것 |
| `examples/web-client/agent-web.js` | `@typedef`(요청, 사건, 답), `answerCard`, `status` |
| `examples/web-client/index.html` | 카드를 그리고 답을 보내는 가장 작은 화면(선택지 단추, 직접 입력, 승인·거절) |
| `examples/web-client/server.mjs` | `/v1/`을 통째로 넘기므로 바뀌지 않는다(확인만) |
| `examples/web-client/README.md` | 위와 같은 설명 |
| `examples/mcp-client/README.md` | "확인 카드는 지원하지 않는다: MCP로 보낸 메시지에서는 에이전트가 카드를 띄우지 않는다" 한 문단. `client.ts`, `ask.ts`는 바뀌지 않는다(확인만) |
| `examples/review-actions/` | `POST /review`가 바뀌지 않으므로 그대로다 |
| `desktop/web/` | 위 "화면" |
| 운영 문서 | `docs/runbook.md`(3장 "참고: profile.json 칸"에 `confirmCards`, 4장 에이전트 서버 환경 변수 표와 화면에서 고치는 값 목록에 `CONFIRM_WAIT_MIN`, 6장에 "참고: 확인 카드"와 curl 예, 고칠 수 있는 값 개수 24 → 25: 11장 "참고: 관리 화면별 안내", 16장 "참고: 설정 파일", 25장), `docs/ops-manual.html`(새 절 7.20 확인 카드. 지금 마지막이 7.19다. 5.4 에이전트 서버 표), `docs/design-overview.html`(기능 표, 서버 설정 값 개수가 적힌 F69 줄과 화면 표), `docs/profile-session-faq.md`(카드가 뜨지 않는 까닭), `docs/examples-guide.md`, `docs/stream-reattach-cautions.md`(붙는 스트림의 새 사건), `docs/server-settings-cautions.md`(고침 항목 24 → 25), `desktop/README.md`(preload 함수 여섯 → 일곱), `desktop/web/docs/parity.md`, `single-node.env.example` |
| 주의사항 문서 | 새 `docs/confirm-cards-cautions.md`(아래) |
| 용어 | `GLOSSARY.md`에 확인 카드, 질문 카드, 승인 카드(이 문서와 함께 넣었다) |

`docs/confirm-cards-cautions.md`에 적을 것:

- **안전장치가 아니다.** 에이전트가 묻지 않을 수 있고, 거절을 무시할 수 있고, 승인받은 것과 다른 일을 할 수 있다. 플랫폼은 어느 것도 막지 않는다. 막는 것은 지금처럼 프로파일의 도구 목록, 경로 차단, 격리다.
- 카드의 글은 에이전트가 쓴 요약이다. 실제로 할 일과 같다는 보장이 없다.
- 기다리는 턴이 `MAX_ACTIVE` 한 칸과 Pi 프로세스를 잡는다. `CONFIRM_WAIT_MIN`을 크게 잡을수록 오래 잡는다.
- 서버를 다시 시작하거나 임대가 넘어가면 기다리던 카드는 사라지고 그 턴은 끊긴다.
- 기다리는 동안 그 세션에 온 다른 메시지는 줄을 선다.
- 세션의 주인만 카드에 답할 수 있다. 관리자도 다른 사람 세션의 카드에는 답하지 못하고(403 `forbidden`), 세션의 다른 엔드포인트와 규칙이 다르다(`moveSession`과 같다).
- 알림은 그 세션의 채팅이 열려 있을 때만 생긴다. 세션 목록에는 표시가 없다.
- 한 프로세스에서 카드를 다루는 클라이언트와 그렇지 않은 호출이 번갈아 오면 그때마다 프롬프트가 바뀐다(모델 캐시를 한 번 잃는다).
- 아래 "확인하지 않은 것" 전부.

## 시험

| 층 | 파일 | 볼 것 |
|---|---|---|
| 규칙 | `test/agent-server/confirm-cards.test.ts`(새) | `parseCard`의 한도마다 통과와 거절(개수, 길이, 겹친 선택지, 줄바꿈 정리, 모르는 칸, 종류와 맞지 않는 칸). 답 검사(하나 고르기에 둘, 범위 밖 번호, 빠진 질문, 직접 입력만). 결과 글 네 가지. 답과 시간이 겹칠 때 한쪽만 이김. 이미 기다리는 카드가 있을 때, 답 없음 뒤의 다시 묻기. 중단 신호로 `cancelled`. 404·409·410의 구분과 턴이 끝난 뒤의 404 |
| 어댑터 | `test/agent-server/pi-adapter.test.ts`, `test/fixtures/fake-pi.mjs` | 두 제목이 처리기로 가고 답이 `extension_ui_response`로 나감. `--tools`와 `-e`. 중단하면 `cancelled`. 처리기가 낸 `card` 사건이 `send`의 사건으로 나옴 |
| 실행기 | `test/agent-server/session-runner.test.ts` | 카드가 열려 있는 동안 시간 제한이 멈추고 닫히면 남은 시간으로 이어짐. 열린 채 중단 |
| 세션 시작 | `test/agent-server/session-start.test.ts` | `confirmCards`가 꺼졌거나 `meta.parent`가 있으면 `askUser`가 없음. 컨테이너 마운트. 자유 프로파일 |
| 관리자·HTTP | `test/agent-server/session-manager.test.ts`, `http.test.ts`, `turn-log.test.ts`, `running.test.ts` | `?cards=1`이 턴의 밝힘이 됨. 밝히지 않은 턴의 호출은 오류 결과. 상태의 `card`. `POST /internal/…/card`의 응답들. 카드 사건이 사건 기록에 들어가 뒤에 붙은 클라이언트가 받음 |
| 실제 Pi | `test/contract/ask-user-pi.test.ts`(새, `npm run test:pi`) | 밝힌 턴에만 모델 요청에 `ask_user`가 있음. 답이 도구 결과로 모델에 감. 중단 뒤 다음 턴이 돎. 기록의 호출·결과 모양(위 "Pi에서 확인한 것"을 시험으로 고정) |
| 관문 | `test/gateway/`(메시지, 상태, 새 `/card`) | `cards`가 질의로 넘어감. `stream` 없이 `cards`면 400. 에이전트 호출에서는 버림. `/card`의 권한(다른 사용자 403, 관리자도 다른 사람 세션이면 403, 주인 통과, 쿠키의 Origin)과 응답을 그대로 넘김. `ops.status`가 `card`를 지나가게 함. MCP `send_message`와 예약은 `cards`를 보내지 않음 |
| 공유 | `test/shared/settings-table.test.ts`, `test/gateway/settings.test.ts`, 프로파일 검사 시험 | `CONFIRM_WAIT_MIN`의 범위. `confirmCards`의 기본과 422. `Profile`을 직접 만드는 시험 파일 8곳(10군데)에 새 칸을 더한다 |
| 화면 | `test/web/confirm-card.test.ts`, `test/desktop-web/confirm-card.test.ts`(새), 두 쪽의 `history.test.ts`, `api.test.ts`, `export.test.ts`, `reattach.test.ts`, `visual-parity.test.ts` | 순수 모듈: 답이 다 찼는지, 하나 고르기와 직접 입력의 서로 지우기, 답 본문 만들기, 접힌 한 줄 다섯 가지, 제목 글. `toChat`의 카드 줄과 짝 맞추기 네 경우. 화면에는 그리기 시험 틀이 없으므로 부품의 규칙은 순수 모듈에 두고 `Chat.tsx`·`ConfirmCard.tsx`는 소스 글 검사와 브라우저 확인으로 본다 |
| 앱 | `test/desktop-web/bridge.test.ts`(`desktop/preload.cjs`를 읽는 시험은 지금 이것 하나다) | `attention`이 preload와 `bridge.ts`에 같이 있음. 주 프로세스의 처리기(`desktop/main.mjs`)는 자동 시험이 없다 |
| 예제 | `test/examples/agent-api.test.ts`, `web-client.test.ts` | `cards`가 본문에 실림, `card` 사건이 `onEvent`로 옴, `answerCard`와 `status`의 경로와 본문, 오류는 `ApiError` |

끝낼 때: `npm run typecheck`, `npm test`, `npm run test:pi`, 두 화면 빌드. 브라우저에서 두 화면: 질문 카드(하나·여럿·직접 입력), 승인·거절(까닭), 답 없음(한도를 1분으로), 중단, 새로 고침 뒤 다시 보임, 두 탭에서 한쪽이 답함, 탭 제목, 앱의 창 제목과 깜빡임, 키보드만으로 답하기, 화면 읽기 프로그램의 알림.

## 구현 순서

1. **약속을 코드에 적는다(먼저, 혼자).** `src/shared/types.ts`의 `AgentEvent`에 `card`, `profile.ts`의 `confirmCards`, `settings-table.ts`의 `CONFIRM_WAIT_MIN`, `Profile`을 만드는 시험 고치기. 확인: `npm run typecheck`, `npm test`.
2. **에이전트 서버.** 2a `confirm-cards.ts`와 그 시험(순수) → 2b 확장, 어댑터, 실행기, 세션 시작, 관리자, HTTP, `main.ts` → 2c 실제 Pi 시험. 2a가 끝나야 2b를 한다.
3. **관문.** 메시지 스키마와 질의, `/card`, 상태. 지금의 관문 시험처럼 가짜 에이전트 서버로 확인한다.
4. **웹 화면.** 순수 모듈과 시험 → 부품과 `Chat.tsx` → 프로파일 화면 → 탭 제목.
5. **앱 화면.** 4와 같은 내용에 preload와 주 프로세스의 `attention`.
6. **예제**와 `test/examples`.
7. **문서**와 주의사항 문서. 이름, 기본값, 오류 글을 최종 코드에서 찾아 대조한다.
8. **통합 확인.** 실제 Pi와 브라우저(위 "끝낼 때").

1이 병합된 뒤 2, 3, 4, 5, 6은 이 문서의 약속(사건, 엔드포인트, 오류 글)만 보고 서로 다른 작업 트리에서 함께 할 수 있다. 4와 5는 같은 바이트여야 하는 파일(`api.ts`, `export.ts`, `confirm-card.ts`)이 있으므로 4를 먼저 병합하고 5가 그 파일을 복사한다. 7은 2~6이 모두 병합된 뒤, 8은 맨 끝이다.

## 위험

- **승인 카드를 안전장치로 믿는다.** 카드의 작은 글, 프로파일 도움말, 주의사항 문서, 운영 안내서에 같은 말을 적는다.
- **기다리는 세션이 자리를 채운다.** `MAX_ACTIVE`가 작은 설치에서 여러 사람이 카드를 둔 채 자리를 뜨면 새 요청이 막힌다. 턴마다 답 없음 한 번으로 묶고, 한도를 서버 설정으로 줄일 수 있게 한다.
- **모델이 규칙을 따르지 않는다.** 너무 자주 묻거나, 물어야 할 때 묻지 않는다. 규칙은 글일 뿐이다. 프로파일에서 끌 수 있다.
- **Pi 버전에 따라 턴마다 켜고 끄기가 다를 수 있다.** 서버의 안전망(밝히지 않은 턴의 호출은 오류)이 받는다.
- **카드의 글로 사용자를 속인다.** 에이전트가 읽은 자료의 글이 카드에 그대로 실릴 수 있다. 글자 그대로만 그리고 길이를 묶지만, 내용의 참은 보장하지 않는다.

## 확인하지 않은 것

- Pi 1.5.2의 동작 전부(턴마다 켜고 끄기, `execute`의 인자, 기록의 모양, 중단 뒤의 기록). 저장소에는 1.8.0만 있다.
- 가짜 모델(OpenAI 호환 chat completions) 밖의 모델 형식에서 턴마다 도구를 바꿀 때의 프롬프트 모양과 캐시.
- 한 답에서 `ask_user`를 둘 부르는 경우. Pi 문서는 같은 답의 도구 호출을 함께 돌린다고 하지만 가짜 모델은 호출을 하나만 낸다. 둘째가 오류 결과를 받는 것은 시험으로 고정해야 한다.
- `SYSTEM.md`(대체 방식) 프로파일에서 모델이 도구 설명만으로 규칙을 따르는지. 가짜 모델은 규칙을 읽지 않으므로 실제 모델로만 볼 수 있다.
- 빈 `SYSTEM.md`에서 Pi가 기본 프롬프트를 쓰는지(코드만 읽었다).
- 앱의 `win.flashFrame`과 창 제목 바꾸기(Electron 창에는 자동 시험이 없다).
- 앞단 프록시가 30분 넘게 열린 스트림을 끊는지(ping은 15초마다 간다).
- 화면 읽기 프로그램에서의 실제 읽힘.

## 구현하는 사람에게 맡기는 것

- `confirm-cards.ts` 안의 자료 구조와, 관리자·실행기 사이에서 시간 제한을 멈추는 함수의 꼴.
- 카드의 배치, 색, 여백(`style.css`). 두 화면의 기존 `details.tool`, `.badge`, `.alert`를 따른다.
- 예제 `chat.ts`의 터미널 입력 모양과 `index.html`의 카드 모양.
- 관문 시험을 어느 파일에 둘지.

## 결정한 것 (소유자, 2026-12-11)

문서가 잡은 쪽대로 정했다. 5번만 문서와 다르다.

1. **카드를 기다리는 시간을 턴 시간 제한에서 뺀다.** 2026-12-11 결정: 뺀다. 턴마다 답 없음은 한 번.
2. **행동 규칙을 두는 자리(정한 것 13과 11).** 2026-12-11 결정: 도구 설명과 도구의 `promptGuidelines`에만 둔다. `[확인 카드]` 묶음은 쓰지 않는다.
3. **Pi 1.5.2 프로파일.** 2026-12-11 결정: 모든 버전에 주고 안전망(밝히지 않은 턴의 호출은 오류 결과)에 기댄다. 1.5.2는 확인하지 못한 채 둔다.
4. **다른 세션을 보고 있을 때의 알림.** 2026-12-11 결정: 이번에는 하지 않는다. 세션 목록에는 표시가 없다.
5. **누가 카드에 답하는가.** 2026-12-11 결정(문서와 다름): **세션의 주인만 답한다. 관리자는 답하지 못한다.** 답 엔드포인트만 `moveSession`처럼 주인 검사를 쓰고, 주인이 아니면 403 `forbidden`이다. 다른 세션 엔드포인트는 그대로 주인과 관리자다.
6. **승인 카드의 작은 글.** 2026-12-11 결정: 늘 보인다.
7. **기다리는 동안 그 세션에 온 다른 메시지.** 2026-12-11 결정: 지금 규칙대로 줄을 선다.
8. **서버를 끌 때 기다리는 카드.** 2026-12-11 결정: 지금 규칙 그대로(도는 답처럼 `DRAIN_SEC` 뒤에 끊긴다).

## 내가 정한 것

- 이름: `ask_user`, `card`, `cards`, `confirmCards`, `CONFIRM_WAIT_MIN`, `…/card`, 파일 이름.
- 글의 한도(질문 300자, 선택지 100자, 제목 120자, 줄 이름 40자·값 200자, 메모 200자, 직접 입력 1000자, 거절 까닭 500자)와 "한 줄로 정리, 넘으면 자르지 않고 거절".
- 카드는 세션에 하나만 기다린다. 둘째 호출은 오류 결과.
- 한 턴에서 답 없음이 나온 뒤의 `ask_user`는 바로 오류 결과.
- 시계는 에이전트 서버 하나. Pi의 `timeout`은 쓰지 않는다.
- 카드 id는 서버가 만든 UUID이고 경로가 아니라 본문에 싣는다.
- 결과 글은 한 줄 JSON이고 거절과 답 없음에는 할 일을 적은 `note`를 넣는다. 화면은 같은 글을 읽어 접힌 카드를 그린다(도구 결과의 `details`는 쓰지 않는다).
- 상태 말 여섯: `open`, `answered`, `approved`, `rejected`, `no_answer`, `cancelled`.
- 답은 204, 오류는 404 `card not found` / 409 `card already answered` / 410 `card expired` / 400 `answer does not match the card`.
- `cards`는 `stream: true`와 함께만(400), 에이전트 호출에서는 버림, 내부 구간은 질의 `?cards=1`.
- 감사 로그에 남기지 않는다.
- 규칙의 글(도구 설명의 문장, `promptGuidelines`의 줄). 규칙을 두는 자리는 소유자의 결정을 다르게 읽은 것이라 "결정한 것" 2에 올렸다. Pi 기본 프롬프트를 쓰는 프로파일에서는 규칙이 두 번 보인다.
- 모든 질문에 답해야 보낼 수 있다. 하나 고르기는 선택지 하나와 직접 입력 가운데 하나다. 선택지는 번호로 보낸다.
- 화면의 글 전부, 초점을 카드 제목에 두는 것, 승인 카드의 줄을 접힌 모양에서 펼쳐 볼 수 있게 한 것, 내보내기의 인용 줄.
- 세션 목록은 바꾸지 않는다. 서버를 끌 때의 카드는 도는 답과 같이 다룬다.
- 예제 모듈에 `status`를 더한다(기다리는 카드를 다시 찾으려면 필요하다).

## 구현에서 달라진 점

| 어디 | 문서 | 구현 | 까닭 |
|---|---|---|---|
| 웹 화면: `Line` | 카드 줄의 모양을 정하지 않음 | `Line.role`에 `"card"`를 더하고 `Line.card`(`id`, `spec`, 열림 `open`, 결과 `result`)를 둔다. 카드의 글(`text`)은 질문 첫 줄이나 제목이다 | 카드의 규칙과 모양을 `confirm-card.ts`(import 없음)에 모아 `history.ts`는 짧은 연결만 갖게 하려고. 앱 화면의 `history.ts`는 이미 웹 화면과 다르므로(도구 줄의 완료·실패 표시) 같은 바이트로 두지 못한다 |
| 웹 화면: 결과 없는 호출 | "살아 있는 카드가 있으면 따로 그리지 않고, 없으면 취소됨" | `toChat`은 결과 없는 카드 줄을 그대로 내고, 그리는 쪽이 `settle(lines, locked)`로 정한다: 도는 턴의 마지막 사용자 줄 뒤의 것은 숨기고(스트림·상태의 카드가 그 자리) 나머지는 취소됨 | `toChat`은 도는 턴을 알지 못하는 순수 함수다 |
| 웹 화면: 상태에 `card`가 없을 때 | "닫힌 것은 다음 상태 읽기에서 `card`가 없어진 것으로 안다" | 도는 중인데 `card`가 없으면 화면의 열린 카드를 지운다. 접힌 모양은 턴이 끝난 뒤 기록에서 그린다 | 답할 수 없는 카드가 열린 채 남지 않게 |
| 웹 화면: 내보내기 | 닫힌 카드의 인용 줄 | 결과 없는 카드(열린 것 포함)는 `취소됨`으로 적는다 | 내보내기 단추는 턴이 도는 동안(`busy`) 잠기므로 열린 카드를 적는 일은 다른 탭이 돌리는 턴을 볼 때뿐이다 |
| 앱 화면: `history.ts` | 웹 화면의 연결을 그대로 | `cards` 맵과 카드 분기를 더하고, 앱의 `calls`·`marked`는 카드 호출을 건너뛴다. 모양이 맞지 않는 `ask_user` 호출은 앱의 도구 줄이므로 결과가 오면 `ask_user 실패`로 바뀐다(웹은 이름만 남는다) | 앱 화면의 도구 줄은 결과로 완료·실패를 표시한다 |
| 앱 화면: `attention` | `attention(on: boolean)`, 켜면 제목에 접두와 깜빡임 | `cowork:attention`이 불리언이 아니면 오류로 거절하고, 처음 창 제목(`MAGENTA Cowork <버전>`)을 기억해 켜고 끌 때 그것으로 만든다. `Chat.tsx`는 `bridge()`가 있을 때만 부르고 닫히거나 떠날 때 `false`를 부른다. 창의 `focus`에서는 깜빡임만 끈다 | 제목 글은 화면이 정하지 않게 하려고(화면은 불리언만 보낸다) |
| 앱 화면: 파일 | `style.css`의 `.confirm*` | 앱의 색 변수로 바꿨다(`--surface`→`--card`, `--accent-border`→`--acc-border`, `--text-muted`→`--dim`) | 두 화면의 색 이름이 다르다 |
| 시험 | `visual-parity.test.ts`의 같은 바이트 목록에 `confirm-card.ts` | 아직 더하지 않았다(웹 화면 작업의 범위 밖). `api.ts`·`export.ts`는 앱 화면이 복사하기 전까지 그 시험이 실패한다 | 앱 화면 작업이 파일을 복사하면서 목록에 더한다 |
| 시험(앱 화면 작업 뒤) | 위 행 | 앱 화면 작업이 `confirm-card.ts`와 `ConfirmCard.tsx`를 목록에 더했고 `api.ts`·`export.ts`를 복사했다 | 위 행이 말한 대로 |
| 3 관문 | 본문 검사: `picked`는 0~5개, `text`는 1000자까지 | `answers[]`의 `picked`와 `text`는 둘 다 선택이다(칸이 있으면 위 한도). 칸 없이 오면 관문은 통과시키고 에이전트 서버가 카드와 맞는지 본다 | 문서가 필수라고 하지 않았다. 맞는지는 에이전트 서버의 일이다 |
| 3 관문 | 에이전트의 호출에서는 `cards`를 버린다 | `stream` 없이 `cards: true`를 보낸 에이전트의 호출은 400이 아니라 버려져 그냥 처리된다 | "버린다"를 글자 그대로 읽었다. 400은 사람 클라이언트에만 간다 |
| 3 관문 | `card`는 `running`이 참일 때만 있다 | 관문은 객체인 `card`만, `running`이 참일 때만 싣는다. 그 밖의 값은 버린다 | 옛 서버나 어긋난 답이 화면에 닿지 않게 |
| 2 에이전트 서버 | 1: 틀린 호출의 글 목록 | `multiple`이 불리언이 아니면 `ask_user: question <n>: multiple must be true or false`(`confirm-cards.ts`의 `parseCard`). 질문 항목과 줄 항목 안의 모르는 칸도 `ask_user: unknown field "<이름>"` | 본문에 그 경우의 글이 없다 |
| 2 에이전트 서버 | 1: `rows` 0~8개 | `rows`가 없으면 빈 목록으로 받는다(`{ kind: "approval", title }`가 통과) | 0개를 허용하므로 칸이 없는 것도 같이 본다 |
| 2 에이전트 서버 | 1: "길이를 센다" | 길이는 JavaScript 문자열 길이(UTF-16 단위, `String.length`)다. 이모지 하나는 2로 센다. 정리는 `\p{Cc}`(U+0000~001F, U+007F~009F)와 U+2028·U+2029를 빈칸으로 바꾸고 앞뒤 빈칸을 뗀다(`oneLine`) | 화면의 `confirm-card.ts`가 같은 셈을 써야 서버와 판단이 같다 |
| 2 에이전트 서버 | 3: 도구 인자 스키마 | 모델이 보는 `parameters`는 형과 설명만 있고 `required`·`enum`·길이가 없다(`ask-tool.ts`) | Pi가 스키마로 먼저 거절하면 서버의 `ask_user: …` 글이 닿지 않는다. 실제 Pi에서 `kind: "poll"`이 서버 글로 돌아오는 것을 시험으로 고정했다(`test/contract/ask-user-pi.test.ts`) |
| 2 에이전트 서버 | 3: 턴 물음의 답 | 처리기 답은 `{ ok: true, text: "on" }` 또는 `"off"`. `ctx.ui.input`이 던지면 도구 목록을 그대로 두고, 답이 `"on"`이 아니면(JSON이 아님, 고정 문구, Pi의 `undefined` 포함) 끈다 | 본문의 "아니면 끈다"와 "실패해도 그대로 둔다"를 이렇게 나눴다 |
| 2 에이전트 서버 | 5: 에이전트 서버의 본문 검사 | 내부 경로 `POST /internal/sessions/<profile>/<id>/card`도 관문과 같은 스키마로 검사한다(모르는 칸 400). `answers[]`의 `picked`·`text`가 없으면 `[]`·`""`로 읽는다. 승인(`approve: true`)에 `reason`이 있으면 400 `answer does not match the card` | 내부 구간도 받는 쪽에서 모양을 확인한다. 본문의 "거절일 때 reason"을 그대로 따른 것이다 |
| 2 에이전트 서버 | 3: `session-manager.ts`의 이름 | 기다리는 한도는 관리자 설정 `confirmWaitMin`(분, 없으면 30)으로 받고 `main.ts`가 `CONFIRM_WAIT_MIN`을 `editInt`로 읽어 넘긴다. 실행기 옵션 `SendOptions.cards`가 턴의 밝힘이다 | 구현하는 사람에게 맡긴 부분 |
| 2 에이전트 서버 | 시험 표: 관리자·HTTP | 카드의 관리자·HTTP 시험은 `test/agent-server/turn-log.test.ts`(사건 기록, 붙는 스트림, 상태의 `card`, `POST /internal/…/card`의 204·409·404, 밝히지 않은 턴의 오류, 중단)와 `http.test.ts`(`?cards=1`, 상태, 본문 검사, 오류 전달)에 두었다. `session-manager.test.ts`, `running.test.ts`는 고치지 않았다 | 시험이 쓰는 각본 어댑터가 `turn-log.test.ts`에 있다 |
