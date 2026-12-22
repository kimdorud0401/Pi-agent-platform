# 예제 설명서: 관문을 부르는 세 가지 방법

이 문서는 `examples/` 폴더의 예제 세 개를 설명한다. 터미널에서 명령을 칠 줄 알면 읽을 수 있다. 이 시스템을 써 본 적이 없어도 된다.

모든 명령, 파일 이름, 함수 이름, 오류 문구는 실제 코드에서 가져왔다. 실행 결과는 시험용 관문에 예제를 직접 돌려서 얻었다. 시험용 관문의 에이전트는 가짜여서 "echo: "에 내가 보낸 글을 붙여 돌려준다. 진짜 에이전트의 답은 이와 다르다.

## 1. 먼저 알아 둘 낱말

- **관문**: 이 서비스의 입구다. 에이전트를 쓰려는 모든 요청이 관문을 거친다. 이 문서에서 주소는 `<관문 주소>`로 쓴다. 예를 들면 `http://localhost:8080` 같은 모양이다.
- **에이전트**: 질문을 받고 스스로 파일을 읽거나 도구를 써서 답하는 인공지능 프로그램이다.
- **API**: 프로그램이 다른 프로그램에 일을 시키는 약속이다. 사람이 화면을 누르는 대신 프로그램이 글자로 요청을 보낸다.
- **엔드포인트**: API의 주소 하나다. 예를 들어 `/v1/profiles`는 "프로파일 목록 주세요"라는 엔드포인트다. 앞에 `GET`이나 `POST` 같은 방식(메서드)이 붙는다. `GET`은 가져오기, `POST`는 보내서 만들기, `DELETE`는 지우기다.
- **JSON**: 데이터를 글자로 적는 방식이다. `{ "message": "안녕" }`처럼 중괄호 안에 이름과 값을 쓴다.
- **인증키**: 관문에 "나는 허락받은 사람이다"라고 보여 주는 긴 글자 묶음이다. 비밀번호와 같다. 남에게 보이면 안 된다.
- **프로파일**: 에이전트의 설정 묶음이다. 어떤 모델을 쓰고 어떤 지침을 따를지가 들어 있다. 키마다 쓸 수 있는 프로파일이 정해져 있다.
- **세션**: 에이전트와 나누는 대화 하나다. 세션을 먼저 만들고, 그 안에서 메시지를 주고받는다.
- **lot**: 이 서비스가 다루는 생산 묶음의 이름이다. 세션을 lot에 묶으면 에이전트가 그 lot의 자료를 읽는다.
- **스트림**: 답을 한꺼번에 주지 않고 조각조각 흘려보내는 방식이다. 글자가 나오는 대로 화면에 보여 줄 수 있다.
- **MCP**: 에이전트와 도구가 서로 대화하는 약속이다. 외부 에이전트가 이 서비스를 "도구"로 쓰게 해 준다.
- **프록시**: 중간에서 요청을 받아 다른 서버에 대신 넘겨 주는 서버다.
- **CORS**: 브라우저의 보안 규칙이다. 한 사이트의 화면이 다른 주소의 서버를 마음대로 부르지 못하게 막는다. 관문은 이 허락을 내주지 않는다.
- **환경 변수**: 프로그램을 실행할 때 밖에서 넘겨 주는 값이다. 이 예제들은 주소와 키를 환경 변수로 받는다.
- **쿠키**: 로그인한 뒤 브라우저가 기억해 두는 작은 표식이다. 키 대신 이것으로 나를 알린다.
- **위키**: 에이전트가 lot마다 정리해 둔 문서 모음이다. 마크다운(글자 모양을 기호로 적는 형식) 파일로 되어 있다.

## 2. 이 문서와 세 예제

| 예제 | 누가 쓰나 | 무엇을 하나 | 필요한 것 |
|---|---|---|---|
| `examples/agent-api/` | 내 프로그램(서버, 스크립트)에서 에이전트를 부르려는 사람 | 세션을 만들고, 메시지를 보내고, 답을 받고, 라이브러리를 읽는다 | Node, 주소, 인증키 |
| `examples/mcp-client/` | 외부 에이전트나 MCP를 아는 프로그램을 만드는 사람 | MCP로 붙어 같은 일(세션, 메시지, 기록, 멈춤)을 한다 | Node, `@modelcontextprotocol/sdk` 패키지, 주소, 인증키 |
| `examples/web-client/` | 내 웹 화면에서 에이전트를 부르려는 사람 | 브라우저 화면과, 요청을 관문에 넘기는 작은 서버를 만든다 | Node, 브라우저, 주소(그리고 키 또는 로그인 계정) |

고르는 방법은 간단하다.

- 내 프로그램이 서버나 터미널에서 돈다면 `agent-api`를 쓴다.
- 이미 MCP를 쓰는 에이전트를 붙인다면 `mcp-client`를 쓴다.
- 브라우저 화면을 만든다면 `web-client`를 쓴다.

세 예제는 서로의 코드를 가져다 쓰지 않는다. 필요한 폴더만 통째로 복사해 가도 된다.

`examples/review-actions/`는 이 셋과 다르다. 관문이 아니라 리뷰 연결 서비스(PR 자동 리뷰)를 부르는 GitHub Actions 워크플로다. 설명은 그 폴더의 `README.md`와 `docs/guide-code-review.md`에 있다.

## 3. 시작하기 전에

### 3.1 먼저 떠 있어야 하는 것

예제는 이미 켜져 있는 관문에 붙는 손님이다. 관문 자체는 예제가 켜 주지 않는다. 관리자에게 아래 둘을 받는다.

1. **관문 주소**: `<관문 주소>`. 예를 들면 `http://localhost:8080`이다.
2. **인증키**: `<인증키>`. 관리 화면의 `인증키` 메뉴에서 관리자가 발급한다. 키에는 쓸 수 있는 프로파일이 적혀 있다. 프로파일 권한이 없는 키로는 세션을 만들 수 없다.

키는 발급할 때 한 번 보이는 긴 글자다. 받으면 안전한 곳에 둔다. 채팅방이나 공개 저장소에 붙여 넣지 않는다.

### 3.2 Node 버전 확인

세 예제 모두 Node(자바스크립트를 컴퓨터에서 실행하는 프로그램)로 돈다. 이 프로젝트는 Node 22.19.0 이상을 요구한다. 터미널에서 확인한다.

```sh
node --version
```

`v22.19.0`이나 그보다 큰 숫자가 나오면 된다. 더 작으면 Node를 새로 설치한다.

### 3.3 코드 내려받기

이 저장소를 받아 그 폴더에서 명령을 친다. `mcp-client`는 패키지가 필요하므로 한 번 설치한다.

```sh
npm install
```

### 3.4 주소와 키를 넘기는 법

예제는 `AGENT_URL`(주소)과 `AGENT_KEY`(키) 환경 변수를 읽는다. 운영체제마다 넘기는 방법이 다르다.

Linux, macOS:

```sh
export AGENT_URL=<관문 주소>
export AGENT_KEY=<인증키>
```

Windows PowerShell:

```powershell
$env:AGENT_URL = "<관문 주소>"
$env:AGENT_KEY = "<인증키>"
```

이 문서의 명령은 위처럼 먼저 값을 넣었다고 보고 쓴다. 터미널을 닫으면 값이 사라진다. 그때는 다시 넣는다.

## 4. 예제 1: `agent-api` (내 프로그램에서 부르기)

### 4.1 무엇을 하는 예제인가

인증키를 `Authorization` 머리말에 실어 관문의 API를 부른다. `chat.ts`는 아래를 차례로 한다.

1. 프로파일 목록을 받는다.
2. 세션을 만든다.
3. 질문을 보내고, 답이 오는 대로 화면에 찍는다.
4. 세션을 지운다.

### 4.2 파일 구성

- `client.ts`: 관문 API를 부르는 모듈이다. 다른 패키지가 필요 없어서 이 파일 하나만 복사해도 쓸 수 있다.
- `chat.ts`: 모듈을 쓰는 실행용 예제다. 질문 하나를 보내고 답을 찍는다.
- `README.md`: 짧은 사용법이다.

### 4.3 실행해 보기

1. 3장대로 `AGENT_URL`과 `AGENT_KEY`를 넣는다.
2. 저장소 폴더에서 실행한다.

   Linux, macOS:

   ```sh
   node examples/agent-api/chat.ts "안녕?"
   ```

   Windows PowerShell:

   ```powershell
   node examples/agent-api/chat.ts "안녕?"
   ```

   명령은 같다. 환경 변수를 넣는 방식만 운영체제마다 다르다.

3. 한 번에 넣어 실행하고 싶으면 이렇게 한다.

   Linux, macOS:

   ```sh
   AGENT_URL=<관문 주소> AGENT_KEY=<인증키> node examples/agent-api/chat.ts "안녕?"
   ```

   Windows PowerShell에는 이런 한 줄 문법이 없다. 3.4처럼 `$env:`로 먼저 넣는다.

시험용 관문에서 `hello there`를 보냈을 때 화면은 이랬다.

```text
[세션] <프로파일>/<세션 번호>
echo: hello there
[사용] 입력 100 / 출력 10 토큰, 문맥 12.3%
```

- 첫 줄 `[세션]`은 만든 세션의 이름표다.
- 둘째 줄은 답이다. 글자가 오는 대로 찍힌다.
- 셋째 줄 `[사용]`은 이번 차례에 쓴 토큰(모델이 읽고 쓴 글자 단위)과 문맥 사용률이다.
- 답은 표준 출력으로, `[세션]`과 `[사용]` 줄은 표준 오류로 나온다. 답만 파일로 저장하려면 `> 답.txt`를 붙인다.

고를 수 있는 환경 변수는 다음과 같다.

| 환경 변수 | 뜻 |
|---|---|
| `AGENT_URL` | 관문 주소 (필수) |
| `AGENT_KEY` | 인증키 (필수) |
| `AGENT_PROFILE` | 프로파일 이름. 비우면 키로 쓸 수 있는 첫 프로파일 |
| `AGENT_LOT` | 주면 그 lot에 묶인 세션을 만든다 |
| `KEEP` | `1`이면 끝나도 세션을 지우지 않는다 |

### 4.4 코드 읽기

실제 사용 순서대로 읽는다.

#### (1) 클라이언트 만들기

```ts
export function agentClient(o: { url: string; key: string }) {
  const base = o.url.replace(/\/+$/, "");
```

- `agentClient`는 주소와 키를 받아 함수 묶음을 돌려준다.
- 둘째 줄은 주소 끝의 `/`를 지운다. `http://x/`와 `http://x`를 같게 다루려는 것이다.

#### (2) 모든 요청이 지나는 `call`

```ts
const res = await fetch(base + path, {
  method,
  headers: { authorization: `Bearer ${o.key}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
  ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});
if (!res.ok) {
  const j = await res.json().catch(() => null) as Partial<ErrorBody> | null;
  throw new ApiError(res.status, j?.error ?? `HTTP ${res.status}`);
}
```

- `fetch`는 Node에 들어 있는 "주소로 요청 보내기" 함수다.
- `authorization: Bearer <키>` 머리말이 인증이다. 관문은 이 머리말로 누구인지 안다.
- 보낼 내용이 있으면 JSON 글자로 바꿔 `body`에 싣는다.
- `res.ok`가 아니면 실패다. 관문의 오류 본문은 `{ "error": "…" }` 모양이다. 그 글을 꺼내 `ApiError`로 던진다. 본문을 못 읽으면 `HTTP 404` 같은 글을 쓴다.

#### (3) 프로파일 보기, 세션 만들기

```ts
profiles: () => json<Profile[]>("GET", "/v1/profiles"),
createSession: (profile: string, opt: { lot?: string; name?: string; workspace?: string; group?: string } = {}) => json<Session>("POST", "/v1/sessions", { profile, ...opt }),
```

- `profiles()`는 `GET /v1/profiles`를 부른다. 이 키로 쓸 수 있는 프로파일이 온다. 시험용 관문의 한 항목은 이랬다. `agent`는 에이전트 종류, `model`은 기본 모델, `models`는 채팅에서 고를 수 있는 모델이다.

  ```json
  { "name": "<프로파일>", "agent": "pi", "model": "internal/fake", "models": ["internal/fake"] }
  ```

- `createSession(프로파일, { lot, name })`은 `POST /v1/sessions`를 부른다. 본문은 `{ "profile": "…", "lot": "…", "name": "…" }`이고 `lot`과 `name`은 생략해도 된다. 돌아오는 세션은 이런 모양이다.

  ```json
  { "id": "<세션 번호>", "profile": "<프로파일>", "owner": "<키 주인>", "lot": "L7", "name": "t", "filesDir": "pi", "createdAt": "…", "lastUsedAt": "…" }
  ```

  `lot`과 `name`은 주었을 때만 있다. `model`(채팅에서 고른 모델, 없으면 프로파일 기본값), `workspace`(만들 때 준 작업 폴더), `group`(세션 묶음 id. `createSession`에 `group`을 주거나 `moveSession`으로 옮겼을 때)도 정해졌을 때만 온다. 세션 묶음 함수(`sessionGroups`, `createSessionGroup`, `updateSessionGroup`, `deleteSessionGroup`, `moveSession`)는 `examples/agent-api/README.md`의 "세션 묶음"에 있다. 세션의 추가 경로(`extraPaths`)는 관문의 어느 응답에도 없다(2026-11-28). `sessions(프로파일)`은 이 세션들의 목록(`GET /v1/sessions?profile=…`)이다. 목록의 항목에는 `contextPct`(문맥 사용률)가 더 붙기도 한다. 다른 세션이 `delegate` 도구로 일을 맡겨 만든 세션(일 나눠 맡기기, `docs/runbook.md` 19장)에는 `parent`(맡긴 세션의 번호)와 `task`(태스크 제목)도 있다. 보통 세션에는 둘 다 없다. 맡긴 태스크 목록은 `tasks(세션)`(`TaskRecord[]`)으로 읽는다. `deleteSession`은 그 세션이 맡겨 만든 세션(`parent`가 그 세션)도 함께 지운다(응답은 그대로 204).

#### (4) 메시지 보내고 스트림 받기

```ts
const req: MessageRequest = typeof msg === "string" ? { message: msg } : msg;
const res = await call("POST", `${at(s)}/messages`, { ...req, stream: true });
```

- `send`는 글자 하나나 `MessageRequest` 객체를 받는다. 글자면 `{ message: 글자 }`로 바꾼다.
- 보내는 곳은 `POST /v1/sessions/<프로파일>/<세션 번호>/messages`다.
- 항상 `stream: true`를 넣는다. 한 번에 받는 방식은 답이 300초를 넘으면 `fetch`가 먼저 끊기 때문이다.

답은 사건(event)이 줄줄이 이어진 글로 온다. 한 사건은 `data: ` 뒤에 JSON이 오고 빈 줄로 끝난다. 이 글을 사건 단위로 자르는 곳이 아래다.

```ts
for await (const chunk of res.body!) {
  buf = (buf + dec.decode(chunk, { stream: true })).replace(/\r\n/g, "\n");
  let i: number;
  while ((i = buf.indexOf("\n\n")) >= 0) { handle(buf.slice(0, i)); buf = buf.slice(i + 2); }
}
```

- 조각(`chunk`)은 사건 중간에서 끊겨 올 수 있다. 그래서 `buf`에 이어 붙이고, 빈 줄(`\n\n`)이 보일 때만 한 사건으로 자른다.
- `dec.decode(…, { stream: true })`는 한글처럼 여러 바이트인 글자가 조각 사이에서 잘려도 깨지지 않게 한다.

```ts
if (!line.startsWith("data:")) continue;
e = JSON.parse(line.slice(5).trimStart());
onEvent?.(e);
if (e.type === "error") throw new ApiError(e.status ?? 502, e.message);
if (e.type === "done") { const { type: _, ...reply } = e; done = reply as MessageReply<T>; }
```

- `data:`로 시작하지 않는 줄(`: ping` 같은 신호)은 건너뛴다.
- 사건을 읽어 `onEvent`에 넘긴다. 화면에 글자를 바로 찍고 싶을 때 쓰는 자리다.
- `error` 사건이면 `ApiError`를 던진다.
- `done` 사건에서 `type`을 뺀 나머지가 최종 답(`MessageReply`)이다.
- 끝까지 `done`이 없으면 `stream ended without an answer`(502)를 던진다.

**확인 카드.** `send`에 `{ message, cards: true }`를 주면 "이 클라이언트는 확인 카드를 받고 답할 수 있다"고 밝힌 것이다(`stream: true`와 함께만 받으므로 `send`에서만 쓴다. 아니면 400 `cards needs stream: true`). 밝힌 턴에서 에이전트가 `ask_user`로 질문 카드나 승인 카드를 띄우면 `onEvent`로 `{ type: "card", id, state: "open", kind, … }`가 온다. 카드에는 `api.answerCard(s, { id, answers })`(질문 카드) 또는 `api.answerCard(s, { id, approve })`(승인 카드, 거절이면 `reason`도)로 답한다(204. 세션의 주인만 답할 수 있어 관리자도 남의 세션이면 403 `forbidden`). 카드가 닫혔다는 소식은 이 호출의 응답이 아니라 같은 `id`의 `card` 사건(`answered`, `approved`, `rejected`, `no_answer`, `cancelled`)으로 온다. 화면을 다시 열 때 기다리는 카드는 `api.status(s)`의 `card`로 찾는다. 밝히지 않으면 지금과 같다. `cards`를 모르는 옛 관문은 이 칸을 400으로 거절한다. 사건, 답 본문, 오류 표는 `examples/agent-api/README.md`의 "확인 카드"에 있고, `chat.ts`는 터미널에 사람이 붙어 있을 때만 `cards: true`를 보내 선택지를 번호로 보여 주고 한 줄을 읽어 답한다. 승인 카드는 안전장치가 아니다(에이전트가 스스로 묻는 것이라 거절해도 플랫폼이 그 일을 막지 않는다. `docs/confirm-cards-cautions.md`).

#### (5) 답 읽기와 정리

`chat.ts`는 이렇게 쓴다.

```ts
const reply = await api.send(session, req, (e) => {
  if (e.type === "text") process.stdout.write(e.delta);
  else if (e.type === "tool_start") { if (e.name !== "ask_user") console.error(`\n[도구] ${e.name}`); }
});
```

- `text` 사건은 글자 조각(`delta`)이다. 오는 대로 찍는다.
- `tool_start`는 에이전트가 도구(파일 읽기 등)를 쓰기 시작했다는 알림이다.
- 다 끝나면 `reply.text`가 답 전체, `reply.usage`가 토큰 수다.

```ts
} finally {
  if (!KEEP) await api.deleteSession(session);
}
```

- `finally`는 성공해도 실패해도 실행된다. 쓴 세션을 지워서 쓰레기를 남기지 않는다. `KEEP=1`이면 지우지 않는다.

### 4.5 내 프로그램에 가져다 쓰기

`client.ts`를 내 프로젝트에 복사한다. 가장 짧은 모양은 이렇다.

```ts
import { agentClient } from "./client.ts";

const api = agentClient({ url: process.env.AGENT_URL!, key: process.env.AGENT_KEY! });
const session = await api.createSession("my-profile");
const reply = await api.send(session, "안녕?");   // reply.text가 답 전체
console.log(reply.text);
await api.deleteSession(session);
```

- `"my-profile"`은 내 키로 쓸 수 있는 프로파일 이름으로 바꾼다.
- 글자가 오는 대로 받으려면 셋째 인자로 함수를 준다. `await api.send(session, "이어서", (e) => { if (e.type === "text") process.stdout.write(e.delta); })`
- 같은 세션에 답이 끝나기 전에 또 보내면 앞의 답이 끝날 때까지 기다린다. 동시에 여러 질문을 하려면 세션을 따로 만든다.

### 4.6 자주 나는 오류와 해결

| 보이는 문구 | 뜻 | 해결 |
|---|---|---|
| `AGENT_URL과 AGENT_KEY가 필요합니다` | 환경 변수를 안 넣었다 | 3.4대로 둘 다 넣는다 |
| `실패: fetch failed (connect ECONNREFUSED …)` | 주소에 아무도 없다 | 주소와 포트를 확인한다. 관문이 켜져 있는지 관리자에게 묻는다 |
| `실패 (401): unauthorized` | 키가 틀렸거나 만료·정지됐다 | 키를 다시 확인한다. 안 되면 관리자에게 새 키를 받는다 |
| `실패 (403): profile not allowed` | 이 키로는 그 프로파일을 못 쓴다 | `AGENT_PROFILE`을 비우거나 쓸 수 있는 프로파일로 바꾼다 |
| `실패 (404): profile "…" not found` | 없는 프로파일 이름이다 | 이름 철자를 확인한다. `api.profiles()`로 목록을 본다 |
| `실패 (404): session not found` | 세션이 없거나 지워졌다 | 세션을 새로 만든다 |
| `실패 (400): body must NOT have additional properties` | 본문에 모르는 칸을 넣었다 | `message`, `timeoutSec`, `files`, `stream`, `cards` 말고는 넣지 않는다. `cards`를 쓰는데 이 오류가 나면 관문이 `cards`를 모르는 옛 판이다 |
| `실패 (400): attached file not found: …` | `files`에 적은 첨부 파일이 세션에 없다 | 먼저 파일을 올린다(7장) |
| `실패 (429): daily usage limit reached` | 하루 사용 한도를 넘었다 | 다음 날을 기다리거나 관리자에게 한도를 묻는다 |
| `실패 (503): no agent server available` | 일할 에이전트 서버가 없다 | 잠시 뒤 다시 한다. 계속되면 관리자에게 알린다 |
| `실패 (503): server is at its active process limit` | 동시 실행 한도에 찼다 | 잠시 뒤 다시 한다 |
| `실패 (502): stream ended without an answer` | 답이 끝나기 전에 연결이 끊겼다 | 실행은 서버에서 계속되었을 수 있다. 다시 보내기 전에 기록을 확인한다 |

## 5. 예제 2: `mcp-client` (MCP로 붙기)

### 5.1 무엇을 하는 예제인가

관문은 `<관문 주소>/mcp`에서 MCP 서버로도 동작한다. 이 예제는 그 주소에 붙어 "도구"를 부른다. 외부 에이전트는 이 주소를 등록해 두면 이 서비스의 에이전트를 도구처럼 쓴다. 이 예제는 같은 일을 스크립트로 해 본다. MCP는 인증키로만 붙을 수 있다(쿠키 로그인은 안 된다).

관문이 내놓는 도구는 열한 개다(세션 여섯, 위키 다섯).

| 도구 | 하는 일 | 인자 |
|---|---|---|
| `list_profiles` | 이 키로 쓸 수 있는 프로파일 | 없음 |
| `list_sessions` | 프로파일의 세션 목록 | `profile`, `lot`(선택) |
| `create_session` | 새 세션 | `profile`, `lot`(선택), `name`(선택) |
| `send_message` | 메시지를 보내고 답이 끝날 때까지 기다림 | `profile`, `id`, `message`, `timeoutSec`(선택) |
| `get_history` | 세션의 대화 기록 | `profile`, `id` |
| `abort` | 실행 중인 답을 멈춤 | `profile`, `id` |
| `list_library` | 볼 수 있는 라이브러리 카테고리(세션 없이) | 없음 |
| `list_library_items` | 카테고리의 항목과 위키 페이지 수 | `category` |
| `list_wiki_pages` | 한 항목의 위키 페이지 목록 | `category`, `item` |
| `read_wiki_page` | 위키 페이지 본문 | `category`, `item`, `path`(항목의 `wiki/` 폴더 기준) |
| `search_wiki` | 볼 수 있는 위키에서 글이 든 줄 찾기 | `q`(2~100자), `category`(선택), `item`(선택) |

확인 카드는 지원하지 않는다. `send_message`는 카드를 밝히지 않으므로 MCP로 보낸 메시지에서는 에이전트가 질문 카드·승인 카드를 띄우지 않고, 카드에 답하는 도구도 없다(`examples/mcp-client/README.md`). 카드가 필요하면 `agent-api`의 `cards: true`를 쓴다.

위키 도구 다섯은 세션을 만들지 않고, `agent-api`의 `library`·`libraryItems`·`wikiPages`·`wikiPage`·`searchWiki`와 같은 권한·본문·오류 문구를 쓴다. 단 `list_library_items`는 관문의 원본 보기가 켜져 있어도 위키가 꺼진 카테고리에서 결과 폴더의 항목을 준다(`libraryItems`는 원본 항목). 쓰기 도구와 원본 읽기 도구는 없다.

### 5.2 파일 구성

- `client.ts`: `/mcp`에 붙는 모듈이다. `@modelcontextprotocol/sdk` 패키지가 필요하다.
- `ask.ts`: 모듈을 쓰는 실행용 예제다. 도구 목록과 라이브러리 카테고리를 보고, 세션을 만들고, 질문을 보내 답을 찍는다.
- `README.md`: 짧은 사용법이다.

### 5.3 실행해 보기

1. 저장소 폴더에서 `npm install`을 한 번 했는지 확인한다(3.3).
2. 3.4대로 `AGENT_URL`과 `AGENT_KEY`를 넣는다. `AGENT_URL`에는 `/mcp`를 붙이지 않아도 된다. 예제가 알아서 붙인다.
3. 실행한다.

   Linux, macOS:

   ```sh
   node examples/mcp-client/ask.ts "안녕?"
   ```

   Windows PowerShell:

   ```powershell
   node examples/mcp-client/ask.ts "안녕?"
   ```

시험용 관문에서 `hi mcp`를 보냈을 때 화면은 이랬다.

```text
[도구] list_profiles, list_sessions, create_session, send_message, get_history, abort, list_library, list_library_items, list_wiki_pages, read_wiki_page, search_wiki
[라이브러리] lot
[세션] <프로파일>/<세션 번호>
[진행] echo: 
[진행] hi mcp
echo: hi mcp
[기록] 2개
```

- `[도구]`: 관문이 알려 준 도구 이름이다.
- `[라이브러리]`: 이 키로 볼 수 있는 카테고리 이름이다. 세션 없이 읽는다.
- `[세션]`: 만든 세션이다.
- `[진행]`: 답이 만들어지는 동안 받은 글자 조각이다. 이 줄들은 표준 오류로 나온다.
- `echo: hi mcp`: 답 전체다. 표준 출력으로 나온다.
- `[기록]`: 세션의 대화 기록 개수다. 질문 하나와 답 하나라서 2개다.

`AGENT_PROFILE`(프로파일 고르기)과 `AGENT_LOT`(lot에 묶기)도 줄 수 있다.

### 5.4 코드 읽기

#### (1) 붙기

```ts
const client = new Client({ name: o.name ?? "agent-mcp-example", version: "0.1.0" });
const base = o.url.replace(/\/+$/, "");
await client.connect(new StreamableHTTPClientTransport(new URL(base.endsWith("/mcp") ? base : `${base}/mcp`), {
  requestInit: { headers: { authorization: `Bearer ${o.key}` } },
}));
```

- `Client`는 MCP 패키지가 주는 클라이언트다. 이름과 버전은 관문에 자기소개로 보내는 값이다.
- 주소 끝이 `/mcp`가 아니면 붙인다.
- 인증키는 `agent-api`와 같이 `Authorization: Bearer <키>` 머리말에 싣는다.

#### (2) 도구 부르기 `call`

```ts
const r: any = await client.callTool({ name, arguments: args }, undefined, { timeout: timeoutMs, ... });
const text = (r.content ?? []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("");
if (r.isError) throw new ToolError(text || `${name} failed`);
return { data: r.structuredContent as T, text };
```

- `callTool`은 도구 이름과 인자를 보낸다.
- 도구가 실패하면 HTTP 오류가 아니라 `isError`가 켜진 결과가 온다. 그 글을 `ToolError`로 던진다. 글은 `error <상태>: <사유>` 모양이다.
- 성공하면 구조화된 결과(`structuredContent`)와 글(`text`)을 돌려준다.

#### (3) 세션 만들고 메시지 보내기

```ts
createSession: async (profile: string, opt: { lot?: string; name?: string } = {}) => (await call<Session>("create_session", { profile, ...opt })).data,
send: async (s: SessionRef, message: string, onProgress?: (message: string) => void, timeoutSec = 600) =>
  (await call<{ text: string }>("send_message", { profile: s.profile, id: s.id, message, timeoutSec }, onProgress, (timeoutSec + 30) * 1000)).text,
```

- `create_session`은 세션을 돌려준다. HTTP 쪽과 같은 모양이다.
- `send_message`는 답이 끝날 때까지 기다렸다가 답 전체 글을 돌려준다. 그래서 `send`는 글 하나를 돌려준다.
- 기다리는 한도는 `timeoutSec`에 30초를 더한 값이다. 답이 오래 걸려도 예제가 먼저 포기하지 않게 하려는 것이다.
- `onProgress`를 주면 글자 조각과 `tool: 이름` 알림이 오는 대로 온다. 위 `[진행]` 줄이 그것이다.

#### (4) 기록 보기, 멈추기, 닫기

```ts
history: async (s: SessionRef) => (await call<{ messages: unknown[] }>("get_history", { profile: s.profile, id: s.id })).data.messages,
abort: async (s: SessionRef) => { await call("abort", { profile: s.profile, id: s.id }); },
close: () => client.close(),
```

- `history`는 `get_history`로 대화 기록을 받는다. 항목은 `{ "role": "user", "content": "…" }` 모양이다.
- `abort`는 실행 중인 답을 멈춘다.
- `close`는 연결을 닫는다. `ask.ts`는 `finally`에서 꼭 부른다.
- 위키는 `library()`, `libraryItems(category)`, `wikiPages(category, item)`, `wikiPage(category, item, path)`로 읽고, `searchWiki(q, { category, item })`로 찾는다(8장). 세션이 필요 없고, 없거나 볼 수 없는 카테고리는 `ToolError`(`error 404: category not found`)다. lot의 위키는 `category`에 `lot`을 준다.

### 5.5 내 프로그램에 가져다 쓰기

```ts
import { connectAgentMcp } from "./client.ts";

const mcp = await connectAgentMcp({ url: process.env.AGENT_URL!, key: process.env.AGENT_KEY! });
const session = await mcp.createSession("my-profile", { lot: "L7" });
const answer = await mcp.send(session, "현재 이슈를 요약해줘", (p) => console.error(p)); // 진행을 받으려면 세 번째 인자
await mcp.close();
```

`client.ts`를 복사해 간다면 `npm install @modelcontextprotocol/sdk`도 해야 한다.

외부 에이전트에 이 서버를 등록하려면 설정 파일에 이렇게 적는다. 파일 모양은 에이전트마다 조금 다르다.

```json
{ "mcpServers": { "agent": { "type": "http", "url": "<관문 주소>/mcp", "headers": { "Authorization": "Bearer <인증키>" } } } }
```

Claude Code에는 한 줄로 등록할 수 있다.

```sh
claude mcp add --transport http agent <관문 주소>/mcp --header "Authorization: Bearer <인증키>"
```

### 5.6 자주 나는 오류와 해결

| 보이는 문구 | 뜻 | 해결 |
|---|---|---|
| `AGENT_URL과 AGENT_KEY가 필요합니다` | 환경 변수를 안 넣었다 | 3.4대로 넣는다 |
| `실패: fetch failed (connect ECONNREFUSED …)` | 주소에 아무도 없다 | 주소와 포트를 확인한다 |
| `실패: Streamable HTTP error: Error POSTing to endpoint: {"error":"unauthorized"}` | 키가 틀렸거나 만료·정지됐다 | 키를 다시 확인한다 |
| `error 404: session not found` | 없는 세션이다 | `create_session`으로 새로 만든다 |
| `error 404: profile "…" not found` | 없는 프로파일이다 | `list_profiles`로 확인한다 |
| `error 403: profile not allowed` | 이 키로는 그 프로파일을 못 쓴다 | 쓸 수 있는 프로파일로 바꾼다 |
| `error 400: invalid arguments: data must NOT have additional properties` | 도구에 모르는 인자를 넣었다 | 5.1의 인자 표대로만 넣는다 |
| `error 429: daily usage limit reached` | 하루 사용 한도를 넘었다 | 다음 날을 기다리거나 관리자에게 묻는다 |
| `error 503: … Retry later.` | 서버가 일시적으로 못 받는다 | 잠시 뒤 다시 한다 |
| `… The run may have completed: check get_history before sending the same message again.` | `send_message` 중 서버 오류가 났지만 실행은 끝났을 수 있다 | 같은 메시지를 다시 보내기 전에 `history`로 확인한다 |

MCP에는 세션 삭제, 파일 첨부, 추가 경로 지정 도구가 없다. 그런 일은 4장의 HTTP API로 한다.

## 6. 예제 3: `web-client` (브라우저 화면 만들기)

### 6.1 무엇을 하는 예제인가

브라우저에서 에이전트와 대화하는 작은 화면과, 그 화면을 내 주면서 요청을 관문에 넘기는 작은 서버다.

서버가 왜 필요한지부터 설명한다. 브라우저는 보안 때문에 "화면을 받아 온 주소"와 다른 주소를 마음대로 부르지 못한다. 이 규칙이 CORS다. 관문은 다른 주소의 브라우저 호출을 허락하지 않는다. 로그인 쿠키도 같은 주소에만 실린다. 그래서 화면을 내는 서버가 `/v1`과 `/auth`로 오는 요청을 관문에 대신 넘긴다(프록시). 브라우저가 보기에는 화면과 API가 같은 주소가 된다.

```text
브라우저  →  server.mjs(화면 + 프록시)  →  관문
```

### 6.2 파일 구성

- `agent-web.js`: 브라우저용 모듈이다. 빌드(코드를 묶는 단계) 없이 `<script type="module">`로 쓴다.
- `index.html`: 모듈을 쓰는 예제 화면이다. 로그인, 프로파일 고르기, 대화, 멈춤이 들어 있다.
- `server.mjs`: 화면 파일 두 개를 내고 `/v1/`과 `/auth/`로 시작하는 요청을 관문에 넘기는 작은 서버다.
- `README.md`: 짧은 사용법이다.

### 6.3 두 가지 방식

| | 로그인 쿠키 | 서버가 키를 붙임 |
|---|---|---|
| 실행 | `AGENT_URL`만 준다 | `AGENT_URL`과 `AGENT_KEY`를 준다 |
| 사용자 | 각자 아이디와 비밀번호로 로그인한다 | 화면에 닿는 사람은 모두 그 키의 권한으로 쓴다 |
| 관문 설정 | 관문의 `PUBLIC_URL`에 이 화면의 주소를 더해야 한다 | 관문에 로그인 설정(`COOKIE_SECRET`)이 켜져 있어야 한다. 예제 화면이 `/auth/me`로 누구인지 알아내는데, `/auth/*`는 그때만 있다(9.1) |
| 어울리는 곳 | 사용자가 여럿인 서비스 | 사내 도구, 키오스크처럼 사용자를 가리지 않는 화면 |

`PUBLIC_URL`은 관문이 "이 주소에서 온 로그인 요청은 믿는다"고 알아 두는 설정이다. 관리자가 정한다. 로그인 방식으로 쓰려면 관리자에게 이 화면의 주소를 더해 달라고 부탁한다.

### 6.4 실행해 보기

키 방식으로 해 본다. 키 방식이 준비가 가장 간단하다.

1. 저장소 폴더에서 서버를 켠다.

   Linux, macOS:

   ```sh
   AGENT_URL=<관문 주소> AGENT_KEY=<인증키> node examples/web-client/server.mjs
   ```

   Windows PowerShell:

   ```powershell
   $env:AGENT_URL = "<관문 주소>"; $env:AGENT_KEY = "<인증키>"
   node examples/web-client/server.mjs
   ```

2. 터미널에 한 줄이 나온다.

   ```text
   http://127.0.0.1:3000  →  <관문 주소>  (서버가 키를 붙임: 이 화면에 닿는 사람은 모두 그 키의 권한으로 쓴다)
   ```

   앞의 주소가 내가 열 주소다. 포트는 `PORT`(기본 3000), 열어 둘 주소는 `HOST`(기본 `127.0.0.1`)로 바꾼다.

3. 브라우저에서 그 주소를 연다. 위에는 "…(으)로 사용 중"이 나오고, 프로파일을 고를 수 있어야 한다.
4. 메시지를 적고 "보내기"를 누른다. 답이 글자가 오는 대로 나온다. 답이 길 때 "멈춤"을 누르면 실행이 멈춘다.
5. 끝내려면 터미널에서 `Ctrl+C`를 누른다.

로그인 방식은 `AGENT_KEY` 없이 켠다. 그러면 화면에 로그인 칸이 나오고, 관리자가 만들어 준 아이디와 비밀번호로 들어간다.

```sh
AGENT_URL=<관문 주소> node examples/web-client/server.mjs
```

```powershell
$env:AGENT_URL = "<관문 주소>"; node examples/web-client/server.mjs
```

`AGENT_KEY`를 한 번 넣었다면 `Remove-Item Env:AGENT_KEY`(PowerShell)나 `unset AGENT_KEY`(Linux, macOS)로 지운 뒤 켠다. 안 지우면 키 방식으로 켜진다.

### 6.5 코드 읽기

#### (1) 프록시 서버 `server.mjs`

```js
const FILES = { "/": ["index.html", "text/html; charset=utf-8"], "/agent-web.js": ["agent-web.js", "text/javascript; charset=utf-8"] };
```

- 서버가 직접 내 주는 파일은 이 둘뿐이다. 그 밖의 주소는 `not found`(404)다.

```js
if (url.startsWith("/v1/") || url.startsWith("/auth/")) {
  const headers = { ...req.headers, host: up.host };
```

- `/v1/`이나 `/auth/`로 시작하는 요청은 관문에 넘긴다. 머리말은 그대로 가져가고 `host`만 관문의 것으로 바꾼다.

```js
if (o.key) {
  const origin = req.headers.origin;
  if (req.method !== "GET" && req.method !== "HEAD" && origin !== undefined && (URL.parse(origin)?.host ?? "") !== req.headers.host) return end(403, "cross-site request");
  headers.authorization = `Bearer ${o.key}`;
  delete headers.cookie;
}
```

- 키 방식일 때만 이 부분이 돈다.
- 브라우저는 다른 사이트에서 온 변경 요청(`POST` 등)에 `Origin` 머리말을 붙인다. 그 값이 이 서버의 주소와 다르면 `403 cross-site request`로 막는다. 그렇지 않으면 악의적인 다른 사이트의 화면이 이 서버를 거쳐 내 키로 일을 시킬 수 있다.
- 막지 않은 요청에는 서버가 `Authorization: Bearer <키>`를 붙이고, 사용자가 보낸 쿠키는 지운다. 키는 브라우저에 가지 않고 서버 안에만 있다.

```js
const out = lib.request({ ... }, (r) => {
  res.writeHead(r.statusCode ?? 502, r.headers);
  r.pipe(res); // 스트림(SSE)은 오는 대로 흘려보낸다
});
```

- 관문의 답을 모으지 않고 오는 대로 브라우저에 흘려보낸다. 스트림이 끊기지 않고 글자가 바로 보이는 이유다.
- 관문에 닿지 못하면 `gateway unreachable`(502)이라고 답한다.

#### (2) 브라우저 모듈 `agent-web.js`

```js
export function agentWeb(o = {}) {
  const base = (o.base ?? "").replace(/\/+$/, "");
  const call = async (method, path, body, signal) => {
    const res = await fetch(base + path, {
      method, credentials: "same-origin", signal,
      ...(body !== undefined ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
    });
    if (res.status === 401) o.onUnauthorized?.();
```

- 주소를 `/v1/…`처럼 짧게 쓴다. 브라우저가 알아서 화면과 같은 주소로 보낸다. API를 하위 경로에 붙였다면 `agentWeb({ base: "/agent" })`로 알려 준다.
- `credentials: "same-origin"`은 같은 주소로 가는 요청에 쿠키를 실으라는 뜻이다.
- 키가 어디에도 없다. 이 파일에 키를 넣으면 안 된다.
- 401이 오면 `onUnauthorized`를 부른다. 로그인 화면을 보여 줄 때 쓴다.

```js
login: async (id, password) => { await call("POST", "/auth/password-login", { id, password }); },
me: async () => {
  const res = await fetch(base + "/auth/me", { credentials: "same-origin" });
  return res.ok ? res.json() : null;
},
```

- `login`은 아이디와 비밀번호로 로그인한다. 성공하면 브라우저가 쿠키를 기억한다.
- `me`는 지금 누구인지 묻는다. 로그인하지 않았으면 `null`이다. 돌아오는 값은 `{ subject, admin, profiles, chat, hasPassword }`다.
- 키 방식에서는 `login`을 부르지 않는다. `me`만으로 이미 누구인지 나온다.

그 밖의 함수(`profiles`, `sessions`, `createSession`, `deleteSession`, `tasks`, `moveSession`, `sessionGroups`, `createSessionGroup`, `updateSessionGroup`, `deleteSessionGroup`, `send`, `messages`, `attach`, `image`, `abort`, `library`, `libraryItems`, `wikiPages`, `wikiPage`, `searchWiki`, `sourceFiles`, `sourceFile`, `status`, `answerCard`)는 `agent-api`의 `client.ts`와 같은 일을 한다. `send`는 `fetch`의 `res.body.getReader()`로 스트림을 읽는 것만 다르다. 네 번째 인자 `signal`(`AbortController`가 주는 신호)로 받기를 멈출 수 있다. 받기를 멈춰도 서버의 실행은 계속된다. 실행 자체를 멈추려면 `abort`를 부른다.

#### (3) 화면 `index.html`

```js
const s = session ??= await api.createSession($("profile").value, { name: "웹 예제" });
...
const reply = await api.send(s, { message: text, cards: true }, (e) => {
  if (e.type === "text") answer.textContent += e.delta;
  else if (e.type === "tool_start") { if (e.name !== "ask_user") line("tool", `도구: ${e.name}`); $("log").append(answer); }
});
answer.textContent = reply.text;
```

- 첫 질문에서 세션을 만들고(`??=`는 "비어 있을 때만"이라는 뜻) 같은 세션을 이어서 쓴다. 프로파일을 바꾸면 세션을 새로 만든다.
- 글자 조각은 `textContent`에 이어 붙인다. `innerHTML`이 아니라 `textContent`를 쓰는 데에는 이유가 있다. 답에 HTML이 섞여 있어도 글자로만 보여 주므로 안전하다.
- 끝나면 `reply.text`로 답 전체를 한 번 더 채운다.
- 이 화면은 `{ message, cards: true }`를 보내 확인 카드를 받는다. 카드가 열리면(`e.type === "card"`) 선택지 단추와 직접 입력 칸(질문 카드) 또는 승인·거절 단추(승인 카드)를 그리고 `api.answerCard`로 답한다. 닫힘은 같은 `id`의 `card` 사건으로 알고, 화면을 다시 열 때 기다리는 카드를 `api.status`로 찾는 일은 이 예제가 하지 않는다. 카드의 글은 `textContent`로만 넣는다.

### 6.6 내 화면에 가져다 쓰기

`agent-web.js`를 내 화면 폴더에 복사하고, 내 화면을 내는 서버가 `/v1`과 `/auth`를 관문에 넘기게 한다. `server.mjs`를 써도 되고, 운영에서는 nginx(웹 서버 프로그램)로 같은 일을 한다.

```nginx
location /      { root /srv/my-web; }
location /v1/   { proxy_pass <관문 주소>; proxy_buffering off; proxy_read_timeout 3600s; }
location /auth/ { proxy_pass <관문 주소>; }
```

`proxy_buffering off`가 중요하다. 이것이 꺼져 있지 않으면 스트림이 모였다가 한꺼번에 나온다. 첨부 파일 올리기(7.1절)를 쓰려면 본문 상한도 올려야 한다. 올리는 요청 본문이 최대 8 MiB라서 `location /v1/` 안에 `client_max_body_size 9m;`을 더한다(nginx 기본은 1m이다).

화면 코드는 이렇게 쓴다.

```html
<script type="module">
import { agentWeb } from "./agent-web.js";

const api = agentWeb({ onUnauthorized: () => showLogin() });
if (!(await api.me())) await api.login(id, password);       // 쿠키 방식일 때만
const session = await api.createSession("my-profile");
const reply = await api.send(session, "안녕?", (e) => {
  if (e.type === "text") box.textContent += e.delta;        // 오는 대로
});
console.log(reply.text, reply.usage);
</script>
```

### 6.7 자주 나는 오류와 해결

| 보이는 문구 | 뜻 | 해결 |
|---|---|---|
| `AGENT_URL이 필요합니다` | 서버를 켤 때 주소를 안 줬다 | `AGENT_URL`을 넣고 켠다 |
| `gateway unreachable`(화면에는 `HTTP 502`) | 서버가 관문에 닿지 못한다 | `AGENT_URL`이 맞는지, 관문이 켜져 있는지 본다 |
| `cross-site request`(403) | 다른 주소에서 온 변경 요청이라서 거절했다. 키 방식에서는 이 서버가, 로그인 방식에서는 관문이 거절한다 | 화면을 연 주소로 요청하는지 확인한다. 로그인 방식이면 관리자에게 관문의 `PUBLIC_URL`에 이 화면의 주소를 더해 달라고 한다 |
| `unauthorized`(401) | 로그인하지 않았거나 키가 틀렸다 | 로그인 방식이면 다시 로그인한다. 키 방식이면 키를 확인한다 |
| `chat not allowed`(403) | 이 계정에 대화 권한이 없다 | 관리자에게 요청한다 |
| 키 방식에서 로그아웃을 누르면 `cross-site request` | 키 방식에는 로그아웃할 로그인이 없다 | 정상이다. 예제 화면도 오류를 보여 주고 그대로 둔다 |
| 답이 한꺼번에 나온다 | 중간의 프록시가 스트림을 모은다 | `proxy_buffering off`를 건다 |
| `not found`(404) | 화면 서버가 내지 않는 주소를 열었다 | `/`로 연다 |

## 7. 메시지 주고받는 형식

세 예제 모두 같은 메시지 API를 쓴다. `POST /v1/sessions/<프로파일>/<세션 번호>/messages`다. 타입은 `agent-api/client.ts`의 `MessageRequest`, `MessageReply`, `AgentEvent`, `ErrorBody`에 있다.

### 7.1 요청

```json
{ "message": "L7 lot의 현재 이슈를 요약해줘", "timeoutSec": 600, "files": ["a.txt"], "stream": true }
```

| 칸 | 필수 | 뜻 |
|---|---|---|
| `message` | 예 | 질문. 1자 이상 1,000,000자 이하 |
| `timeoutSec` | 아니오 | 이 시간(초) 안에 답이 끝나지 않으면 실패(504). 1~3600, 비우면 600 |
| `files` | 아니오 | 세션에 미리 올린 첨부 파일 이름. 10개까지 |
| `stream` | 아니오 | `true`면 아래 사건 스트림으로, 아니면 JSON 하나로 답한다 |
| `cards` | 아니오 | `true`면 이 턴에서 확인 카드를 받는다. `stream: true`와 함께만 쓴다(아니면 `400` `cards needs stream: true`) |

이 밖의 칸을 넣으면 `400`(`body must NOT have additional properties`)이다.

첨부 파일은 먼저 올려야 한다. 올리는 엔드포인트는 `POST /v1/sessions/<프로파일>/<세션 번호>/files`이고 본문은 `{ "name": "a.txt", "content": "<base64 글자>" }`다. `content`는 파일 내용을 base64라는 글자 방식으로 바꾼 것이다. 성공하면 `{ "name": "a.txt", "bytes": 2 }`가 온다. 글자 파일만 받고(NUL 바이트가 있으면 `415`), 파일 하나는 5 MiB까지, 세션에는 20개·합계 50 MiB까지다(넘으면 `413`). 요청 본문은 8 MiB까지 받는다. 이 업로드는 세 예제에 함수가 없다(10장).

### 7.2 스트림 사건

`stream: true`로 보내면 응답은 `text/event-stream`이다. 한 줄이 `data: <JSON>`이고 사건 사이에 빈 줄이 있다. `done`이나 `error`가 마지막이다. 시험용 관문에서 `hello`를 보내 실제로 받은 내용이다.

```text
data: {"type":"text","delta":"echo: "}

data: {"type":"text","delta":"hello"}

data: {"type":"done","text":"echo: hello","at":1797910231675,"contextPct":12.3,"usage":{"input":100,"output":10}}
```

도구를 쓰는 답에서는 `tool_start`와 `tool_end`가 사이에 끼었다. 이것도 실제로 받은 사건이다(`args`는 도구가 받은 인자이고, 이 시험에서는 비어 있었다).

```text
data: {"type":"text","delta":"echo: "}
data: {"type":"text","delta":"__tool__"}
data: {"type":"tool_start","name":"read","args":{}}
data: {"type":"tool_end","name":"read","ok":true}
data: {"type":"done","text":"echo: __tool__","at":1797910231675,"contextPct":12.3,"usage":{"input":100,"output":10}}
```

| `type` | 뜻 | 칸 |
|---|---|---|
| `text` | 글자 조각 | `delta` |
| `tool_start` | 도구 사용 시작 | `name`, `args`(없을 수 있음) |
| `tool_end` | 도구 사용 끝 | `name`, `ok`(성공이면 `true`), `error`(실패했고 실패 글이 있을 때만. 2000자를 넘으면 자르고 `…`) |
| `card` | 확인 카드가 열리거나 닫힘. 본문에 `cards: true`를 준 턴에만 온다(4.4절) | `id`, `state`(`open`이면 `kind`, `expiresAt`과 질문 또는 승인 내용) |
| `done` | 끝. 최종 답 | `text`, `structured`(있을 때), `at`, `contextPct`, `usage` |
| `error` | 실패로 끝 | `message`, `status` |

오류 사건은 이런 모양이다(상태 코드는 상황에 따라 다르다).

```text
data: {"type":"error","message":"…","status":503}
```

답이 오래 걸리면 15초마다 `: ping`으로 시작하는 줄이 끼어든다. 연결을 유지하는 신호이고 `data:`로 시작하지 않으니 무시하면 된다. 관문과 에이전트 서버 사이의 연결이 끊기면 `{"type":"error","message":"agent stream interrupted","status":502}`가 온다.

**기록 읽기와 도는 답에 다시 붙기.**

보낸 연결을 끊었거나 다른 곳(다른 창, 예약, 메신저, 맡긴 일)이 시작한 답도 볼 수 있다. 규칙과 사건 모양은 `examples/agent-api/README.md`의 "기록 읽기와 도는 답에 다시 붙기"에 있다.

- `GET …/messages?live=1`(A·W `messages(s, { live: true })`): 도는 답이 끝나기를 기다리지 않고 지금까지의 기록을 준다. 흘러나오는 중인 글은 없다. 에이전트 프로세스가 뜨는 중이면 뜰 때까지, 에이전트가 3초 안에 답하지 않거나 묻기가 실패하면, 또는 질문이 다른 작업(모델 바꾸기 등) 뒤에 줄 서 있으면 답이 끝날 때까지 기다린다. 답이 막 시작한 때에는 이번 질문이 아직 없을 수 있다(붙기 스트림의 첫 사건 뒤에 읽으면 있다).
- `GET …/stream`(A·W `attach(s, onEvent, signal)`): 답이 없으면 204(함수는 `false`). 있으면 지금까지의 사건과 이후 사건(`text`, `tool_start`, `tool_end`, `card`)을 보내고, 턴이 끝나면 `{"type":"end"}`로 닫는다. 앞부분을 버렸으면 맨 앞에 `{"type":"gap"}`이 온다. `done`과 `error`는 오지 않으니 `end` 뒤에 기록을 다시 읽는다. 타입은 `client.ts`의 `AttachEvent`다. 한 답에 붙은 연결은 32개까지이고 그다음은 204다. 읽지 않아 보내지 못한 것이 4 MiB를 넘은 연결은 서버가 끊는다.

**세션의 이미지 파일 읽기.**

- `GET …/image?path=<경로>`(A `image(s, path)`는 `{ type, bytes }`, W `image(s, path)`는 `Blob`): 세션의 워크스페이스나 추가 경로에 있는 이미지 파일 하나(png·jpg·jpeg·gif·webp·svg, 8 MB까지)를 준다. 상대 경로는 세션의 워크스페이스 기준이고 절대 경로도 된다. 실제 경로가 워크스페이스나 그 세션의 추가 경로 안에 있어야 한다. `path`가 없거나 비면 400 `path is required`, 8 MB를 넘으면 413 `image is larger than 8 MB`, 그 밖의 모든 실패(없는 파일, 허용 밖 경로, 그림이 아님, 폴더, 위험한 경로)는 한 가지 404 `image not found`다. 권한은 기록 읽기와 같고(주인이나 관리자, 아니면 403) 에이전트를 띄우지 않으며 사용 한도·감사 기록에 남지 않는다. 규칙 전체는 `examples/agent-api/README.md`의 `image` 항목에 있고 `server.mjs`는 `/v1/` 아래를 모두 넘기므로 따로 고칠 것이 없다. 예제 화면(`index.html`)에는 이 기능이 없다.

### 7.3 최종 답

`done` 사건에서 `type`을 뺀 부분이 최종 답이다.

```json
{ "text": "echo: hello", "at": 1797910231675, "contextPct": 12.3, "usage": { "input": 100, "output": 10 } }
```

| 칸 | 뜻 |
|---|---|
| `text` | 답 전체 |
| `structured` | 프로파일에 `responseSchema`가 있을 때만. 그 스키마에 맞춘 JSON |
| `at` | 턴이 끝난 서버 시각(ms). 답 평가의 `answerAt`에 그대로 넣는다. 사용량을 읽지 못한 턴에는 없다 |
| `contextPct` | 모델 문맥 사용률(%) |
| `usage` | 이번 차례에 쓴 토큰. `input`은 읽은 양, `output`은 쓴 양 |

`stream`을 끄면 응답 본문에는 `text`와 `structured`만 온다. 시험에서는 `{"text":"echo: hello"}`였다. `at`, `contextPct`, `usage`는 없다. 그래서 예제는 항상 스트림으로 받는다.

### 7.4 오류 모양과 상태 코드

HTTP 오류 본문은 항상 `{ "error": "…" }`다. 하루 한도에 걸린 429에는 `scope`가 더 실린다.

| 상태 | 시험에서 본 `error` 글 | 뜻 |
|---|---|---|
| 400 | `body must NOT have additional properties` | 요청 모양이 틀림 |
| 401 | `unauthorized` | 키가 틀리거나 만료·정지 |
| 403 | `profile not allowed` | 그 프로파일 권한 없음 |
| 403 | `admin only` | 관리자 전용 엔드포인트 |
| 404 | `session not found` | 없는 세션 |
| 404 | `profile "…" not found` | 없는 프로파일 |
| 429 | `daily usage limit reached` | 하루 사용 한도 초과 |
| 503 | `no agent server available` | 일할 서버가 없음 |

## 8. 라이브러리 읽기

라이브러리는 에이전트가 정리해 둔 자료를 읽는 곳이다. 구조는 세 단계다.

```text
카테고리  →  항목  →  위키 페이지
```

- **카테고리**: 자료를 묶은 큰 갈래다. 기본으로 `lot`이 있고, 관리자가 더 만들 수 있다.
- **항목**: 카테고리 안의 하나다. `lot` 카테고리에서는 lot 하나가 항목이다.
- **위키 페이지**: 항목마다 정리된 마크다운 문서다.

세 예제 모두에 아래 다섯 함수가 같은 이름으로 있다(`mcp-client`는 같은 일을 MCP 도구로 한다). `agent-api`와 `web-client`에는 원본 보기 함수 둘(`sourceFiles`, `sourceFile`)이 더 있다(아래 "원본 보기").

```ts
const cats = await api.library();                                   // [{ name, description, kind, wiki }]
const items = await api.libraryItems(cats[0].name);                 // [{ name, pages, wikiUpdatedAt }]
const pages = await api.wikiPages(cats[0].name, items[0].name);     // [{ path, title, bytes, updatedAt }]
const page = await api.wikiPage(cats[0].name, items[0].name, pages[0].path); // { path, content }
const found = await api.searchWiki("하위 페이", { category: "lot" });  // { results: [{ category, item, path, title, line, text }], truncated }
```

시험용 관문에서 위키 페이지를 둔 뒤 받은 값이다.

| 함수 | 부르는 곳 | 받은 값 |
|---|---|---|
| `library()` | `GET /v1/library` | `[{"name":"lot","description":"생산 lot 로그","kind":"lot","wiki":true}]` |
| `libraryItems("lot")` | `GET /v1/library/lot/items` | `[{"name":"L7","pages":2,"wikiUpdatedAt":"2026-11-21T13:36:28.461Z"}]` |
| `wikiPages("lot", "L7")` | `GET /v1/library/lot/L7/wiki` | `[{"path":"overview.md","title":"L7 개요","bytes":20,"updatedAt":"…"}, …]` |
| `wikiPage("lot", "L7", "sub/page2.md")` | `GET /v1/library/lot/L7/wiki/sub/page2.md` | `{"path":"sub/page2.md","content":"# 하위 페이지\n내용\n"}` |
| `searchWiki("하위 페이", { category: "lot" })` | `GET /v1/library/search?q=…&category=lot` | `{"results":[{"category":"lot","item":"L7","path":"sub/page2.md","title":"하위 페이지","line":1,"text":"# 하위 페이지"}],"truncated":false}` |

알아 둘 것은 아래와 같다.

- `kind`는 `lot`, `library`, `code` 셋 중 하나다. `code`는 코드 저장소 이름만 돌려주는 카테고리다. `pages`와 `wikiUpdatedAt`이 `null`이고 위키가 없으므로 `wikiPages`는 404다.
- `wiki`가 `false`인 카테고리는 관문의 원본 보기가 꺼져 있으면(`LIBRARY_SOURCE_VIEW=true`와 `LIBRARY_ROOTS`가 함께 있어야 켜진다) `libraryItems`가 빈 목록이다. 켜져 있으면 원본 폴더의 항목(`pages`·`wikiUpdatedAt`은 `null`)을 주고, 아래 "원본 보기"로 파일을 읽는다.
- 항목의 `pages`는 `log.md`를 뺀 쪽수다. 그런데 `wikiPages`가 주는 목록에는 `log.md`도 들어 있다. 시험에서 `pages`는 2인데 `wikiPages`는 3개(`log.md`, `overview.md`, `sub/page2.md`)를 돌려주었다. 숫자가 다르다고 놀라지 않아도 된다.
- 페이지 경로(`path`)는 `sub/page2.md`처럼 `/`가 들어갈 수 있다. `wikiPage`가 알아서 조각마다 주소용 글자로 바꿔 부른다.
- 키로 볼 수 없는 카테고리는 "없는 카테고리"와 똑같이 404로 답한다. 있는지 없는지 알려 주지 않으려는 것이다.
- `searchWiki`는 위키가 켜진 카테고리의 위키에서만 찾는다(`log.md`, `code`, 원본은 찾지 않는다). `q`는 2~100자이고 글자 그대로(정규식 아님), 대소문자를 가리지 않는다. `line`은 1부터 세는 줄 번호, `text`는 그 줄의 앞 200자다. 결과 50건, 한 페이지 5건, 페이지 2,000개, 3초 가운데 먼저 닿으면 멈추고 `truncated`가 `true`다. 찾은 줄은 `wikiPage(category, item, path)`로 연다.

**원본 보기**: 위키가 꺼진 카테고리의 원본 파일은 `agent-api`와 `web-client`의 두 함수로 읽는다. 관문에 `LIBRARY_SOURCE_VIEW=true`와 `LIBRARY_ROOTS`가 있을 때만 된다. MCP 도구는 없고, MCP `list_library_items`는 원본 보기가 켜져 있어도 결과 폴더의 항목을 준다.

```ts
const { files, truncated } = await api.sourceFiles("raw", "srv01");   // [{ path, bytes, updatedAt }]
const text = await api.sourceFile("raw", "srv01", "logs/cp949.txt");  // { path, bytes, content, truncated }
```

시험용 관문(`LIBRARY_ROOTS`를 준 관문)에서 받은 값이다.

| 함수 | 부르는 곳 | 받은 값 |
|---|---|---|
| `sourceFiles("raw", "srv01")` | `GET /v1/library/raw/srv01/files` | `{"files":[{"path":"bin.dat","bytes":10,"updatedAt":"…"},{"path":"logs/cp949.txt","bytes":15,"updatedAt":"…"},{"path":"utf8.txt","bytes":30,"updatedAt":"…"}],"truncated":false}` |
| `sourceFile("raw", "srv01", "logs/cp949.txt")` | `GET /v1/library/raw/srv01/files/logs/cp949.txt` | `{"path":"logs/cp949.txt","bytes":15,"content":"disk: 안녕 똠\r\n","truncated":false}` |
| `sourceFile("raw", "srv01", "bin.dat")` | `GET /v1/library/raw/srv01/files/bin.dat` | 415 `not a text file` |

- 목록은 항목 폴더 아래 8단계 폴더 안까지, 2,000개까지다(넘으면 `truncated: true`). 심볼릭 링크는 빠진다.
- 글은 파일 앞 256 KiB까지다(`bytes`는 파일 전체 크기, 잘렸으면 `truncated: true`). UTF-8과 CP949를 읽는다.

라이브러리 오류는 이렇다.

| 보이는 문구 | 뜻 | 해결 |
|---|---|---|
| `category not found`(404) | 없거나 볼 수 없는 카테고리 | `library()`가 준 `name`을 그대로 쓴다 |
| `page not found`(404) | 페이지가 없다 | `wikiPages()`가 준 `path`를 쓴다 |
| `invalid page path`(400) | 페이지 경로 모양이 틀렸다(`.md`로 끝나야 한다) | `wikiPages()`가 준 `path`를 쓴다 |
| `page too large`(413) | 페이지가 1 MiB를 넘는다 | 관리자에게 알린다 |
| `querystring/q must NOT have fewer than 2 characters`(400) | 검색 글이 2자보다 짧다(100자를 넘으면 `more than 100`) | 2~100자로 찾는다 |
| `search is busy, try again`(503) | 그 관문에서 검색이 이미 넷 돌고 있다 | 잠시 뒤 다시 찾는다 |
| `source view is off`(404) | 관문에 `LIBRARY_SOURCE_VIEW=true`나 `LIBRARY_ROOTS`가 없어 원본 보기가 꺼져 있다 | 관리자에게 알리거나 세션에서 읽는다 |
| `category not found`(404, 원본 보기) | 위키가 켜진 카테고리, `lot`, `code`이거나 없는(볼 수 없는) 카테고리 | `wiki`가 `false`인 카테고리에만 쓴다 |
| `file not found`(404) | 파일이 없거나 길에 심볼릭 링크가 있다 | `sourceFiles()`가 준 `path`를 쓴다 |
| `invalid file path`(400) | 경로 모양이 틀렸다(`..`, 빈 이름, `\` 등) | `sourceFiles()`가 준 `path`를 쓴다 |
| `not a text file`(415) | 앞부분에 NUL 바이트가 있는 파일 | 세션에서 읽는다 |

MCP에서는 5장의 위키 도구 다섯(`list_library` … `search_wiki`)으로 같은 일을 한다. 오류 글은 `error 404: category not found`처럼 앞에 `error <상태>:`가 붙는다.

## 9. 엔드포인트 한눈에 보기

### 9.1 바깥 프로그램이 쓰는 엔드포인트

"누가 부르나" 칸: `키`는 인증키, `쿠키`는 로그인 쿠키, `없음`은 로그인이 필요 없다는 뜻이다. `/v1/*`은 키와 쿠키 둘 다 되고, `/mcp`는 키만 된다. 대화 권한이 없는 계정은 `/v1/*`에서 `chat not allowed`(403)를 받는다.

"예제 함수" 칸 약자: `A`는 `agent-api`의 `client.ts`, `M`은 `mcp-client`의 `client.ts`, `W`는 `web-client`의 `agent-web.js`다.

| 방식과 주소 | 누가 부르나 | 무엇을 하나 | 예제 함수 |
|---|---|---|---|
| `GET /healthz` | 없음 | 살아 있는지 확인한다. 에이전트 서버가 없으면 503 | 없음 |
| `GET /v1/profiles` | 키, 쿠키 | 쓸 수 있는 프로파일 목록 | A `profiles`, M `profiles`, W `profiles` |
| `GET /v1/sessions?profile=…` | 키, 쿠키 | 프로파일의 내 세션 목록(`lot=…`로 거를 수 있다) | A `sessions`, M `sessions`, W `sessions` |
| `POST /v1/sessions` | 키, 쿠키 | 세션 만들기. 본문 `profile`(필수), `lot`, `name`, `workspace`, `group`, `extraPaths` | A `createSession`, M `createSession`, W `createSession` |
| `GET /v1/sessions/<프로파일>/<세션 번호>` | 키, 쿠키 | 지금 답을 만드는 중인지(`{ "running": false }`). 확인 카드가 열려 있으면 `card`도 온다 | A `status`, W `status` |
| `GET /v1/sessions/<프로파일>/<세션 번호>/messages` | 키, 쿠키 | 대화 기록(`{ "messages": [{ "role", "content" }] }`). 답이 도는 동안에는 끝난 뒤에 온다. `?live=1`이면 답이 끝나기를 기다리지 않고 지금까지(7.2) | A `messages`, M `history`, W `messages` |
| `GET /v1/sessions/<프로파일>/<세션 번호>/stream` | 키, 쿠키 | 도는 답에 붙기(없으면 204). 7.2 | A `attach`, W `attach` |
| `GET /v1/sessions/<프로파일>/<세션 번호>/image?path=<경로>` | 키, 쿠키 | 세션의 워크스페이스나 추가 경로에 있는 이미지 파일 하나(8 MB까지). `path`가 없으면 400, 8 MB 초과는 413, 그 밖의 실패는 404 `image not found`. 7.2 | A `image`, W `image` |
| `GET /v1/sessions/<프로파일>/<세션 번호>/tasks` | 키, 쿠키 | 그 세션이 `delegate` 도구로 맡긴 태스크 목록(`{ "tasks": [{ "id", "title", "session", "state", "createdAt", "startedAt", "endedAt", "now", "reason" }] }`, `id`·`title`·`state`·`createdAt` 말고는 있을 때만. `session`은 메시지를 받기 전에 실패해 지운 세션이면 없고, `now`는 도는 동안에만. 기록 파일을 읽지 못하면 200과 읽은 만큼(빈 목록)). 맡긴 적이 없으면 `{ "tasks": [] }`. 일 나눠 맡기기(`docs/runbook.md` 19장, 6장 "참고: 맡긴 일 목록") | A `tasks`, W `tasks` |
| `POST /v1/sessions/<프로파일>/<세션 번호>/messages` | 키, 쿠키 | 메시지 보내기. 7장 | A `send`, M `send`, W `send` |
| `POST /v1/sessions/<프로파일>/<세션 번호>/abort` | 키, 쿠키 | 실행 중인 답 멈추기 | M `abort`, W `abort` |
| `POST /v1/sessions/<프로파일>/<세션 번호>/card` | 키, 쿠키 | 열린 확인 카드에 답하기 | A `answerCard`, W `answerCard` |
| `PUT /v1/sessions/<프로파일>/<세션 번호>/group` | 키, 쿠키 | 세션을 세션 묶음으로 옮기기. 본문 `{ "group" }`(`null`이면 묶음에서 뺀다) | A `moveSession`, W `moveSession` |
| `GET /v1/session-groups?profile=…`, `POST /v1/session-groups` | 키, 쿠키 | 프로파일의 내 세션 묶음 목록, 새 묶음(본문 `profile`, `name`, `workspace`) | A `sessionGroups`·`createSessionGroup`, W `sessionGroups`·`createSessionGroup` |
| `PUT`, `DELETE /v1/session-groups/<프로파일>/<묶음 번호>` | 키, 쿠키 | 세션 묶음 고치기, 지우기 | A `updateSessionGroup`·`deleteSessionGroup`, W `updateSessionGroup`·`deleteSessionGroup` |
| `DELETE /v1/sessions/<프로파일>/<세션 번호>` | 키, 쿠키 | 세션 지우기. 그 세션이 `delegate`로 맡겨 만든 세션도 함께 지운다 | A `deleteSession`, W `deleteSession` |
| `PUT /v1/sessions/<프로파일>/<세션 번호>/name` | 키, 쿠키 | 세션 이름 바꾸기. 본문 `{ "name" }` | 없음 |
| `PUT /v1/sessions/<프로파일>/<세션 번호>/model` | 키, 쿠키 | 세션의 모델 바꾸기. 본문 `{ "model" }` | 없음 |
| `POST /v1/sessions/<프로파일>/<세션 번호>/files` | 키, 쿠키 | 첨부 파일 올리기. 본문 `{ "name", "content" }`(base64) | 없음 |
| `POST /v1/sessions/<프로파일>/<세션 번호>/feedback` | 키, 쿠키 | 답 평가. 본문 `{ "rating": "up" 또는 "down", "reasons", "comment", "question", "answer", "answerAt" }`(`rating` 말고는 생략 가능, 글은 각 200자까지). `reasons`는 싫어요에만 쓰는 배열로 `wrong`, `no_source`, `not_found`, `misread`, `slow`, `other` 가운데 여럿이고, `answerAt`은 `done`의 `at`이나 기록에 있는 그 답의 `timestamp`(ms)다 | 없음 |
| `GET /v1/extra-paths?profile=…` | 키, 쿠키 | 세션에 더할 수 있는 경로 설정 | 없음 |
| `GET /v1/profiles/<프로파일>/commands` | 키, 쿠키 | 채팅의 `/` 메뉴에 나올 이름들 | 없음 |
| `GET /v1/library` | 키, 쿠키 | 볼 수 있는 카테고리 | A `library`, W `library` |
| `GET /v1/library/<카테고리>/items` | 키, 쿠키 | 카테고리의 항목 | A `libraryItems`, W `libraryItems` |
| `GET /v1/library/<카테고리>/<항목>/wiki` | 키, 쿠키 | 항목의 위키 페이지 목록 | A `wikiPages`, W `wikiPages` |
| `GET /v1/library/<카테고리>/<항목>/wiki/<경로>` | 키, 쿠키 | 위키 페이지 본문 | A `wikiPage`, W `wikiPage` |
| `GET /v1/library/search?q=…&category=…&item=…` | 키, 쿠키 | 볼 수 있는 위키에서 글이 든 줄 찾기(8장) | A `searchWiki`, M `searchWiki`, W `searchWiki` |
| `GET /v1/library/<카테고리>/<항목>/files` | 키, 쿠키 | 위키 없는 카테고리의 원본 파일 목록(관문에 `LIBRARY_SOURCE_VIEW=true`와 `LIBRARY_ROOTS`가 있을 때, 8장) | A `sourceFiles`, W `sourceFiles` |
| `GET /v1/library/<카테고리>/<항목>/files/<경로>` | 키, 쿠키 | 원본 파일 앞 256 KiB의 글 | A `sourceFile`, W `sourceFile` |
| `GET /v1/lots/<lot>/wiki` | 키, 쿠키 | lot의 위키 페이지 목록(`lot` 카테고리와 같은 내용) | 없음 |
| `GET /v1/lots/<lot>/wiki/<경로>` | 키, 쿠키 | lot의 위키 페이지 본문 | 없음 |
| `POST /mcp` | 키만 | MCP 도구 호출(5장). `GET`, `DELETE`는 405 | M 전부 |
| `POST /auth/password-login` | 없음(로그인 방식에 한함) | 아이디·비밀번호 로그인. 본문 `{ "id", "password" }`. 성공 204와 쿠키 | W `login` |
| `POST /auth/key-login` | 없음 | 키로 로그인해 쿠키를 받는다. 본문 `{ "key" }`. 관문 설정으로 끌 수 있다 | 없음 |
| `POST /auth/logout` | 쿠키 | 로그아웃 | W `logout` |
| `GET /auth/me` | 키, 쿠키 | 지금 사용자 `{ subject, admin, profiles, chat, hasPassword }` | W `me` |
| `POST /auth/password` | 쿠키 | 내 비밀번호 바꾸기. 본문 `{ "current", "password" }` | 없음 |

`/auth/*`는 관문에 로그인 설정이 켜져 있을 때만 있다. 로그인 방식의 `POST`는 관문이 `Origin` 머리말을 검사한다. 값이 관문의 `PUBLIC_URL`에 없으면 `403 cross-site request`다.

### 9.2 관리자 전용 엔드포인트

아래는 모두 `/v1/admin/…`이고 관리자 권한이 있는 키나 계정만 쓴다. 관리자가 아니면 `403`(`admin only`)이다. 이 예제들은 쓰지 않는다. 관리 화면이 부르는 것들이다.

| 주소 | 한 줄 설명 |
|---|---|
| `POST /v1/admin/keys`, `GET /v1/admin/keys` | 인증키를 발급하고 목록을 본다 |
| `GET /v1/admin/keys/<id>/key` | 저장된 키 값을 다시 본다(기록이 남는다) |
| `PUT`, `DELETE /v1/admin/keys/<id>` | 키의 권한을 바꾸거나 폐기한다 |
| `GET /v1/admin/users` | 사용자 목록 |
| `PUT /v1/admin/users/<이름>`, `PUT …/password`, `DELETE …` | 사용자를 만들고 고치고 지운다. 비밀번호를 정한다 |
| `GET`, `POST /v1/admin/profiles` | 프로파일 목록, 새 프로파일 |
| `GET`, `PUT`, `DELETE /v1/admin/profiles/<이름>` | 프로파일 보기, 고치기, 지우기 |
| `PUT …/model`, `PUT …/models`, `POST …/model-test` | 프로파일의 모델을 정하고 시험한다 |
| `POST …/restart` | 프로파일의 쉬고 있는 에이전트 프로세스를 내린다(다음 요청에 새로 뜬다) |
| `GET`, `PUT …/settings` | 프로파일의 Pi 설정 |
| `GET`, `PUT`, `DELETE …/prompts[/<이름>]` | 프로파일의 프롬프트 |
| `PUT …/skills`, `PUT …/mcp` | 프로파일에 스킬과 MCP 서버를 연결한다 |
| `GET …/extensions` | 프로파일에 손으로 넣은 확장의 목록(읽기 전용) |
| `PUT …/extensions` | 프로파일에 확장 보관함의 확장을 붙인다 |
| `PUT …/env` | 프로파일의 환경 변수(`env`)와 실행 경로(`pathDirs`)를 통째로 바꾼다 |
| `GET …/secrets`, `PUT`·`DELETE …/secrets/<변수 이름>`, `DELETE …/secrets` | 프로파일의 비밀 환경 변수. 목록은 이름만 주고 값은 다시 주지 않는다. `DELETE …/secrets`는 그 프로파일의 항목을 통째로 지우고 `{"names":[]}`를 준다(저장 파일의 항목이 규칙에 어긋난 422에서 푸는 길) |
| `GET`, `PUT`, `DELETE /v1/admin/skills[/<이름>]` | 스킬 보관함 |
| `GET /v1/admin/extensions`, `PUT`·`DELETE …/<이름>`, `POST …/<이름>/install` | 확장 보관함(파일 올리기, npm 설치, 삭제) |
| `GET`, `POST`, `PUT`, `DELETE /v1/admin/mcp-servers[/<이름>]`, `POST …/tools` | 등록된 MCP 서버와 그 도구 목록 |
| `GET`, `POST`, `PUT`, `DELETE /v1/admin/model-servers[/<이름>]`, `POST …/fetch-models` | 모델 서버 등록과 모델 목록 가져오기 |
| `GET`, `PUT /v1/admin/limits` | 하루 사용 한도 |
| `GET /v1/admin/library`, `PUT /v1/admin/library` | 라이브러리 카테고리 설정을 보고 저장한다 |
| `GET /v1/admin/lots` | lot별 위키 현황(개수, 교체 경고의 시각과 파일 이름) |
| `GET /v1/admin/audit`, `/feedback`, `/usage` | 감사 기록, 답 평가(목록 `entries`와 설정별 합계 `groups`), 사용량 |
| `GET`, `POST /v1/admin/profile-tests`, `GET`·`PUT`·`DELETE …/<id>`, `POST …/<id>/items`, `PUT`·`DELETE …/<id>/items/<문항>` | 프로파일 시험의 문항 묶음과 문항 |
| `GET /v1/admin/profile-tests/profiles`, `GET`·`POST …/<id>/runs`, `GET …/<id>/runs/<실행>`, `POST …/<id>/runs/<실행>/stop`, `PUT …/<id>/runs/<실행>/marks` | 돌릴 수 있는 프로파일, 시험 실행의 목록·시작·결과·멈추기·사람 채점 |
| `GET /v1/admin/system-prompts/<지문>` | 답 평가의 `groups`에 나온 시스템 프롬프트의 글 |
| `GET`, `PUT /v1/admin/code-repos`, `GET`, `PUT /v1/admin/review-repos` | 코드 저장소 등록부와 PR 리뷰 연결 목록을 보고 통째로 저장한다 |
| `GET`, `PUT /v1/admin/settings`, `POST /v1/admin/settings/restart` | 서버 설정 보기, 저장, 다시 시작 |
| `GET`, `POST /v1/admin/schedules`, `PUT`·`DELETE …/<id>`, `POST …/<id>/run` | 예약 목록, 만들기, 고치기, 지우기, 지금 실행 |
| `GET /v1/admin/subscriptions`, `POST`·`DELETE …/<제공자>/login`, `POST …/<제공자>/login/code` | 구독 로그인 상태, 로그인 시작과 로그아웃, 인증 코드 넣기 |
| `GET /v1/admin/mcp-servers/options` | MCP 화면이 쓰는 값(명령 서버를 받는지, 프로파일 목록) |
| `GET /v1/admin/scripts` | 에이전트 서버들의 `SCRIPT_ROOT`에 있는 스크립트 묶음 이름(프로파일 화면의 `run_script` 고르기). 답한 서버가 없으면 503 |
| `GET /v1/admin/runtimes`, `/servers`, `/warnings`, `/bridge` | 설치된 실행 환경, 에이전트 서버 상태, 경고, 채팅방과 세션을 잇는 연결 현황 |

## 10. 예제가 다루지 않는 것

아래는 예제에 코드가 없다. 필요하면 9장의 표대로 직접 부른다.

- **파일 올리기**(`POST …/files`)와 **첨부 보내기**: `MessageRequest`에는 `files` 칸이 있지만 올리는 함수가 없다.
- **세션 이름·모델 바꾸기**, **답 평가**, **추가 경로**, **`/` 메뉴 이름**.
- **세션에 추가 경로 지정**: `createSession`은 `profile`, `lot`, `name`, `workspace`, `group`만 보낸다. 관문의 `POST /v1/sessions`는 `extraPaths`도 받지만 예제는 쓰지 않는다.
- **`/v1/lots/<lot>/wiki…`**: 같은 내용을 8장의 라이브러리 함수로 읽을 수 있다.
- **비밀번호 바꾸기**(`/auth/password`), **키 로그인**(`/auth/key-login`).
- **모든 관리자 엔드포인트**(9.2).
- **MCP로 하는 세션 삭제, 파일 첨부, 도는 답에 붙기**: MCP 도구에 없다. MCP의 기록 보기(`get_history`)에는 `live`도 없다.
- **실제 브라우저에서의 동작**: 이 문서를 쓰며 화면 파일과 모듈은 서버로 받아 모듈을 Node에서 불러 시험했다. 브라우저 화면을 눈으로 확인하지는 못했다.

## 11. 보안 주의

- **인증키는 비밀번호다.** 키를 가진 사람은 그 키의 권한으로 모든 일을 할 수 있다. 채팅방, 이메일, 스크린샷에 붙이지 않는다.
- **공개 저장소에 올리지 않는다.** 코드에 키를 적어 두면 저장소와 함께 퍼진다. 환경 변수로 받는 `chat.ts`처럼 쓴다. `.env` 같은 비밀 파일은 저장소에 올리지 않게 막아 둔다.
- **브라우저 코드에 키를 넣지 않는다.** 브라우저로 간 글은 사용자가 개발자 도구로 볼 수 있다. 그래서 `agent-web.js`에는 키가 없다. 키를 쓰려면 `server.mjs`처럼 서버가 대신 붙인다. 그 서버 안에서만 키가 산다.
- **웹 예제에 프록시가 필요한 이유**: 관문은 CORS를 허락하지 않아서, 다른 주소의 화면이 관문을 직접 부르면 브라우저가 막는다. 쿠키도 같은 주소에만 실린다. 그래서 화면과 API를 같은 주소로 보이게 하는 프록시가 필요하다.
- **키 방식 화면은 접근을 따로 막는다.** 키를 서버가 붙이면 화면에 닿는 사람은 모두 그 키의 권한을 쓴다. 사내망이나 앞단 로그인으로 닿는 사람을 제한한다. `server.mjs`는 다른 사이트에서 온 `POST` 등을 `Origin`으로 거절하지만, 그것만으로는 충분하지 않다.
- **키는 권한을 최소로 발급한다.** 쓸 프로파일만 넣고, 관리자 권한은 주지 않는다. 의심되면 관리자에게 키를 폐기해 달라고 한다.
- **답을 화면에 넣을 때 HTML을 그대로 넣지 않는다.** 예제 화면은 `textContent`로 글자 그대로 보여 준다. 마크다운을 그리고 싶다면 걸러서 넣는다.
