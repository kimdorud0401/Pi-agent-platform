# 외부 웹 클라이언트 만들기

처음이라면 [예제 설명서](../../docs/examples-guide.md)부터 읽는다.

- `agent-web.js`: 브라우저용 모듈. 빌드 없이 `<script type="module">`로 쓴다.
- `index.html`: 모듈을 쓰는 예제 화면(로그인, 프로파일 고르기, 대화, 멈춤).
- `server.mjs`: 예제 화면을 내고 `/v1`, `/auth`를 관문으로 넘기는 작은 서버.

## 왜 서버가 필요한가

브라우저는 화면과 다른 주소의 관문을 직접 부를 수 없다(관문에 CORS가 없고, 로그인 쿠키도 같은 주소에만 실린다). 그래서 화면을 내는 서버가 `/v1`과 `/auth`를 관문으로 넘겨서 브라우저가 보기에 같은 주소로 만든다. 운영에서는 `server.mjs` 대신 nginx로 같은 일을 하면 된다.

```nginx
location /      { root /srv/my-web; }
location /v1/   { proxy_pass http://<관문>:8080; proxy_buffering off; proxy_read_timeout 3600s; }
location /auth/ { proxy_pass http://<관문>:8080; }
```

첨부 파일 올리기(`POST …/files`)를 화면에 더하면 요청 본문이 최대 8 MiB라서 `location /v1/` 안에 `client_max_body_size 9m;`도 둔다(nginx 기본은 1m이다). 이 예제 화면에는 올리기 기능이 없다.

## 두 가지 방식

| | 로그인 쿠키 | 서버가 키를 붙임 |
|---|---|---|
| 실행 | `AGENT_URL=… node examples/web-client/server.mjs` | `AGENT_URL=… AGENT_KEY=<키> node examples/web-client/server.mjs` |
| 사용자 | 각자 아이디·비밀번호로 로그인 | 화면에 닿는 사람 모두가 그 키의 권한으로 사용 |
| 관문 설정 | `PUBLIC_URL`에 이 화면의 주소를 더한다(쉼표로 여러 개) | 로그인 설정(`COOKIE_SECRET`)이 켜져 있어야 한다. 예제 화면이 `/auth/me`로 사용자를 알아내는데 `/auth/*`는 그때만 있다 |
| 쓰는 곳 | 사용자가 여럿인 서비스 | 사내 도구, 키오스크처럼 사용자를 가리지 않는 화면 |

키 방식에서는 이 서버가 다른 사이트에서 온 변경 요청(Origin이 다른 POST 등)을 거절한다. 관문은 키로 온 요청의 Origin을 보지 않기 때문이다. nginx로 키를 붙일 때도 같은 검사를 넣어야 한다. 키 방식의 화면은 접근을 따로 막아야 한다(사내망, 앞단 인증).

`PORT`(기본 3000), `HOST`(기본 127.0.0.1)를 줄 수 있다. 실행하면 여는 주소를 출력한다.

## 모듈 쓰기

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

- `agentWeb({ base: "/agent" })`: API가 하위 경로에 붙어 있을 때.
- 함수: `login`, `logout`, `me`, `profiles`, `sessions`, `createSession`, `deleteSession`, `tasks`, `moveSession`, `sessionGroups`, `createSessionGroup`, `updateSessionGroup`, `deleteSessionGroup`, `send`, `messages`, `attach`, `image`, `abort`, `library`, `libraryItems`, `wikiPages`, `wikiPage`, `searchWiki`, `sourceFiles`, `sourceFile`, `status`, `answerCard`.
- `messages(s, { live })`(기록 읽기, `live`면 도는 답을 기다리지 않고 지금까지)와 `attach(s, onEvent, signal)`(도는 답에 다시 붙기, 없으면 `false`)의 규칙과 사건(`AttachEvent`: `text`, `tool_start`, `tool_end`, `card`, `gap`, `end`)은 `examples/agent-api/README.md`의 "기록 읽기와 도는 답에 다시 붙기"와 같다. 세션을 다시 열 때 `attach`를 열면서 `messages(s, { live: true })`로 이전 대화를 그대로 그린다. 첫 사건이 오면 `messages(s, { live: true })`를 한 번 더 읽어 마지막 질문까지만 그리고, 그때까지 모아 둔 사건과 이후 사건을 이어 그린다(답이 막 시작한 때의 기록에는 이번 질문이 아직 없을 수 있어서, 처음 읽은 기록을 자르면 앞 답이 숨는다). `end`가 오면 `messages`로 다시 읽는다. `server.mjs`는 `/v1/` 아래를 모두 넘기고 스트림을 오는 대로 흘려보내므로 `…/stream`도 따로 고칠 것이 없다. 예제 화면(`index.html`)에는 이 기능이 없다.
- 세션 묶음(`/v1/session-groups`, `PUT …/group`, `createSession`의 `group`)의 규칙과 오류는 `examples/agent-api/README.md`의 "세션 묶음"과 같다(`createSession`의 `workspace`를 주면 묶음의 것보다 그것이 이긴다). 예제 화면(`index.html`)에는 이 기능이 없다. `server.mjs`는 `/v1/` 아래를 모두 넘기므로 따로 고칠 것이 없다.
- 메시지 JSON 형식은 `examples/agent-api/README.md`와 같다(파일 위쪽의 `@typedef`).
- 확인 카드: `send(s, { message, cards: true }, onEvent)`로 이 화면이 카드를 그리고 답할 수 있다고 밝히면 에이전트가 질문 카드·승인 카드를 띄우고 `onEvent`로 `card` 사건(`CardEvent`)이 온다. `answerCard(s, answer)`가 `POST …/card`로 답하고(204, 오류는 `ApiError`: 400 `answer does not match the card`, 403 `forbidden`(세션의 주인만 답한다), 404 `card not found`, 409 `card already answered`, 410 `card expired`), `status(s)`가 `{ running, card? }`로 기다리는 카드를 찾는다. 닫힘은 `answerCard`의 응답이 아니라 `card` 사건으로 안다. `cards`를 밝히지 않으면 지금과 같고, `cards`를 모르는 옛 관문은 400으로 거절한다. `attach`에서는 밝히지 않아도 `card` 사건이 온다. 사건·답 본문·오류의 설명은 `examples/agent-api/README.md`의 "확인 카드"와 같다. 예제 화면(`index.html`)은 `cards: true`를 보내 카드를 선택지(라디오·체크박스)와 직접 입력, 승인·거절 단추로 그리고, 닫히면 한 줄로 접는다. 답은 그 카드를 실어 온 턴의 세션으로 보내고, 턴이 도는 동안에는 프로파일 고르기를 잠근다(바꾸면 대화가 지워져 그 턴의 카드가 사라지므로). 새로 고친 뒤 기다리는 카드를 다시 찾는 `status` 호출은 하지 않는다. 승인 카드는 안전장치가 아니라 에이전트가 스스로 묻는 확인이다. `server.mjs`는 `/v1/` 아래를 모두 넘기므로 `…/card`도 따로 고칠 것이 없다.
- 세션의 선택 칸 `parent`, `task`(다른 세션이 일을 맡겨 만든 세션), 맡긴 태스크 목록 `tasks`(`TaskRecord`), 맡겨 만든 세션까지 함께 지우는 `deleteSession`도 `examples/agent-api/README.md`와 같다. `server.mjs`는 `/v1/` 아래를 모두 넘기므로 `…/tasks`도 따로 고칠 것이 없다.
- 실패는 `ApiError`(`status`, `message`)로 던진다. 401이면 `onUnauthorized`도 부른다.

## 라이브러리 읽기

라이브러리는 카테고리 → 항목 → 위키 페이지 순으로 이어진다. 카테고리는 자료를 묶은 큰 갈래(lot 포함), 항목은 그 안의 하나(예: lot 하나), 위키는 항목마다 정리된 마크다운 페이지다. 프로파일을 제한한 카테고리는 그 프로파일을 쓸 수 없는 사용자에게 없는 것과 같이 404로 답한다.

```js
const cats = await api.library();                                   // [{ name, description, kind, wiki }]
const items = await api.libraryItems(cats[0].name);                 // [{ name, pages, wikiUpdatedAt }]
const pages = await api.wikiPages(cats[0].name, items[0].name);     // [{ path, title, bytes, updatedAt }]
const page = await api.wikiPage(cats[0].name, items[0].name, pages[0].path); // { path, content }
const found = await api.searchWiki("온도 이탈", { category: "lot" });  // { results: [{ category, item, path, title, line, text }], truncated }
```

없거나 볼 수 없는 카테고리는 `ApiError`(`status` 404)로 던진다.

`searchWiki`(`GET /v1/library/search?q=<글>&category=<선택>&item=<선택>`)는 볼 수 있는 카테고리 가운데 위키가 켜진 것의 페이지에서 `q`(2~100자)를 글자 그대로(정규식 아님), 대소문자를 가리지 않고 찾는다. `log.md`와 `code`는 뺀다. `line`은 1부터 세는 줄 번호, `text`는 맞은 줄(200자까지)이다. 결과 50건, 한 페이지 5건, 페이지 2,000개, 3초 가운데 먼저 닿는 데서 멈추고 `truncated: true`로 답한다. 1 MiB를 넘는 페이지는 건너뛴다. 관문 하나에서 검색이 이미 넷 돌고 있으면 503 `search is busy, try again`이다. 찾은 줄은 `wikiPage(category, item, path)`로 연다. 예제 화면(`index.html`)에는 이 기능이 없다.

`kind`가 `code`인 카테고리는 저장소 이름만 돌려주고(`pages`와 `wikiUpdatedAt`은 null) 위키가 없어서 `wikiPages`는 404다. 위키를 끈 카테고리(`wiki: false`)는 관문에 `LIBRARY_SOURCE_VIEW=true`와 `LIBRARY_ROOTS`가 있으면 `libraryItems`가 원본 폴더의 항목(`pages`와 `wikiUpdatedAt`은 null)을 주고, `sourceFiles(category, item)`(파일 목록 `{ files: [{ path, bytes, updatedAt }], truncated }`)와 `sourceFile(category, item, path)`(앞 256 KiB의 글 `{ path, bytes, content, truncated }`)로 원본을 읽는다. 없으면 원본 폴더를 읽지 않으므로 `libraryItems`가 빈 목록이고 두 함수는 404 `source view is off`다(켰다가 끈 카테고리는 예전에 만든 항목이 남을 수 있다). 글 파일이 아니면 415 `not a text file`, 위키가 켜진 카테고리·`lot`·`code`는 404 `category not found`다. 한도와 오류는 `examples/agent-api/README.md`와 같다.

## 알아 둘 것

- 인증키를 화면 코드나 `agent-web.js`에 넣지 않는다. 브라우저로 간 것은 사용자가 볼 수 있다.
- 답은 스트림(SSE)이다. 앞단 프록시가 버퍼링하면 답이 한꺼번에 나온다.
- 예제 화면은 답을 글자 그대로 보여 준다(마크다운을 그리지 않는다). 그릴 때는 HTML을 그대로 넣지 말고 걸러서 넣는다.
