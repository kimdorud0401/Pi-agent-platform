# 인증 키로 API 호출하기

- `client.ts`: 관문 API를 부르는 모듈. 의존성이 없어서 이 파일만 복사해 써도 된다(Node 22 이상).
- `chat.ts`: 모듈을 쓰는 예제. 세션을 만들고, 질문을 보내고, 답을 출력하고, 세션을 지운다.

## 실행

키는 관리 화면의 키 탭에서 발급한다. 키에 쓸 프로파일 권한이 있어야 한다.

```sh
AGENT_URL=http://localhost:8080 AGENT_KEY=<키> node examples/agent-api/chat.ts "L7 lot의 현재 이슈를 요약해줘"
```

PowerShell:

```powershell
$env:AGENT_URL = "http://localhost:8080"; $env:AGENT_KEY = "<키>"
node examples/agent-api/chat.ts "안녕?"
```

| 환경변수 | 뜻 |
|---|---|
| `AGENT_URL` | 관문 주소 |
| `AGENT_KEY` | 인증 키 |
| `AGENT_PROFILE` | 프로파일 이름. 비우면 키로 쓸 수 있는 첫 프로파일 |
| `AGENT_LOT` | 주면 그 lot에 묶인 세션을 만든다 |
| `KEEP` | `1`이면 끝나도 세션을 지우지 않는다 |

## 모듈 쓰기

```ts
import { agentClient } from "./client.ts";

const api = agentClient({ url: process.env.AGENT_URL!, key: process.env.AGENT_KEY! });
const session = await api.createSession("my-profile");
const answer = await api.send(session, "안녕?");               // 답 전체
await api.send(session, "이어서", (e) => { if (e.type === "text") process.stdout.write(e.delta); }); // 오는 대로
await api.deleteSession(session);
```

실패는 `ApiError`(`status`, `message`)로 던진다. 401은 키가 틀리거나 만료·정지, 403은 그 프로파일 권한 없음, 503은 동시 실행 한도 초과나 서버 없음이다.

## 알아 둘 것

- 키로 부르는 요청은 `PUBLIC_URL`(Origin) 검사를 받지 않는다. 그 검사는 쿠키 로그인에만 있다.
- 키는 서버 쪽 코드에서만 쓴다. 브라우저 화면 코드에 넣으면 사용자에게 노출되고, 관문과 다른 주소의 브라우저에서는 호출도 막힌다(CORS 없음).
- 같은 세션에 답이 끝나기 전에 또 보내면 앞의 답이 끝날 때까지 기다린다. 동시에 여러 질문을 하려면 세션을 따로 만든다.
