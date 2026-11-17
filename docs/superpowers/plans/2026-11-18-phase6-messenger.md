# 6단계: 사내 메신저 연결 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 독립 서비스 `messenger-bridge`가 서명된 웹훅으로 메신저 글을 받아 관문 REST로 에이전트에게 묻고, 답을 대화방에 돌려준다. 메신저별 코드는 연결부(adapter) 자리에 꽂는다.

**Architecture:** `src/messenger-bridge/` 아래 작은 모듈 다섯 개: 연결부(`adapters/`), 상태 파일(`state.ts`), 글 도우미(`text.ts`), 관문 호출 + 명령 처리(`gateway-client.ts`, `commands.ts`), Fastify 서비스(`server.ts`의 `buildBridge`) + `main.ts`. 요청은 "서명 검증 → 허용 사용자 → 중복 판별(`wx` 파일) → 즉시 응답 → 뒤에서 관문 호출과 답 보내기" 순서로 흐른다. 관문 코드는 한 줄도 바꾸지 않는다(서비스는 인증키를 가진 REST 이용자일 뿐).

**Tech Stack:** TypeScript (Node ≥22.19, 실행 시 타입 제거, import는 `.ts` 확장자), Fastify 5, `node:crypto`, `node:http`/`node:https`, `node --test`. 새 의존성 없음.

**Spec:** `docs/superpowers/specs/2026-11-18-phase6-messenger-design.md` (상위: `2026-11-17-agent-server-design.md` 4장, 6장, 10장)

## Global Constraints

- 새 npm 의존성 없음. `src/gateway/`, `src/agent-server/`, `src/shared/`는 고치지 않는다(읽어 쓰기만: `readJson`/`writeJson`, `assertName`)
- 모든 기존 시험은 단언을 고치지 않고 계속 통과
- 설정 이름과 기본값은 설계 7장 그대로: `GATEWAY_URL`, `BRIDGE_KEY`, `NFS_ROOT`, `PORT`(8083), `BRIDGE_ADAPTER`(`webhook`), `BRIDGE_WEBHOOK_SECRET`(32바이트 이상), `BRIDGE_REPLY_URL`, `DEFAULT_PROFILE`, `ALLOWED_USERS`(비우면 전원), `MAX_REPLY_CHARS`(4000), `REPLY_TIMEOUT_SEC`(600)
- 웹훅 계약: `POST /messenger/webhook`, 본문 `{"id","conversation","user","text"}`, `X-Timestamp`, `X-Signature: sha256=<hex HMAC-SHA256(secret, "<timestamp>.<원본 본문>")>`. 답은 `BRIDGE_REPLY_URL`에 같은 방식으로 서명한 `POST {"conversation","text"}`
- 상태 파일: `<NFS_ROOT>/agent/bridge/conversations/<sha256(대화방 ID) hex 앞 32자>.json` = `{conversation, profile, session, lot?, updatedAt}`(`writeJson`), `<NFS_ROOT>/agent/bridge/seen/<sha256(메시지 ID) hex 앞 32자>`(배타적 생성 `wx`). 7일 지난 seen 파일은 하루 한 번 지운다
- 서명 검증이 **끝난 뒤에만** seen 파일을 만든다. 검증 실패는 401이고 관문 호출 0건, 파일 0개
- 사용자가 친 `lot`·프로파일은 `assertName`을 통과한 뒤에만 관문 주소에 들어간다
- 메신저로 나가는 글과 서비스 로그에 `BRIDGE_KEY`, `BRIDGE_WEBHOOK_SECRET`, `GATEWAY_URL`의 호스트, 예외 메시지 원문이 나오지 않는다. 로그에 메시지 본문을 남기지 않는다
- 서비스는 대화방별 줄을 세우지 않는다(세션 쪽 대기열이 순서를 지킨다). 메신저 사용자별 권한 없음
- 커밋 메시지 끝에 지정된 두 줄(Co-Authored-By, Claude-Session)

## 코드를 읽고 정한 것

1. **관문 경로는 프로파일이 들어간다**: `POST /v1/sessions` 본문 `{profile, lot?, base?, name?}`(200, 세션 정보), `POST /v1/sessions/:profile/:id/copy` 본문 `{}`(200, `{id, kind:"copy", …}`), `POST /v1/sessions/:profile/:id/messages` 본문 `{message, timeoutSec}`(200 `{text, structured?}`; 오류는 `{error}`), `POST /v1/sessions/:profile/:id/abort`(204, 본문 없음). 인증은 `Authorization: Bearer <BRIDGE_KEY>`. 성공 판정은 2xx
2. **기준 세션 ID는 `lot-<lot>`**(상위 설계 6장, `session-manager.ts`). 기준 세션 만들기(`base:true`)는 `canWriteBaseSession`이 없으면 403 `base session needs canWriteBaseSession`
3. **설계 3장과 5장의 충돌**: 5장은 `/lot`이 없는 기준 세션을 만든다고 하고, 3장은 키에 `canWriteBaseSession`을 주지 말라고 한다. → 만들기를 시도하되 403이면 "기준 세션이 아직 없다, 관리자·외부 시스템이 먼저 만들어야 한다"는 글을 보낸다. 운영 권장(권한 없는 키)에서는 기준 세션이 이미 있을 때만 `/lot`이 된다
4. **관문 호출은 `fetch`가 아니라 `node:http`/`node:https`**: 비스트림 메시지 요청은 답이 끝날 때까지 응답 헤더가 오지 않는데 Node의 `fetch`는 헤더를 300초까지만 기다린다(`REPLY_TIMEOUT_SEC` 기본 600). `src/gateway/ops.ts`의 `rawRequest`도 같은 이유로 `node:http`를 쓴다. 답 보내기(`BRIDGE_REPLY_URL`)는 짧은 요청이므로 전역 `fetch` + `AbortSignal.timeout(10_000)`
5. **`X-Timestamp`는 유닉스 초**(10진 정수 문자열). 서비스 시각과 ±300초를 넘으면 거부
6. **서명은 맞는데 본문이 틀린 요청**(JSON 아님, 네 필드가 문자열이 아님, `id`/`conversation`/`user`가 1..200자가 아님, `text`가 1..1,000,000자가 아님)은 `"ignore"`(200, 처리 없음). 메신저가 같은 요청을 계속 재전송하지 않게 하기 위해서다
7. **seen 저장소 오류**(NFS 장애)는 503 `{ "error": "state store unavailable" }`. 메신저가 재전송하면 그때 처리된다
8. **명령은 첫 낱말이 `/lot`, `/new`, `/stop`, `/where`, `/help` 중 하나와 정확히 같을 때만**이다. 그 밖에는 `/`로 시작해도 에이전트에게 보낸다(설계 5장 "그 밖의 글"; `/data/lot-logs/L1/x.log 봐줘` 같은 질문을 삼키지 않기 위해)
9. **답 보내기 실패**는 로그에 남기고 버린다(재시도 없음). 서비스는 죽지 않는다
10. **seen 파일을 만든 뒤 서비스가 죽으면 그 글은 처리되지 않는다**(재전송은 무시됨). 코드로 막지 않고 운영 안내서에 적는다
11. 서비스 주소는 `/messenger/<BRIDGE_ADAPTER 값>`, 상태 확인용 `GET /health` → `{ "ok": true }`

## Review Focus

1. 서명 없는(또는 틀린) 요청이 실제 메시지 ID를 달고 옴 → 401이고 seen 파일이 생기지 않아, 뒤에 온 진짜 요청이 처리된다 (Task 4 시험)
2. `/lot ../../admin`, `/new a/b` → 오류 글, 관문 호출 0건 (Task 3 시험)
3. 관문이 내려가 있음 → "잠시 뒤 다시" 글, 글에 관문 호스트·포트 없음 (Task 3 시험)
4. 기준 세션이 없고 키에 기준 세션 권한이 없음 → `/lot`이 조용히 실패하지 않고 이유를 알리며, 대화방 연결은 바뀌지 않는다 (Task 3 시험)
5. 답 받는 주소가 500을 주거나 내려가 있음 → 서비스는 살아 있고 다음 글을 처리한다 (Task 4 시험)

---

### Task 1: 연결부 — 인터페이스, 목록, `webhook` — **작음 (Haiku)**

**Files:**
- Create: `src/messenger-bridge/adapters/index.ts`, `src/messenger-bridge/adapters/webhook.ts`, `test/messenger-bridge/webhook.test.ts`

**Interfaces:**
- Produces (`adapters/index.ts`):
```ts
export type IncomingMessage = { id: string; conversation: string; user: string; text: string };
export type IncomingRequest = { headers: Record<string, string | string[] | undefined>; rawBody: Buffer };
export interface MessengerAdapter {
  parseIncoming(req: IncomingRequest): IncomingMessage | null | "ignore"; // null = 검증 실패(401)
  send(conversation: string, text: string): Promise<void>;
  ack?(msg: IncomingMessage): { status: number; body: string };
}
export type Env = Record<string, string | undefined>;
export const adapters: Record<string, (env: Env) => MessengerAdapter>;   // { webhook: webhookFromEnv }
export function createAdapter(name: string, env: Env): MessengerAdapter; // 모르는 이름: Error(`unknown BRIDGE_ADAPTER: ${name} (available: ${목록})`)
```
- Produces (`adapters/webhook.ts`, 타입은 `import type`으로 `index.ts`에서):
```ts
export function sign(secret: string, timestamp: string, body: string | Buffer): string; // "sha256=" + hex HMAC-SHA256(secret, `${timestamp}.` + body)
export function webhookAdapter(o: { secret: string; replyUrl: string; now?: () => number; fetch?: typeof fetch }): MessengerAdapter;
export function webhookFromEnv(env: Env): MessengerAdapter;
```
- `parseIncoming`: `x-timestamp`와 `x-signature`가 문자열 하나씩이어야 한다. `x-timestamp`는 `/^\d{1,12}$/`, `|now()/1000 − timestamp| ≤ 300`. 서명 비교는 길이가 같을 때만 `timingSafeEqual`. 하나라도 어긋나면 `null`. 그 뒤 본문 검사("코드를 읽고 정한 것" 6)에 걸리면 `"ignore"`, 아니면 네 필드만 담은 객체
- `send`: `o.fetch ?? fetch`로 `POST replyUrl`, 본문 `JSON.stringify({ conversation, text })`, 헤더 `content-type: application/json`, `x-timestamp`(현재 유닉스 초), `x-signature`(`sign`), `signal: AbortSignal.timeout(10_000)`. 2xx가 아니면 `Error("reply endpoint answered <status>")`(주소를 넣지 않는다)
- `webhookFromEnv`: `BRIDGE_WEBHOOK_SECRET`이 없거나 32바이트 미만 → `Error("BRIDGE_WEBHOOK_SECRET must be at least 32 bytes")`; `BRIDGE_REPLY_URL`이 없거나 `http:`/`https:` URL이 아님 → `Error("BRIDGE_REPLY_URL must be an http(s) URL")`
- `ack`는 구현하지 않는다(기본값 200, 빈 본문을 서비스가 쓴다)

- [ ] **Step 1: 실패하는 시험 작성** — `SECRET = "s".repeat(32)`, `NOW = 1_800_000_000_000`, `a = webhookAdapter({ secret: SECRET, replyUrl: "http://m.example/reply", now: () => NOW, fetch: fake })`, `req(body, ts = "1800000000", sig = sign(SECRET, ts, body))`는 `{ headers: { "x-timestamp": ts, "x-signature": sig }, rawBody: Buffer.from(body) }`, `BODY = JSON.stringify({ id: "m1", conversation: "c1", user: "u1", text: "안녕" })`
  - `"맞는 서명은 메시지를 돌려줌"`: `parseIncoming(req(BODY))` deepEqual `{ id: "m1", conversation: "c1", user: "u1", text: "안녕" }`; 본문에 `extra: 1`이 더 있어도 결과는 네 필드만
  - `"sign의 값"`: `sign("k", "1", "b") === "sha256=" + createHmac("sha256", "k").update("1.b").digest("hex")`
  - `"검증 실패는 null"`: 서명 헤더 없음; 시각 헤더 없음; 다른 비밀값으로 만든 서명; 본문 한 글자 바꿈; 서명 `"sha256=abc"`(길이 다름, 예외 없이 `null`); `ts = "1799999699"`(301초 전); `ts = "1800000301"`; `ts = "abc"`; `x-signature`가 배열. `ts = "1799999700"`(정확히 300초 전)은 통과
  - `"서명은 맞고 본문이 틀리면 ignore"`: `"not json"`; `text`가 `""`; `id`가 숫자; `user` 없음; `conversation`이 201자
  - `"send는 서명한 POST를 보냄"`: `fake`가 받은 주소 === `"http://m.example/reply"`, method `POST`, 본문 parse deepEqual `{ conversation: "c1", text: "답" }`, `x-timestamp === "1800000000"`, `x-signature === sign(SECRET, "1800000000", 본문)`
  - `"send는 2xx가 아니면 던지고 주소를 싣지 않음"`: `fake`가 `new Response("", { status: 500 })` → reject, message에 `"500"`이 있고 `"m.example"`이 없음
  - `"목록"`: `Object.keys(adapters)` deepEqual `["webhook"]`; `createAdapter("kakao", {})` → throws `/unknown BRIDGE_ADAPTER: kakao/`; `createAdapter("webhook", { BRIDGE_WEBHOOK_SECRET: "short", BRIDGE_REPLY_URL: "http://x" })` → throws `/at least 32 bytes/`; 비밀값은 맞고 `BRIDGE_REPLY_URL` 없음 → throws `/BRIDGE_REPLY_URL/`
- [ ] **Step 2:** `node --test test/messenger-bridge/webhook.test.ts` → 실패 확인(모듈 없음)
- [ ] **Step 3: 구현**
- [ ] **Step 4:** 같은 명령 통과, `npm run typecheck`
- [ ] **Step 5: 커밋** `feat(messenger-bridge): adapter interface and signed webhook adapter`

### Task 2: 상태 파일과 글 도우미 — **작음 (Haiku)**

**Files:**
- Create: `src/messenger-bridge/state.ts`, `src/messenger-bridge/text.ts`, `test/messenger-bridge/state.test.ts`, `test/messenger-bridge/text.test.ts`

**Interfaces:**
- Consumes: `readJson`, `writeJson`(`src/shared/json-file.ts`)
- Produces (`state.ts`):
```ts
export type Binding = { conversation: string; profile: string; session: string; lot?: string; updatedAt: string };
export const fileKey: (id: string) => string;   // sha256(id) hex 앞 32자
export type State = {
  getBinding(conversation: string): Promise<Binding | null>;              // 파일 안의 conversation이 다르면 null
  setBinding(b: Omit<Binding, "updatedAt">): Promise<Binding>;            // updatedAt = 현재 ISO 시각, lot이 없으면 키도 없음
  claim(messageId: string): Promise<boolean>;                             // 내가 만들었으면 true, 이미 있으면 false, 그 밖의 오류는 던짐
  sweepSeen(maxAgeMs?: number, now?: number): Promise<number>;            // 기본 7일; mtime이 그보다 오래된 seen 파일을 지우고 지운 수를 돌려줌
};
export function createState(nfsRoot: string): State;   // 폴더: join(nfsRoot, "agent", "bridge", "conversations" | "seen"), 쓸 때 mkdir recursive
```
- `claim`은 `writeFile(file, "", { flag: "wx" })`, `EEXIST`만 `false`. `sweepSeen`은 폴더가 없으면 0, 지우는 중 사라진 파일(`ENOENT`)은 무시
- Produces (`text.ts`):
```ts
export function splitReply(text: string, max: number): string[];
export function errorSentence(status: number, reason?: string): string;   // status 0 = 관문에 닿지 못함
```
- `splitReply` 규칙: 조각마다 길이 ≤ `max`, 이어 붙이면 원문과 같다(다듬지 않는다). 남은 글이 `max`보다 길면 앞 `max`자 안의 마지막 `"\n"` 바로 뒤에서 자르고, 줄바꿈이 없으면 `max`에서 자르되 대리 쌍(surrogate pair) 가운데면 한 글자 앞에서 자른다. `max`는 2 이상(1이면 `RangeError`; 대리 쌍 하나가 들어가야 한다). 빈 글은 `[]`
- `errorSentence` 규칙(문구는 구현자가 정하되 다음은 반드시): 모든 글이 `"오류"`로 시작. `0` → `"잠시 뒤 다시"` 포함, `reason` 무시. `503`·`504` → `"잠시 뒤 다시"` 포함. `401` → `"관리자"` 포함(연결 서비스의 키 문제), `reason` 무시. `403` → `"권한"` 포함. `404` → `"/lot"`과 `"/new"` 포함(세션이 없으니 다시 연결). 그 밖 → 상태 번호 포함. `0`·`401`이 아니면 `reason`이 있을 때 괄호 안에 붙인다. `reason`은 200자로 자른다

- [ ] **Step 1: 실패하는 시험 작성** (`mkdtempSync` 임시 폴더, `after`에서 삭제)
  - `state.test.ts`
    - `"연결을 쓰고 다시 읽음, 새 State에서도 같음"`: `setBinding({ conversation: "room/1", profile: "p1", session: "s1", lot: "L1" })` → `createState(같은 루트).getBinding("room/1")`이 같은 값이고 `updatedAt`이 ISO 문자열; 파일 경로 === `join(root, "agent/bridge/conversations", fileKey("room/1") + ".json")`; `fileKey("room/1")`은 `/^[0-9a-f]{32}$/`
    - `"lot 없는 연결에는 lot 키가 없음"`, `"없는 대화방은 null"`, `"다시 쓰면 덮어씀"`(session `s2`)
    - `"파일 안의 대화방이 다르면 null"`: `fileKey("a")` 파일에 `conversation: "b"`를 직접 써 두고 `getBinding("a") === null`
    - `"claim은 한 번만 true"`: `claim("m1") === true`, 다시 `false`, `claim("m2") === true`
    - `"State 둘이 동시에 claim해도 하나만 true"`: 같은 루트의 State 두 개로 `Promise.all` 20개(각 10) 같은 ID → `true`가 정확히 1개
    - `"sweepSeen은 오래된 것만 지움"`: `claim("old")`, `claim("new")` 뒤 `utimesSync`로 `old`를 8일 전으로 → `sweepSeen() === 1`, `claim("old") === true`, `claim("new") === false`; 빈 루트에서 `sweepSeen() === 0`
  - `text.test.ts`
    - `"짧은 글은 그대로"`: `splitReply("abc", 10)` deepEqual `["abc"]`; `splitReply("", 10)` deepEqual `[]`
    - `"줄 경계에서 나눔"`: `splitReply("aaa\nbbb\nccc", 8)` deepEqual `["aaa\nbbb\n", "ccc"]`
    - `"줄바꿈이 없으면 max에서 자름"`: `splitReply("abcdefghij", 4)` deepEqual `["abcd", "efgh", "ij"]`
    - `"대리 쌍을 쪼개지 않음"`: `splitReply("ab😀cd", 3)`의 모든 조각이 `isWellFormed()`이고 길이 ≤ 3, 이으면 원문
    - `"임의의 글"`: 줄 길이가 섞인 5,000자 글, `max` 4000·100·2에서 모든 조각 ≤ `max`, 이으면 원문; `splitReply("a", 1)` → throws `RangeError`
    - `"errorSentence"`: 위 규칙을 상태 `0, 401, 403, 404, 409, 503, 504`에 대해 각각 단언; `errorSentence(403, "forbidden")`에 `"forbidden"` 포함; `errorSentence(0, "connect ECONNREFUSED 10.1.2.3:8080")`에 `"10.1.2.3"` 없음; `errorSentence(401, "x")`에 `"x"` 없음
- [ ] **Step 2:** `node --test test/messenger-bridge/state.test.ts test/messenger-bridge/text.test.ts` → 실패 확인
- [ ] **Step 3: 구현**
- [ ] **Step 4:** 같은 명령 통과, `npm run typecheck`
- [ ] **Step 5: 커밋** `feat(messenger-bridge): conversation bindings, seen files, reply splitting`

### Task 3: 관문 호출과 명령 처리 — **중간 (Sonnet)**

**Files:**
- Create: `src/messenger-bridge/gateway-client.ts`, `src/messenger-bridge/commands.ts`, `test/messenger-bridge/commands.test.ts`

**Interfaces:**
- Consumes: `State`, `createState`(Task 2), `errorSentence`(Task 2), `IncomingMessage`(Task 1), `assertName`(`src/shared/names.ts`). 시험은 `test/gateway/env.ts`의 `mkEnv`, `freePort`
- Produces (`gateway-client.ts`):
```ts
export type GwResult = { status: number; body: any };   // status 0 = 연결 실패 또는 시간 초과. 던지지 않는다
export type Gw = (method: string, path: string, body?: unknown, timeoutMs?: number) => Promise<GwResult>;
export function gatewayClient(o: { url: string; key: string }): Gw;
```
  - `url`의 프로토콜에 따라 `node:http` 또는 `node:https`의 `request`. 헤더 `authorization: Bearer <key>`, 본문이 있으면 `content-type: application/json` + `content-length`. `timeoutMs` 기본 30,000(소켓 유휴 시간 제한, 넘으면 요청을 끊고 `status 0`). 응답 본문은 JSON이면 parse한 값, 비었거나 JSON이 아니면 `undefined`
- Produces (`commands.ts`):
```ts
export type HandlerDeps = { gw: Gw; state: State; defaultProfile?: string; replyTimeoutSec: number };
export type Handled = { text: string; profile?: string; session?: string };   // profile·session은 서비스 로그용
export const HELP: string;   // 명령 다섯 개(/lot, /new, /stop, /where, /help)를 한 줄씩 설명
export function createHandler(d: HandlerDeps): (msg: IncomingMessage) => Promise<Handled>;
```
- 해석: `msg.text.trim()`을 공백으로 나눈 첫 낱말이 다섯 명령 중 하나와 정확히 같으면 명령. 그 밖은(`/`로 시작해도) 글 전체(다듬지 않은 `msg.text`)를 메시지로 보낸다. 공백만 있는 글은 연결과 상관없이 도움말(`HELP`)을 보내고 관문에 닿지 않는다(`commands.ts` 첫 줄)
- 복사 호출(①)의 `timeoutMs`는 메시지와 같은 `(replyTimeoutSec + 30) * 1000`(복사는 기준 세션의 진행 중인 요청이 끝난 뒤에 수행되므로 오래 걸릴 수 있고, 일찍 끊으면 주인 없는 복사본이 남는다)
- 이름 검사: `/lot`의 `<lot>`은 `assertName("lot", …)`, 프로파일은 `assertName("profile", …)`. 걸리면 `"오류"`로 시작하고 `"이름"`이 든 글, 관문 호출 없음. 프로파일을 뺐고 `defaultProfile`도 없으면 `"프로파일"`이 든 글, 관문 호출 없음
- 명령별 동작:

| 입력 | 관문 호출 | 답 |
|---|---|---|
| `/lot <lot> [프로파일]` | ① `POST /v1/sessions/<프로파일>/lot-<lot>/copy` `{}` → 404면 ② `POST /v1/sessions` `{profile, lot, base: true}` → 2xx면 ①을 한 번 더 | ① 2xx: `setBinding({conversation, profile, session: body.id, lot})`, 글에 lot·프로파일·세션 ID. ②가 403: `"기준 세션"`과 `"관리자"`가 든 글(연결은 그대로). 그 밖의 실패: `errorSentence(status, body?.error)` |
| `/lot` (인자 없음) | 없음 | `HELP` |
| `/new [프로파일]` | `POST /v1/sessions` `{profile}` | 2xx: `setBinding({conversation, profile, session: body.id})`(lot 없음), 글에 프로파일·세션 ID |
| `/stop` | `POST /v1/sessions/<p>/<id>/abort` | 2xx: `"중단"`이 든 글. 연결 없음: `HELP` |
| `/where` | 없음 | 프로파일·세션 ID·lot(있으면). 연결 없음: `"연결된 세션이 없습니다"` + `HELP` |
| `/help` | 없음 | `HELP` |
| 그 밖의 글 | `POST /v1/sessions/<p>/<id>/messages` `{message, timeoutSec: replyTimeoutSec}`, `timeoutMs = (replyTimeoutSec + 30) * 1000` | 200: `body.text`(빈 문자열이면 `"(빈 답)"`). 연결 없음: `HELP`. 실패: `errorSentence` |

- 실패한 `/lot`·`/new`는 기존 연결을 바꾸지 않는다. `Handled.profile`·`session`은 연결이 있을 때(또는 새로 만들었을 때) 채운다
- `reason`으로 넘기는 것은 `body.error`가 문자열일 때뿐

- [ ] **Step 1: 실패하는 시험 작성** — 도우미: `e = await mkEnv({ maxActive: [5] })`, `gwUrl = "http://127.0.0.1:" + e.port`, `mk(key = e.k.alice, over = {})`는 임시 폴더의 `createState`와 호출을 세는 `gw` 포장(`calls` 배열에 `method + " " + path`)으로 `createHandler({ gw, state, defaultProfile: "p1", replyTimeoutSec: 30, ...over })`를 만들어 `{ h, state, calls }`를 돌려줌. `say(h, text, conversation = "c1")`는 `h({ id: randomUUID(), conversation, user: "u1", text })`. `base(lot)`는 `e.call("POST", "/v1/sessions", e.k.writer, { profile: "p1", lot, base: true })`. alice 키는 `p1`만 쓰고 기준 세션 권한이 없다
  - `"/lot은 복사본을 만들어 연결하고 글을 보내면 답이 옴"`: `base("L1")` 뒤 `say(h, "/lot L1")` → `state.getBinding("c1")`이 `{ profile: "p1", lot: "L1" }`를 담고 `session !== "lot-L1"`; `e.call("GET", "/v1/sessions?profile=p1&lot=L1", e.k.alice)`에 그 세션이 `kind: "copy"`, `source: "lot-L1"`, `owner: "alice"`; `say(h, "hello")` → `text === "echo: hello"`, `Handled.session`이 그 ID
  - `"재시작 뒤에도 같은 세션"`: 같은 state 폴더로 `createState`·`createHandler`를 새로 만들어 `say(h2, "again")` → `"echo: again"`, 호출 경로에 앞 시험과 같은 세션 ID
  - `"대화방마다 연결이 다름"`: `c2`에서 `say("hi")` → `HELP`, `calls`에 메시지 호출 없음
  - `"/lot에 프로파일을 주면 그 프로파일"`: admin 키 핸들러로 `/lot L2 p2`(admin은 기준 세션을 만들 수 있음) → 연결의 `profile === "p2"`, `lot === "L2"`
  - `"기준 세션이 없고 권한도 없으면 이유를 알리고 연결은 그대로"`: 먼저 `/new`로 연결한 뒤 `/lot NOPE` → 글에 `"기준 세션"`·`"관리자"`, `getBinding`이 `/new` 때와 같음
  - `"/new"`: 연결에 `lot` 키 없음, 이어서 `say("x")` → `"echo: x"`; `/new p2`(alice) → `"권한"`이 든 글, 연결 그대로
  - `"/where"`: 연결 전 → `"연결된 세션이 없습니다"` 포함; `/lot L1` 뒤 → 글에 `"p1"`, 세션 ID, `"L1"`
  - `"/stop"`: 연결 전 → `HELP`; `replyTimeoutSec: 20` 핸들러에서 `const p = say(h, "__hang__")`를 기다리지 않고, `p`가 끝날 때까지 300 ms마다 `say(h, "/stop")`을 되풀이(실행이 시작되기 전의 중단은 효과가 없을 수 있다) → 매번 `"중단"` 포함, `p`가 5초 안에 끝남
  - `"/help는 도움말, 명령이 아닌 /글은 에이전트에게"`: `/help` → `text === HELP`, `calls` 비어 있음; `HELP`에 `"/lot"`, `"/new"`, `"/stop"`, `"/where"` 포함; 연결된 대화방에서 `say("/data/x.log 봐줘")` → `"echo: /data/x.log 봐줘"`, `say("/lots")` → `"echo: /lots"`
  - `"나쁜 이름은 관문에 닿지 않음"`: `/lot ../../admin`, `/lot L1 a/b`, `/new ..`, `/lot ` + `"x".repeat(65)` → 모두 `/^오류/`, `calls.length === 0`, `e.hitCount()` 그대로
  - `"기본 프로파일이 없으면 프로파일을 요구"`: `mk(e.k.alice, { defaultProfile: undefined })`로 `/new` → `"프로파일"` 포함, `calls` 비어 있음
  - `"오류 글"`: 연결된 세션을 `e.call("DELETE", …, e.k.admin)`으로 지운 뒤 `say("hi")` → `"/lot"` 포함(404); `mkEnv({ maxActive: [] })`의 관문으로 `/new` → `"잠시 뒤 다시"`(503); `replyTimeoutSec: 1`로 `say("__hang__")` → `"잠시 뒤 다시"`(504); 틀린 키(`"ak_bad"`)로 `/new` → `"관리자"`(401); 닫힌 포트(`freePort()`)의 `gatewayClient`로 `/new` → `"잠시 뒤 다시"`이고 글에 `"127.0.0.1"`과 그 포트 번호가 없음
  - `"gatewayClient"`: 정상 관문에 `gw("GET", "/v1/profiles")` → `{ status: 200, body: [{ name: "p1", … }] }`; abort의 204는 `{ status: 204, body: undefined }`; 닫힌 포트 → `{ status: 0, body: undefined }`(예외 없음); 응답 없이 연결만 잡고 있는 `net` 서버에 `timeoutMs: 200` → 1초 안에 `status 0`
- [ ] **Step 2:** `node --test test/messenger-bridge/commands.test.ts` → 실패 확인
- [ ] **Step 3: 구현**
- [ ] **Step 4:** 같은 명령 통과, `npm run typecheck`
- [ ] **Step 5: 커밋** `feat(messenger-bridge): gateway client and chat commands`

### Task 4: 서비스 `buildBridge` — 서명, 중복, 즉시 응답, 전체 흐름 — **큼 (Sonnet, 검토 Opus)**

**Files:**
- Create: `src/messenger-bridge/server.ts`, `test/messenger-bridge/env.ts`, `test/messenger-bridge/server.test.ts`

**Interfaces:**
- Consumes: `MessengerAdapter`, `webhookAdapter`, `sign`(Task 1); `createState`, `fileKey`, `splitReply`, `errorSentence`(Task 2); `gatewayClient`, `createHandler`(Task 3)
- Produces (`server.ts`):
```ts
export type BridgeConfig = {
  nfsRoot: string; gatewayUrl: string; bridgeKey: string;
  adapterName: string; adapter: MessengerAdapter;
  defaultProfile?: string; allowedUsers: string[];   // 빈 배열 = 전원
  maxReplyChars: number; replyTimeoutSec: number; logger?: boolean;
};
export function buildBridge(cfg: BridgeConfig): { app: FastifyInstance; idle(): Promise<void> };   // idle: 뒤에서 도는 처리가 모두 끝나면 resolve
```
- Fastify: `bodyLimit: 1_100_000`, `removeAllContentTypeParsers()` 뒤 `addContentTypeParser("*", { parseAs: "buffer" }, …)`로 원본 바이트를 그대로 받는다(JSON 파싱은 연결부가 한다). 요청 로그는 끈다(관문과 같은 `LogController`)
- `POST /messenger/<adapterName>` 처리 순서(순서가 요구사항이다):
  1. `adapter.parseIncoming({ headers, rawBody: req.body ?? Buffer.alloc(0) })`(본문 없는 POST도 500이 아니라 401) → `null`: 401 `{ "error": "unauthorized" }`; `"ignore"`: 200 빈 본문
  2. `allowedUsers`가 비어 있지 않고 `msg.user`가 없으면: `app.log.info({ user, conversation }, "user not allowed")`, ack로 응답, 끝(seen 파일을 만들지 않는다)
  3. `state.claim(msg.id)` → 던지면 503 `{ "error": "state store unavailable" }`; `false`면 ack로 응답, 끝
  4. ack(`adapter.ack?.(msg) ?? { status: 200, body: "" }`)로 응답한 뒤, 기다리지 않고 뒤에서: `handler(msg)` → `splitReply(text, maxReplyChars)`의 조각을 순서대로 `adapter.send(conversation, 조각)` → `app.log.info({ user, conversation, profile, session, ms }, "message")`
- 뒤 처리의 예외: `handler`가 던지면 `app.log.error({ err: message })` 뒤 `errorSentence(500)`을 보낸다. `send`가 던지면 `app.log.error`에 남기고 남은 조각을 버린다. 어느 쪽도 프로세스를 죽이지 않는다(잡히지 않은 거부 없음)
- `GET /health` → 200 `{ "ok": true }`
- seen 정리: `onReady`에서 `state.sweepSeen()` 한 번 + 24시간마다(`setInterval(...).unref()`), 실패는 로그만. `onClose`에서 타이머를 지우고 `idle()`을 기다린다
- Produces (`test/messenger-bridge/env.ts`, 시험 도우미):
```ts
export const SECRET: string;                                   // 32자
export async function fakeMessenger(mode?: "ok" | "500"): Promise<{ url: string; got: { conversation: string; text: string }[]; signed: boolean[] }>; // 받은 답과 서명 검증 결과를 모음
export async function mkBridge(o: { gatewayUrl: string; bridgeKey: string; nfsRoot: string; replyUrl: string } & Partial<BridgeConfig>): Promise<{ port: number; app: FastifyInstance; idle(): Promise<void> }>; // webhookAdapter + buildBridge + listen(127.0.0.1:0), after에서 close
export function post(port: number, msg: object | string, o?: { secret?: string; ts?: string; sig?: string | null }): Promise<{ status: number; text: string }>; // 기본은 현재 시각으로 올바르게 서명, sig: null이면 서명 헤더 없음
export const waitFor: (cond: () => boolean, ms?: number) => Promise<void>;   // 기본 5000, 넘으면 실패
```

- [ ] **Step 1: 실패하는 시험 작성** — 공통: `e = await mkEnv({ maxActive: [5] })`, writer로 기준 세션 `L1`, `m = await fakeMessenger()`, `b = await mkBridge({ gatewayUrl, bridgeKey: e.k.alice, nfsRoot: e.nfsRoot, replyUrl: m.url, defaultProfile: "p1", maxReplyChars: 4000, replyTimeoutSec: 30, allowedUsers: [] })`. `seenFile(id) = join(e.nfsRoot, "agent/bridge/seen", fileKey(id))`
  - `"전체 흐름: /lot → 질문 → 답"`: `post({ id: "a1", conversation: "c1", user: "u1", text: "/lot L1" })` → 200; `waitFor(m.got.length === 1)`; `post({ id: "a2", …, text: "hello" })` → `m.got[1]` deepEqual `{ conversation: "c1", text: "echo: hello" }`; `m.signed`가 모두 `true`
  - `"틀린 서명·오래된 시각·서명 없음은 401이고 아무 일도 없음"`: `secret: "x".repeat(32)`, `ts`를 301초 전으로, `sig: null` 각각 → 401 `{"error":"unauthorized"}`; `b.idle()` 뒤 `e.hitCount()` 그대로, `m.got` 길이 그대로, `existsSync(seenFile(그 id)) === false`
  - `"위조 요청이 메시지 ID를 태우지 못함"`: id `"f1"`을 서명 없이 → 401; 같은 id를 올바른 서명으로 → 200이고 답이 온다
  - `"같은 메시지 ID는 한 번만"`: 같은 본문(id `"d1"`, text `"once"`)을 두 번 → 둘 다 200, `idle()` 뒤 `"echo: once"`가 정확히 1개
  - `"서비스 둘이 같은 ID를 동시에 받아도 한 번"`: 같은 `nfsRoot`로 `mkBridge`를 하나 더, `Promise.all`로 두 포트에 같은 본문(id `"d2"`) → 둘 다 200, 두 서비스 `idle()` 뒤 답 1개
  - `"재시작 뒤에도 같은 세션"`: `/lot L1` 뒤 `b.app.close()`, 같은 `nfsRoot`로 새 `mkBridge`, 글을 보냄 → 답이 오고, `e.call("GET", "/v1/sessions/p1/<연결의 session>/messages", e.k.alice)`의 이력에 그 글이 있음
  - `"허용되지 않은 사용자는 무시"`: `allowedUsers: ["u1"]`인 서비스에 `user: "u2"` → 200, `idle()` 뒤 답 없음·`hitCount` 그대로·seen 파일 없음; `user: "u1"`은 답이 옴
  - `"즉시 응답"`: 연결된 대화방에 `text: "__hang__"`(서비스 `replyTimeoutSec: 2`) → `post`가 1초 안에 200으로 돌아오고, 그 뒤 `waitFor`로 `"잠시 뒤 다시"`가 든 답 도착
  - `"긴 답은 나눠 보냄"`: `maxReplyChars: 10`인 서비스에 `text: "0123456789abcdefghij"` → 답 조각이 모두 ≤ 10자, 순서대로 이으면 `"echo: 0123456789abcdefghij"`
  - `"연결이 없으면 도움말"`: 새 대화방에서 `text: "hi"` → 답 === `HELP`
  - `"답 받는 쪽이 500이어도 서비스는 살아 있음"`: `fakeMessenger("500")`을 `replyUrl`로 한 서비스에 글 둘(id 다름) → 둘 다 200, `idle()`이 resolve, 이어서 `GET /health` → 200 `{"ok":true}`
  - `"seen 저장소 오류는 503"`: `nfsRoot`를 **파일**의 경로로 준 서비스(폴더를 만들 수 없음)에 올바른 요청 → 503 `{"error":"state store unavailable"}`
  - `"로그에 본문·키가 없음"`: `(b.app.log as any).info = (o) => lines.push(o)`로 모은 뒤 `text: "SECRET-BODY-123"`을 보냄 → `"message"` 줄에 `user: "u1"`, `conversation: "c1"`, `profile: "p1"`, `session`; `JSON.stringify(lines)`에 `SECRET-BODY-123`, alice 키 원문, `SECRET`이 없음
  - `"다른 경로와 본문 크기"`: `POST /messenger/other` → 404; 1.2 MB 본문 → 413; 본문도 헤더도 없는 `POST /messenger/webhook` → 401
- [ ] **Step 2:** `node --test test/messenger-bridge/server.test.ts` → 실패 확인
- [ ] **Step 3: 구현**
- [ ] **Step 4:** `npm test`, `npm run typecheck`
- [ ] **Step 5: 커밋** `feat(messenger-bridge): HTTP service with signature check, dedupe and async replies`

### Task 5: `main.ts`, 실행 스크립트, 운영 안내서 — **작음 (Haiku)**

**Files:**
- Create: `src/messenger-bridge/main.ts`, `test/messenger-bridge/main.test.ts`
- Modify: `package.json`(scripts에 `"start:messenger-bridge": "node src/messenger-bridge/main.ts"`), `docs/runbook.md`(끝에 새 장)

**Interfaces:**
- Consumes: `buildBridge`, `BridgeConfig`(Task 4), `createAdapter`(Task 1), `assertName`
- `main.ts`(`src/gateway/main.ts`와 같은 모양: `die`, `need`, SIGTERM/SIGINT 종료, 두 번째 신호는 즉시 종료):
  - 필수 `GATEWAY_URL`(`http:`/`https:` URL), `BRIDGE_KEY`, `NFS_ROOT` — 빠지면 `missing required environment variables: …`, 종료 코드 1
  - `PORT` 기본 8083(1..65535 정수), `MAX_REPLY_CHARS` 기본 4000(2 이상 정수), `REPLY_TIMEOUT_SEC` 기본 600(1..3600 정수) — 어긋나면 `invalid <이름>: <값>`
  - `DEFAULT_PROFILE`이 있으면 `assertName("profile", …)`, 실패 시 `invalid DEFAULT_PROFILE`
  - `ALLOWED_USERS`는 쉼표로 나눠 다듬고 빈 항목 제거
  - `createAdapter(env.BRIDGE_ADAPTER ?? "webhook", env)`가 던지면 그 메시지로 `die`
  - `buildBridge({ …, logger: true })` → `app.listen({ port, host: "0.0.0.0" })`

- [ ] **Step 1: 실패하는 시험 작성** — `main.test.ts`, `run(env)`는 `spawnSync(process.execPath, ["src/messenger-bridge/main.ts"], { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env }, encoding: "utf8", timeout: 10_000 })`. `OK = { GATEWAY_URL: "http://127.0.0.1:1", BRIDGE_KEY: "k", NFS_ROOT: <임시 폴더>, BRIDGE_WEBHOOK_SECRET: "s".repeat(32), BRIDGE_REPLY_URL: "http://127.0.0.1:1/r" }`
  - `"필수 변수가 빠지면 이름을 알리고 종료"`: `run({})` → `status 1`, stderr에 `GATEWAY_URL`, `BRIDGE_KEY`, `NFS_ROOT`
  - `"짧은 비밀값"`: `{ ...OK, BRIDGE_WEBHOOK_SECRET: "short" }` → `status 1`, stderr `/at least 32 bytes/`
  - `"모르는 연결부"`: `{ ...OK, BRIDGE_ADAPTER: "kakao" }` → `status 1`, stderr `/unknown BRIDGE_ADAPTER: kakao/`
  - `"잘못된 숫자와 프로파일"`: `PORT: "0"`, `MAX_REPLY_CHARS: "1"`, `REPLY_TIMEOUT_SEC: "4000"`, `DEFAULT_PROFILE: "../x"` 각각 `status 1`이고 stderr에 그 변수 이름
  - `"정상 기동"`: `spawn`으로 `{ ...OK, PORT: <freePort> }` 기동 → `GET /health`가 5초 안에 200 → `kill()` 뒤 프로세스 종료 확인
- [ ] **Step 2:** `node --test test/messenger-bridge/main.test.ts` → 실패 확인
- [ ] **Step 3: 구현** — `main.ts`, `package.json` 스크립트
- [ ] **Step 4: 운영 안내서** — `docs/runbook.md` 끝에 **현재 마지막 장 번호 + 1**로 `## <번호>. 사내 메신저 연결 (6단계)`(다른 작업이 장을 더했을 수 있으니 번호를 파일에서 확인한다):
  - 무엇인가: 관문과 별도 프로세스, 관문 REST를 인증키 하나로 쓰는 이용자. 실행 `npm run start:messenger-bridge`(또는 `node src/messenger-bridge/main.ts`), 여러 대를 띄워도 된다(같은 `NFS_ROOT`)
  - 환경변수 표(설계 7장 11개: 변수, 필수, 기본, 설명)
  - 키 발급: `issue-key --subject messenger-bridge --profiles <프로파일,…>`. `--base`·`--admin`을 주지 않는다. 그래서 `/lot`은 기준 세션이 이미 있는 lot에서만 된다(없으면 안내 글이 간다). 세션 소유자와 관문 감사 로그의 subject는 이 키의 subject 하나이고, 메신저 사용자·대화방·세션은 이 서비스의 로그(`"message"` 줄)에 남는다
  - 웹훅 계약: 받는 주소 `POST <서비스>/messenger/webhook`, 본문 네 필드, `X-Timestamp`(유닉스 초, ±5분), `X-Signature: sha256=<hex>`(서명 대상 `<timestamp>.<원본 본문>`); 답은 `BRIDGE_REPLY_URL`로 같은 서명의 `POST {"conversation","text"}`. 응답 코드: 200(받음·무시·중복), 401(서명), 503(상태 저장소, 재전송하면 처리됨). 서명 예시 한 줄(`openssl dgst -sha256 -hmac` 또는 `node -e`)
  - 명령 표: `/lot <lot> [프로파일]`, `/new [프로파일]`, `/stop`, `/where`, `/help`, 그 밖의 글
  - 상태 파일 위치(`<NFS>/agent/bridge/conversations`, `seen`), 서비스 계정에 쓰기 권한 필요, seen은 7일 뒤 자동 삭제. 대화방 연결을 끊으려면 해당 `conversations/*.json`을 지운다
  - 알아 둘 것: 답은 완료 후 한꺼번에 온다(`REPLY_TIMEOUT_SEC`까지); 답 보내기가 실패하면 재시도하지 않고 로그에만 남는다; 글을 받은 직후 서비스가 죽으면 그 글은 처리되지 않고 재전송도 무시된다(사용자가 다시 보내야 한다); 복사본 세션은 자동 삭제되지 않는다(`/lot`을 할 때마다 하나씩 생김 — 관리자 화면에서 정리)
  - 사내 메신저 연결부 추가: `src/messenger-bridge/adapters/<이름>.ts`에 `MessengerAdapter`를 구현하고 `adapters/index.ts`의 `adapters`에 등록, `BRIDGE_ADAPTER=<이름>`. 받는 주소는 `/messenger/<이름>`
  - 로컬 확인: `node tools/bench/local-stack.mjs`가 출력한 `url`·`key`·`profile`로 서비스를 띄우고 서명한 요청 하나를 보내 답 받는 주소에 글이 오는지 본다(명령을 실제로 돌려 본 것만 적는다)
- [ ] **Step 5:** `npm test`, `npm run typecheck`
- [ ] **Step 6: 커밋** `feat(messenger-bridge): entry point and npm script; docs: phase 6 runbook`
