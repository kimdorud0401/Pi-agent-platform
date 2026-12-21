# 문서 전수 점검: 확인한 범위와 확인하지 못한 것

2026-12-19에 `docs/`의 운영 문서를 코드(main `da48a28`)와 대조했습니다. 이 문서는 그 점검이 어디까지 봤고 무엇을 남겼는지 적습니다. 고친 내용은 그 커밋의 변경분에 있습니다.

## 점검한 방법

- 문서의 이름, 기본값, 범위, 한도, 경로, 명령, 엔드포인트, 오류·로그·화면 문구를 코드에서 찾아 비교했습니다.
- 코드를 읽어 확인한 불일치만 고쳤습니다. 의심스럽지만 확인하지 못한 것은 고치지 않고 아래에 적었습니다.
- 시험은 돌리지 않았습니다(문서만 바뀌었습니다). 실제 Pi, 실제 모델, 브라우저, NFS, 컨테이너로 확인한 것은 없습니다.

## 점검한 문서

| 문서 | 범위 | 고친 곳 |
|---|---|---|
| `runbook.md` | 전체(1~25장) | 10 |
| `ops-manual.html` | 0~15장 | 20 |
| `design-overview.html` | 글, 표, 그림 설명과 그림 안 글자 | 28 |
| `examples-guide.md` | 전체 | 16 |
| `subscription-login-cautions.md` | 전체 | 12 |
| `extension-library-cautions.md`, `skill-library-cautions.md`, `guide-code-review.md`, `guide-extensions.md` | 전체 | 각 2 |
| `profile-session-faq.md` | 전체 | 1 |
| 나머지 주의사항 문서 16개, `guide-skills.md`, `guide-mcp.md`, 예제 `README.md` 4개, `single-node.env.example` | 전체 | 0 (어긋난 곳을 찾지 못함) |
| `GLOSSARY.md`, `docs/adr/`, `docs/agents/` | 읽고 표본만 대조 | 0 |

## 점검하지 않은 것

- 설계 문서(`docs/superpowers/specs/`), 계획 문서(`docs/superpowers/plans/`), 개선 목록(`docs/improve*.md`), `opencode-migration-review.md`, `log-eval-sample.md`, `risk-review-availability.md`. 작성 당시의 기록으로 보고 대조하지 않았습니다.
- 날짜가 붙은 확인 기록, 잰 값, 시험 수, 개정 이력.
- 코드로 확인할 수 없는 것: `setfacl`·`systemd`·`nginx`·`podman`·PowerShell 명령과 그 결과, MCP SDK의 기본값. Pi 패키지 안쪽의 동작은 첫 점검 때 보지 못했고, 2026-12-21에 스킬 읽기 한 가지만 대조했습니다.
- 여러 단계에 걸친 동작 설명 가운데 일부는 상수와 문구만 대조하고 흐름은 따라가지 않았습니다: 예약의 깨움 규칙, 코드 저장소 받아 오기와 정리, 확인 카드의 시간 순서, 모델 바꾸기, 스트림 다시 붙기, 세션 보관 판단.
- HTML 두 문서의 아주 긴 표 칸 몇 곳은 끝까지 읽지 못했습니다(운영 매뉴얼 13.4절의 예약·확장 설치·환경 변수 줄, 12.2절의 구독 502 줄, 14장의 주의 문단 일부).
- HTML은 브라우저로 열어 보지 않았습니다.

## 남겼던 항목을 다시 확인한 결과 (2026-12-21)

첫 점검에서 "어긋나 보이지만 고치지 않은 것"으로 남긴 항목을 코드(main `989ee8c`)로 하나씩 다시 확인했습니다. Pi 안쪽을 인용한 주장은 `npm run setup:pi`로 고정 버전(1.8.0)을 설치해 대조했습니다.

**고친 것**

- `runbook.md`: 11장 "로그인이 계속 돌아감"의 원인(`PUBLIC_URL`이 http면 관문이 시작하지 않으므로, http 주소로 직접 들어온 경우로 고침), 4장 정수 범위 오류 목록의 `ORCH_*`, 12장과 17장의 409 문구(`session is busy with another turn; …`), 13장 컨테이너 실행 옵션, 14장 `wiki unavailable`의 두 가지 오류 글과 폴더 이름 규칙, 25장 `install <버전>: refused, …` 줄, 1장 `registry/`의 기본 ACL 설명.
- `ops-manual.html`: 5장 표에 `CODE_LOCAL_REPOS`·`LIBRARY_ANY_SOURCE`·`SETTINGS_FILE`·`SETTINGS_HASH`, 3장 `registry/`의 파일, 7장 사용자 `PUT` 예시의 `chat` 안내, 11.8절 `privateMB`, 13.4절 감사 조회의 `command`·`code`.
- `design-overview.html`: 경고 띠가 뜨는 화면(사용자 화면), 관문 "보관하는 것"의 `extension-library/`·`session-groups/`, 표 46의 `--no-skills`·`--skill`과 플랫폼 도구 줄, 표 47의 명령 MCP 서버, 표 50의 `command`·`code` 칸, 그림 29의 글자와 설명, 데스크탑 절의 "마지막 값".
- `orchestration-cautions.md`의 `DRAIN_SEC`(단일 노드 실행기 10초, 서버 기본 60초), `desktop-app-cautions.md`의 판 번호, `pr-review-cautions.md`의 subject, `subscription-login-cautions.md`의 시험 줄 참조.
- `examples-guide.md` 9.2 표의 나머지 관리 엔드포인트와 7.2 표의 `card` 사건, `profile-session-faq.md`의 코드 저장소 등록 표현과 lot 항목 설정.

**확인했고 고칠 것이 없던 것**

- `extension-library-cautions.md`의 "Pi 1.8.0은 `--no-skills`일 때도 명령줄 경로의 스킬을 남긴다": Pi 1.8.0의 `dist/core/resource-loader.js`에서 확인했습니다.
- `design-overview.html` 그림 33의 띄우는 순서: 실행기는 에이전트 서버를 관문보다 먼저 띄웁니다(`tools/single-node.mjs`의 `services` 순서).
- `skill-library-cautions.md`의 "스킬 50개": 한도가 아니라 돌려 보지 않은 시험 조건입니다(프로파일의 스킬은 200개까지).
- `stream-reattach-cautions.md`의 `timeoutSec`: 요청마다 주는 값이고 문장도 그 뜻으로 읽힙니다.

## 여전히 남은 것

- `design-overview.html`의 그림 4(확장, 코드 저장소, 예약, 서버 설정 메뉴가 없음)와 그림 19(스킬 보관함 연결이 없음)는 도형을 다시 그려야 해서 두었습니다. 빠진 것은 그림 설명에 적혀 있습니다.
- `design-overview.html` 7장 "유닛 4개": 운영 매뉴얼 6장이 유닛 넷을 적고 있어 문서끼리는 맞습니다. 리뷰 연결 서비스의 유닛은 어느 문서에도 없습니다.
- `design-overview.html` 표 40은 "커밋 d19df15 기준"이라 그때 수를 그대로 두었습니다.
- `free-profile-cautions.md`와 `pi-runtime-cautions.md`의 "실제 Pi 1.5.2에서 확인" 기록은 그때의 기록입니다. 1.8.0에서 다시 돌려 보지 않았습니다.
- `profile-session-faq.md`의 "지금 배포 이미지에는 git이 없습니다": 저장소에 이미지 정의가 없어 확인할 수 없습니다.
- `guide-skills.md` 오류 표: 서버 문구는 맞지만 브라우저가 올리기 전에 먼저 검사해 다른 문구를 보일 수 있습니다.
- `subscription-login-cautions.md`의 `파일:줄` 참조는 코드가 바뀌면 다시 어긋납니다.
