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
- 코드로 확인할 수 없는 것: `setfacl`·`systemd`·`nginx`·`podman`·PowerShell 명령과 그 결과, Pi 패키지 안쪽의 동작(이 환경에 `tools/pi-runtime/node_modules`가 없었습니다), MCP SDK의 기본값.
- 여러 단계에 걸친 동작 설명 가운데 일부는 상수와 문구만 대조하고 흐름은 따라가지 않았습니다: 예약의 깨움 규칙, 코드 저장소 받아 오기와 정리, 확인 카드의 시간 순서, 모델 바꾸기, 스트림 다시 붙기, 세션 보관 판단.
- HTML 두 문서의 아주 긴 표 칸 몇 곳은 끝까지 읽지 못했습니다(운영 매뉴얼 13.4절의 예약·확장 설치·환경 변수 줄, 12.2절의 구독 502 줄, 14장의 주의 문단 일부).
- HTML은 브라우저로 열어 보지 않았습니다.

## 어긋나 보이지만 고치지 않은 것

틀렸다고 확인하지 못했거나, 틀린 것이 아니라 빠진 것이어서 둔 항목입니다.

**`runbook.md`**
- 11장 "로그인이 계속 다시 로그인 화면으로 돌아감"의 원인 "http 주소인데 쿠키 보안 표시가 켜져 있습니다": 관문은 `PUBLIC_URL`이 `http://`이고 `COOKIE_SECURE`가 `false`가 아니면 시작하지 않습니다(`src/gateway/main.ts`). 적힌 원인이 그대로는 생기기 어려워 보입니다.
- 4장의 정수 범위 오류 변수 목록에 `ORCH_*`가 없습니다(같은 문구로 실패합니다. 뒤에서 따로 설명합니다).
- 12장의 `error 409: session is busy`는 실제 문구의 앞부분입니다.
- 13장의 컨테이너 실행 옵션 나열에 `-i`, `--name`, `--label`, `--user`, `--memory`, `--pids-limit`, `-w`가 없습니다.
- 14장 `wiki unavailable` 줄의 `Pi runtime not readable: …`는 시작 검사에서만 나오는 문구입니다. 그 뒤의 확인에서는 Node의 오류 문구가 나올 것으로 읽힙니다(돌려 보지 않음).
- 14장의 폴더 이름 규칙에 80자 이하, `--` 없음, 점만으로 된 이름이 아님이라는 조건이 빠져 있습니다.
- 25장의 `install <버전>: refused, …` 줄 뒷부분의 모양.

**`ops-manual.html`**
- "변수 전체" 표들에 `CODE_LOCAL_REPOS`, `LIBRARY_ANY_SOURCE`, `SETTINGS_FILE`, `SETTINGS_HASH`가 없습니다. 데스크탑 앱과 단일 노드 실행기가 주는 값이라 일부러 뺀 것인지 알 수 없습니다.
- 3장의 `registry/` 설명이 `library.json`만 말합니다(`code-repos.json`, `review-repos.json`도 생깁니다).
- 7장 사용자 권한 `PUT` 예시에 `chat`이 없어, 그대로 따라 하면 화면 채팅을 쓰지 못하는 사용자가 됩니다.
- 11.8절의 `privateMB`(최대 RSS)는 Linux에서만 맞는 설명입니다.

**`design-overview.html`**
- 그림 4에는 확장, 코드 저장소, 예약, 서버 설정 메뉴가 없습니다(설명 글에 적어 두었습니다). 그림 29의 `agent/skills/<이름>/`과 그 설명은 스킬을 복사하던 때의 그림입니다. 그림 19에는 스킬 보관함 연결이 없습니다.
- F38 등 "관리 화면에 경고 띠": 띠는 사용자 화면에만 뜹니다.
- 관문 "보관하는 것" 목록과 그림 9에 `extension-library/`, `session-groups/`가 없습니다.
- 표 46에 `--no-skills`·`--skill`, `ask_user`·`delegate` 확장이 없습니다. 표 47과 표 27은 등록부의 MCP 서버를 "원격 HTTP"로만 적습니다. 표 50 감사 줄에 `command` 칸이 없습니다.
- 7장 "유닛 4개": 리뷰 연결까지 서비스는 다섯입니다. 저장소에 유닛 파일이 없어 확인하지 못했습니다.
- 표 40은 제목이 "커밋 d19df15 기준"이라 그때 수(도구 6개, 폴더 16개)를 그대로 두었습니다.
- 그림 33의 띄우는 순서, 데스크탑 절의 "마지막 값"이 가리키는 설정.

**주의사항 문서와 안내서**
- `orchestration-cautions.md`의 "`DRAIN_SEC` 10초"는 단일 노드 실행기가 주는 값입니다. 서버 기본값은 60입니다.
- `desktop-app-cautions.md`의 "판 `0.1.0.0`": 지금 `desktop/package.json`은 0.1.3입니다.
- `free-profile-cautions.md`의 "실제 Pi 1.5.2" 확인 기록: 지금 고정 버전은 1.8.0입니다.
- `pr-review-cautions.md`의 subject `review-bridge`: 키를 발급할 때 준 이름에 달려 있습니다.
- `extension-library-cautions.md`, `pi-runtime-cautions.md`의 Pi 안쪽 파일을 인용한 주장.
- `subscription-login-cautions.md`의 `session-start.test.ts:362` 참조는 지금 다른 줄을 가리킵니다(날짜가 붙은 실행 기록이라 둠). 이 문서의 `파일:줄` 참조는 코드가 바뀌면 다시 어긋납니다.
- `skill-library-cautions.md`의 "스킬 50개" 한도.
- `stream-reattach-cautions.md`의 `timeoutSec`는 프로파일 항목이 아니라 요청마다 주는 값입니다.
- `examples-guide.md` 9.2 표의 관리 엔드포인트는 확인한 `GET`·`POST` 경로만 더했습니다. 코드 저장소·리뷰 연결·서버 설정의 `PUT`, 예약과 구독의 하위 경로는 표에 없습니다. 7.2 사건 표에 `card`가 없습니다.
- `profile-session-faq.md`의 "지금 배포 이미지에는 git이 없습니다"(저장소에 이미지 정의가 없음), "서버에 저장소 목록 파일이 있어야 합니다"(지금은 보통 관리 화면 등록부).
