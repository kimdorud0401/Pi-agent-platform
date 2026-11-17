# 6단계 설계: 사내 메신저 연결

작성일 2026-11-18 · 상위 설계: `2026-11-17-agent-server-design.md` 2장("사내 메신저 연동"), 4장("메신저 연결: 사내 메신저 ↔ REST API 변환. 인증키로 API를 쓰는 이용자일 뿐, 상태 없음").

사용자 지시("끝까지 쭉 밀어봐", 2026-11-18)에 따라 인터뷰 없이 작성자가 정했다. 사내 메신저 종류와 API는 모른다. **SAML과 같은 방식으로, 메신저별 코드를 꽂을 자리만 만들고 실제 메신저 연동은 사용자가 API 자료를 줄 때 붙인다.** **[내 판단]** 표시는 모두 작성자 결정이다.

## 1. 목적과 범위

사람이 메신저 대화방에서 에이전트에게 묻고 답을 받는다. lot을 골라 기준 세션의 복사본과 대화한다(기준 세션을 흐리지 않기 위해, 상위 설계 6장).

- 포함: 독립 서비스 `messenger-bridge`, 메신저 연결부(인터페이스) + 시험용·범용 웹훅 구현 하나, 대화방 → 세션 연결 기록, 명령 몇 개, 운영 문서
- 제외: 특정 사내 메신저 구현, 메신저 사용자별 권한(아래 3장), 파일·이미지 첨부, 카드형 메시지
- 실패로 보는 것: 메신저 쪽에서 위조한 요청으로 에이전트를 부름, 한 메시지가 두 번 처리됨(메신저의 재전송), 서비스 재시작 후 대화방이 엉뚱한 세션과 이어짐

## 2. 접근 방식

| | A. 독립 서비스, 관문 REST 사용 (선택) | B. 관문 안에 메신저 경로 |
|---|---|---|
| 상위 설계 | 4장 그대로 | 관문이 커짐 |
| 권한 | 인증키 하나의 권한 | 관문 내부 권한을 다시 씀 |
| 메신저 장애 영향 | 이 서비스만 | 관문까지 |

**A안** (상위 설계가 정함).

## 3. 권한

**[내 판단]** 서비스는 관리자가 발급한 인증키 하나(`BRIDGE_KEY`)로 관문 REST를 쓴다. 세션 소유자는 그 키의 subject다. 메신저 사용자별 권한은 두지 않는다: 메신저가 누구인지 확실히 알려주는지(서명·사번) 모르기 때문이다. 대신
- 메신저 연결부가 넘겨준 사용자 ID가 `ALLOWED_USERS`(쉼표 목록, 비우면 전원) 안에 있어야 처리한다
- 관문 감사 로그에는 키의 subject만 남으므로, 서비스가 자기 로그에 "메신저 사용자, 대화방, 세션, 시각"을 남긴다
- 키에 `canWriteBaseSession`을 주지 말라고 운영 문서에 적는다(메신저는 복사본만 쓴다)

메신저가 사용자 신원을 서명해 준다는 것이 확인되면, 사용자별 키 또는 관문의 "대리 요청" 기능을 그때 설계한다.

## 4. 메신저 연결부

```ts
interface MessengerAdapter {
  // 메신저 → 서비스. 요청을 검증(서명 등)하고 메시지로 바꾼다. 검증 실패면 null
  parseIncoming(req: { headers: Record<string, string | string[] | undefined>; rawBody: Buffer }): IncomingMessage | null | "ignore";
  // 서비스 → 메신저. 답을 대화방에 보낸다
  send(conversation: string, text: string): Promise<void>;
  // 메신저가 요구하는 즉시 응답(예: 3초 안에 200). 없으면 { status: 200, body: "" }
  ack?(msg: IncomingMessage): { status: number; body: string };
}
type IncomingMessage = { id: string; conversation: string; user: string; text: string };
```

- `id`는 메신저의 메시지 ID(재전송 판별용), `conversation`은 대화방(+스레드) ID
- **[내 판단]** 기본 구현 `webhook`: `POST /messenger/webhook`, 본문 `{"id","conversation","user","text"}` JSON, 헤더 `X-Signature: sha256=<HMAC-SHA256(BRIDGE_WEBHOOK_SECRET, 원본 본문)>`, 시각 헤더 `X-Timestamp`(5분 넘으면 거부, 서명에 포함: `<timestamp>.<본문>`). 답은 `BRIDGE_REPLY_URL`에 같은 방식으로 서명해 `POST {"conversation","text"}`. 사내 메신저에 중계 봇을 둘 수 있으면 이것만으로 쓸 수 있고, 시험용 구현도 겸한다
- 연결부는 `BRIDGE_ADAPTER=webhook`으로 고른다. 사내 메신저 구현은 `src/messenger-bridge/adapters/<이름>.ts`를 더하고 목록에 등록한다
- 알려진 한계: 연결부는 `POST /messenger/<이름>` 하나에서 헤더와 원본 본문만 받고, 즉시 응답은 `ack(msg)`만 정한다. challenge 같은 확인 응답 본문, GET 확인 주소, query string 서명이 필요한 메신저는 `server.ts`도 고쳐야 한다

## 5. 대화 흐름

- 메신저의 요청에는 즉시 응답(ack)하고, 에이전트 호출과 답 보내기는 그 뒤에 한다(메신저는 보통 몇 초 안에 응답을 요구한다)
- 명령 **[내 판단]**
  - `/lot <lotid> [프로파일]`: 그 lot 기준 세션의 복사본을 만들어(없으면 기준 세션부터 만들고) 이 대화방에 연결한다. 프로파일을 빼면 `DEFAULT_PROFILE`
  - `/new [프로파일]`: lot 없는 일반 세션을 만들어 연결한다
  - `/stop`: 진행 중인 답을 중단한다(`abort`)
  - `/where`: 연결된 프로파일·세션·lot을 보여준다
  - `/help`
  - 그 밖의 글: 연결된 세션에 메시지로 보낸다(완료까지 대기, 비스트림). 연결이 없으면 도움말을 보낸다
- 답이 길면 `MAX_REPLY_CHARS`(기본 4000)로 나눠 보낸다
- 오류는 사람이 읽을 문장으로 보낸다(관문의 상태·이유, 503·504는 "잠시 뒤 다시"). 내부 주소·키는 보내지 않는다

## 6. 상태와 중복

상위 설계는 "상태 없음"이지만 대화방 → 세션 연결과 처리한 메시지 ID는 남아야 한다. **[내 판단]** NFS 파일로 둔다(관문·에이전트 서버와 같은 원칙):

- `<nfs>/agent/bridge/conversations/<대화방 ID의 sha256 앞 32자>.json`: `{conversation, profile, session, lot?, updatedAt}`. `writeJson`(임시 파일 + 이름 바꾸기)
- 중복 처리: `<nfs>/agent/bridge/seen/<메시지 ID의 sha256 앞 32자>`를 배타적 생성(`wx`)으로 만든 서비스만 처리한다. 이미 있으면 무시한다. 서비스 여러 대에서도 한 번만 처리된다. **[내 판단]** 7일 지난 파일은 서비스가 하루 한 번 지운다
- 한 대화방에서 답을 기다리는 동안 온 다음 글은 세션 쪽 대기열(1단계 "도착 순서대로 대기")이 순서를 지킨다. 서비스는 따로 줄을 세우지 않는다

## 7. 설정

| 변수 | 뜻 |
|---|---|
| `GATEWAY_URL` | 관문 주소 |
| `BRIDGE_KEY` | 관문 인증키 |
| `NFS_ROOT` | 상태 파일 위치 |
| `PORT` | 기본 8083 |
| `BRIDGE_ADAPTER` | 기본 `webhook` |
| `BRIDGE_WEBHOOK_SECRET` | 32바이트 이상. webhook 연결부 필수 |
| `BRIDGE_REPLY_URL` | webhook 연결부의 답 보낼 주소 |
| `DEFAULT_PROFILE` | `/lot`·`/new`에서 프로파일을 뺄 때 |
| `ALLOWED_USERS` | 비우면 전원 |
| `MAX_REPLY_CHARS` | 기본 4000 |
| `REPLY_TIMEOUT_SEC` | 관문 `timeoutSec`, 기본 600 |

## 8. 시험

- 서명: 맞는 서명 처리, 틀린 서명·오래된 시각·서명 없음 → 401, 에이전트 호출 0건
- 중복: 같은 메시지 ID 두 번 → 한 번만 처리. 서비스 두 개가 같은 ID를 동시에 받아도 한 번
- 명령: `/lot`이 복사본을 만들고 연결, 재시작 후에도 같은 세션으로 이어짐, `/new`, `/where`, `/stop`, 연결 없음 → 도움말
- 오류 문장: 403·404·503·504를 사람이 읽을 글로, 내부 주소 없음
- 긴 답 나누기
- `ALLOWED_USERS` 밖 사용자 무시
- 전체 흐름: 가짜 Pi 로컬 스택(관문 + 에이전트 서버) + 가짜 메신저(답 받는 HTTP 서버)

## 9. 구현자에게 맡기는 것

명령 문구, 도움말 글, 나누기 경계(줄 경계 우선), seen 정리 방식.

## 10. 미확인

- 사내 메신저 종류, 봇 API, 요청 서명 방식, 즉시 응답 시간 제한
- 메신저가 사용자 사번을 믿을 수 있게 주는지(사용자별 권한 여부 결정)
