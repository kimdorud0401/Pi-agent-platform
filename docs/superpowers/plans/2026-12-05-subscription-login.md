# 구독 로그인 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 관리자가 모델 제공자의 구독 계정(Anthropic, OpenAI)으로 한 번 로그인하면, 서버 설치와 데스크탑 앱의 세션이 API 키 없이 그 제공자의 모델을 부른다.

**Architecture:** 관문이 자격 증명 파일(`auth/subscriptions.json`), 로그인, 갱신을 갖는다. 관문은 메시지를 에이전트 서버로 보낼 때 헤더 `x-subscription`으로 지금의 접근 토큰을 넘기고, 에이전트 서버의 중계기는 그것을 메모리에만 둔다. 세션의 실행 복사본에는 가짜 토큰과 중계기 주소만 쓰고, 중계기가 모델 요청의 가짜 토큰을 진짜로 바꿔 제공자의 고정된 주소로 보낸다.

**Tech Stack:** Node 22.19 이상(TypeScript를 그대로 실행), Fastify 5, `node --test`, Node 내장 `http`/`https`/`AsyncLocalStorage`, pi 1.5.2(`@earendil-works/pi-ai`의 OAuth 객체와 카탈로그), React 18.3.1 + Vite(`web/`, `desktop/web/`), Electron 45.6.1.

**Spec:** `docs/superpowers/specs/2026-12-05-subscription-login-design.md` **3판**(커밋 `aa96db6`). 결정의 까닭은 `docs/adr/0007-subscription-tokens-stay-behind-a-relay.md`, 낱말은 `GLOSSARY.md`의 "구독 로그인". 실행하는 사람은 이 계획과 함께 읽는다. 이 계획은 설계의 표(제공자 표, 오류 코드 표, 헤더 항목 표, 관리 API 표)를 다시 적지 않고 가리킨다.

## Global Constraints

- **진짜 제공자에 닿지 않는다.** 시험과 실제 실행 어디에서도 `api.anthropic.com`, `chatgpt.com`, `platform.claude.com`, `auth.openai.com`, `claude.ai`에 연결하지 않는다. pi의 `login`·`refresh`를 부르거나 pi 프로세스를 띄우거나 중계기의 기본 주소를 쓸 수 있는 시험 파일은 맨 첫 줄에서 `test/fixtures/subscription/offline.mjs`를 가져온다(127.0.0.1 밖의 연결을 막고, 자식 Node 프로세스에도 따라 들어간다). 실제 실행의 모든 서비스와 pi 프로세스도 이 파일을 `NODE_OPTIONS`로 싣고 돈다. "로그인 페이지 열기" 링크는 누르지 않는다(브라우저가 진짜 제공자를 연다).
- **토큰 문자열을 남기지 않는다.** 접근 토큰, 갱신용 토큰, 붙여 넣은 코드, base64 헤더 값, pi가 던진 오류의 글·`cause`·스택은 로그, API 응답, 감사 로그, 세션 폴더, 프로파일 폴더, 실행 폴더, 임시 파일 어디에도 쓰지 않는다. 있을 수 있는 곳은 `auth/subscriptions.json`과 두 프로세스의 메모리, 관문에서 에이전트 서버로 가는 헤더뿐이다.
- **`subscriptionRefs`가 있는 프로파일이 하나도 없는 설치는 전과 같다.** 관문과 에이전트 서버 사이 요청의 바이트, 실행 폴더의 파일, 열린 포트가 이 변경 전과 같다. `auth/`에 새 파일이 생기지 않는다. `auth/subscriptions.json`이 없는 설치가 곧 이 경우다(로그인한 적이 없으면 파일도 없다).
- **보내는 주소는 코드로만 바뀐다.** `src/`, `tools/`의 어떤 코드도 환경 변수나 설정 파일에서 제공자 주소를 읽지 않는다. `desktop/scripts/dist.mjs:28`의 `SOURCES`에 `test/`가 없으므로 가짜 제공자와 `offline.mjs`는 설치 파일에 들어가지 않는다.
- `examples/*`는 건드리지 않는다. 공개 엔드포인트(`/v1/*`의 관리 밖, `/auth/*`, `/mcp`)의 모양이 바뀌면 멈추고 `AGENTS.md`의 표대로 한다. 이 계획에서 바뀌는 것은 관리 엔드포인트와 채팅 오류 문구 둘이다.
- `web/`의 변경은 같은 작업 쌍(작업 11과 12)에서 `desktop/web/`에 되풀이한다. 두 화면은 서로 가져오지 않는다(ADR 0006).
- 새 npm 패키지를 넣지 않는다. 중계기는 Node 내장 모듈만 쓴다.
- `C:\Users\solus\AppData\Local\MagentaCowork`를 건드리지 않는다. 설치 파일을 만들거나 돌리지 않는다. 실제 실행은 `C:\Users\solus\AppData\Local\Temp\mc-sub\` 아래 새 폴더를 데이터 폴더로 쓴다. 만든 폴더는 지우지 말고 보고에 적는다.
- OS 수준의 가짜 입력(마우스, 키보드)을 쓰지 않는다. 화면은 CDP로 쪽 안에서 누른다.
- 화면 문구는 아래 "문구" 표의 글자 그대로다. 표에 없는 새 문구를 더하지 않는다.
- 문서(`docs/`, README, 설계 문서)는 마지막 작업에서 최종 코드와 대조해 고친다. 그 전 작업은 문서를 고치지 않는다.
- 브랜치 `feat/subscription-login`. 푸시와 병합은 하지 않는다. 문서는 한국어, 코드 주석과 커밋 메시지는 영어. 커밋 메시지 끝에 두 줄: `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`, `Claude-Session: https://claude.ai/code/session_01JpRwVexg4Z2QRBMXnKsKHM`.
- 각 작업 끝에 `npm run typecheck`와 `npm test`를 돌린다. 진짜 pi를 쓰는 시험은 `npm run test:pi`(`PI_CLI`가 없으면 건너뛴다. `npm run setup:pi`가 되어 있어야 한다). `test/review-bridge/main.test.ts`만 실패하면 한 번 다시 돌린다.
- 이 PC는 Windows다. 파일 권한(0600)을 보는 시험은 `{ skip: process.platform === "win32" }`, 심볼릭 링크 시험은 `test/gateway/model-servers.test.ts:226`처럼 만들지 못하면 `t.skip`으로 둔다.

## Review Focus

설계가 말하지만 설계의 시험 목록에는 없는 다섯. 각각 소유 작업에 시험을 넣었다.

1. **이미 로그인된 제공자에 다시 로그인하다 취소·실패·15분 초과**: 이전 로그인이 그대로 쓰여야 한다(`state: "ok"`, 헤더에 이전 토큰, 파일의 `rev`가 그대로). → 작업 4.
2. **구독 모델이 든 프로파일을 "profile.json 직접 고치기"로 컨테이너 격리로 바꾸거나, 그 모델이 없는 런타임 판으로 바꿈**: 400이고 `profile.json`이 그대로여야 한다. → 작업 6.
3. **구독 프로파일의 세션에서 기록 읽기가 먼저 와서 pi가 헤더 없이 뜸**: 뜨는 것이 실패하지 않고, 그 뒤 첫 메시지에서 답이 와야 한다. → 작업 9.
4. **답이 흐르는 도중에 다른 메시지가 로그아웃(`{ rev }`)을 가져옴**: 흐르던 답은 끝까지 가고, 다음 모델 호출부터 안내 문구가 나와야 한다. → 작업 8.
5. **넘길 값이 8KiB를 넘음(아주 긴 토큰)**: 메시지는 헤더 없이 그대로 가고, 로그에는 코드만 남아야 한다. 500이 되면 안 된다. → 작업 7.

## 참고 자료 (없어도 된다)

실험 코드가 `C:\Users\solus\AppData\Local\Temp\claude\23fc4f5b983acec6\f538ebc2-982f-406a-b068-911ec29e588e\scratchpad\oauth-proto\`에 있다(세션 폴더라 지워질 수 있다. 없으면 이 계획의 Interfaces만으로 만든다). 아래에서 "실험의 `<파일>`"은 이 폴더의 파일이다. `proxy.mjs`(동작하는 71줄 중계기), `check3.mjs`(pi의 진짜 로그인과 갱신을 `fetch` stub으로 돌림), `harness2.mjs`(가짜 제공자와 rpc 모드의 pi), `guard.mjs`(127.0.0.1 밖 연결 막기).

## 순서와 병렬

```
작업 1 → 작업 2                         (직렬. 모든 갈래가 쓰는 조각)
  ├─ 관문 갈래      작업 3 → 4 → 5 → 6 → 7   (직렬: admin.ts, http.ts, model-servers.ts, ops.ts를 차례로 고친다)
  ├─ 에이전트 갈래  작업 8 → 9
  ├─ 구조화 갈래    작업 10
  └─ 화면 갈래      작업 11 → 12
작업 13 → 작업 14                       (직렬. 네 갈래를 병합한 뒤)
```

- 네 갈래는 작업 2의 커밋에서 갈라 각자 git 작업 트리에서 한다. 고치는 파일이 겹치지 않는다: 관문 갈래 `src/gateway/`, `src/shared/json-file.ts`, `test/gateway/`, `test/shared/json-file.test.ts` / 에이전트 갈래 `src/agent-server/`, `test/agent-server/`, `test/contract/subscription-relay-pi.test.ts` / 구조화 갈래 `src/log-structurer/`, `test/log-structurer/` / 화면 갈래 `web/`, `desktop/web/`, `test/web/`, `test/desktop-web/`.
- `src/shared/subscription.ts`, `src/shared/profile.ts`, `test/fixtures/subscription/`은 작업 1이 끝낸 뒤 어느 갈래도 고치지 않는다. 고쳐야 하면 멈추고 조율 세션에 알린다.
- 병합 순서: 관문, 에이전트, 구조화, 화면. 병합마다 `npm run typecheck && npm test`.

## 문구

설계에 있는 것(글자 그대로 쓴다):

| 자리 | 문구 |
|---|---|
| 구역 제목 | 구독 로그인 |
| 상태 배지 | 로그인됨 / 만료됨 / 로그인 안 됨 |
| 단추 | 로그인 / 로그아웃 / 확인 / 취소 |
| 링크 | 로그인 페이지 열기 |
| Anthropic 입력 칸 이름 | 받은 코드 붙여넣기 |
| OpenAI 안내 | 이 코드를 입력하세요 |
| 시도가 `gone` | 로그인을 다시 시작하세요. |
| `supported: false` | 설치된 pi가 구독 로그인을 지원하지 않습니다. |
| 파일이 깨짐(503) | 구독 로그인 파일을 읽을 수 없습니다 |
| `rejected` | 로그인이 거절됐습니다. 다시 로그인하세요. |
| `bad_code` | 코드가 맞지 않습니다. 로그인을 다시 시작하세요. |
| `timeout` | 시간이 지났습니다. 로그인을 다시 시작하세요. |
| `failed` | 로그인하지 못했습니다. 잠시 뒤 다시 하세요. |
| 프로파일 409 | 이 프로파일에는 손으로 만든 <제공자> 설정이 있습니다. |
| 프로파일 400 | 컨테이너 프로파일에서는 구독 모델을 쓸 수 없습니다. |
| 채팅, `subscription-login-required` | 구독 로그인이 필요합니다. 관리자에게 알려 주세요. |
| 채팅, `subscription-token-expired` | 구독 로그인 토큰이 만료됐습니다. 다시 보내 주세요. |
| 구조화 로그 | 구독 모델은 위키 정제에 쓸 수 없습니다 |

설계에 없어 이 계획이 더하는 것(이것이 전부다):

| 자리 | 문구 |
|---|---|
| 로그인이 끝남(`done`) | 로그인했습니다 |
| 로그아웃이 끝남 | 로그아웃했습니다 |
| 로그아웃 확인(기존 "삭제할까요?"와 같은 모양, 답은 예 / 아니오) | 로그아웃할까요? |
| 저장 중이거나 끝난 로그인을 취소함(409, 구현 뒤 검토로 더함) | 이미 끝난 로그인입니다. |
| 로그인된 줄의 단추(구현 뒤 검토로 더함) | 다시 로그인 |
| 카탈로그에서 사라진 골라 둔 모델 표시(구현 뒤 검토로 더함) | 카탈로그에 없음 |

---

### Task 1: 공용 조각 — `subscriptionRefs`, 제공자 표, 넘길 값의 모양, 오프라인 가드, 가짜 제공자

**Files:**
- Create: `src/shared/subscription.ts`, `test/fixtures/subscription/offline.mjs`, `test/fixtures/subscription/fake-provider.mjs`, `test/fixtures/subscription/fake-provider.d.mts`, `test/shared/subscription.test.ts`, `test/shared/subscription-offline.test.ts`
- Modify: `src/shared/profile.ts:27-50`(타입), `:126`(모양 검사), `:147-171`(돌려주는 값), `Profile` 값을 손으로 만드는 시험(`test/agent-server/container.test.ts`, `pi-adapter.test.ts`, `session-runner.test.ts`: `subscriptionRefs: []`를 더한다)
- Test: 위 두 시험과 `test/shared/profile.test.ts`

**Interfaces:**
- Produces (`src/shared/subscription.ts`. 이 파일은 `node:` 모듈만 가져온다):
  ```ts
  export type SubProviderId = "anthropic" | "openai-codex";
  export type SubProvider = {
    id: SubProviderId; label: string; flow: "copy_code" | "device_code";
    providerFile: string; providerExport: string; // pi-ai 안의 경로와 이름. <그 함수>().auth.oauth 가 OAuth 객체
    modelsFile: string; modelsExport: string;     // 카탈로그: id를 키로 하는 객체
    method: "POST"; target: string; upstream: string;
    fakeToken(secret: string): string;
  };
  export const SUBSCRIPTION_PROVIDERS: readonly SubProvider[];          // 순서: anthropic, openai-codex
  export const subProvider: (id: string) => SubProvider | undefined;
  export const isSubRef: (ref: string) => boolean;                       // "<표의 id>/<비지 않은 모델 id>"
  export const subProvidersOf: (refs: readonly string[]) => SubProviderId[]; // 표의 순서, 중복 없음
  export const LOGIN_REQUIRED = "subscription-login-required", TOKEN_EXPIRED = "subscription-token-expired";
  export const SUB_USER_TEXT: Record<string, string>;                    // 위 두 낱말 → "문구" 표의 채팅 문구
  export const HANDOFF_HEADER = "x-subscription", HANDOFF_MAX = 8192;
  export type HandoffItem = { rev: number; access?: string; expires?: number; accountId?: string };
  export type Handoff = Partial<Record<SubProviderId, HandoffItem>>;
  export function encodeHandoff(h: Handoff): string | null;              // base64(JSON). HANDOFF_MAX 글자를 넘으면 null
  export function decodeHandoff(v: string): { items: Handoff; ignored: SubProviderId[] | "all" }; // 던지지 않는다
  ```
  - 표의 값은 설계의 "제공자 표" 그대로다. `providerFile`은 `dist/providers/anthropic.js`(`anthropicProvider`)와 `dist/providers/openai-codex.js`(`openaiCodexProvider`), `modelsFile`은 `dist/providers/anthropic.models.js`(`ANTHROPIC_MODELS`)와 `dist/providers/openai-codex.models.js`(`OPENAI_CODEX_MODELS`)다. 이 파일들은 pi-ai `package.json`의 공개 내보내기 `./providers/*`가 가리키는 파일이다(작업 2가 그것을 시험으로 고정한다).
  - `decodeHandoff`의 규칙: base64나 JSON이 아니거나 객체가 아니면 `{ items: {}, ignored: "all" }`. 항목은 `rev`가 0 이상의 정수여야 한다. `access`가 있으면 비지 않은 문자열이고 `expires`가 유한한 수여야 하며, `openai-codex`는 `accountId`가 비지 않은 문자열이어야 한다. 틀린 항목은 `items`에서 빼고 `ignored`에 그 제공자를 넣는다. 표에 없는 키는 조용히 버린다.
- Produces (`src/shared/profile.ts`): `Profile.subscriptionRefs: string[]`(없으면 `[]`). `validateProfile`은 이 칸이 배열(최대 200)이고 모든 값이 `isSubRef`일 때만 통과시킨다. 아니면 422 `profile "<이름>": subscriptionRefs must be an array of <provider>/<model> for a subscription provider`.
- Produces (`test/fixtures/subscription/offline.mjs`, 가져오면 바로 동작한다):
  - 127.0.0.1, `::1`, `localhost` 밖으로 가는 TCP 연결을 `code: "EGUARD"` 오류로 끊고, `GUARD_LOG`가 있으면 그 파일에 `BLOCKED <host>:<port> pid=<pid>` 한 줄을 붙인다(실험의 `guard.mjs`와 같다).
  - `FAKE_PROVIDER_URL`이 있으면 `^http://127\.0\.0\.1:\d+$`여야 하고 아니면 가져올 때 던진다. 있으면 `globalThis.fetch`와 `https.request`가 받는 주소의 호스트가 `api.anthropic.com`, `chatgpt.com`, `platform.claude.com`, `auth.openai.com` 중 하나일 때 `<FAKE_PROVIDER_URL>/<호스트><경로와 쿼리>`로 HTTP로 보낸다. `https.request`는 `(문자열 | URL, 옵션?, 콜백?)`과 `(옵션, 콜백?)` 두 부르는 꼴을 모두 받고, 돌릴 때 `agent` 옵션은 버린다.
  - `child_process.spawn`을 감싸 `env`를 따로 준 자식에게 `NODE_OPTIONS=--import=<이 파일의 file: 주소>`와 `GUARD_LOG`, `FAKE_PROVIDER_URL`을 더한다(`piEnv`는 환경 변수를 골라서만 넘긴다. `src/agent-server/pi-adapter.ts:59-66`). 고친 뒤 `module.syncBuiltinESMExports()`를 부른다.
- Produces (`test/fixtures/subscription/fake-provider.mjs`):
  ```ts
  export type FakeMode = { token: "ok" | "400" | "401" | "500" | "503_quoting_401" | "no_access" | "no_refresh" | "no_account" | "bad_json" | "echo"; devicePending: number; chat: "ok" | "tool" | "401" | "500" | "slow" };
  export function startFakeProvider(o?: { port?: number }): Promise<{
    url: string;                                   // http://127.0.0.1:<port>
    seen: { method: string; url: string; headers: Record<string, string | string[] | undefined>; body: unknown }[];
    secrets: string[];                             // 내준 접근·갱신 토큰 전부 (누출 검사용)
    set(m: Partial<FakeMode>): void; close(): void;
  }>;
  ```
  - 받는 경로: `/platform.claude.com/v1/oauth/token`, `/auth.openai.com/api/accounts/deviceauth/usercode`, `/auth.openai.com/api/accounts/deviceauth/token`, `/auth.openai.com/oauth/token`, `/api.anthropic.com/v1/messages`, `/chatgpt.com/backend-api/codex/responses`. 토큰 응답은 `{ access_token, refresh_token, expires_in }`(Anthropic 28800, codex 3600), 기기 코드는 `{ device_auth_id: "fake-device-auth-id", user_code: "FAKE-CODE", interval: "0" }`, 기기 토큰은 기다리는 동안 403 `{ error: { code: "deviceauth_authorization_pending" } }`, 끝나면 `{ authorization_code: "fake-authz-code", code_verifier: "fake-verifier" }`다(실험의 `check3.mjs`).
  - Anthropic SSE(각 사건은 `event: <type>\ndata: <JSON>\n\n`): `message_start`(`message: { id, type: "message", role: "assistant", model: "fake", content: [], stop_reason: null, usage }`) → 블록마다 `content_block_start`, `content_block_delta`(글은 `text_delta`, 도구는 `input_json_delta`), `content_block_stop` → `message_delta`(`delta.stop_reason`: `end_turn` 또는 `tool_use`) → `message_stop`.
  - codex SSE(같은 줄 모양): `response.created` → `response.output_item.added`(`item: { type: "message", id: "msg_1", role: "assistant", status: "in_progress", content: [] }`) → `response.content_part.added`(`part: { type: "output_text", text: "", annotations: [] }`) → `response.output_text.delta`(`delta`) → `response.output_item.done`(`item`의 `status: "completed"`, `content: [{ type: "output_text", text, annotations: [] }]`) → `response.completed`(`response: { id, status: "completed", output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } }`). 업그레이드 요청에는 400으로 답한다.
  - 토큰은 내줄 때마다 다르다: `sk-ant-oat01-FAKE-A<n>`, `sk-ant-ort01-FAKE-R<n>`, codex는 `chatgpt_account_id`가 `acct-FAKE`인 JWT와 `fake-codex-r<n>`. `chat: "ok"`의 답 글은 `pong`. `echo`는 400 본문에 받은 갱신용 토큰을 되비춘다. `503_quoting_401`은 상태 503에 본문 `{"error":"upstream said 401"}`.
  - `node test/fixtures/subscription/fake-provider.mjs <port>`로 따로 띄울 수 있다. 이때 `POST /_mode`(본문은 `Partial<FakeMode>`), `GET /_seen`, `GET /_secrets`를 더 받는다.

- [ ] **Step 1: 실패하는 시험을 쓴다**
  - `test/shared/subscription.test.ts`: 표의 두 줄이 설계의 `label`, `flow`, `target`, `upstream`과 같다. `subProvider("anthropic")!.fakeToken("S")`에 `sk-ant-oat`가 있고 `S`로 끝난다. `openai-codex`의 가짜 토큰은 점으로 셋으로 나뉘고 둘째를 표준 base64로 풀면 `{"https://api.openai.com/auth":{"chatgpt_account_id":"session"}}`이다. `subProvidersOf(["vllm/a", "openai-codex/x", "anthropic/y", "anthropic/z"])`는 `["anthropic", "openai-codex"]`. `isSubRef("anthropic/")`와 `isSubRef("vllm/a")`는 false.
  - 같은 파일: `decodeHandoff(encodeHandoff(h)!)`가 `h`를 돌려준다(값, `{ rev }`만, 키 없음 셋 다). `decodeHandoff("%%%")`와 `decodeHandoff(base64("[]"))`는 `ignored: "all"`. `openai-codex` 항목에 `accountId`가 없으면 `ignored`가 `["openai-codex"]`이고 `anthropic` 항목은 남는다. `rev: -1`, `rev: 1.5`, `access: ""`는 무시된다. 접근 토큰이 7000자면 `encodeHandoff`가 null이다.
  - `test/shared/profile.test.ts`: 칸이 없으면 `[]`. `["anthropic/claude-a"]`는 그대로. `["vllm/a"]`와 `"anthropic/a"`(문자열)는 422.
  - `test/shared/subscription-offline.test.ts`(자식 Node 프로세스로 확인한다): `--import offline.mjs`로 띄운 자식이 `net.connect(80, "192.0.2.1")`에서 `EGUARD`를 받는다. 그 자식이 `spawn(process.execPath, [...], { env: { PATH } })`로 띄운 손자도 `EGUARD`를 받는다. `FAKE_PROVIDER_URL`을 주면 `fetch("https://platform.claude.com/v1/oauth/token", { method: "POST" })`가 가짜 제공자의 `seen`에 `/platform.claude.com/v1/oauth/token`으로 찍히고, `https.request(new URL("https://api.anthropic.com/v1/messages?beta=true"), { method: "POST", headers })`도 찍힌다(문자열 꼴, 옵션 객체 꼴, `agent`를 준 꼴도 하나씩). `FAKE_PROVIDER_URL=http://example.com`이면 자식이 0이 아닌 코드로 끝난다.
  - 같은 파일: `src/`와 `tools/` 아래 어떤 파일에도 `FAKE_PROVIDER_URL`이라는 글자가 없다.
- [ ] **Step 2:** Run: `node --test test/shared/subscription.test.ts test/shared/subscription-offline.test.ts test/shared/profile.test.ts`. Expected: 새 시험이 실패(모듈 없음).
- [ ] **Step 3:** `src/shared/subscription.ts`, 두 fixture, `profile.ts`의 변경을 구현한다. `Profile` 값을 손으로 만드는 시험에 `subscriptionRefs: []`를 더한다.
- [ ] **Step 4:** Run: `npm run typecheck && npm test`. Expected: 통과.
- [ ] **Step 5:** Commit `feat(subscription): provider table, the profile's subscriptionRefs, hand-off value, offline guard and fake provider for tests`.

### Task 2: pi에서 OAuth 객체와 카탈로그 가져오기, 진짜 pi 계약

**Files:**
- Create: `src/gateway/subscription-pi.ts`, `test/gateway/subscription-pi.test.ts`, `test/contract/subscription-pi.test.ts`

**Interfaces:**
- Consumes: 작업 1의 `SUBSCRIPTION_PROVIDERS`, `SubProviderId`, `offline.mjs`.
- Produces:
  ```ts
  export type PiCred = { access: string; refresh: string; expires: number; accountId?: string };
  export type PiInteraction = { signal: AbortSignal; prompt(p: { type: string }): Promise<string>; notify(n: { type: string; url?: string; userCode?: string; verificationUri?: string }): void };
  export type PiOAuth = { login(i: PiInteraction): Promise<PiCred>; refresh(c: PiCred, signal: AbortSignal): Promise<PiCred> };
  export type CatalogModel = { id: string; name: string; reasoning: boolean; contextWindow: number };
  export function compareVersions(a: string, b: string): number;        // 점으로 나눈 숫자를 견준다. 숫자로 시작하지 않는 이름은 모든 숫자 판보다 낮다
  export function installedRuntimes(p: ReturnType<typeof paths>): Promise<string[]>; // Pi cli.js가 있는 판, 낮은 것부터
  export function loadOAuth(runtimeDir: string, id: SubProviderId): Promise<PiOAuth | null>;      // 파일이나 이름이 없으면 null
  export function loadCatalog(runtimeDir: string, id: SubProviderId): Promise<CatalogModel[] | null>;
  export type PiResult<T> = { ok: true; value: T } | { ok: false; statuses: number[] };
  export function callPi<T>(fn: () => Promise<T>): Promise<PiResult<T>>; // 던지지 않는다
  export function validCred(id: SubProviderId, c: unknown, now: number): c is PiCred;
  ```
  - 가져오기는 `import(pathToFileURL(join(runtimeDir, "node_modules/@earendil-works/pi-ai", <표의 파일>)).href)`이다. 결과는 `runtimeDir`와 제공자마다 한 번만 가져와 둔다. 관문이 뜰 때는 부르지 않는다.
  - `callPi`: 처음 불릴 때 `globalThis.fetch`를 한 번 감싼다(그때의 `fetch`를 그대로 부른다). `AsyncLocalStorage` 안에서 나간 요청의 응답 상태만 순서대로 `statuses`에 적는다. `fn`이 던지면 그 오류 객체를 버리고 `{ ok: false, statuses }`를 돌려준다. `callPi` 밖의 `fetch`는 아무것도 적지 않는다.
  - `validCred`: `access`가 비지 않은 문자열, `expires`가 `now`보다 큰 유한한 수, `refresh`가 문자열, `openai-codex`는 `accountId`가 비지 않은 문자열.
- 시험이 `fetch`를 바꾸는 법(이 작업과 뒤의 모든 작업): 시험 파일 맨 위에서 `globalThis.fetch`에 stub 하나를 한 번만 넣고, 그 뒤에는 그 stub이 보는 변수만 바꾼다. `callPi`가 감싼 뒤에 다시 대입하면 상태가 적히지 않는다.

- [ ] **Step 1: 실패하는 시험을 쓴다**(`test/gateway/subscription-pi.test.ts`, pi 없이)
  - `["1.5.2", "1.10.0", "custom", "1.9"].sort(compareVersions)`는 `["custom", "1.5.2", "1.9", "1.10.0"]`.
  - `installedRuntimes`: `runtime/pi/` 아래 `1.5.2`(cli.js 있음), `1.10.0`(있음), `2.0.0`(cli.js 없음), `1.5.2.tmp-123`(없음) → `["1.5.2", "1.10.0"]`. 폴더가 없으면 `[]`.
  - `loadOAuth(빈 폴더, "anthropic")`와 `loadCatalog(빈 폴더, "anthropic")`는 null.
  - `callPi(async () => { await fetch(u1); await fetch(u2); throw new Error("x sk-ant-oat01-SECRET") })`(stub이 503, 401로 답한다) → `{ ok: false, statuses: [503, 401] }`이고 돌려준 값을 `JSON.stringify`한 글에 `SECRET`이 없다. `callPi` 밖에서 한 `fetch`는 다음 `callPi`의 `statuses`에 없다. 겹쳐 도는 두 `callPi`가 서로의 상태를 적지 않는다.
  - `validCred`: 설계의 네 조건마다 틀린 값 하나씩 false, 맞는 값 true.
- [ ] **Step 2: 실패하는 계약 시험을 쓴다**(`test/contract/subscription-pi.test.ts`. 첫 줄 `import "../fixtures/subscription/offline.mjs"`, `{ skip: !process.env.PI_CLI }`, 런타임 폴더는 `PI_CLI`에서 `node_modules` 앞까지)
  - pi-ai의 `package.json`에 `exports["./providers/*"]`가 있고 `./dist/providers/*.js`를 가리킨다.
  - 두 제공자의 `loadOAuth`가 `login`, `refresh` 함수를 가진 값을 준다. `loadCatalog`가 비지 않은 배열을 주고 모든 항목이 `id`·`name` 문자열, `reasoning` 불리언, `contextWindow` 수다.
  - Anthropic 로그인(`callPi`로 감싸고 `fetch` stub은 실험의 `check3.mjs`와 같고, 없으면 작업 1의 가짜 제공자와 같은 응답을 준다): `prompt({ type: "select" })`에 `"copy_code"`로 답하면 `notify`가 `type: "auth_url"`과 `state`가 든 `url`을 준다. `manual_code`에 `fake-code#<state>`로 답하면 `{ ok: true }`이고 값이 `validCred`를 통과한다. 이어 `refresh`가 다른 `access`를 준다.
  - OpenAI 로그인: `"device_code"`로 답하면 `notify`가 `{ type: "device_code", userCode: "FAKE-CODE", verificationUri }`를 주고, 값에 `accountId: "acct-FAKE"`가 있다.
  - 실패: 토큰 엔드포인트 401 → `ok: false`, `statuses.at(-1) === 401`. 상태 503에 본문 `"...401..."` → `statuses.at(-1) === 503`. `manual_code`에 `code#wrong` → `ok: false`이고 코드를 준 뒤에 더해진 상태가 없다. codex 성공 응답의 토큰이 `a.b.c`(계정 id 없음) → `ok: false`, `statuses.at(-1) === 200`.
- [ ] **Step 3:** Run: `node --test test/gateway/subscription-pi.test.ts` 그리고 `npm run test:pi`. Expected: 새 시험이 실패.
- [ ] **Step 4:** `src/gateway/subscription-pi.ts`를 구현한다.
- [ ] **Step 5:** Run: `npm run typecheck && npm test && npm run test:pi`. Expected: 통과. 계약 시험의 `GUARD_LOG`에 `BLOCKED` 줄이 없다.
- [ ] **Step 6:** Commit `feat(subscription): load pi's OAuth objects and catalog by runtime folder, record real HTTP statuses of pi calls`.

### Task 3: 자격 증명 저장소 (관문 갈래)

**Files:**
- Modify: `src/shared/json-file.ts:16-37`
- Create: `src/gateway/subscription-store.ts`, `test/gateway/subscription-store.test.ts`
- Test: `test/shared/json-file.test.ts`(더한다)

**Interfaces:**
- Produces (`json-file.ts`): `writeText(file: string, text: string, mode?: number)`, `writeJson(file: string, value: unknown, mode?: number)`. `mode`가 있으면 임시 파일을 그 권한으로 만든다. 없으면 지금과 같다.
- Produces (`subscription-store.ts`):
  ```ts
  export type SubEntry = { gen: number; rev: number; access?: string; refresh?: string; expires?: number; loggedInAt?: string; accountId?: string; expired?: true };
  export type SubFile = Partial<Record<SubProviderId, SubEntry>>;
  export const SUB_FILE_ERROR = "구독 로그인 파일을 읽을 수 없습니다";
  export const LOCK_WAIT_MS = 20_000;
  export const stateOf: (e: SubEntry | undefined) => "none" | "ok" | "expired";
  export type SubStore = {
    file: string;                                   // <authDir>/subscriptions.json
    read(): Promise<SubFile | null>;                // null: 파일 없음(ENOENT만). 깨졌으면 503 SUB_FILE_ERROR를 던진다
    update<T>(id: SubProviderId, fn: (cur: SubEntry | undefined) => Promise<{ write?: Omit<SubEntry, "rev">; result: T }>, waitMs?: number): Promise<T>;
  };
  export function subscriptionStore(p: ReturnType<typeof paths>): SubStore;
  ```
  - `update`: `withLock(file, …, { waitMs: waitMs ?? LOCK_WAIT_MS })` 안에서 파일을 다시 읽고(깨졌으면 던지고 쓰지 않는다) `fn`을 부른다. `write`가 있으면 그 항목에 `rev: (cur?.rev ?? 0) + 1`을 붙여 `writeJson(file, …, 0o600)`으로 쓴다. 다른 제공자의 항목과 표에 없는 키는 그대로 둔다. `write`가 없으면 파일을 만들지도 고치지도 않는다.
  - 깨진 파일: JSON이 아님, `null`, 배열, 항목이 객체가 아님, `gen`이나 `rev`가 0 이상의 정수가 아님, `access`가 있는데 비지 않은 문자열이 아님.

- [ ] **Step 1: 실패하는 시험을 쓴다**
  - `json-file`: `writeJson(f, {}, 0o600)` 뒤 `statSync(f).mode & 0o777 === 0o600`(win32 건너뜀). `mode` 없이 쓴 파일은 지금과 같은 권한이다.
  - 파일 없음 → `read()`가 null이고 `auth/`에 파일이 생기지 않는다. `write` 없는 `update`도 파일을 만들지 않는다.
  - `update`가 `{ write: { gen: 1, access: "a", refresh: "r", expires: 9e12 } }` → 파일의 그 항목이 `rev: 1`. 한 번 더 → `rev: 2`. `openai-codex` 항목과 `{"future":{"gen":0,"rev":0}}` 키는 그대로. 권한 0600(win32 건너뜀). `.tmp` 파일이 남지 않는다.
  - 깨진 파일 다섯(`{`, `null`, `[]`, `{"anthropic":1}`, `{"anthropic":{"gen":"x","rev":0}}`)마다 `read()`와 `update()`가 `statusCode: 503`, `message: SUB_FILE_ERROR`로 던지고 파일의 바이트가 그대로다.
  - 별도 Node 프로세스 둘이 동시에 `update`(각자 `fn` 안에서 200ms 기다린다)해도 둘 다 반영되어 `rev`가 2다.
  - 잠금을 300ms 쥔 동안 `waitMs: 50`인 `update`는 503을 던진다.
- [ ] **Step 2:** Run: `node --test test/gateway/subscription-store.test.ts test/shared/json-file.test.ts`. Expected: 실패.
- [ ] **Step 3:** 구현한다.
- [ ] **Step 4:** Run: `npm run typecheck && npm test`. Expected: 통과.
- [ ] **Step 5:** Commit `feat(subscription): credential store with 0600 writes, rev, and a corrupt file that is never overwritten`.

### Task 4: 로그인 상태 기계와 관리 API (관문 갈래)

**Files:**
- Create: `src/gateway/subscription-login.ts`, `src/gateway/subscriptions.ts`, `test/gateway/subscription-login.test.ts`, `test/gateway/subscriptions.test.ts`
- Modify: `src/gateway/audit.ts:4`(`AuditEntry`에 `code?: string`), `src/gateway/http.ts:26-45`(시험 틈), `:117`(`createOps` 앞에서 만들기), `:140`(닫기), `:395`(`registerAdmin`에 넘김), `src/gateway/admin.ts:78`, `:146-153`(`registerSubscriptions` 부르기)

**Interfaces:**
- Consumes: 작업 2의 `PiOAuth`, `callPi`, `validCred`, `loadOAuth`, `loadCatalog`, `installedRuntimes`, 작업 3의 `SubStore`, `stateOf`.
- Produces (`subscription-login.ts`):
  ```ts
  export type SubErrorCode = "rejected" | "bad_code" | "timeout" | "failed";
  export const SUB_ERROR_TEXT: Record<SubErrorCode, string>;            // "문구" 표
  export const LOGIN_TTL_MS = 15 * 60_000;
  export type LoginStart = { attempt: string; flow: "copy_code" | "device_code"; url: string; userCode?: string; expiresAt: string };
  export type AttemptStatus = { status: "pending" | "done" | "failed" | "gone"; error?: SubErrorCode };
  export type SubLogin = {
    start(id: SubProviderId, subject: string): Promise<LoginStart>;
    submitCode(id: SubProviderId, attempt: string, code: string): Promise<void>;
    cancel(id: SubProviderId, attempt: string): void;
    logout(id: SubProviderId): Promise<void>;
    status(id: SubProviderId, attempt: string): AttemptStatus;
    stop(): void;                                                       // 모든 시도를 끊는다
  };
  export function createSubLogin(d: { store: SubStore; oauth(id: SubProviderId): Promise<PiOAuth | null>; audit(e: Omit<AuditEntry, "at">): void; log(m: string): void; now?: () => number; ttlMs?: number }): SubLogin;
  ```
  - 던지는 오류: 실패 코드는 `Object.assign(new Error(SUB_ERROR_TEXT[c]), { statusCode: 400, subCode: c })`. 시도 id가 현재 시도가 아니면 `statusCode: 409`, `message: "login attempt not found"`. `oauth`가 null이면 `statusCode: 422`, 문구 "설치된 pi가 구독 로그인을 지원하지 않습니다."
  - `start`: 그 제공자의 앞 시도를 끊고(`AbortController`), 시도 id(`randomUUID()`)와 지금 파일의 `gen`(`store.read()`, 없으면 0)을 기억하고, `callPi(() => oauth.login(interaction))`을 띄운다. `prompt({ type: "select" })`에는 표의 `flow`로 답한다. 첫 `notify`(`auth_url` 또는 `device_code`)가 오면 `LoginStart`를 돌려준다(`device_code`의 `url`은 `verificationUri`). 그 전에 끝나면 코드로 던진다.
  - `submitCode`: `copy_code` 시도의 `manual_code` 물음에 답하고 그 시도가 끝날 때까지 기다린다. 성공이면 돌아오고 실패면 코드로 던진다. `device_code` 시도에는 409.
  - 판정: 15분 타이머가 끊었으면 `timeout`. 마지막 상태가 400 또는 401이면 `rejected`. `copy_code`에서 코드를 준 뒤 더해진 상태가 하나도 없이 실패했으면 `bad_code`. 값이 `validCred`를 통과하지 못하면 `failed`. 그 밖은 `failed`.
  - 성공해서 쓸 때: `store.update(id, cur => …)` 안에서 `(cur?.gen ?? 0)`이 시작할 때의 값과 같고 그 시도가 아직 현재 시도일 때만 `{ gen: gen + 1, access, refresh, expires, accountId?, loggedInAt }`을 쓴다. 아니면 쓰지 않고 그 시도는 `gone`이다.
  - `logout`: 현재 시도를 끊는다. 항목이 있으면 `{ gen: cur.gen + 1 }`만 쓴다(`rev`는 저장소가 올린다). 항목이 없으면 쓰지 않는다.
  - `status`: 현재 시도면 `pending`. 끝난 시도의 결과는 끝난 뒤 15분 동안 기억해 `done` 또는 `failed`(+`error`)로 답한다. 취소됐거나, 다시 시작으로 밀려났거나, 모르는 id는 `gone`.
  - 감사 로그(이 모듈이 `d.audit`으로 직접 쓴다. 비동기로 끝나기 때문이다): 성공 `{ event: "subscription_login", subject, method: "POST", route: "/v1/admin/subscriptions/:provider/login", status: 200, target: <제공자> }`, 실패 `{ event: "subscription_login_failed", …, status: 400, code: <코드> }`. 로그 줄은 `subscription login failed provider=<id> code=<코드> attempt=<id>`뿐이다.
- Produces (`subscriptions.ts`):
  ```ts
  export type Subscriptions = {
    store: SubStore; login: SubLogin;
    highest(): Promise<string | null>;                                   // installedRuntimes의 마지막
    oauth(id: SubProviderId): Promise<PiOAuth | null>;                    // 가장 높은 판에서
    catalog(version: unknown, id: SubProviderId): Promise<CatalogModel[] | null>; // 그 판에서. 판이 문자열이 아니거나 설치되지 않았으면 null
    stop(): void;
  };
  export function createSubscriptions(p: ReturnType<typeof paths>, d: { audit(e: Omit<AuditEntry, "at">): void; log(m: string): void; seam?: GatewayConfig["_subscription"] }): Subscriptions;
  export function registerSubscriptions(v1: FastifyInstance, h: AdminHelpers, subs: Subscriptions): void;
  ```
  - `GatewayConfig._subscription?: { runtimeDir?: string; oauth?: (id: SubProviderId) => Promise<PiOAuth | null>; catalog?: (version: unknown, id: SubProviderId) => Promise<CatalogModel[] | null>; now?: () => number; ttlMs?: number }`(시험 틈. `runtimeDir`을 주면 모든 판 대신 그 폴더를 쓴다).
  - 경로 넷은 설계의 "관리 API" 표 그대로다. 모르는 제공자는 404 `unknown subscription provider`. `GET`의 `runtime` 쿼리는 `^[0-9A-Za-z._-]{1,64}$`, `attempt`는 1~64자. `supported`는 가장 높은 판에서 두 제공자의 `oauth`가 모두 null이 아닐 때 true이고, false면 `providers: []`다. 파일이 깨졌으면 `GET`은 503 `SUB_FILE_ERROR`다. `code` 본문은 `{ attempt: 1~64자, code: 1~4096자 }`. `DELETE` 본문은 `{ attempt }` 또는 `{ logout: true }`이고 둘 다 없거나 둘 다 있으면 400이다. 실패 코드는 `reply.code(400).send({ error: SUB_ERROR_TEXT[c], code: c })`로 답한다.
  - 감사: 시작 경로는 `req.auditEvent = "subscription_login_start"`, 로그아웃은 `"subscription_logout"`, 둘 다 `req.audit = { target: <제공자> }`. 코드 제출과 취소는 기존의 `admin` 줄로 남는다(본문은 감사 로그에 가지 않는다).
  - `registerAdmin(v1, cfg, p, reauth, subs)`: 다섯째 인자를 더하고 `registerSubscriptions(v1, helpers, subs)`를 부른다. 관문이 닫힐 때(`http.ts:140`의 `onClose`) `subs.stop()`.

- [ ] **Step 1: 실패하는 시험을 쓴다**(`test/gateway/subscription-login.test.ts`. `oauth`는 손으로 조종하는 가짜 객체, `fetch` stub으로 상태를 낸다)
  - 두 흐름: `copy_code`는 `start` → `submitCode` → 파일에 `gen: 1, rev: 1`과 토큰. `device_code`는 `start`가 `userCode`를 주고, 가짜가 끝나면 `status`가 `done`이 된다.
  - 틀린 시도 id의 `submitCode`와 `cancel`은 409. `device_code` 시도에 `submitCode`는 409.
  - 다시 `start`하면 앞 시도의 `signal`이 끊기고, 앞 시도 id의 `submitCode`는 409, `status`는 `gone`.
  - `now`를 15분 넘기면 `status`가 `failed`, `error: "timeout"`이고 파일은 그대로다.
  - 판정 넷: 401 → `rejected`. 상태 503(본문에 `401`) → `failed`. 코드를 준 뒤 `fetch` 없이 던짐 → `bad_code`. `accountId` 없는 codex 값 → `failed`이고 파일이 그대로.
  - `gen`: 시작한 뒤 `logout`하고 나서 가짜 로그인이 성공해도 파일에 `access`가 없다. `logout` 뒤 항목은 `{ gen, rev }`뿐이고 둘 다 1씩 올랐다. 항목이 없을 때 `logout`은 파일을 만들지 않는다.
  - **Review Focus 1**: 로그인된 상태(`rev: 1`)에서 다시 `start`한 뒤 (a) `cancel`, (b) 401로 실패, (c) 15분 초과. 세 경우 모두 파일의 그 항목이 한 바이트도 다르지 않고 `stateOf`가 `"ok"`다.
  - 감사와 로그: 성공과 실패에 위의 줄이 하나씩 있고, 감사 줄과 로그 줄을 모두 이은 글에 URL, 사용자 코드, 붙여 넣은 코드, 토큰이 없다.
- [ ] **Step 2: 실패하는 시험을 쓴다**(`test/gateway/subscriptions.test.ts`, `mkEnv({ gw: { _subscription: {...} } })`)
  - 관리자가 아니면 네 경로 모두 403.
  - `GET`: 파일 없음 → 두 제공자가 `state: "none"`이고 `models`가 틈의 카탈로그다. 로그인 뒤 `state: "ok"`와 `loggedInAt`. `?runtime=1.0.0`(카탈로그 null) → `models: []`. `?attempt=<id>` → 그 제공자에만 `attempt: { status }`. 응답 글에 `access`, `refresh`, `url`, `userCode`라는 키가 없다. `GET`만 한 뒤 `auth/subscriptions.json`이 없다.
  - `oauth`가 null → `{ supported: false, providers: [] }`이고 `POST …/login`은 422.
  - 깨진 파일 → `GET`이 503이고 `error`가 `SUB_FILE_ERROR`.
  - `POST …/login` 응답이 `LoginStart` 모양. `POST …/login/code` 성공은 `{ ok: true }`, 401은 400 `{ error: "로그인이 거절됐습니다. 다시 로그인하세요.", code: "rejected" }`.
  - `DELETE`: `{}` → 400. `{ attempt, logout: true }` → 400. `{ logout: true }` → 로그아웃. `{ attempt }` → 취소.
  - 다른 관문: 같은 NFS를 쓰는 두 번째 `buildGateway`에 첫 관문의 시도 id로 코드를 내면 409이고 `GET ?attempt=`는 `gone`이다.
  - 감사: 시작과 로그아웃이 `subscription_login_start`, `subscription_logout`으로 남는다.
- [ ] **Step 3:** Run: `node --test test/gateway/subscription-login.test.ts test/gateway/subscriptions.test.ts`. Expected: 실패.
- [ ] **Step 4:** 구현한다.
- [ ] **Step 5:** Run: `npm run typecheck && npm test`. Expected: 통과.
- [ ] **Step 6:** Commit `feat(subscription): login attempts kept in gateway memory, four admin routes, outcomes as four codes`.

### Task 5: 갱신과 넘길 값 만들기 (관문 갈래)

**Files:**
- Create: `src/gateway/subscription-tokens.ts`, `test/gateway/subscription-tokens.test.ts`
- Modify: `src/gateway/subscriptions.ts`(`Subscriptions`에 `tokens`를 더한다)

**Interfaces:**
- Consumes: 작업 3의 `SubStore`, 작업 2의 `callPi`, `validCred`, `PiOAuth`, 작업 1의 `Handoff`.
- Produces:
  ```ts
  export const REFRESH_BEFORE_MS = 75 * 60_000, REFRESH_TIMEOUT_MS = 15_000;
  export type SubTokens = { handoff(ids: SubProviderId[]): Promise<Handoff> };   // 던지지 않는다
  export function createSubTokens(d: { store: SubStore; oauth(id: SubProviderId): Promise<PiOAuth | null>; log(m: string): void; now?: () => number; refreshTimeoutMs?: number; lockWaitMs?: number }): SubTokens;
  ```
  - `Subscriptions.tokens: SubTokens`.
  - 제공자마다 돌려주는 항목:

    | 경우 | 항목 |
    |---|---|
    | 파일이 없음 | `{ rev: 0 }` |
    | 파일이 깨짐 | 키 없음, 로그 `subscription hand-off skipped provider=<id> code=file` |
    | 항목에 `access`가 없음(로그인 안 됨, 만료됨) | `{ rev }` |
    | `expires - now >= 75분` | `{ rev, access, expires, accountId? }` |
    | 그보다 적게 남음 → 갱신 성공 | 새 값(`rev`가 1 올랐다) |
    | 갱신이 `rejected`(마지막 상태 400·401) | 항목을 `{ gen, expired: true }`로 쓰고 `{ rev }`(올린 것) |
    | 갱신이 그 밖으로 실패, 또는 잠금을 20초 안에 못 잡음 | 파일을 건드리지 않는다. `expires > now`면 지금 값, 아니면 키 없음 |
  - 갱신은 `store.update(id, cur => …, lockWaitMs)` 안에서 한다. 잠금을 잡은 뒤 읽은 `cur`가 아직 낡았을 때만 `callPi(() => oauth.refresh(cur의 값, AbortSignal.timeout(refreshTimeoutMs)))`를 부른다. 돌려받은 값에 `refresh`가 비었으면 이전 것을 쓰고, `validCred`를 통과하지 못하면 "그 밖의 실패"다. `gen`은 바꾸지 않는다.
  - 한 프로세스 안에서 같은 제공자의 갱신은 하나만 돈다(같은 약속을 나눠 쓴다). 갱신은 부른 요청과 묶지 않는다. 그 약속의 거부는 안에서 모두 잡는다.
  - 실패 로그는 `subscription refresh failed provider=<id> code=<rejected|failed|busy>`뿐이다.

- [ ] **Step 1: 실패하는 시험을 쓴다**
  - 위 표의 일곱 줄마다 하나씩(`now`와 가짜 `oauth`로).
  - 갱신 뒤 파일: 새 `refresh`가 없으면 이전 `refresh`가 남는다. `gen`이 그대로다.
  - 상태 503에 본문 `401` → 파일이 한 바이트도 다르지 않고 지금 값을 넘긴다.
  - 동시에 `handoff`를 다섯 번 불러도 `oauth.refresh`는 한 번이고 다섯 모두 같은 새 값을 받는다.
  - 별도 Node 프로세스 둘이 동시에 갱신해도 가짜 제공자의 갱신 요청은 한 번이다(둘째는 잠금 뒤 다시 읽고 새 값을 쓴다).
  - 느린 갱신(가짜가 500ms 뒤 답함) 동안 다른 제공자의 `handoff`는 기다리지 않는다.
  - 잠금을 다른 쪽이 쥐고 있고 `lockWaitMs: 50` → 파일 그대로, `expires > now`면 지금 값, 지났으면 키 없음.
  - 부른 쪽이 기다리지 않고 버린 뒤 갱신이 실패해도 `process.on("unhandledRejection")`이 불리지 않고, 프로세스의 stderr에 가짜 토큰 글자가 없다(자식 프로세스로 확인).
  - 로그 줄 어디에도 토큰이 없다.
- [ ] **Step 2:** Run: `node --test test/gateway/subscription-tokens.test.ts`. Expected: 실패.
- [ ] **Step 3:** 구현한다.
- [ ] **Step 4:** Run: `npm run typecheck && npm test`. Expected: 통과.
- [ ] **Step 5:** Commit `feat(subscription): refresh under the file lock when under 75 minutes remain, hand-off value per provider`.

### Task 6: 프로파일의 모델 경로 (관문 갈래)

**Files:**
- Modify: `src/gateway/model-servers.ts:40-73`(`syncProfileModels`, 판정), `:148`(인자), `:202-208`(다시 쓰기), `:277-303`(모델 저장), `src/gateway/admin.ts:36-45`(`gateProfileJson`, `keepDerived`), `:147`(넘김), `:267-303`(만들기), `:468-492`(조회), `:494-511`(고치기)
- Test: `test/gateway/model-servers.test.ts`, `test/gateway/admin.test.ts`(더한다)

**Interfaces:**
- Consumes: 작업 4의 `Subscriptions.catalog`, 작업 1의 `isSubRef`, `subProvidersOf`.
- Produces (`model-servers.ts`):
  ```ts
  export const splitRefs: (refs: string[]) => { reg: string[]; sub: string[] };            // sub = isSubRef인 것
  export const handMade: (provider: string) => string;                                      // "이 프로파일에는 손으로 만든 <제공자> 설정이 있습니다."
  export const NO_CONTAINER = "컨테이너 프로파일에서는 구독 모델을 쓸 수 없습니다.";
  export type Catalog = (id: SubProviderId) => Promise<CatalogModel[] | null>;
  export function checkSubRefs(sub: string[], catalog: Catalog, isolation: unknown): Promise<void>;
  export function syncProfileModels(dir: string, servers: Record<string, RegServer>, refs: string[], prevRefs: string[], sub?: string[], prevSub?: string[]): Promise<void>;
  export function registerModelServers(v1: FastifyInstance, p: Paths, h: AdminHelpers, subs: Subscriptions): void;
  ```
  - `checkSubRefs`: `sub`가 비었으면 아무것도 하지 않는다. `isolation === "container"`면 400 `NO_CONTAINER`. 카탈로그가 null이거나 그 id가 없으면 400 `unknown model "<ref>"`(기존 `checkRefs`의 문구).
  - `syncProfileModels`의 구독 부분: `prevSub`의 제공자 항목을 먼저 지운다(기존 `prevRefs`와 같다). `sub`의 제공자마다, 남아 있는 같은 이름의 항목이 정확히 `{ models: [{ id }, …] }`(키는 `models`뿐, 각 원소의 키는 문자열 `id`뿐)가 아니면 409 `handMade(제공자)`. `<dir>/agent/auth.json`에 그 제공자 키가 있어도 409(`agentFile`로 심볼릭 링크를 거르고, JSON이 아니면 422 `auth.json is not valid JSON; fix it on NFS first`). 그 뒤 `providers[제공자] = { models: ids.map((id) => ({ id })) }`.
- 경로마다 하는 일:
  - **모델 저장** `PUT /admin/profiles/:name/models`: `refs`를 `splitRefs`로 나눈다. `checkRefs(servers, reg)`와 `checkSubRefs(sub, (id) => subs.catalog(pj.runtimeVersion, id), pj.isolation)`. `managed`에 `sub`와 이전 `subscriptionRefs`의 제공자를 더한다. 쓰는 순서: (1) `sub`에 이전에 없던 값이 있으면 `profile.json`을 `{ ...pj, subscriptionRefs: 이전과 새 값의 합집합 }`으로 먼저 쓴다. (2) `syncProfileModels(dir, servers, reg, prev, sub, prevSub)`. (3) `profile.json`을 최종 값(`model`, `reg`가 있으면 `modelRefs`, `sub`가 있으면 `subscriptionRefs`)으로 쓴다. 떠 있는 pi를 다시 띄우는 코드는 넣지 않는다(지금의 모델 저장도 하지 않고, 다음에 뜰 때 반영된다).
  - **만들기** `POST /admin/profiles`(`refs`): 같은 나눔과 판정(`runtimeVersion`, 격리는 `"account"`). `profileJson`에 `subscriptionRefs`를 넣고 `syncProfileModels(dst, servers, reg, [], sub, [])`. 복제(`from`)는 코드를 바꾸지 않는다(폴더를 통째로 복사한다). 시험으로 고정한다.
  - **고치기** `PUT /admin/profiles/:name`(`profileJson`): `keepDerived`의 목록과 오류 문구에 `subscriptionRefs`를 더한다. `gateProfileJson`은 `used(pj?.subscriptionRefs)`도 본다. `validateProfile` 뒤에 `await checkSubRefs(profileJson.subscriptionRefs ?? [], (id) => subs.catalog(profileJson.runtimeVersion, id), profileJson.isolation)`.
  - **모델 서버 수정에 따른 다시 쓰기**(`:202-208`): `syncProfileModels(dir, all, refs, refs, sub, sub)`(`sub`는 그 `profile.json`의 `subscriptionRefs`).
  - **조회** `GET /admin/profiles/:name`: 응답에 `subscriptionRefs: string[]`를 더한다. `managed`에 그 제공자를 넣는다. `models[]`에서 구독 모델의 `reasoning`과 `contextWindow`는 `subs.catalog(profileJson.runtimeVersion, 제공자)`의 값이다(카탈로그가 null이면 지금처럼 `models.json`의 값).
  - `model-test`는 고치지 않는다.

- [ ] **Step 1: 실패하는 시험을 쓴다**(틈 `_subscription.catalog`: 판 `1.5.2`에서 `anthropic`은 `[{ id: "claude-a", name: "Claude A", reasoning: true, contextWindow: 1000000 }, { id: "claude-b", … }]`, `openai-codex`는 `[{ id: "gpt-x", … }]`, 다른 판은 null)
  - 섞인 프로파일의 모델 저장: `refs: ["vllm-a/qwen", "anthropic/claude-a", "openai-codex/gpt-x"]` → `profile.json`에 `modelRefs: ["vllm-a/qwen"]`, `subscriptionRefs: ["anthropic/claude-a", "openai-codex/gpt-x"]`. `models.json`의 `providers.anthropic`은 정확히 `{ models: [{ id: "claude-a" }] }`이고 `vllm-a`와 손으로 만든 `internal`은 그대로다.
  - 카탈로그에 없는 모델(`anthropic/nope`)과 카탈로그가 없는 판의 프로파일 → 400 `unknown model "anthropic/nope"`, 두 파일이 그대로.
  - 손으로 만든 `providers.anthropic = { baseUrl, apiKey, models }` → 409 `이 프로파일에는 손으로 만든 anthropic 설정이 있습니다.` `agent/auth.json`에 `anthropic` 키 → 같은 409. `providers.anthropic`이 정확히 `{ models: [{ id: "old" }] }`이고 `subscriptionRefs`가 없으면 → 200이고 덮어쓴다.
  - 컨테이너 프로파일 → 400 `NO_CONTAINER`.
  - 구독 모델을 모두 빼면 `subscriptionRefs` 칸과 `providers.anthropic`이 없어진다.
  - 쓰는 순서: `agent/models.json`을 폴더로 바꿔 둬 (2)가 실패하게 한 뒤 `profile.json`을 보면 `subscriptionRefs`에 새 값이 이미 있다.
  - 만들기: `refs`에 구독 모델을 넣은 `POST /admin/profiles`가 201이고 파일이 위와 같다. 복제한 프로파일의 `subscriptionRefs`와 `models.json`이 원본과 같다.
  - 모델 서버 `vllm-a`를 고치면 섞인 프로파일이 `rewritten`에 있고 `providers.anthropic`이 그대로다(`failed`가 비었다).
  - **Review Focus 2**: 구독 모델이 든 프로파일에 `PUT /admin/profiles/:name`으로 (a) `isolation: "container"`, (b) `runtimeVersion: "1.0.0"`을 보내면 400(또는 기존 422)이고 `profile.json`의 바이트가 그대로다. `subscriptionRefs`를 바꿔 보내면 400(`keepDerived`).
  - 조회: `subscriptionRefs`가 응답에 있고 `models`의 `anthropic/claude-a`가 `managed: true, reasoning: true, contextWindow: 1000000`이다.
  - 구독 모델이 기본 모델인 프로파일의 `model-test`는 400이다.
  - 기존 설치: 손으로 `modelRefs: ["anthropic/x"]`와 `providers.anthropic = { baseUrl, api, apiKey, models: [{ id: "x" }] }`를 적은 프로파일의 조회 응답이 이 변경 전과 같다(`subscriptionRefs: []`만 더해진다).
- [ ] **Step 2:** Run: `node --test test/gateway/model-servers.test.ts test/gateway/admin.test.ts`. Expected: 새 시험이 실패.
- [ ] **Step 3:** 구현한다.
- [ ] **Step 4:** Run: `npm run typecheck && npm test`. Expected: 통과.
- [ ] **Step 5:** Commit `feat(subscription): subscription models in a profile, one rule for create, edit, model save and registry fan-out`.

### Task 7: 넘기는 헤더 (관문 갈래)

**Files:**
- Modify: `src/gateway/ops.ts:123-146`(`rawRequest`), `:165`(`createOps`), `:172-210`(`dispatch`), `:236-245`(`openMessage`), `src/gateway/http.ts:118`
- Create: `test/gateway/subscription-handoff.test.ts`

**Interfaces:**
- Consumes: 작업 5의 `SubTokens.handoff`, 작업 1의 `encodeHandoff`, `HANDOFF_HEADER`, `subProvidersOf`.
- Produces:
  - `rawRequest(addr, token, subject, method, urlPath, body?, idleMs?, extra?: Record<string, string>)`: `extra`를 기존 헤더 뒤에 더한다. `extra`가 없으면 헤더 객체가 지금과 같다.
  - `dispatch(profile, id, subject, method, urlPath, body?, idleMs?, extra?)`: 모든 시도(503 재시도, 409의 소유자로 다시 보내기)에 같은 `extra`를 준다.
  - `createOps(cfg, p, groups, log?, handoff?: (ids: SubProviderId[]) => Promise<Handoff>)`. `http.ts:118`은 `(ids) => subs.tokens.handoff(ids)`를 준다.
  - `openMessage`: 한도 검사 뒤에 `profile.json`을 `readJson(...).catch(() => null)`로 읽어 `subscriptionRefs`의 문자열만 `subProvidersOf`에 준다. 제공자가 없거나 `handoff`가 없으면 지금과 똑같이 `dispatch`를 부른다(`extra` 없음). 있으면 `encodeHandoff(await handoff(ids))`. 키가 하나도 없는 값이면 헤더를 붙이지 않는다. null(8KiB 초과)이면 헤더를 붙이지 않고 `log?.("subscription hand-off skipped code=too_large")`. 그 밖에는 `{ [HANDOFF_HEADER]: 값 }`을 `extra`로 준다.

- [ ] **Step 1: 실패하는 시험을 쓴다**(에이전트 서버 자리에 요청을 받아 적는 `http` 서버를 `_pick`으로 꽂는다)
  - 구독 프로파일의 채팅(`stream: false`), SSE(`stream: true`), MCP `send_message`, 예약 실행(`_scheduler`) 넷 모두 `POST …/messages`에 `x-subscription`이 있고 `decodeHandoff`한 값이 `handoff`가 준 것과 같다. `?noWait=1`이 붙은 요청(`x-agent-call`)에도 있다.
  - 같은 프로파일의 기록 읽기, 세션 만들기, 중단, 모델 바꾸기, 이름 바꾸기 요청에는 헤더가 없다.
  - 첫 서버가 503 → 둘째 서버로 간 요청에 같은 헤더가 있다. 첫 서버가 409 `{ ownerAddr }` → 소유자에게 간 요청에 같은 헤더가 있다.
  - `handoff`가 `{}`를 주면 헤더가 없다.
  - **Review Focus 5**: `handoff`가 7000자 토큰을 주면 요청은 헤더 없이 가고 응답은 200이며, 로그에 `code=too_large` 줄이 하나 있고 그 줄에 토큰이 없다.
  - `subscriptionRefs`가 없는 프로파일: 날 소켓으로 받은 요청의 바이트가 `POST /internal/sessions/p1/<id>/messages HTTP/1.1\r\nx-internal-token: internal-secret\r\nx-caller-subject: <subject>\r\ncontent-type: application/json\r\ncontent-length: <n>\r\nHost: <addr>\r\nConnection: keep-alive\r\n\r\n<본문>`과 글자 그대로 같다(이 기대 글은 구현 전에 지금 코드로 한 번 받아 적어 고정한다). `handoff`는 불리지 않는다.
  - 관문 로그(`logger: true`로 받아 적은 줄)에 헤더 값도 토큰도 없다.
- [ ] **Step 2:** Run: `node --test test/gateway/subscription-handoff.test.ts`. Expected: 실패(헤더 없음). "바이트가 같다" 시험만 통과한다.
- [ ] **Step 3:** 구현한다.
- [ ] **Step 4:** Run: `npm run typecheck && npm test`. Expected: 통과.
- [ ] **Step 5:** Commit `feat(subscription): the gateway hands the access token to the agent server on message sends only`.

### Task 8: 중계기 (에이전트 갈래)

**Files:**
- Create: `src/agent-server/subscription-relay.ts`, `test/agent-server/subscription-relay.test.ts`

**Interfaces:**
- Consumes: 작업 1의 표, `decodeHandoff`, `LOGIN_REQUIRED`, `TOKEN_EXPIRED`.
- Produces:
  ```ts
  export type Relay = {
    accept(headerValue: string): void;                                   // 던지지 않는다
    register(id: SubProviderId): Promise<{ token: string; baseUrl: string; release(): void }>;
    address(): string | null;                                            // 포트를 열기 전에는 null
    close(): Promise<void>;
  };
  export function createRelay(o?: { upstreams?: Partial<Record<SubProviderId, string>>; log?: (m: string) => void; now?: () => number; maxConcurrent?: number; connectMs?: number; idleMs?: number }): Relay;
  ```
  - `upstreams`를 주지 않으면 표의 `upstream`이다. `src/`에서 `upstreams`를 주는 곳은 없다(시험만 준다).
  - 제공자로 보낼 때는 `import http from "node:http"`, `import https from "node:https"`의 기본 가져오기로 `(주소가 https면 https, 아니면 http).request(new URL(upstream), { method: "POST", headers }, onResponse)`를 부른다. 부르는 꼴은 이것 하나이고 `agent` 옵션을 주지 않는다(`offline.mjs`가 `https.request`를 고쳐 닿을 수 있어야 한다).
  - `register`: 처음 불릴 때 `127.0.0.1`의 빈 포트를 연다. `token`은 `subProvider(id).fakeToken(randomBytes(32).toString("base64url"))`, `baseUrl`은 `http://127.0.0.1:<port>`. `release()`는 그 토큰 하나만 지운다(여러 번 불러도 된다).
  - `accept`: `decodeHandoff`의 `ignored`가 있으면 `log("subscription hand-off ignored: <제공자|all>")`. 항목마다 `rev`가 메모리의 것(처음에는 -1)보다 높을 때만 메모리를 그 항목으로 바꾼다(`access`가 없는 항목이면 토큰이 지워진다).
  - 요청 처리, 헤더 규칙, 2xx와 2xx가 아닌 응답, 401의 두 메시지, 한도는 설계의 "중계기" 절 그대로다. 제공자에 연결하지 못하면 502와 고정된 본문 `upstream 502`다. 고정된 오류 본문: Anthropic은 `{ "type": "error", "error": { "type": <"authentication_error"|"api_error">, "message": <글> } }`, codex는 `{ "error": { "type": …, "code": <글>, "message": <글> } }`. 글은 `LOGIN_REQUIRED`, `TOKEN_EXPIRED`, `upstream <상태>` 셋 중 하나다. 404의 본문은 `{"error":"not found"}`다.

- [ ] **Step 1: 실패하는 시험을 쓴다**(첫 줄에서 `offline.mjs`를 가져온다. `upstreams`는 127.0.0.1의 가짜 서버. `fake-provider.mjs`를 쓴다)
  - `register` 전에는 `address()`가 null이고 그 뒤에 주소가 있다.
  - 글자 그대로의 대상만: `POST /v1/messages?beta=true`는 통과한다. `POST /v1/messages`, `/v1/messages?beta=true&x=1`, `/v1/%6dessages?beta=true`, `//v1/messages?beta=true`, `GET`, 절대형 대상(`POST http://evil/v1/messages?beta=true`) → 404이고 가짜 서버의 `seen`이 늘지 않는다. Anthropic 가짜 토큰으로 `/codex/responses` → 404. 등록되지 않은 bearer → 404.
  - 바꾸기: 가짜 서버가 받은 `authorization`이 `Bearer <진짜 접근 토큰>`이고, codex는 `chatgpt-account-id`가 넘겨받은 `accountId`다. 요청의 `cookie`, `host`, `expect`, `Connection: x-drop`과 `x-drop`은 가지 않고 `anthropic-beta`와 본문 바이트(zstd 본문 포함)는 그대로 간다.
  - `authorization` 헤더가 둘이면 400(날 소켓으로 보낸다).
  - 조각 단위 스트리밍: 가짜 서버가 200ms 간격으로 세 조각을 쓰면 클라이언트가 세 번에 나눠 받는다.
  - 중단: 클라이언트가 응답 도중 끊으면 가짜 서버 쪽 요청이 `close`된다.
  - 401 둘: 토큰이 없으면 401이고 본문에 `subscription-login-required`, `expires`가 지났으면 `subscription-token-expired`. 두 경우 가짜 서버로 아무것도 가지 않는다.
  - 2xx가 아닌 응답: 가짜가 `429`, `retry-after: 7`, `set-cookie`, 본문에 진짜 토큰을 넣어 답하면 클라이언트는 429, `retry-after: 7`, 본문 `upstream 429`만 받는다. 응답 헤더와 본문에 진짜 토큰이 없다. 2xx 응답의 헤더 값에 진짜 토큰이 있으면 그 헤더가 빠진다.
  - 업그레이드 요청 → 404. 리디렉션(302) → 따라가지 않고 고정된 `upstream 302`.
  - 동시 요청: `maxConcurrent: 2`에서 셋째는 503.
  - `release()` 뒤 그 토큰은 404. 같은 제공자로 다시 `register`한 새 토큰은 통과하고, 옛 `release()`를 한 번 더 불러도 새 토큰이 살아 있다.
  - `rev`: `accept({ rev: 5, access })` 뒤 `accept({ rev: 4, access: 다른 값 })`과 `accept({ rev: 3 })`은 무시된다. `accept({ rev: 6 })`은 지운다. `accept("%%%")`는 던지지 않고 메모리가 그대로이며 로그에 `ignored: all`이 있다.
  - **Review Focus 4**: 스트림이 흐르는 도중 `accept({ rev: 다음 })`(토큰 지움)를 불러도 그 스트림은 끝까지 오고, 그 뒤의 요청은 401 `subscription-login-required`다.
  - 받아 적은 로그 줄에 진짜 토큰, 가짜 토큰, 헤더 값이 없다.
  - 기본 주소: `--import offline.mjs`와 `FAKE_PROVIDER_URL`로 띄운 자식 프로세스에서 `createRelay()`(`upstreams` 없음)로 두 제공자를 부르면 가짜 제공자의 `seen`에 `/api.anthropic.com/v1/messages?beta=true`와 `/chatgpt.com/backend-api/codex/responses`가 찍히고 `GUARD_LOG`에 `BLOCKED` 줄이 없다. `FAKE_PROVIDER_URL` 없이 같은 일을 하면 클라이언트는 502를 받고 `GUARD_LOG`에 `BLOCKED api.anthropic.com:443`이 있다(제공자에 닿지 못해도 중계기는 죽지 않는다).
- [ ] **Step 2:** Run: `node --test test/agent-server/subscription-relay.test.ts`. Expected: 실패.
- [ ] **Step 3:** 구현한다. 실험의 `proxy.mjs`가 동작하는 본보기다(거기서 바꿀 것: 대상 문자열 전체를 견준다, 2xx가 아닌 응답은 고정된 본문, `rev`, 한도).
- [ ] **Step 4:** Run: `npm run typecheck && npm test`. Expected: 통과.
- [ ] **Step 5:** Commit `feat(subscription): a loopback relay that swaps the session's dummy token for the real one`.

### Task 9: 세션에 넣기, 헤더 받기, 사용자에게 보이는 오류 (에이전트 갈래)

**Files:**
- Create: `src/agent-server/subscription-inject.ts`, `test/agent-server/subscription-inject.test.ts`, `test/contract/subscription-relay-pi.test.ts`
- Modify: `test/fixtures/fake-pi.mjs`(더하기만 한다. 이 파일은 여러 갈래의 시험이 함께 쓰므로 이 작업만 고친다), `src/agent-server/adapter.ts:23-33`(`AgentHandle.models?`), `src/agent-server/pi-adapter.ts:211-219`(문구), `:272-275` 옆(`models()`), `src/agent-server/session-runner.ts:11`(`SendOptions.onOwned`), `src/agent-server/session-manager.ts:26-31`(`relay`), `:123`(감싸기), `:416-417`(`onOwned` 부르기), `src/agent-server/http.ts:9`, `:127-149`, `src/agent-server/main.ts:70-75`, `:107-109`
- Test: `test/agent-server/http.test.ts`, `test/agent-server/pi-adapter.test.ts`, `test/agent-server/session-manager.test.ts`(더한다)

**Interfaces:**
- Consumes: 작업 8의 `Relay`, 작업 1의 `Profile.subscriptionRefs`, `subProvidersOf`, `SUB_USER_TEXT`, `HANDOFF_HEADER`.
- Produces:
  ```ts
  // adapter.ts
  models?(): Promise<{ provider: string; id: string; baseUrl?: string }[]>;   // PiHandle: RPC get_available_models 의 data.models
  // subscription-inject.ts
  export function injectSubscription(agentDir: string, ids: SubProviderId[], relay: Relay): Promise<{ baseUrl: string; release(): void }>;
  export function withSubscription(adapter: AgentAdapter, relay: Relay | undefined): AgentAdapter;
  // session-runner.ts
  SendOptions.onOwned?: () => void;
  // session-manager.ts
  ManagerConfig.relay?: Relay;
  // http.ts
  ServerOptions.relay?: Pick<Relay, "accept">;
  ```
  - `injectSubscription`: 제공자마다 `relay.register`를 부르고, 실행 복사본 `models.json`의 `providers.<제공자>`를 `{ baseUrl }`로 바꾸고(다른 제공자와 다른 키는 그대로), `auth.json`에 `<제공자>: { type: "oauth", access: <가짜 토큰>, refresh: "", expires: Date.now() + 10년 }`을 합쳐 쓴다. 두 파일은 `writeJson`(같은 폴더의 임시 파일 뒤 rename. 대상이 링크면 링크가 새 파일로 바뀐다)으로 쓴다. 두 파일 중 없는 것은 새로 만든다. `models.json`이 JSON이 아니면 던진다. 도중에 던지면 이미 등록한 토큰을 `release`한다.
  - `withSubscription(adapter, relay).start(spec)`: `subProvidersOf(spec.profile.subscriptionRefs)`가 비었으면 `adapter.start(spec)`를 그대로 돌려준다. `relay`가 없으면 `AgentStartError`. 아니면 `injectSubscription(spec.agentDir, …)` → `adapter.start(spec)`(던지면 `release` 뒤 다시 던진다) → `h.models?.()`로 확인한다: `subscriptionRefs`의 모든 모델이 목록에 있고, 그 제공자들의 모든 모델의 `baseUrl`이 넣은 `baseUrl`과 같아야 한다. `models`가 없거나 확인이 틀리면 `h.stop(0)`, `release`, `new AgentStartError(new Error("subscription provider is not routed through the relay"))`. 통과하면 `h.onExit(release)`.
  - 넣는 자리: 설계의 "폴더 복사 직후"를 `adapter.start` 안으로 정한다. `specFor`가 실행 복사본에 쓰는 마지막 일(`session-start.ts:216-241`) 뒤이고 pi가 뜨기 전이다. 이렇게 하면 등록과 해제의 주인이 한 함수이고, `session-runner.ts:239-241` 사이에서 던져도 새는 토큰이 없다. 구조화(`wiki.ts:254`)는 자기 어댑터를 쓰므로 이 길을 지나지 않는다.
  - `session-manager.ts:123`: `this.adapter = withSubscription({ start: (s) => pick(s).start(s) }, cfg.relay)`. `doSend`의 `use` 콜백 첫 줄에서 `opts.onOwned?.()`를 부른다(그 서버가 임대를 쥔 뒤다).
  - `http.ts`의 메시지 경로: `const sub = req.headers["x-subscription"]`. `manager.send`의 옵션에 `onOwned: () => { if (typeof sub === "string") opts.relay?.accept(sub); }`를 더한다. 다른 경로는 이 헤더를 보지 않는다.
  - `main.ts`: `const relay = createRelay({ log: (m) => app.log.warn(m) })`를 `SessionManager`와 `buildAgentServer`에 준다. 끝낼 때 `await relay.close()`.
  - `test/fixtures/fake-pi.mjs`에 더하는 것: `get_available_models`에 `{ models: [] }`로 답한다. 프롬프트에 `__sublogin__`이 있으면 답이 `stopReason: "error"`, `errorMessage: '401: {"type":"error","error":{"type":"authentication_error","message":"subscription-login-required"}}'`로 끝나고, `__subexpired__`면 같은 모양에 `subscription-token-expired`다(지금의 `__wiki503__`와 같은 방식, `fake-pi.mjs:140`). 다른 동작은 바꾸지 않는다.
  - `pi-adapter.ts:216`: `lastStop === "error"`이고 `lastError`에 `SUB_USER_TEXT`의 키가 들어 있으면 `new ModelError(SUB_USER_TEXT[그 키])`. 그 밖은 지금과 같다.

- [ ] **Step 1: 실패하는 시험을 쓴다**(`test/agent-server/subscription-inject.test.ts`. 첫 줄에서 `offline.mjs`를 가져온다. 가짜 어댑터와 진짜 `createRelay`)
  - 넣기: 실행 복사본 `models.json`이 `{ providers: { anthropic: { models: [{ id: "a" }] }, internal: {…} }, extra: 1 }`이면 넣은 뒤 `providers.anthropic`은 정확히 `{ baseUrl: <중계기> }`이고 `internal`과 `extra`는 그대로다. `auth.json`이 `{ openai: { type: "api_key", key: "k" } }`이면 `openai`가 그대로이고 `anthropic` 항목이 더해진다. 두 파일 어디에도 진짜 토큰이 없다.
  - 심볼릭 링크: 실행 복사본의 `models.json`이 다른 파일을 가리키는 링크면, 넣은 뒤 가리키던 원본의 바이트가 그대로이고 실행 복사본은 보통 파일이다(링크를 못 만들면 `t.skip`).
  - `subscriptionRefs: []`이고 손으로 만든 `providers.anthropic`이 있는 프로파일: `start` 앞뒤로 실행 복사본의 모든 파일 바이트가 같고 `relay.address()`가 null이다.
  - 띄우기 실패: 가짜 어댑터가 던지면 등록된 토큰으로 중계기를 부를 때 404다.
  - 확인 실패 셋: `models()`가 구독 제공자의 모델 하나를 다른 `baseUrl`로 준다 / `subscriptionRefs`의 모델이 목록에 없다 / 핸들에 `models`가 없다 → `AgentStartError`, `stop(0)`이 불렸고 토큰은 404다.
  - 프로세스 끝: `onExit` 콜백이 불린 뒤 그 토큰은 404다. 다시 띄운 뒤 옛 프로세스의 `onExit`이 늦게 불려도 새 토큰은 통과한다.
- [ ] **Step 2: 실패하는 시험을 쓴다**(나머지)
  - `test/agent-server/http.test.ts`: 메시지 요청의 `x-subscription`이 `relay.accept`에 한 번 간다. `manager.send`가 `NotOwnerError`로 던지면(다른 서버의 세션) `accept`가 불리지 않는다. 기록 읽기와 모델 바꾸기에 헤더를 붙여 보내도 `accept`가 불리지 않는다. 헤더가 없는 요청은 지금과 같다. `logger`가 받은 줄에 헤더 값이 없다.
  - `test/agent-server/pi-adapter.test.ts`(`fake-pi.mjs`의 `__sublogin__`, `__subexpired__`): 오류 글에 `subscription-login-required`가 있으면 `send`가 `구독 로그인이 필요합니다. 관리자에게 알려 주세요.`로 던지고, `subscription-token-expired`면 `구독 로그인 토큰이 만료됐습니다. 다시 보내 주세요.`다. 다른 오류 글은 `model returned no answer` 그대로다. `models()`가 `get_available_models`의 목록을 준다.
  - `test/agent-server/session-manager.test.ts`: `relay` 없이 만든 관리자에서 `subscriptionRefs`가 없는 프로파일은 지금과 같이 돈다.
- [ ] **Step 3: 실패하는 계약 시험을 쓴다**(`test/contract/subscription-relay-pi.test.ts`. 첫 줄에서 `offline.mjs`를 가져온다. `{ skip: !process.env.PI_CLI }`. 진짜 `piAdapter`, `SessionManager`(`relay: createRelay({ upstreams: 가짜 제공자 })`, `cliPathFor: () => process.env.PI_CLI!`), 프로파일은 `subscriptionRefs`에 두 제공자의 카탈로그 첫 모델)
  - `{ baseUrl }`만 적은 항목: 뜬 pi의 `models()`에서 `anthropic`의 모든 모델이 중계기 `baseUrl`이고, 한 모델의 `contextWindow`가 `loadCatalog`의 값과 같다.
  - 토큰을 넘긴 뒤(`relay.accept(encodeHandoff(...))`) `send("ping")`의 답이 `pong`이고, 가짜 제공자가 받은 `authorization`이 진짜 토큰이다. 도구 호출(`chat: "tool"`)이 한 번 돌고 답이 온다.
  - 로그아웃 상태에서 띄운 세션: `send`가 `구독 로그인이 필요합니다. 관리자에게 알려 주세요.`로 던진다. 그 뒤 토큰을 넘기면 같은 프로세스(어댑터의 `start`가 한 번)에서 `pong`이 온다.
  - 만료: `expires`가 지난 토큰을 넘기면 `구독 로그인 토큰이 만료됐습니다. 다시 보내 주세요.`
  - 한 제공자만 로그인: Anthropic 모델은 답하고, `setModel`로 codex 모델로 바꾸면 안내 문구가 나온다. 둘 다 넘기면 codex 모델도 `pong`을 준다(가짜가 업그레이드 대신 SSE로 답한다).
  - **Review Focus 3**: 새 세션에 `history`를 먼저 부르면(헤더 없이 pi가 뜬다) 던지지 않고, 이어 토큰을 넘기고 `send`하면 `pong`이다.
  - 실행 복사본과 세션 폴더의 모든 파일에 진짜 토큰이 없다. `GUARD_LOG`에 `BLOCKED` 줄이 없다.
- [ ] **Step 4:** Run: `node --test test/agent-server/ && npm run test:pi`. Expected: 새 시험이 실패.
- [ ] **Step 5:** 구현한다.
- [ ] **Step 6:** Run: `npm run typecheck && npm test && npm run test:pi`. Expected: 통과.
- [ ] **Step 7:** Commit `feat(subscription): dummy credentials in the run copy, the relay learns the token after the lease, two Korean chat errors`.

### Task 10: 로그 구조화는 구독 프로파일을 돌리지 않는다 (구조화 갈래)

**Files:**
- Modify: `src/log-structurer/wiki.ts:16-19`(`now` 틈), `:44` 옆(오류 종류), `:238-241`(검사), `src/log-structurer/lot.ts:421-426`(로그 줄)
- Test: `test/log-structurer/wiki.test.ts`, `test/log-structurer/lot.test.ts`(더한다)

**Interfaces:**
- Consumes: 작업 1의 `Profile.subscriptionRefs`.
- Produces:
  - `export class SubscriptionProfileError extends Error {}`(메시지 `구독 모델은 위키 정제에 쓸 수 없습니다`).
  - `WikiConfig.now?: () => number`(시험 틈).
  - `wiki.open`: `loadWikiProfile` 바로 뒤, 실행 폴더를 지우거나 복사하기 전에 `profile.subscriptionRefs.length > 0`이면 `cfg.log({ profile: <이름>, msg: "구독 모델은 위키 정제에 쓸 수 없습니다" })`를 그 프로파일에 대해 한 시간에 한 번만 남기고 `SubscriptionProfileError`를 던진다.
  - `lot.ts:421-426`의 기존 `catch`(세지 않고 다음 확인에 다시)가 그대로 받는다. `e instanceof SubscriptionProfileError`면 `"wiki unavailable"` 줄은 남기지 않는다.

- [ ] **Step 1: 실패하는 시험을 쓴다**
  - `wiki.open`이 `SubscriptionProfileError`로 거절되고, 어댑터의 `start`가 불리지 않고, 실행 폴더(`runDir`)가 만들어지지 않는다. 기본 프로파일과 `wikiProfile`로 준 프로파일 둘 다.
  - lot 한 차례를 25번 돌려도 `state.json`의 모든 파일 `offset`이 그대로이고 `stalls`, `stalledSince`, `failures`, `unprocessed`가 생기지 않는다.
  - 로그: 25번 동안 `구독 모델은 위키 정제에 쓸 수 없습니다` 줄이 프로파일마다 한 번이고 `wiki unavailable` 줄은 없다. `now`를 한 시간 넘기면 한 줄이 더 남는다.
  - 프로파일에서 `subscriptionRefs`를 빼면 다음 차례에 어댑터의 `start`가 불린다.
- [ ] **Step 2:** Run: `node --test test/log-structurer/`. Expected: 새 시험이 실패.
- [ ] **Step 3:** 구현한다.
- [ ] **Step 4:** Run: `npm run typecheck && npm test`. Expected: 통과.
- [ ] **Step 5:** Commit `feat(subscription): the structurer leaves a profile with subscription models alone, offsets stay`.

### Task 11: 웹 화면 (화면 갈래)

**Files:**
- Create: `web/src/admin/subscription-form.ts`, `web/src/admin/SubscriptionLogin.tsx`, `test/web/subscription-form.test.ts`
- Modify: `web/src/admin/ModelServers.tsx:141-146`(구역을 `PageHeader` 바로 아래에), `web/src/admin/model-form.ts:4`(`StoredServer.label?: string`), `web/src/admin/Profiles.tsx:19`, `:24`, `:47-60`(범례), `:120`, `:158`, `:247-248`, `:355-361`, `:385-391`, `web/src/chat-error.ts:16-19`, `web/src/style.css`(필요한 만큼)
- Test: `test/web/chat-error.test.ts`, `test/web/model-form.test.ts`(더한다)

**Interfaces:**
- Consumes (관문의 응답. 작업 4와 6이 만든다): `GET /v1/admin/subscriptions[?runtime=&attempt=]`, `POST …/:provider/login`, `POST …/:provider/login/code`, `DELETE …/:provider/login`, `GET /v1/admin/profiles/:name`의 `subscriptionRefs`.
- Produces (`subscription-form.ts`, DOM 없이 시험하는 순수 함수):
  ```ts
  export type SubModel = { id: string; name: string; reasoning: boolean; contextWindow: number };
  export type AttemptStatus = { status: "pending" | "done" | "failed" | "gone"; error?: string };
  export type SubProviderView = { id: string; label: string; flow: "copy_code" | "device_code"; state: "none" | "ok" | "expired"; loggedInAt?: string; attempt?: AttemptStatus; models: SubModel[] };
  export type SubsView = { supported: boolean; providers: SubProviderView[] };
  export type Attempt = { provider: string; attempt: string; flow: "copy_code" | "device_code"; url: string; userCode?: string; expiresAt: string };
  export const badge: (s: SubProviderView["state"]) => { text: string; cls: "ok" | "warn" | "" };   // 로그인됨 / 만료됨 / 로그인 안 됨
  export const errorText: (code: string | undefined) => string;                                   // 네 코드의 문구. 모르는 코드는 failed의 문구
  export const subsUrl: (o?: { runtime?: string; attempt?: string }) => string;                    // 쿼리를 encodeURIComponent로 붙인다
  export function afterPoll(mine: Attempt, v: SubsView): { mine: Attempt | null; msg?: string; err?: string };
  export const asServers: (v: SubsView | null) => StoredServer[];                                  // 프로파일의 모델 고르기에 붙일 모양
  export const pickedRefs: (d: { modelRefs: string[]; subscriptionRefs?: string[] }) => string[];
  ```
  - `afterPoll`: 내 제공자의 `attempt.status`가 `pending`이면 `{ mine }`, `done`이면 `{ mine: null, msg: "로그인했습니다" }`, `failed`면 `{ mine: null, err: errorText(error) }`, `gone`이거나 `attempt`가 없으면 `{ mine: null, err: "로그인을 다시 시작하세요." }`.
  - `asServers`: 제공자마다 `{ name: id, label, baseUrl: "", api: "", hasKey: false, keyNeedsReview: false, headerNames: [], models, updatedAt: "", usedBy: [] }`. `supported`가 false거나 null이면 `[]`.
- 화면(`SubscriptionLogin.tsx`. 문구는 "문구" 표 그대로):
  - 구역 제목 "구독 로그인". `supported`가 false면 "설치된 pi가 구독 로그인을 지원하지 않습니다."만. `GET`이 503이면 서버가 준 글(`errText`)을 `role="alert"`로.
  - 제공자마다 한 줄: `label`, 배지, `state`가 `ok`면 **로그아웃**(누르면 "로그아웃할까요?" 예 / 아니오. 예 → `DELETE { logout: true }` → "로그아웃했습니다"), 아니면 **로그인**(`POST …/login`).
  - 내 시도가 있는 줄: `<a href={url} target="_blank" rel="noreferrer">로그인 페이지 열기</a>`. `copy_code`는 이름이 "받은 코드 붙여넣기"인 입력 칸과 **확인**(`POST …/login/code`. 성공이면 "로그인했습니다", 400이면 서버가 준 `error`, 409면 "로그인을 다시 시작하세요."를 보이고 내 시도를 버린다), `device_code`는 "이 코드를 입력하세요"와 `userCode`. 둘 다 **취소**(`DELETE { attempt }`. 답이 409여도 내 시도를 버리고 아무 글도 보이지 않는다).
  - 내 시도가 있는 동안 3초마다 `subsUrl({ attempt })`로 다시 읽어 `afterPoll`을 적용한다. 시도 값은 React 상태에만 둔다(저장소에 넣지 않는다. 새로 고치면 사라진다).
- `Profiles.tsx`: `api<SubsView>(subsUrl({ runtime: <그 프로파일의 runtimeVersion> }))`을 읽어(실패하면 `null`) `[...servers, ...asServers(subs)]`를 두 `ModelPicker`와 `servers.some(...)`·`!servers.length` 조건에 쓴다. 처음 고른 값은 `pickedRefs(d)`에서 만든다. `ModelPicker`의 범례는 `s.label ?? s.name`이다. 새 프로파일 화면(`:355-391`)은 고른 `runtimeVersion`으로 읽는다.
- `chat-error.ts`: 502 가지의 맨 앞에 `if (m.includes("구독 로그인")) return { text: m, action: null };`를 둔다(지금은 모르는 502 글이 "연결이 끊겼습니다…"로 바뀐다).

- [ ] **Step 1: 실패하는 시험을 쓴다**(`test/web/subscription-form.test.ts`)
  - `badge` 셋. `errorText`의 네 코드와 모르는 코드. `subsUrl({ runtime: "1.5.2", attempt: "a b" })`는 `/v1/admin/subscriptions?runtime=1.5.2&attempt=a%20b`이고 인자가 없으면 쿼리가 없다.
  - `afterPoll`의 다섯 경우(`pending`, `done`, `failed` + `rejected`, `gone`, `attempt` 없음).
  - `asServers`: 두 제공자가 `name`이 id이고 `label`과 `models`를 가진다. `supported: false`와 null은 `[]`.
  - `pickedRefs({ modelRefs: ["a/b"], subscriptionRefs: ["anthropic/c"] })`는 `["a/b", "anthropic/c"]`이고 칸이 없으면 `["a/b"]`.
  - `test/web/chat-error.test.ts`: 502 + `구독 로그인이 필요합니다. 관리자에게 알려 주세요.` → 그 글 그대로, `action: null`. 만료 문구도 같다. `model returned no answer`는 지금과 같다.
- [ ] **Step 2:** Run: `node --test test/web/subscription-form.test.ts test/web/chat-error.test.ts`. Expected: 실패.
- [ ] **Step 3:** 구현한다.
- [ ] **Step 4:** Run: `npm --prefix web run build && npm run typecheck && npm test`. Expected: 통과(`test/web/no-external.test.ts` 포함).
- [ ] **Step 5:** Commit `feat(web): the subscription login section, subscription models in the profile's model picker`.

### Task 12: 앱 화면 (화면 갈래, 작업 11 뒤)

**Files:**
- Create: `desktop/web/src/admin/subscription-form.ts`, `desktop/web/src/admin/SubscriptionLogin.tsx`, `test/desktop-web/subscription-form.test.ts`
- Modify: `desktop/web/src/admin/ModelServers.tsx`, `model-form.ts`, `Profiles.tsx`, `desktop/web/src/chat-error.ts`, `desktop/web/src/style.css`
- Test: `test/desktop-web/chat-error.test.ts`, `test/desktop-web/model-form.test.ts`

**Interfaces:**
- Consumes와 Produces는 작업 11과 글자 그대로 같다(파일만 `desktop/web/` 아래). `web/`을 가져오지 않는다.

- [ ] **Step 1:** 작업 11의 시험 파일을 `test/desktop-web/`로 복사하고 가져오는 경로만 `../../desktop/web/src/`로 바꾼다.
- [ ] **Step 2:** Run: `node --test test/desktop-web/subscription-form.test.ts test/desktop-web/chat-error.test.ts`. Expected: 실패.
- [ ] **Step 3:** 작업 11의 변경을 `desktop/web/`에 되풀이한다. `Profiles.tsx`는 두 화면이 다르므로(`Browse`) 파일을 덮어쓰지 말고 같은 자리를 고친다. 색과 모서리는 앱 화면의 CSS 변수를 쓴다. 링크는 `target="_blank"` 그대로 둔다(앱은 `desktop/main.mjs:107`의 `setWindowOpenHandler`가 기본 브라우저로 연다).
- [ ] **Step 4:** Run: `diff web/src/admin/subscription-form.ts desktop/web/src/admin/subscription-form.ts`. Expected: 출력 없음. Run: `grep -rn "\.\./\.\./web\|\.\./web/" desktop/web/src test/desktop-web`. Expected: 출력 없음.
- [ ] **Step 5:** Run: `npm --prefix desktop/web run build && npm run typecheck && npm test`. Expected: 통과.
- [ ] **Step 6:** Commit `feat(app-screen): the subscription login section and model picker, same as the web screen`.

### Task 13: 묶어 보기 — 비밀 누출, 기존 설치 (네 갈래 병합 뒤)

**Files:**
- Modify: `test/gateway/env.ts`(`mkEnv`에 `relay?: (i: number) => Relay` 선택 인자: 주면 그 에이전트 서버의 `SessionManager`와 `buildAgentServer`에 넣는다)
- Create: `test/contract/subscription-leak-pi.test.ts`, `test/gateway/subscription-absent.test.ts`

**Interfaces:**
- Consumes: 앞의 모든 작업. 새로 만드는 코드는 시험뿐이다. 이 작업에서 제품 코드의 결함이 나오면 그 코드를 가진 작업의 파일을 고치고 그 작업의 시험에 경우를 더한다.

- [x] **Step 1: 비밀 누출 시험을 쓴다**(`test/contract/subscription-leak-pi.test.ts`. 첫 줄에서 `offline.mjs`. `{ skip: !process.env.PI_CLI }`. 관문은 `_subscription.runtimeDir`로 진짜 pi-ai를 쓰고, `fetch` stub 하나가 가짜 제공자로 보낸다. 에이전트 서버는 `relay: createRelay({ upstreams })`와 진짜 pi. 두 서버의 `logger`는 줄을 받아 적는 스트림)
  - 돌리는 일: 두 제공자 로그인(Anthropic에는 `fake-code#<state>`를 붙여 넣는다) → 구독 프로파일 만들기 → 채팅 한 번 → `token` 모드를 `no_access`, `no_refresh`, `no_account`, `bad_json`, `echo`, `503_quoting_401`, `401`로 차례로 바꾸며 다시 로그인과 갱신(`now`를 당겨 75분 안으로) → 채팅 한 번(`chat: "401"`, `"500"` 포함) → 로그아웃 → 채팅 한 번.
  - 모은 비밀: 가짜 제공자의 `secrets` 전부, 붙여 넣은 코드, 그때그때의 `x-subscription` 값, 중계기가 내준 가짜 토큰.
  - 본다: 받은 모든 HTTP 응답의 글, 두 서버의 로그 줄, 감사 로그 파일, `nfs/`(`agent/auth/subscriptions.json`만 빼고), 로그 폴더, 실행 폴더, 시험이 쓴 임시 폴더의 모든 파일 어디에도 그 문자열이 하나도 없다. 가짜 토큰은 실행 복사본의 `auth.json`에만 있다.
  - 오류 판정을 끝에서 끝으로: `no_access`와 `no_account` 뒤에도 이전 로그인의 항목이 그대로다. `503_quoting_401` 뒤 `state`가 `ok`다. `401` 갱신 뒤 `state`가 `expired`이고 채팅이 "구독 로그인이 필요합니다. 관리자에게 알려 주세요."를 준다.
- [x] **Step 2: 기존 설치 시험을 쓴다**(`test/gateway/subscription-absent.test.ts`, `mkEnv()` 그대로, `fake-pi.mjs`)
  - 한 일: 관문과 에이전트 서버 사이의 요청을 이 기능 전 커밋 `0015091`의 관문으로 같은 호출을 해서 받아 둔 값과 바이트로 견준다(시험 파일 머리의 주석).
  - 세션 만들기, 메시지, 기록 읽기, 모델 바꾸기를 한 뒤: `auth/` 아래에 `subscriptions.json`이 없다. 실행 폴더의 파일 이름 목록이 프로파일의 `agent/` 목록에 `session-start.ts`가 지금 더하는 것만 더한 것과 같고 `auth.json`이 생기지 않았다. 에이전트 서버가 듣는 포트는 자기 포트 하나다(`mkEnv`에 넣은 중계기의 `address()`가 null).
  - 손으로 `modelRefs: ["anthropic/x"]`와 `providers.anthropic = { baseUrl: <가짜 모델 서버>, api: "anthropic-messages", apiKey: "k", models: [{ id: "x" }] }`를 적은 프로파일: 메시지가 지금처럼 가고, 요청에 `x-subscription`이 없고, 실행 복사본의 `models.json`이 프로파일의 것과 바이트가 같다.
  - `GET /v1/admin/subscriptions`를 부른 뒤에도 `auth/`에 새 파일이 없다.
- [x] **Step 3:** Run: `npm run typecheck && npm test && npm run test:pi`. Expected: 통과. 실패하면 위 Interfaces의 규칙대로 고친다.
- [x] **Step 4:** Commit `test(subscription): no secret in any response, log or folder; installs without subscription models unchanged`. (5cccb64)

### Task 14: 실제 실행과 문서

**Files:**
- Create: `docs/subscription-login-cautions.md`
- Modify: `docs/runbook.md`, `docs/ops-manual.html`, `docs/design-overview.html`, `desktop/README.md`, `desktop/web/README.md`, `desktop/web/docs/parity.md`, `docs/superpowers/specs/2026-12-05-subscription-login-design.md`("구현에서 정한 것"을 더한다)
- 증거: `C:\Users\solus\AppData\Local\Temp\mc-sub\<날짜-시각>\evidence\`

**가짜 제공자를 고정된 주소 뒤에 놓는 법:** 제품 코드에는 주소를 바꾸는 설정이 없다. 실제 실행에서는 실행기가 설정 파일의 모든 값을 서비스의 환경 변수로 넘기는 것(`tools/single-node.mjs:113-114`)을 써서, **임시 데이터 폴더의 설정 파일에만** 아래 세 줄을 넣는다. Node가 `offline.mjs`를 먼저 싣고, 그 파일이 네 호스트로 가는 `fetch`와 `https.request`를 가짜 제공자로 돌리고 나머지 바깥 연결을 막는다. `offline.mjs`는 `test/` 아래에 있어 설치 파일에 없으므로, 설치된 프로그램에서는 이 세 줄이 있어도 서비스가 뜨지 못할 뿐 주소는 바뀌지 않는다.

```
NODE_OPTIONS='--import=file:///D:/CODEX/pi-agent-platform/test/fixtures/subscription/offline.mjs'
FAKE_PROVIDER_URL='http://127.0.0.1:<가짜 제공자 포트>'
GUARD_LOG='<임시 폴더>/guard.log'
```

실제 실행은 `C:\Users\solus\AppData\Local\Temp\mc-sub\20261205-2217\`에서 했다(실행 A = 실행기와 실제 Chrome 창, 실행 B = 데스크탑 개발 앱). 기록은 그 아래 `evidence
otes.md`.

- [x] **Step 1: 준비.** `npm run build:web && npm run build:app-web`. `C:\Users\solus\AppData\Local\Temp\mc-sub\<날짜-시각>\`에 `server\`, `app\`, `evidence\`를 만든다. `node test/fixtures/subscription/fake-provider.mjs <빈 포트>`를 띄운다.
- [x] **Step 2: 서버 설치(실행기).** `single-node.env.example`을 `server\single-node.env`로 복사해 `NFS_ROOT`, `LOG_ROOT`, `RUN_LOG_DIR`, `LOCAL_RUN_DIR`을 `server\` 아래로, `GATEWAY_PORT`와 `AGENT_PORT`를 빈 포트로 적고 위 세 줄을 붙인다. `node tools/single-node.mjs <그 파일>`. 브라우저 도구로 `http://127.0.0.1:<관문 포트>`를 연다(첫 로그인 값은 `tools/single-node.mjs`에서 읽어 여기서만 쓰고 보고에 적지 않는다). 쪽 안에서 누른다:
  1. 관리 > 모델 서버. 구역 "구독 로그인"에 두 줄이 "로그인 안 됨"으로 보인다. 찍는다.
  2. Anthropic **로그인**. 링크 "로그인 페이지 열기"의 `href`가 `https://claude.ai/`로 시작하고 `target="_blank"`인 것만 확인한다(누르지 않는다). `href`의 `state` 값을 읽어 `fake-code#<state>`를 "받은 코드 붙여넣기"에 넣고 **확인**. "로그인했습니다"와 "로그인됨". 찍는다.
  3. OpenAI **로그인**. "이 코드를 입력하세요"와 `FAKE-CODE`가 보이고, 3초 안팎 뒤 "로그인됨"이 된다. 찍는다.
  4. 여기서 `netstat -ano`로 에이전트 서버 pid가 듣는 포트를 받아 적는다(채팅을 열기 전이다. 기록 읽기만으로도 pi가 뜨고 중계기가 열린다). 프로파일 관리에서 `default`의 "사용할 모델"에 두 제공자의 모델이 보인다. Anthropic 모델 하나와 codex 모델 하나를 고르고 Anthropic을 기본으로 저장한다. 찍는다.
  5. 채팅에서 `ping`을 보내 `pong`을 받는다. 모델을 codex 모델로 바꿔 다시 `pong`을 받는다. 찍는다.
  6. 모델 서버 화면에서 Anthropic **로그아웃** → "로그아웃할까요?" **예** → "로그아웃했습니다". 채팅을 Anthropic 모델로 돌려 보내면 "구독 로그인이 필요합니다. 관리자에게 알려 주세요."가 보인다. 찍는다.
- [x] **Step 3: 서버 설치의 증거를 모은다**(`evidence\server\`):
  - 위 화면 여섯 장.
  - `GET <가짜 제공자>/_seen`의 결과: 토큰 요청, `/api.anthropic.com/v1/messages?beta=true`, `/chatgpt.com/backend-api/codex/responses`가 있고 `authorization`이 가짜 제공자가 내준 토큰이다(파일에 적을 때 토큰 값은 앞 16자만 남긴다).
  - `guard.log`(없거나, 있으면 줄 전부).
  - `GET <가짜 제공자>/_secrets`의 문자열마다 `server\` 전체에서 찾은 결과: `nfs\agent\auth\subscriptions.json` 한 곳뿐이어야 한다. 로그아웃 뒤에는 Anthropic 것이 거기에도 없다.
  - 4번에서 적은 것과 5번 뒤의 `netstat -ano`에서 에이전트 서버 pid가 듣는 포트: 전에는 하나, 뒤에는 `127.0.0.1`의 것이 하나 더.
  - `nfs\agent\audit\`의 `subscription_` 줄들.
  - 실행기를 끄고(Ctrl+C) 프로세스가 남지 않은 것을 확인한다.
  - 다르게 한 것: `guard.log`만으로는 가드가 실렸는지 알 수 없어 `offline.mjs`에 서비스마다 한 줄을 남기는 `GUARD_LOADED_LOG`를 더했고, 두 서비스의 pid가 로그인 전에 그 파일에 있는 것을 보았다(`guard.log`는 막힌 연결이 없어 생기지 않았다). 합성 입력을 쓰지 않으므로 Ctrl+C를 보낼 수 없어, 실행기, 관문, 에이전트 서버와 pi 둘을 pid로 끝내고 남은 것이 없는 것을 보았다. 화면은 여섯 장보다 많이 찍었다(잘못된 코드, 취소, 만료됨, 두 제공자 동시 로그인, 다시 로그인 취소, 셸 세션이 읽은 `auth.json`). 감사 로그에는 넷 말고 취소와 코드 제출의 `admin` 줄도 있다.
- [x] **Step 4: 데스크탑 개발 앱.** `single-node.env.example`을 `app\cowork.env`로 복사하고 위 세 줄을 붙인다(앱은 있는 파일에 자기 값 열두 개만 고쳐 쓴다. `desktop/main.mjs:65-70`). `MAGENTA_COWORK_DATA=<app 폴더>`로 `npm --prefix desktop start -- --remote-debugging-port=<빈 포트>`. CDP로 창의 쪽에 붙어 Step 2의 1~6을 같은 순서로 한다(링크는 누르지 않는다). 앱 화면의 색으로 같은 문구가 보이는지 찍는다.
  - 다르게 한 것: 링크를 눌렀다. 주 프로세스를 `--inspect`로 띄워 그 검사기로 `shell.openExternal`을 바꿔 넣고, 부른 주소(`https://claude.ai/oauth/authorize?…`, `https://auth.openai.com/codex/device`)만 적었다. 아무것도 열리지 않았다. 창은 같은 검사기로 `BrowserWindow.close`를 불러 앱의 끄기로 닫았다.
- [x] **Step 5: 앱의 증거를 모은다**(`evidence\app\`): Step 3과 같은 여섯 가지. 여기에 `app\cowork.env`에 앱이 쓴 열두 값이 있고 붙인 세 줄이 남아 있는 것, 창을 닫은 뒤 프로세스가 남지 않은 것을 더한다. `C:\Users\solus\AppData\Local\MagentaCowork`의 수정 시각이 실행 전과 같은지 본다.
- [x] **Step 6: 문서를 최종 코드와 맞춘다.** 이름, 기본값, 오류 문구는 코드에서 찾아 대조한다.
  - `docs/runbook.md`: 1장의 폴더 표(`:356`)와 `auth/` 설명에 `subscriptions.json`. 3장 "모델 서버 등록부"(`:605`) 옆에 구독 로그인(로그인 순서, `subscriptionRefs` 칸, 409와 400의 문구). 8장(`:1127`)에 "pi를 올리면 `npm run test:pi`의 계약 시험을 돌린다"와 "에이전트 서버를 관문보다 먼저 올린다". 13장(`:1616`)에 컨테이너 프로파일에서는 쓸 수 없다는 한 줄. 여러 관문일 때 로그인하는 동안 한 관문에 직접 붙는다는 것. 관문과 에이전트 서버 사이 구간이 보호된 망이어야 한다는 것. 25장(`:3897`)에 데스크탑 앱에서의 로그인.
  - `docs/ops-manual.html`의 2.6, 7.4, 8, 15와 `docs/design-overview.html`: 같은 내용과 채팅 오류 문구 둘(오류 표의 502 줄 옆).
  - (바로잡음) 아래 항목의 "`rev`가 0으로 돌아가 … 새 토큰도 `rev`가 낮아 그 에이전트 서버가 다시 시작될 때까지 무시된다"는 최종 코드와 다르다. `rev`는 `max(이전 + 1, 지금 시각)`(`src/shared/subscription.ts:45`)이라 파일을 지운 뒤의 새 로그인은 지금 시각이 된다. 파일이 없는 동안 넘기는 `{ rev: 0 }`은 무시되어 옛 토큰이 만료까지 남고, 다시 로그인한 값은 관문들의 시계가 다를 때만 그 차이만큼 무시될 수 있다. 주의사항 문서에는 이쪽을 적었다.
  - `docs/subscription-login-cautions.md`: 설계의 "알고 받아들이는 것" 전부. 여기에 구현에서 나온 것을 더한다: 관리자가 `subscriptions.json`을 손으로 지우면 `rev`가 0으로 돌아가 에이전트 서버의 메모리에 있던 토큰이 만료될 때까지 남고, 그 뒤 다시 로그인한 새 토큰도 `rev`가 낮아 그 에이전트 서버가 다시 시작될 때까지 무시된다는 것(파일을 지우지 말고 로그아웃한다), 실제 계정과 실제 컨테이너로는 돌려 보지 않았다는 것, 이 작업에서 "확인 못 함"으로 남은 줄.
  - `desktop/README.md`, `desktop/web/README.md`, `desktop/web/docs/parity.md`: 모델 서버 화면의 새 구역과 프로파일 화면의 변화를 한 줄씩.
  - 설계 문서에 "구현에서 정한 것": 넣는 자리(`adapter.start` 안), 감사 로그의 사건 이름 넷, 가져오는 파일(`dist/providers/*.js`), 시도 결과를 15분 기억하는 것, 이 계획이 더한 문구 셋, 화면의 `chat-error.ts` 통과 규칙.
  - `single-node.env.example`은 고치지 않는다(새 설정이 없다). `AGENTS.md`도 고치지 않는다: `grep -rn "subscription\|model returned no answer" examples`로 예제가 관리 엔드포인트와 그 오류 글을 쓰지 않는 것을 확인하고 결과를 보고에 적는다.
- [ ] **Step 7:** Run: `npm run typecheck && npm test && npm run test:pi`, `git status --short -- examples single-node.env.example AGENTS.md`(비어 있어야 한다). Commit `docs(subscription-login): runbook, ops manual, cautions, real-run evidence noted`.
  - 남은 것: 문서 변경은 작업 트리에 있고 아직 커밋하지 않았다. `git diff 0015091 -- examples`는 비어 있고, `examples/`에서 `subscription`, `model returned no answer`, `구독`, `admin/`을 찾으면 아무것도 없다.

---

## 설계 리뷰가 바꿀 수 있는 곳

이 계획을 쓰는 동안 설계가 2판(`5ea928b`)에서 3판(`aa96db6`)으로 바뀌었다. 아래 네 곳은 그때 바뀐 곳이고, 리뷰가 더 이어지면 다시 바뀌기 쉽다. 각 작업의 Interfaces가 다른 작업이 기대는 전부이므로, 바뀌면 그 작업과 아래에 적은 이웃만 고친다.

| 곳 | 3판에서 정해진 것 | 바뀌면 고칠 작업 |
|---|---|---|
| 넘기는 헤더 | 키 없음, `{ rev }`, 값의 셋. `rev` 비교. 8KiB. 임대를 쥔 뒤에만 반영 | 모양은 작업 1(`Handoff`, `encodeHandoff`, `decodeHandoff`), 만드는 쪽은 작업 5와 7, 받는 쪽은 작업 8(`accept`)과 9(`onOwned`). 헤더 대신 다른 길(예: 본문, 별도 경로)이 되면 작업 7과 9의 `http.ts` 부분만 바뀐다 |
| 갱신 기준(2판의 30분 규칙) | 75분이 남지 않으면 갱신을 시도. 보장이 아니다 | 작업 5의 상수 `REFRESH_BEFORE_MS`와 표, 작업 14의 주의사항 문서 |
| 진행 중 로그인 파일 | 없앴다. 시도는 관문의 메모리에만, 화면은 자기 시도 id로 묻는다 | 작업 4(`SubLogin.status`, `GET`의 `attempt`), 작업 11·12(`afterPoll`). 파일이 돌아오면 작업 4에 저장 한 곳이 더해지고 `AttemptStatus`에 값이 하나 는다 |
| 구조화 | 멈춤이 아니라 프로파일을 열기 전에 돌아간다. 횟수를 올리지 않는다 | 작업 10 하나. `WikiStall`로 돌아가면 `lot.ts:474-485`의 24시간·20번 한도가 걸려 읽은 자리가 넘어가므로, 그때는 그 한도를 구독 오류에서 빼는 변경이 함께 있어야 한다 |
