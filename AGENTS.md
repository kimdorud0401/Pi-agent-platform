# 프로젝트 지침

## 엔드포인트를 바꾸면 예제도 같이 바꾼다

관문의 공개 엔드포인트(`/v1/*`, `/auth/*`, `/mcp`의 도구)를 더하거나, 없애거나, 경로·요청 본문·응답 본문·스트림 사건·오류 모양을 바꾸면 같은 커밋에서 아래를 함께 고친다. 영향이 없으면 그렇다고 확인만 하고 넘어간다.

| 예제 | 고칠 곳 |
|---|---|
| `examples/agent-api/` | `client.ts`(함수와 `MessageRequest`·`MessageReply`·`AgentEvent`·`ErrorBody` 타입), `chat.ts`, `README.md`의 메시지 JSON 형식 |
| `examples/mcp-client/` | `client.ts`, `ask.ts`, `README.md`의 도구 표 |
| `examples/web-client/` | `agent-web.js`(함수와 `@typedef`), `index.html`, `server.mjs`(넘기는 경로), `README.md` |

- 테스트: `test/examples/*.test.ts`를 함께 고치고 돌린다.
- 운영 안내서(`docs/runbook.md`, `docs/ops-manual.html`)에 그 엔드포인트 설명이 있으면 같이 고친다.
- 세 예제는 서로 코드를 가져다 쓰지 않는다. 같은 타입이 여러 곳에 있으므로 한 곳만 고치지 않는다.
