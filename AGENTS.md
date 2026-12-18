# 프로젝트 지침

## 엔드포인트를 바꾸면 예제도 같이 바꾼다

관문의 공개 엔드포인트(`/v1/*`, `/auth/*`, `/mcp`의 도구)를 더하거나, 없애거나, 경로·요청 본문·응답 본문·스트림 사건·오류 모양을 바꾸면 같은 커밋에서 아래를 함께 고친다. 영향이 없으면 그렇다고 확인만 하고 넘어간다.

| 예제 | 고칠 곳 |
|---|---|
| `examples/agent-api/` | `client.ts`(함수와 `MessageRequest`·`MessageReply`·`AgentEvent`·`ErrorBody` 타입), `chat.ts`, `README.md`의 메시지 JSON 형식 |
| `examples/mcp-client/` | `client.ts`, `ask.ts`, `README.md`의 도구 표 |
| `examples/web-client/` | `agent-web.js`(함수와 `@typedef`), `index.html`, `server.mjs`(넘기는 경로), `README.md` |
| `desktop/web/`(데스크탑 앱의 앱 화면) | `src/api.ts`·`src/sse.ts`와 그 엔드포인트를 쓰는 화면(`src/*.tsx`, `src/admin/*.tsx`), `test/desktop-web/`. 웹 화면(`web/`)을 고쳤다면 같은 곳을 여기서도 고친다(ADR 0006) |

- 리뷰 연결 서비스(`src/review-bridge/`)의 `POST /review`를 바꾸면 `examples/review-actions/`(`review.yml`, `README.md`)도 같은 커밋에서 함께 고친다.
- 테스트: `test/examples/*.test.ts`와 `test/desktop-web/*.test.ts`를 함께 고치고 돌린다(뒤의 것은 `npm --prefix desktop/web ci`가 되어 있어야 루트 `npm test`가 돌린다).
- 운영 안내서(`docs/runbook.md`, `docs/ops-manual.html`)에 그 엔드포인트 설명이 있으면 같이 고친다.
- 세 예제와 앱 화면은 서로 코드를 가져다 쓰지 않고, 앱 화면은 웹 화면(`web/`)도 가져다 쓰지 않는다. 같은 타입이 여러 곳에 있으므로 한 곳만 고치지 않는다.

## 프롬프트 글을 바꾸면 버전을 올린다

플랫폼이 직접 쓰는 고정 프롬프트 글(시스템 지시에 붙이는 묶음, 도구 설명과 규칙, 리뷰 요청 글, 위키 실행의 규칙)을 바꾸면 같은 커밋에서 아래를 한다.

1. `src/shared/prompt-versions.ts`에서 그 글의 버전을 1 올린다.
2. `npm run prompts:record`로 기준선(`tools/prompts/baseline.json`)을 다시 적는다.
3. 그 글을 인용한 문서를 고친다(아래 절).

- 하지 않으면 `test/shared/prompt-fingerprints.test.ts`가 실패하고, 무엇을 할지 한 줄로 알려 준다. `npm run prompts:check`로 먼저 볼 수 있다.
- 새 고정 글을 더하면 `PROMPT_VERSIONS`에 이름을, `tools/prompts/fingerprints.ts`의 `referenceTexts`에 기준 입력으로 만든 글을 더한다. 글이 갈라지는 곳(조건에 따라 달라지는 문장)은 모두 기준 글에 들어가게 한다.
- 버전은 올리기만 한다. 기준선 파일을 손으로 고치지 않는다.

## 변경은 문서와 함께 끝낸다

코드, 설정, 화면, 동작을 바꾸면 그 변경을 병합하기 전에 관련 문서를 최종 코드와 맞춘다. 문서가 맞지 않으면 그 작업은 끝난 것이 아니다.

- 대상: `docs/`의 운영 문서(`runbook.md`, `ops-manual.html`, `design-overview.html`, `profile-session-faq.md`), 그 기능의 설계 문서(`docs/superpowers/specs/`), 주의사항 문서(`docs/*-cautions.md`), `single-node.env.example`, 예제의 `README.md`.
- 기준은 코드다. 문서에 적는 이름, 기본값, 오류 문구, 화면 문구는 코드에서 찾아 대조한다.
- 확인하지 않은 것과 남은 위험은 숨기지 않고 주의사항 문서에 적는다.
- 고칠 문서가 없다고 판단했으면 무엇을 확인했는지 작업 보고에 적는다.

## Agent skills

### Issue tracker

이슈와 스펙은 저장소 안 `.scratch/<기능>/` 폴더에 마크다운 파일로 둔다. `docs/agents/issue-tracker.md`를 본다.

### Triage labels

기본 다섯 가지(`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`)를 이슈 파일의 `Status:` 줄에 적는다. `docs/agents/triage-labels.md`를 본다.

### Domain docs

단일 컨텍스트: 저장소 뿌리의 `GLOSSARY.md`와 `docs/adr/`. `docs/agents/domain.md`를 본다.
