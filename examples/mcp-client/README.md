# 외부 에이전트에서 MCP로 쓰기

처음이라면 [예제 설명서](../../docs/examples-guide.md)부터 읽는다.

관문은 `<관문>/mcp`에서 MCP 서버로도 동작한다(streamable HTTP, 인증은 `Authorization: Bearer <키>`). 외부 에이전트는 이 주소를 MCP 서버로 등록하면 이 서비스의 에이전트를 도구로 쓴다.

- `client.ts`: `/mcp`에 붙는 모듈. `@modelcontextprotocol/sdk`가 필요하다.
- `ask.ts`: 모듈을 쓰는 예제. 도구 목록과 라이브러리 카테고리를 보고, 세션을 만들고, 질문을 보내 답을 출력한다.

## 도구

| 도구 | 하는 일 | 인자 |
|---|---|---|
| `list_profiles` | 이 키로 쓸 수 있는 프로파일 | 없음 |
| `list_sessions` | 프로파일의 세션 목록 | `profile`, `lot`(선택) |
| `create_session` | 새 세션 | `profile`, `lot`(선택), `name`(선택) |
| `send_message` | 메시지를 보내고 답이 끝날 때까지 기다림 | `profile`, `id`, `message`, `timeoutSec`(선택) |
| `get_history` | 세션의 대화 기록 | `profile`, `id` |
| `abort` | 실행 중인 답을 멈춤 | `profile`, `id` |
| `list_library` | 볼 수 있는 라이브러리 카테고리(세션 없이) | 없음 |
| `list_library_items` | 카테고리의 항목과 위키 페이지 수(결과 폴더. 위키가 꺼진 카테고리도 원본 항목을 주지 않는다) | `category` |
| `list_wiki_pages` | 한 항목의 위키 페이지 목록 | `category`, `item` |
| `read_wiki_page` | 위키 페이지 본문 | `category`, `item`, `path`(항목의 `wiki/` 폴더 기준) |
| `search_wiki` | 볼 수 있는 위키에서 글이 든 줄 찾기 | `q`(2~100자), `category`(선택), `item`(선택) |

`list_sessions`의 세션에는 `parent`와 `task`가 있을 수 있다. 다른 세션이 일을 맡겨(`delegate` 도구) 만든 세션이면 맡긴 세션의 id와 태스크 제목이고, 보통 세션에는 없다.

위키 도구 다섯은 세션을 만들지 않고, HTTP의 `GET /v1/library…` 다섯과 같은 권한·본문·오류 문구를 쓴다. 단 관문의 원본 보기가 켜져 있으면 위키가 꺼진 카테고리의 HTTP 항목 목록은 원본 항목이고 `list_library_items`는 결과 폴더의 항목이다. 보이지 않는 카테고리는 없는 카테고리와 똑같이 `error 404: category not found`로 답한다. lot의 위키는 `category`를 `lot`으로 준다. 쓰기와 원본 파일 읽기 도구는 없다.

`search_wiki`는 `q`를 글자 그대로(정규식 아님), 대소문자를 가리지 않고 찾는다. 위키가 켜진 카테고리의 페이지만 보고 `log.md`와 `code`는 뺀다. 답은 `{ results: [{ category, item, path, title, line, text }], truncated }`이고, 결과 50건, 한 페이지 5건, 페이지 2,000개, 3초 가운데 먼저 닿는 데서 멈추면 `truncated`가 `true`다. 관문 하나에서 검색이 이미 넷 돌고 있으면 `error 503: search is busy, try again`이다. 찾은 줄은 `read_wiki_page`로 연다.

## 에이전트에 등록하기

MCP 설정 파일을 쓰는 에이전트(JSON 모양은 에이전트마다 조금 다르다):

```json
{ "mcpServers": { "agent": { "type": "http", "url": "https://<관문>/mcp", "headers": { "Authorization": "Bearer <키>" } } } }
```

Claude Code:

```sh
claude mcp add --transport http agent https://<관문>/mcp --header "Authorization: Bearer <키>"
```

## 예제 실행

```sh
AGENT_URL=http://localhost:8080 AGENT_KEY=<키> node examples/mcp-client/ask.ts "L7 lot의 현재 이슈를 요약해줘"
```

`AGENT_PROFILE`(비우면 첫 프로파일), `AGENT_LOT`(그 lot에 묶인 세션)을 줄 수 있다.

## 모듈 쓰기

```ts
import { connectAgentMcp } from "./client.ts";

const mcp = await connectAgentMcp({ url: process.env.AGENT_URL!, key: process.env.AGENT_KEY! });
const session = await mcp.createSession("my-profile", { lot: "L7" });
const answer = await mcp.send(session, "현재 이슈를 요약해줘", (p) => console.error(p)); // 진행을 받으려면 세 번째 인자
const pages = await mcp.wikiPages("lot", "L7"); // 세션 없이 위키 읽기
const page = await mcp.wikiPage("lot", "L7", pages[0].path);
const { results } = await mcp.searchWiki("온도 이탈", { category: "lot" }); // [{ category, item, path, title, line, text }]
await mcp.close();
```

도구 실패(없는 프로파일, 권한 없음, 한도 초과 등)는 `ToolError`로 던진다. 메시지는 `error <상태>: <사유>` 모양이다.

## 알아 둘 것

- 확인 카드는 지원하지 않는다. MCP로 보낸 메시지(`send_message`)에서는 에이전트가 질문 카드·승인 카드를 띄우지 않고, `card` 사건과 답 도구도 없다. 카드가 필요하면 HTTP API(`examples/agent-api`)를 쓴다.
- 세션 삭제, 파일 첨부, 추가 경로·워크스페이스 지정은 MCP 도구에 없다. 필요하면 HTTP API(`examples/agent-api`)를 쓴다.
- `send_message`는 연결이 끊겨도 서버에서 계속 실행된다. 실패하면 다시 보내기 전에 `get_history`로 확인한다. 예외로 `X-Agent-Call` 머리말을 보낸 호출(이 서비스의 에이전트가 다른 세션을 부를 때)은 끊기면 그 답을 멈추고, 바쁜 세션에는 기다리지 않고 409로 답한다. 이 예제는 그 머리말을 보내지 않는다.
- 앞단 프록시는 `/mcp` 응답을 버퍼링하지 않아야 한다(`proxy_buffering off`).
