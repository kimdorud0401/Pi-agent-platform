# 구독 로그인 설계

관리자가 모델 제공자의 구독 계정으로 한 번 로그인하면, 세션이 API 키 없이 그 제공자의 모델을 부른다. 서버 설치와 데스크탑 앱에 같은 코드로 넣는다. 낱말은 `GLOSSARY.md`의 **구독 로그인**, **모델 서버**를 따른다.

## 목표와 목표가 아닌 것

- 목표: Anthropic(Claude Pro/Max, pi 제공자 `anthropic`)과 OpenAI(ChatGPT Plus/Pro, pi 제공자 `openai-codex`)의 구독 로그인. 로그인, 로그아웃, 내놓을 모델 고르기, 프로파일에 넣기, 채팅에서 쓰기.
- 목표가 아닌 것: 사용자마다 따로 하는 로그인. pi가 지원하는 다른 제공자 여섯(표에 한 줄 더하면 되게만 둔다). MCP 서버의 OAuth. 사내 SSO.
- 실패로 보는 것: 토큰이 화면, API 응답, 로그, 세션 폴더, 프로파일 폴더에 나오는 것. 구독 로그인을 쓰지 않는 설치의 동작이 달라지는 것.

## 소유자가 정한 것

| 번호 | 결정 |
|---|---|
| Q1 | 구독 계정 로그인으로 모델을 부르는 기능이다 |
| Q2 | Anthropic과 OpenAI로 시작한다 |
| Q3 | 설치 하나에 제공자마다 로그인 하나. 관리자가 한다 |
| Q4 | 서버 설치와 데스크탑 앱에 똑같이 넣는다. 화면 경고 문구는 넣지 않는다 |
| Q5 | 토큰은 서버에만 둔다. 화면과 API 응답에 내보내지 않는다 |
| Q6 | 두 설치 형태 모두 링크를 열어 로그인하고 코드를 붙여 넣거나(Anthropic) 보인 코드를 입력한다(OpenAI) |
| Q8 | 관리 > 모델 서버 화면 위쪽의 구역 하나. 웹 화면과 앱 화면에 같이 넣는다 |
| Q9 | 실제 계정 로그인은 완성 뒤 소유자가 평가한다. 개발 중에는 가짜 제공자로 시험한다 |
| 추가 | Anthropic 구독 요청이 Claude Code로 나간다는 것을 알고 진행한다(아래 "알고 받아들이는 것") |
| 추가 | 검수는 Opus 리뷰에 Codex(gpt-6.2-astra) 교차 검증을 더한다 |

## 실험으로 확인한 사실 (pi 1.5.2, 가짜 서버)

- pi는 OAuth 로그인과 갱신을 가지고 있다. 흐름 객체는 런타임 폴더의 `pi-ai/dist/auth/oauth/anthropic.js`(`anthropicOAuth`)와 `openai-codex.js`(`openaiCodexOAuth`)이고 `login(interaction)`, `refresh(credential, signal)`을 가진다. 패키지 exports에 없어 파일 URL로만 가져온다. HTTP는 전역 `fetch`이고 엔드포인트는 고칠 수 없는 상수다.
- pi는 요청마다 `auth.json`을 다시 읽는다. `refresh: ""`이고 `expires`가 먼 oauth 항목은 pi가 갱신하지 않는다.
- Anthropic 요청은 토큰 문자열에 `sk-ant-oat`가 있으면 OAuth 모양이 된다.
- `openai-codex`는 토큰(JWT)의 둘째 부분에서 `chatgpt_account_id`를 읽는다. 둘째 부분은 표준 base64여야 한다. WebSocket을 먼저 시도하고 거절되면 SSE POST로 간다.
- `models.json`에서 내장 제공자 id 아래에 `{ id }`만 적으면 그 모델의 컨텍스트 크기, 최대 출력, 생각 기능, 단가가 기본값으로 깎인다. 카탈로그 값을 함께 적으면 요청이 같다. pi는 내장 제공자의 목록을 좁히지 않는다.
- `models.json`이 pi의 검사에 걸리면 파일 전체가 버려지고 제공자가 진짜 주소로 돌아간다.
- 셸 도구가 있는 세션은 자기 실행 폴더의 `auth.json`과 `models.json`을 읽는다.
- 세션에 가짜 토큰만 주고 중계기가 진짜 토큰으로 바꿔 보내는 방식은 스트리밍, 도구 호출, 중단, zstd 본문에서 모두 동작했다. 요청은 중계기 없이 보낸 것과 URL, 헤더, 본문이 같았다.

## 접근

세 가지를 견주었다.

1. **pi 방식 그대로**: 갱신용 토큰이 든 `auth.json`을 프로파일 폴더에 둔다. 세션마다 복사되므로 각 pi가 따로 갱신하고, 제공자가 갱신용 토큰을 돌려 쓰면 복사본들이 서로를 무효로 만든다. 버렸다.
2. **접근 토큰만 세션에 쓰기**: 서버가 갱신하고 살아 있는 세션의 `auth.json`을 고쳐 쓴다. 동작하지만 셸이 있는 세션이 진짜 접근 토큰을 읽는다. 구독 계정은 하나라 프로파일마다 다른 키로 피해를 가두는 방법이 없고, Anthropic 토큰의 권한에는 모델 호출 밖의 것이 있다. 버렸다.
3. **중계기(고른 것)**: 세션에는 그 세션의 가짜 토큰과 중계기 주소만 준다. pi를 띄우는 프로세스 안의 중계기가 허용된 두 경로의 요청에서 가짜 토큰을 진짜로 바꿔 제공자로 보낸다. 갱신과 로그아웃이 파일 고쳐 쓰기 없이 한 곳에서 끝난다.

결정 기록: `docs/adr/0007-subscription-tokens-stay-behind-a-relay.md`.

## 구조

```
관문            로그인 흐름을 돌린다 · 자격 증명 파일에 쓴다 · 관리 API
에이전트 서버    세션을 띄울 때 실행 폴더에 가짜 토큰을 넣는다 · 중계기 · 필요할 때 갱신
로그 구조화      같은 넣기 · 같은 중계기(자기 프로세스 안에 한 벌)
<NFS>/agent/auth/subscriptions.json   자격 증명 한 벌과 내놓을 모델
```

### 제공자 표 (`src/shared/subscription.ts`)

제공자마다 한 줄이다. 값은 pi의 코드에서 읽어 적는다.

| 필드 | anthropic | openai-codex |
|---|---|---|
| `label` | Anthropic (Claude Pro/Max) | OpenAI (ChatGPT Plus/Pro) |
| `flow` | `copy_code` | `device_code` |
| `oauthFile`, `oauthExport` | `pi-ai/dist/auth/oauth/anthropic.js`, `anthropicOAuth` | `…/openai-codex.js`, `openaiCodexOAuth` |
| `catalogFile`, `catalogExport` | `pi-ai/dist/providers/anthropic.models.js`, `ANTHROPIC_MODELS` | `…/openai-codex.models.js`, `OPENAI_CODEX_MODELS` |
| `upstream` | `https://api.anthropic.com` | `https://chatgpt.com/backend-api` |
| `paths` | `POST /v1/messages` | `POST /codex/responses` |
| 가짜 토큰 | `sk-ant-oat01-<비밀>` | `x.<base64 {"https://api.openai.com/auth":{"chatgpt_account_id":"session"}}>.<비밀>` |

`upstream`은 코드에서만 바꿀 수 있다(시험이 가짜 서버를 넣는다). 설정 값으로는 바꾸지 못한다.

### 자격 증명 파일

`<NFS>/agent/auth/subscriptions.json`, 권한 0600, 기존 파일 잠금으로 쓴다.

```json
{ "logins": { "anthropic": { "access": "…", "refresh": "…", "expires": 0, "loggedInAt": "…", "extra": {} } },
  "models": { "anthropic": ["claude-sonnet-5-5"] } }
```

- `refresh`가 비었거나 갱신이 제공자에게 거절되면 그 항목의 상태는 "만료됨"이다. 이때 `access`와 `refresh`를 지우고 `loggedInAt`만 남긴다.
- 파일이 없으면 기능이 꺼진 것과 같다. 이 설계의 어떤 코드도 그때 기존 동작을 바꾸지 않는다.

### pi 런타임 고르기

로그인, 갱신, 카탈로그는 `<NFS>/agent/runtime/pi/` 아래에 설치된 판 중 가장 높은 것에서 가져온다. 세션에 넣는 카탈로그 값은 그 세션 프로파일의 `runtimeVersion` 것에서 가져온다. 표의 파일이 없는 판이면 "설치된 pi가 구독 로그인을 지원하지 않습니다"로 답하고 다른 기능은 그대로 둔다.

### 로그인 (관문)

상태는 관문 프로세스의 메모리에 제공자마다 하나 둔다: `없음 → 진행 중 → 없음`. 끝나면 결과는 파일에만 남는다.

- 시작: pi의 `login`을 부르고 `interaction`으로 URL과 코드를 받는다. `copy_code`는 URL을 돌려주고 코드를 기다린다. `device_code`는 URL과 사용자 코드를 돌려주고 pi가 폴링한다.
- 진행 중에 같은 제공자를 다시 시작하면 앞의 것을 취소하고 새로 시작한다.
- 15분이 지나면 취소한다. 관문이 다시 시작되면 진행 중이던 로그인은 사라지고, 화면은 "로그인 안 됨"을 보인다.
- 코드를 받은 관문이 로그인을 시작한 관문이 아니면 409로 답한다(관문을 여럿 띄운 설치).
- 성공하면 `logins[제공자]`를 쓴다. 이미 로그인된 제공자에 다시 로그인하면 덮어쓴다.
- 로그인, 로그아웃, 모델 고르기는 감사 로그에 남긴다. 토큰과 코드는 남기지 않는다.

### 갱신

타이머를 두지 않는다. 토큰이 필요한 쪽(중계기)이 `expires`까지 5분이 남지 않았으면 파일 잠금을 잡고, 파일을 다시 읽어 아직 낡았을 때만 pi의 `refresh`를 부르고, 새 값(돌려 받은 갱신용 토큰 포함)을 쓴 뒤 잠금을 놓는다. 여러 프로세스가 동시에 필요로 해도 갱신은 한 번이다. PC가 잠들었다 깨거나 앱을 밤새 꺼 두어도 다음 요청에서 갱신된다. 갱신 시한은 15초다.

### 프로파일에 넣기 (관문)

- `PUT /v1/admin/profiles/:name/models`의 `refs`가 `anthropic/<id>`, `openai-codex/<id>`를 받는다. 조건은 그 id가 `models[제공자]`에 있는 것이다. 로그인 상태는 보지 않는다.
- 프로파일의 `models.json`에는 `providers.<제공자> = { models: [{ id }] }`만 쓴다. 주소도 토큰도 없다. 기존 `listModelRefs`, `chatModels`, 시작 검사, `setModel`은 고치지 않아도 이 항목을 읽는다.
- 프로파일이 쓰는 모델을 내놓을 목록에서 빼려 하면 409로 막는다(모델 서버 삭제와 같은 규칙).

### 세션에 넣기 (`src/shared/subscription-inject.ts`)

pi를 띄우는 쪽이 폴더 복사 직후, pi를 띄우기 전에 실행 복사본에만 한다. 에이전트 서버와 로그 구조화 서비스가 같은 함수를 쓴다.

1. 실행 복사본의 `models.json`에서 구독 제공자 항목을 찾는다. 없으면 아무것도 하지 않는다.
2. 그 프로파일 런타임의 카탈로그에서 각 id의 값을 가져와 항목을 채우고 `baseUrl`을 중계기 주소로 적는다. 카탈로그에 없는 id는 뺀다.
3. `auth.json`에 `{ type: "oauth", access: <가짜>, refresh: "", expires: <먼 미래> }`를 쓴다.
4. 가짜 토큰을 중계기에 세션 id와 함께 등록한다. 세션이 끝나면 지운다.
5. pi가 뜬 뒤 `get_state`의 `baseUrl`이 중계기 주소인지 한 번 확인한다. 아니면 세션을 끝내고 오류를 낸다(`models.json`이 버려져 진짜 주소로 가는 것을 막는다).

로그인되어 있지 않아도 넣는다. 그래야 나중에 로그인하면 살아 있는 세션이 다시 띄우지 않고 동작한다.

### 중계기 (`src/shared/subscription-relay.ts`)

Node 내장 모듈만 쓴다. pi를 띄우는 프로세스마다 하나다.

- 표의 메서드와 경로만 받는다. bearer가 등록된 가짜 토큰이어야 한다. 그 밖은 모두 404이고 제공자로 아무것도 가지 않는다.
- 본문과 응답을 버퍼 없이 흘려보낸다. 클라이언트가 끊으면 제공자 쪽 연결도 끊는다.
- `Authorization`을 진짜 토큰으로 바꾼다. `openai-codex`는 `chatgpt-account-id`도 진짜 토큰의 값으로 바꾼다. 응답에는 토큰을 싣지 않는다.
- WebSocket 업그레이드는 404로 거절한다. pi는 SSE로 넘어간다.
- 로그인이 없거나 만료됐으면 제공자로 보내지 않고 401과 제공자 모양의 오류로 답한다. 메시지는 `subscription-login-required`다.
- 설정: `SUBSCRIPTION_RELAY_BIND`(기본 `127.0.0.1`), `SUBSCRIPTION_RELAY_PORT`(기본 0, 빈 포트), `SUBSCRIPTION_RELAY_HOST`(세션이 쓰는 이름, 기본은 bind와 같다). 컨테이너를 쓰는 설치만 바꾼다.

### 사용자에게 보이는 오류

pi가 낸 오류 글에 `subscription-login-required`가 있으면 플랫폼이 "구독 로그인이 필요합니다. 관리자에게 알려 주세요."로 바꿔 보인다. 제공자가 준 401과 429는 지금처럼 그대로 보인다.

## 관리 API

모두 관리자 전용이다. 어떤 응답에도 토큰, 갱신용 토큰, 붙여 넣은 코드가 없다.

| 메서드와 경로 | 일 |
|---|---|
| `GET /v1/admin/subscriptions` | `{ supported, providers: [{ id, label, flow, state, loggedInAt?, pending?, models: [{ id, name, offered }] }] }`. `state`는 `none`, `ok`, `expired`. `pending`은 `{ url, userCode?, expiresAt, error? }` |
| `POST /v1/admin/subscriptions/:provider/login` | 로그인을 시작한다. `{ flow, url, userCode?, expiresAt }` |
| `POST /v1/admin/subscriptions/:provider/login/code` | `{ code }`. `copy_code`를 끝낸다 |
| `DELETE /v1/admin/subscriptions/:provider/login` | 진행 중이면 취소, 로그인되어 있으면 로그아웃 |
| `PUT /v1/admin/subscriptions/:provider/models` | `{ ids }`. 내놓을 모델을 정한다 |

예제(`examples/*`)는 관리 엔드포인트를 쓰지 않으므로 영향이 없다. 구현할 때 다시 확인한다.

## 화면

`web/src/admin/ModelServers.tsx`와 `desktop/web/src/admin/ModelServers.tsx`의 맨 위에 구역 "구독 로그인"을 둔다. 두 파일은 지금 같은 내용이고, 이 구역도 같게 넣는다. 로직은 `subscription-form.ts`에 두고 두 화면이 각자 복사본을 가진다(ADR 0006).

- 제공자마다 한 줄: 이름, 상태 배지(로그인됨 / 만료됨 / 로그인 안 됨), **로그인** 또는 **로그아웃**.
- 로그인 중: "로그인 페이지 열기" 링크(새 창. 앱 화면은 기본 브라우저로 열린다). Anthropic은 "받은 코드 붙여넣기" 칸과 **확인**. OpenAI는 "이 코드를 입력하세요"와 사용자 코드, **취소**. 화면이 3초마다 상태를 다시 읽는다.
- 모델 체크 목록과 **저장**. 로그인하지 않아도 고를 수 있다.
- 고른 모델은 프로파일의 "사용할 모델"에 모델 서버 모델과 나란히 나온다.
- `supported`가 false면 구역에 "설치된 pi가 구독 로그인을 지원하지 않습니다."만 보인다.
- 강조색 규칙(앱 화면)은 그대로다. 배지는 보통 배지와 성공·경고 색을 쓴다.

## 알고 받아들이는 것

주의사항 문서(`docs/subscription-login-cautions.md`)에 적는다.

- **Anthropic 요청은 Claude Code로 나간다.** pi가 `claude-cli` 이름을 쓰고, 프로파일의 시스템 프롬프트 앞에 Claude Code 한 줄을 붙이고, 도구 이름을 바꾼다. 그 모델을 쓰는 프로파일의 답이 달라질 수 있다. 제공자 약관에 맞는지는 운영자가 판단한다.
- **계정 하나를 여럿이 쓴다.** 서버 설치에서는 그 계정의 사용 한도를 모든 사용자가 나눠 쓴다.
- **컨테이너가 아닌 설치에서 셸이 있는 세션은 서버와 같은 OS 계정이다.** 그 세션은 `subscriptions.json`도 읽을 수 있다. `model-servers.json`, `keys.json`과 같은 기존 위험이고, 중계기는 이것을 막지 못한다. 중계기가 실제로 가두는 곳은 컨테이너 설치다.
- **가짜 토큰으로 할 수 있는 일이 남는다.** 세션은 살아 있는 동안 허용된 두 경로를 원하는 본문으로 부를 수 있다. 구독 사용량을 쓴다.
- **단가는 API 기준 값이다.** 사용량 화면의 금액은 구독 요금이 아니라 pi 카탈로그의 단가로 셈한 값이다.
- **실제 계정으로 확인하지 않은 것**: 진짜 토큰의 모양, 갱신용 토큰이 돌려 쓰이는지, 한 계정의 동시 연결 한도, 컨테이너에서 중계기로 닿는 설정.

## 시험

- **계약 시험**(`test/contract/`): `globalThis.fetch`를 바꿔 pi의 진짜 `login`과 `refresh`를 두 제공자에 돌린다. 표의 파일 경로와 export 이름, 카탈로그가 있는지를 고정한다. pi를 올릴 때 깨지면 여기서 드러난다.
- **자격 증명**: 동시에 여러 번 필요로 해도 갱신 한 번, 돌려 받은 갱신용 토큰 저장, 거절되면 만료 상태, 파일이 깨졌을 때.
- **중계기**: 허용 경로만, 가짜 토큰 바꾸기, 다른 세션이 끝난 뒤 그 토큰 거절, 조각 단위 스트리밍, 중단 전달, 로그아웃 응답, 업그레이드 거절.
- **넣기**: 실행 복사본에는 가짜 토큰과 중계기 주소만 있다. 프로파일 폴더와 실행 복사본 어디에도 진짜 토큰이 없다. 구독 항목이 없는 프로파일은 파일이 한 바이트도 달라지지 않는다.
- **pi 통합**: 진짜 pi를 중계기와 가짜 제공자에 붙여 프롬프트, 도구 호출, 로그아웃 오류, 다시 로그인 뒤 회복을 본다.
- **관문**: 다섯 경로, 권한, 어떤 응답에도 토큰이 없는 것, 409 규칙, 감사 로그.
- **화면**: `subscription-form.ts`의 상태 계산을 두 화면에서.
- **실제 실행**: 서버 설치와 데스크탑 앱에서 가짜 제공자로 로그인부터 대화까지.

## 고칠 문서

`docs/runbook.md`(모델 서버 등록부 옆, 8장 Pi 올리기 단계, 13장 컨테이너 네트워크, 25장 데스크탑), `docs/ops-manual.html`(2.6, 7.4, 8, 15), `docs/design-overview.html`, `docs/subscription-login-cautions.md`(새로), `single-node.env.example`(세 설정), `desktop/README.md`, `desktop/web/README.md`와 `parity.md`, `AGENTS.md`(영향 없음을 확인).

## 만드는 사람에게 맡기는 것

파일 안의 함수 나눔, 화면의 정확한 배치, 오류 글을 바꾸는 자리, 감사 로그 항목 이름.
