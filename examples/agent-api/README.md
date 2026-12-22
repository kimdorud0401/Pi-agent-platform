# 인증키로 API 호출하기

처음이라면 [예제 설명서](../../docs/examples-guide.md)부터 읽는다.

- `client.ts`: 관문 API를 부르는 모듈. 의존성이 없어서 이 파일만 복사해 써도 된다(Node 22.19.0 이상).
- `chat.ts`: 모듈을 쓰는 예제. 세션을 만들고, 질문을 보내고, 답을 출력하고, 세션을 지운다. 터미널에 사람이 붙어 있으면 확인 카드도 받아 번호나 글로 답한다.

## 실행

키는 관리 화면의 `인증키` 메뉴에서 발급한다. 키에 쓸 프로파일 권한이 있어야 한다.

```sh
AGENT_URL=http://localhost:8080 AGENT_KEY=<키> node examples/agent-api/chat.ts "L7 lot의 현재 이슈를 요약해줘"
```

PowerShell:

```powershell
$env:AGENT_URL = "http://localhost:8080"; $env:AGENT_KEY = "<키>"
node examples/agent-api/chat.ts "안녕?"
```

| 환경 변수 | 뜻 |
|---|---|
| `AGENT_URL` | 관문 주소 |
| `AGENT_KEY` | 인증키 |
| `AGENT_PROFILE` | 프로파일 이름. 비우면 키로 쓸 수 있는 첫 프로파일 |
| `AGENT_LOT` | 주면 그 lot에 묶인 세션을 만든다 |
| `KEEP` | `1`이면 끝나도 세션을 지우지 않는다 |

## 모듈 쓰기

```ts
import { agentClient } from "./client.ts";

const api = agentClient({ url: process.env.AGENT_URL!, key: process.env.AGENT_KEY! });
const session = await api.createSession("my-profile");
const reply = await api.send(session, "안녕?");               // reply.text가 답 전체
await api.send(session, { message: "이어서", timeoutSec: 600 }, (e) => { if (e.type === "text") process.stdout.write(e.delta); }); // 오는 대로
await api.deleteSession(session);
```

세션(`Session`)에는 선택 칸 `parent`와 `task`가 있을 수 있다. 일 나눠 맡기기가 켜진 자유 프로파일의 세션이 `delegate` 도구로 태스크를 맡겨 만든 세션이면 `parent`는 맡긴 세션의 id, `task`는 태스크 제목이다. 보통 세션에는 둘 다 없다.

- `api.tasks(session)`: 그 세션이 맡긴 태스크 목록(`GET /v1/sessions/<프로파일>/<id>/tasks`의 `tasks`, `TaskRecord[]`). 맡긴 적이 없으면 `[]`, 없는 세션은 404 `ApiError`. `state`는 `queued`, `running`, `done`, `failed`, `stopped`, `timeout` 가운데 하나다. `session`(맡은 세션의 id)은 메시지를 받기 전에 실패해 그 세션을 지운 태스크에는 없다(다른 에이전트 서버가 쥐었거나 다른 요청이 쓰는 중이라 남긴 세션은 있다). `now`는 도는 동안에만 있다(맡은 세션의 마지막 도구 `tool: <이름>`이나 답의 끝 200자). `reason`은 `done`이 아닌 태스크가 끝난 까닭(영어 문장. 알려진 오류가 아니면 `internal error`)이다. 기록 파일을 읽지 못하면 200과 읽은 만큼(빈 목록)이 온다.
- `api.deleteSession(session)`은 그 세션이 맡겨 만든 세션(`parent`가 그 세션의 id)도 함께 지운다. 응답은 그대로(204)다. 맡은 세션 하나만 지우면 그것만 지워진다.

## 세션 묶음

세션 묶음은 내 세션을 모아 두는 이름 붙은 단위다. 키의 주인(subject)마다, 프로파일마다 따로 있고 다른 사람(관리자 포함)에게는 보이지 않는다. 묶음에 워크스페이스를 적어 두면 그 묶음에서 만드는 세션이 그 폴더에서 일한다.

```ts
const g = await api.createSessionGroup("my-profile", { name: "배포 점검", workspace: "/data/work/deploy" }); // { id, name, workspace? }
const s = await api.createSession("my-profile", { group: g.id });   // workspace를 주지 않으면 묶음의 것을 쓴다. { group: g.id, workspace: "/data/work/x" }처럼 주면 그것이 이긴다
await api.moveSession(s, null);                                     // 묶음에서 뺀다. 다른 묶음 id를 주면 옮긴다
await api.updateSessionGroup("my-profile", g.id, { name: "점검" });  // 통째로 바꾼다: workspace를 빼면 지워진다
await api.deleteSessionGroup("my-profile", g.id);                   // 세션은 남는다
const groups = await api.sessionGroups("my-profile");               // [{ id, name, workspace? }]
```

- 이름은 앞뒤 공백을 뗀 뒤 1~60자(제어 문자 없음)이고 같은 이름은 409 `session group name already exists`, 51번째는 422 `at most 50 session groups per profile`이다.
- 묶음의 `workspace`는 세션을 만들 때 보내는 `workspace`와 같은 문자열(1~1024자)이다. 그 경로가 쓸 수 있는지는 세션을 만들 때 본다(워크스페이스를 받지 않는 프로파일은 400, lot과 함께는 400 `a workspace session cannot have a lot`).
- 묶음 파일이 깨졌거나(JSON이 아님, 모양이 다름) 남의 것이면 묶음을 읽는 모든 호출이 422 `session group file is broken; an operator must fix or remove it`이고, 파일을 읽을 수 없으면 500 `session group store is not readable`이다. 운영자가 고친다.
- 없는 묶음이나 남의 묶음은 404 `session group not found`다. 세션은 그 세션의 주인만 옮긴다(관리자도 남의 세션은 403).
- 세션의 `group`은 묶음 id다. 묶음을 지워도 세션의 `group`은 남으므로 목록에 없는 id는 묶음 없음으로 본다.
- MCP 도구에는 묶음이 없다(`create_session`은 `group`을 받지 않고 결과에도 없다).

## 라이브러리 읽기

라이브러리는 카테고리 → 항목 → 위키 페이지 순으로 이어진다. 카테고리는 자료를 묶은 큰 갈래(lot 포함), 항목은 그 안의 하나(예: lot 하나), 위키는 항목마다 정리된 마크다운 페이지다. 프로파일을 제한한 카테고리는 그 프로파일을 쓸 수 없는 키에게 없는 것과 같이 404로 답한다.

```ts
const cats = await api.library();                                   // [{ name, description, kind, wiki }]
const items = await api.libraryItems(cats[0].name);                 // [{ name, pages, wikiUpdatedAt }]
const pages = await api.wikiPages(cats[0].name, items[0].name);     // [{ path, title, bytes, updatedAt }]
const page = await api.wikiPage(cats[0].name, items[0].name, pages[0].path); // { path, content }
const found = await api.searchWiki("온도 이탈", { category: "lot" });  // { results: [{ category, item, path, title, line, text }], truncated }
```

없거나 볼 수 없는 카테고리는 `ApiError`(`status` 404)로 던진다.

`searchWiki`(`GET /v1/library/search?q=<글>&category=<선택>&item=<선택>`)는 볼 수 있는 카테고리 가운데 위키가 켜진 것의 페이지에서 `q`(2~100자)를 글자 그대로(정규식 아님), 대소문자를 가리지 않고 찾는다. `log.md`와 `code`는 뺀다. `line`은 1부터 세는 줄 번호, `text`는 맞은 줄(200자까지)이다. 결과 50건, 한 페이지 5건, 페이지 2,000개, 3초 가운데 먼저 닿는 데서 멈추고 `truncated: true`로 답한다. 1 MiB를 넘는 페이지는 건너뛴다. 관문 하나에서 검색이 이미 넷 돌고 있으면 503 `search is busy, try again`이다. 찾은 줄은 `wikiPage(category, item, path)`로 연다.

`kind`가 `code`인 카테고리는 저장소 이름만 돌려주고(`pages`와 `wikiUpdatedAt`은 null) 위키가 없어서 `wikiPages`는 404다. 위키를 끈 카테고리(`wiki: false`)는 관문에 `LIBRARY_SOURCE_VIEW=true`와 `LIBRARY_ROOTS`가 있으면 `libraryItems`가 원본 폴더의 항목(`pages`와 `wikiUpdatedAt`은 null)을 주고, 원본 파일을 `sourceFiles`와 `sourceFile`로 읽는다(아래). 없으면 원본 폴더를 읽지 않으므로 `libraryItems`가 빈 목록이다(켰다가 끈 카테고리는 예전에 만든 항목이 남을 수 있다).

```ts
const { files, truncated } = await api.sourceFiles("server-check", "srv01");   // [{ path, bytes, updatedAt }]
const text = await api.sourceFile("server-check", "srv01", files[0].path);      // { path, bytes, content, truncated }
```

`sourceFiles`(`GET /v1/library/<카테고리>/<항목>/files`)는 항목 폴더 아래 일반 파일을 8단계 폴더 안까지, 2,000개까지 준다(넘으면 `truncated: true`, 심볼릭 링크, 하드 링크가 둘 이상인 파일, 실행 폴더 표시 파일이 있는 폴더는 빠진다). `sourceFile`(`GET …/files/<경로>`)은 파일 앞 256 KiB를 글로 바꿔 준다(`bytes`는 파일 전체 크기, 잘렸으면 `truncated: true`). UTF-8과 CP949를 읽고, 글 파일이 아니면 415 `not a text file`이다. 위키가 켜진 카테고리, `lot`, `code`는 404 `category not found`, 관문의 원본 보기가 꺼져 있으면(`LIBRARY_SOURCE_VIEW=true`나 `LIBRARY_ROOTS`가 없음) 404 `source view is off`, 없는 파일은 404 `file not found`, 틀린 경로(`..` 등)는 400 `invalid file path`다. 쓰기와 MCP 도구는 없다.

## 메시지 JSON 형식

`POST /v1/sessions/<프로파일>/<세션>/messages`. 타입은 `client.ts`의 `MessageRequest`, `MessageReply`, `AgentEvent`, `CardEvent`, `CardAnswer`, `ErrorBody`다.

요청:

```json
{ "message": "L7 lot의 현재 이슈를 요약해줘", "timeoutSec": 600, "files": ["a.png"], "stream": true }
```

| 칸 | 필수 | 뜻 |
|---|---|---|
| `message` | 예 | 질문. 1~1,000,000자 |
| `timeoutSec` | 아니오 | 1~3600. 비우면 600 |
| `files` | 아니오 | 세션에 미리 올린 첨부 파일 이름, 10개까지 |
| `stream` | 아니오 | `true`면 아래 사건 스트림, 아니면 답 JSON 하나 |
| `cards` | 아니오 | `true`면 이 턴에서 확인 카드를 받고 답할 수 있다고 밝힌다. `stream: true`와 함께만 받는다(아니면 400 `cards needs stream: true`). JSON 불리언 그대로여야 한다(`"true"`, `1`은 400). 관리자가 남의 세션에 보내면 관문이 버린다(카드에 답할 수 있는 사람은 주인뿐). 아래 "확인 카드" |

이 밖의 칸을 넣으면 400이다.

답(스트림의 마지막 `done` 사건에 실려 오는 칸):

```json
{ "text": "…", "structured": { }, "at": 1797910231675, "contextPct": 12, "usage": { "input": 5300, "output": 240 } }
```

`stream`을 끄면 응답 본문에는 `text`와 `structured`만 온다(`at`, `contextPct`, `usage` 없음). `at`은 턴이 끝난 서버 시각(ms)이고, 답 평가를 보낼 때 `answerAt`으로 되돌려 주면 그 답의 모델과 프롬프트 버전을 찾는 데 쓰인다. `structured`는 프로파일에 `responseSchema`가 있을 때만 온다. 정해진 JSON 모양의 답이 필요하면 프로파일에 그 스키마를 넣고 `api.send<내타입>(…)`으로 받는다.

스트림(`stream: true`, `text/event-stream`): `data: <JSON>` 한 줄이 사건 하나이고, `done`이나 `error`가 마지막이다.

```
data: {"type":"text","delta":"안"}
data: {"type":"tool_start","name":"read","args":{"path":"wiki/overview.md"}}
data: {"type":"tool_end","name":"read","ok":true}
data: {"type":"tool_end","name":"bash","ok":false,"error":"ls: cannot access 'x': No such file or directory"}
data: {"type":"done","text":"안녕","at":1797910231675,"contextPct":12,"usage":{"input":5300,"output":240}}
data: {"type":"error","message":"…","status":503}
```

`card` 사건은 `cards: true`로 밝힌 턴에서만 온다(아래 "확인 카드").

`tool_end`의 `error`는 도구가 실패했을 때(`ok: false`)만 오는 실패 글이다. 2000자를 넘으면 잘리고 끝에 `…`가 붙는다. 실패 글이 없는 실패에는 오지 않는다.

답이 오래 걸리면 15초마다 `: ping`으로 시작하는 줄이 끼어든다(연결을 유지하는 신호). `data:`로 시작하지 않으므로 `client.ts`는 건너뛴다.

HTTP 오류 본문은 `{ "error": "…" }`다(한도에 걸린 429는 `scope`도 실린다).

## 확인 카드

에이전트가 일하다가 턴을 끝내지 않고 사용자에게 묻는 카드다. 선택지에서 고르는 **질문 카드**(질문 4개까지, 질문마다 선택지 2~5개와 직접 입력)와, 하려는 일을 요약해 승인·거절을 받는 **승인 카드**가 있다. 카드가 열려 있는 동안 턴은 열려 있고(턴 시간 제한은 흐르지 않는다), 답이 오면 같은 턴이 이어진다. 승인 카드는 에이전트가 스스로 묻는 대화 형식일 뿐 **안전장치가 아니다**: 거절해도 플랫폼이 그 일을 막지는 않는다.

```ts
const reply = await api.send(session, { message: "임시 폴더를 정리해줘", cards: true }, async (e) => {
  if (e.type !== "card" || e.state !== "open") return;     // 닫힘(answered, approved, rejected, no_answer, cancelled)은 접어 두면 된다
  if (e.kind === "approval") await api.answerCard(session, { id: e.id, approve: true });                    // 거절: { id, approve: false, reason: "다른 폴더" }
  else await api.answerCard(session, { id: e.id, answers: e.questions.map(() => ({ picked: [0], text: "" })) }); // 질문마다 하나
});
const { running, card } = await api.status(session);      // 화면을 다시 열 때: 기다리는 카드가 있으면 card(열림 사건)가 온다
```

- **밝히기.** `cards: true`를 보낸 턴에서만 에이전트가 카드를 띄운다. 밝히지 않은 호출은 지금과 같다. `cards`를 모르는 옛 관문은 이 칸을 400으로 거절한다. 사람이 없는 호출(예약, 배치)은 밝히지 않는다: 답할 사람이 없으면 카드가 한도까지 턴을 붙잡는다.
- **사건.** 카드 하나는 같은 `id`로 열림 한 번과 닫힘 한 번이다. 에이전트의 `ask_user` 도구의 `tool_start`·`tool_end`도 지금처럼 온다(카드를 그리는 클라이언트는 이 둘을 그리지 않아도 된다).

```
data: {"type":"card","id":"<uuid>","state":"open","kind":"question","expiresAt":"2026-12-11T05:30:00.000Z","questions":[{"question":"어느 브랜치를 기준으로 볼까요?","options":["main","release/2.4"],"multiple":false}]}
data: {"type":"card","id":"<uuid>","state":"open","kind":"approval","expiresAt":"…","title":"임시 폴더의 파일 12개를 지웁니다","rows":[{"name":"폴더","value":"D:/work/tmp"}],"note":"지운 뒤에는 복구할 수 없습니다."}
data: {"type":"card","id":"<uuid>","state":"answered","answers":[{"picked":[0],"text":""}]}
```

| `state` | 뜻 | 더 오는 것 |
|---|---|---|
| `open` | 답을 기다린다 | 카드 내용, `expiresAt`(서버 시계. 보여 주기만 하고 스스로 닫지 않는다) |
| `answered` | 질문 카드에 답했다 | `answers`(질문 순서. `picked`는 선택지 번호 0부터, `text`는 직접 입력) |
| `approved` | 승인했다 | 없음 |
| `rejected` | 거절했다 | `reason`(빈 글일 수 있다) |
| `no_answer` | 기다리는 한도(서버 설정 `CONFIRM_WAIT_MIN`, 기본 30분) 안에 답이 없었다. 에이전트가 이어서 끝낸다 | 없음 |
| `cancelled` | 턴이 중단되거나 서버가 끝났다 | 없음 |

- **답하기.** `POST /v1/sessions/<프로파일>/<세션>/card`(`api.answerCard`), 성공은 204다. 닫힘은 이 응답이 아니라 스트림의 `card` 사건으로 모든 클라이언트에 간다.

```json
{ "id": "<카드 id>", "answers": [{ "picked": [0], "text": "" }] }
{ "id": "<카드 id>", "approve": true }
{ "id": "<카드 id>", "approve": false, "reason": "다른 폴더입니다" }
```

  질문 카드는 `answers`만, 승인 카드는 `approve`(와 거절할 때 `reason`)만 보낸다. `answers`는 질문마다 하나이고(1~4개) `picked`는 0~4의 정수 0~5개(겹치지 않게), `text`는 1000자까지, `reason`은 500자까지다. 하나 고르기 질문은 선택지 하나 **또는** 직접 입력 하나, 여럿 고르기 질문은 합쳐 하나 이상이어야 하고 모든 질문에 답이 있어야 한다. 형은 JSON 그대로 본다: `approve`는 `true`/`false`, `picked`는 정수 배열이고 `"true"`, `1`, `"1"`, `null`은 바꿔 읽지 않고 400이다.
- **권한.** 세션의 주인만 답할 수 있다. 관리자도 다른 사람 세션의 카드에는 답하지 못한다(다른 세션 엔드포인트와 규칙이 다르다).

| 응답 | 뜻 |
|---|---|
| 400 `answer does not match the card` | 답이 카드와 맞지 않는다(칸 종류, 질문 수, 번호 범위, 하나 고르기에 둘 등). 스키마에 맞지 않으면 400의 다른 문구 |
| 403 `forbidden` | 세션의 주인이 아니다(관리자도 같다). 허용되지 않은 프로파일은 403 `profile not allowed` |
| 404 `session not found` / `card not found` | 세션이 없다 / 그 `id`의 카드가 없다(턴이 끝났거나 중단됐거나 서버가 다시 시작됨) |
| 409 `card already answered` | 다른 클라이언트가 먼저 답했다(턴이 아직 도는 동안) |
| 410 `card expired` | 기다리는 한도가 지나 닫혔다(턴이 아직 도는 동안) |

- **붙는 스트림과 상태.** `GET …/stream`(`attach`)에서는 `cards`를 밝히지 않아도 같은 세션의 `card` 사건이 온다(`AttachEvent`에 들어 있다). 모르는 `type`은 넘기면 된다. 사건 기록의 앞이 잘렸거나(`gap`) 붙을 자리가 없을 때는 `GET /v1/sessions/<프로파일>/<세션>`(`api.status`)의 `card`로 기다리는 카드를 찾는다: `{ "running": true, "card": { …열림 사건… } }`. 카드가 없으면 `card` 칸이 없고, `running`이 거짓이면 `card`도 없다.
- 기다리는 동안 그 세션에 보낸 다른 메시지는 그 턴 뒤에 줄을 선다. MCP, 예약, 메신저에서는 카드가 뜨지 않는다.
- `chat.ts`는 터미널(stdin·stderr가 TTY)일 때만 `cards: true`를 보내고, 카드가 열리면 선택지를 번호로 보여 준 뒤 한 줄을 읽어 답한다(번호나 직접 입력, 여럿 고르기는 쉼표로 구분). 서버가 400으로 받지 않은 답(예: 1000자를 넘는 직접 입력)이면 카드가 열려 있는 동안 다시 묻는다.

## 기록 읽기와 도는 답에 다시 붙기

```ts
const sofar = await api.messages(session, { live: true });      // 기다리지 않고 지금까지(이전 대화)
const had = await api.attach(session, (e) => { if (e.type === "text") process.stdout.write(e.delta); }); // 도는 답이 없으면 false
const history = await api.messages(session);                    // 기록(Pi의 메시지 목록). 답이 도는 중이면 끝날 때까지 기다리므로 attach가 돌아온 뒤에 읽는다
```

- `messages`(`GET /v1/sessions/<프로파일>/<세션>/messages`, 답은 `{ "messages": [ … ] }`): 보내는 쪽과 같은 줄에 서므로 답이 도는 동안에는 그 답이 끝난 뒤에 온다. `{ live: true }`(`?live=1`)를 주면 도는 답이 끝나기를 기다리지 않고 지금까지를 준다. 이미 끝난 메시지까지 있고 흘러나오는 중인 글은 없다(그것은 `attach`로 받는다). 답이 에이전트 프로세스에서 돌고 있으면 바로 묻고, 답이 아직 준비 중이거나 그 프로세스가 뜨는 중이면 프로세스가 뜰 때까지만 기다렸다가 묻는다. 에이전트가 3초 안에 답하지 않거나 묻기가 실패하면, 또는 그 질문이 다른 작업(모델 바꾸기 등) 뒤에 줄 서 있어 아직 시작하지 않았으면 `live`가 없을 때처럼 답이 끝날 때까지 기다린다. 답이 막 시작한 때에 읽으면 이번 질문이 아직 없을 수 있다(Pi는 질문을 실행을 시작할 때 기록에 넣는다). `attach`로 첫 사건을 받은 뒤에 읽으면 들어 있다. 답이 돌지 않을 때는 `live`가 있어도 없어도 같다.
- `image`(`GET /v1/sessions/<프로파일>/<세션>/image?path=<경로>`): 세션의 워크스페이스나 추가 경로에 있는 이미지 파일 하나의 바이트를 `{ type, bytes }`로 준다(세션이 쓴 것이 아니어도 된다). 확장자와 내용이 모두 `png`·`jpg`·`jpeg`·`gif`·`webp`·`svg` 중 하나여야 하고 크기는 8 MB까지다(넘으면 413 `image is larger than 8 MB`). 상대 경로는 세션의 워크스페이스 기준(정하지 않았으면 세션 폴더, 컨테이너 격리 세션은 `<세션 폴더>/pi`, lot 세션은 그 lot의 결과 폴더), 절대 경로도 된다. 실제 경로가 워크스페이스나 그 세션의 추가 경로 안에 있어야 한다. `path`가 없거나 비면 400 `path is required`, 그 밖의 모든 실패(없는 파일, 허용 밖, 그림이 아님, 폴더, 위험한 경로, `CON`·`NUL`·`COM1` 같은 Windows 장치 이름이 든 경로)는 한 가지 404 `image not found`다. 권한은 기록 읽기와 같고(주인이나 관리자, 아니면 403), 에이전트를 띄우지 않으며 사용 한도·감사 기록에 남지 않는다. 응답에는 `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox`, `Cache-Control: private, no-cache`, `Cross-Origin-Resource-Policy: same-origin`이 붙는다.
- `attach`(`GET /v1/sessions/<프로파일>/<세션>/stream`): 다른 창, 예약, 메신저, 다른 세션이 맡긴 일처럼 내가 보내지 않은 답도 볼 수 있다. 답이 돌지 않으면 204이고 `attach`는 `false`를 돌려준다. 돌면 `text/event-stream`으로 지금까지의 사건, 이후 사건, 끝을 차례로 보낸다. 끝나면 `true`를 돌려준다. 권한은 기록 읽기와 같다(세션 주인이나 관리자, 아니면 403 `forbidden`). 사용 한도에 세지 않고 감사 기록도 남기지 않는다. 연결을 끊어도 답은 계속 돈다(멈추려면 `POST …/abort`). 한 답에 붙은 연결은 32개까지이고 그다음은 204(`false`)다. 읽지 않아 보내지 못한 것이 4 MiB를 넘은 연결은 서버가 끊는다(답과 다른 연결은 계속, `attach`는 오류를 던진다).

```
data: {"type":"gap"}
data: {"type":"text","delta":"지금까지 나온 글"}
data: {"type":"tool_start","name":"bash","args":{"command":"ls"}}
data: {"type":"tool_end","name":"bash","ok":false,"error":"…"}
data: {"type":"text","delta":"이어서 나오는 글"}
data: {"type":"end"}
```

- 사건 타입은 `client.ts`의 `AttachEvent`다. `text`, `tool_start`, `tool_end`, `card`는 메시지 스트림과 같고 `done`과 `error`는 오지 않는다. 답의 마지막 모양(사용량, 오류)은 `end` 뒤에 기록을 다시 읽어 얻는다.
- 지금까지의 사건에서는 이어진 `text`가 하나로 합쳐져 온다. `tool_start`의 `args`는 JSON으로 20,000자를 넘으면 그 JSON 글의 앞 20,000자에 `…`를 붙인 문자열로 온다(이어서 오는 사건은 그대로다).
- 한 답의 사건이 2 MiB를 넘으면 오래된 것부터 버리고(글 하나가 넘으면 그 글의 끝 524,288자만 남기고) 맨 앞에 `gap`을 한 번 보낸다.
- `end`가 마지막이고 연결이 닫힌다. 그 세션에 줄 선 다음 질문이 있으면 다시 붙어서 받는다. 열자마자 한 번, 그 뒤 15초마다 `: ping` 줄이 끼어든다(사건이 아직 없는 답에서도 연결이 바로 열린다).
- 사건은 그 세션을 맡은 에이전트 서버의 메모리에만 있다. 서버가 다시 시작하면 없어지고, 서버가 여럿일 때 세션을 맡지 않은 서버는 204로 답한다.

실패는 `ApiError`(`status`, `message`)로 던진다. 400은 요청 모양이 틀림(모르는 칸, 없는 첨부 파일), 401은 키가 틀리거나 만료·정지, 403은 그 프로파일 권한 없음, 404는 없는 프로파일·세션·카테고리·페이지, 413은 1 MiB를 넘는 위키 페이지, 422는 프로파일 설정 문제(프로파일 파일이 틀림, 서버에 컨테이너 설정이 없음, 자유 프로파일인데 그 서버에 `ALLOW_FREE_PROFILES=1`이 없음, 세션을 만든 뒤 설정이 바뀌어 그 세션을 이어 쓸 수 없음 등. 마지막 경우는 새 세션을 만든다), 429는 하루 사용 한도 초과, 503은 동시 실행 한도 초과나 서버 없음이다.

## 알아 둘 것

- 키로 부르는 요청은 `PUBLIC_URL`(Origin) 검사를 받지 않는다. 그 검사는 쿠키 로그인에만 있다.
- 키는 서버 쪽 코드에서만 쓴다. 브라우저 화면 코드에 넣으면 사용자에게 노출되고, 관문과 다른 주소의 브라우저에서는 호출도 막힌다(CORS 없음).
- 같은 세션에 답이 끝나기 전에 또 보내면 앞의 답이 끝날 때까지 기다린다. 동시에 여러 질문을 하려면 세션을 따로 만든다.
