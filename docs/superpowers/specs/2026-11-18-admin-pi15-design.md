# 관리 화면 · Pi 1.5 기능 설계

작성일 2026-11-18 · 기준 커밋 `d018db5`(main) · 요구사항: `docs/improve1.md` · 계획: `../plans/2026-11-18-admin-pi15-plan.md` · 실험: `2026-11-18-pi15-experiments.md` · 상위 설계: `2026-11-17-agent-server-design.md`, `2026-11-17-phase2-web-chat-saml-design.md`

운영 절차는 `docs/runbook.md`(해당 장)와 `docs/ops-manual.html`에 있다. 이 문서는 **왜 이렇게 만들었는지**와 데이터·경로의 모양을 적는다.

2026-11-25에 코드(커밋 `d19df15`)와 대조해 고쳤다. 이 문서 뒤에 바뀐 것: 관리 화면이 위쪽 탭에서 왼쪽 메뉴(관리 화면 13개)로 바뀌었고, `canWriteBaseSession`을 없앴고, `keys.json`·`users.json` 저장에 잠금이 생겼고, 하루 한도·답 평가·자료 라이브러리·프로파일 다시 시작·확장 목록이 더해졌다. 그 자리에 **[바뀜]** 으로 적었다.

## 1. 목적과 범위

2단계(웹 화면) 이후 관리자가 NFS에 직접 파일을 써야 했던 일(프로파일 만들기, 모델·도구 설정, 키 관리)을 관리 화면으로 옮기고, Pi 1.5 이상이 폴더에서 자동으로 읽는 것들(모델 서버, MCP, 스킬, `settings.json`, 프롬프트 파일)을 **정해진 경로와 형식으로만** 쓰게 하는 화면을 더한다. 요구사항은 `docs/improve1.md`의 목록이다.

| 묶음 | 내용 |
|---|---|
| A | 화면이 값을 조용히 바꾸는 문제(모델 저장, 관리자의 세션 목록, 프로파일 이름 입력) |
| B | 편의(본인 행 잠금, 만료 배지, 검색, 탭 유지, 저장 안 됨 표시, 기본 비밀번호 경고, 관리자 부여 확인) |
| C | 관리 기능(서버 상태, 사용자별 키, 본인 비밀번호 변경, 로그인 시도 제한, 프로파일 삭제, 전체 세션, 도구·실행 폼, 모델 연결 시험, 키 권한 고치기, lot·메신저 현황, 감사 로그) |
| D | Pi 1.5 기준(키의 `$`·`!` 해석, 폴더 자동 로드 스위치, 모델 보존, 모델 서버 등록과 채팅 중 전환, MCP, 스킬, 프로파일별 Pi 설정, 사용량, 버전 잠금) |

이 문서는 그중 A·B·C 일부는 요약만 하고, D와 이번 단계(B-9, C-9, C-11)에 해당하는 결정을 중심으로 쓴다. 그 전의 변경(비밀번호 로그인, 키 원문 보기, 채팅 권한, 단일 노드 실행)은 4장 끝에 짧게 적는다.

제외: 항목 이름 바꾸기(등록부 항목은 이름이 바뀌지 않는다), OAuth MCP 서버 등록(명령(stdio) 서버 등록은 뒤에 더했다: `docs/adr/0002-admin-web-registers-command-mcp-servers.md`), 컨테이너 격리 프로파일에서의 MCP 확인, 등록부 저장의 잠금.

## 2. 접근 방식

- **관문이 화면과 API를 맡고 에이전트 서버는 거의 건드리지 않는다.** 화면이 쓰는 모든 것은 프로파일 폴더(`profile.json`, `agent/…`)와 `auth/`의 등록부 파일이다. 에이전트 서버는 세션을 띄울 때 프로파일의 `agent/`를 로컬로 복사해 Pi에 넘기므로(`LOCAL_RUN_DIR`), 관문이 쓴 파일이 다음 프로세스 시작부터 적용된다("실행 중인 세션에는 다음 시작 때 반영").
- **공용 등록 → 프로파일에서 선택 → 프로파일 폴더에 복사·생성**의 한 가지 구조를 모델 서버, 스킬, MCP 모두에 쓴다(3.2).
  - 스킬은 2026-12-14부터 복사하지 않는다(세션이 보관함을 직접 읽는다). `2026-12-14-skill-library-reference-design.md`
- **쓰는 곳을 좁힌다.** 관문은 정해진 파일(`agent/models.json`, `settings.json`, `mcp.json`, `SYSTEM.md`, `APPEND_SYSTEM.md`, `prompts/<이름>.md`, `skills/<이름>/…`)만 쓰고, 심볼릭 링크는 쓰지도 읽지도 않는다(422, "NFS에서 고친다").
- **Pi 1.5 미만 프로파일은 새 기능을 막는다**(3.1의 D-9).
- 비밀(모델 키, MCP 토큰)은 서버 밖으로 나가지 않는다. 화면과 응답에는 `hasKey`·`hasToken`·헤더 이름만 나온다.

## 3. 핵심 설계 결정

### 3.1 판정(rulings) — 요구사항을 정할 때 내린 결론

사용자가 "나머지도 다 구현해서 완성해"라고 한 뒤 계획 단계에서 부딪힌 문제와 결정이다. 실험으로 정한 것은 `2026-11-18-pi15-experiments.md`에 근거가 있다.

| 항목 | 결정 |
|---|---|
| B-9 | 관리자 **부여**와 **정지**를 켤 때만 인라인 확인("예/아니오"), 끌 때는 바로 적용 |
| C-9 | `PUT /v1/admin/keys/:id`가 `profiles`·`admin`·`expiresAt`만 고친다(`canWriteBaseSession`은 2026-11-19에 없앰)(해시·원문·대상·발급일은 그대로). `expiresAt: null`은 만료 제거, 지난 날짜는 즉시 만료(발급은 지난 날짜를 계속 거절) |
| C-11 | 감사 로그: 관리 변경(`/v1/admin/*`의 GET 아닌 요청, 거부된 시도 포함), 로그인(성공·실패·잠금), 본인 비밀번호 변경, **인증키 원문 보기**(GET이지만 비밀을 내주므로, 대상=키 id). 본문·키·비밀번호는 기록하지 않는다. 90일 보관. 인증 안 된 요청(401)은 기록하지 않는다 |
| D-2 | `profile.json`의 `piContextFiles`·`piMcp`·`piExtensions`(불리언, 없으면 true)가 false이면 `--no-context-files`·`--no-mcp`·`--no-extensions`. 손으로 만든 프로파일은 그대로(켜짐), 웹에서 만든 1.5 이상 프로파일은 꺼진 채 시작. 화면에 경고가 달린 스위치 |
| D-3 | 모델 저장은 제공자의 다른 필드와 같은 id 모델의 다른 필드를 보존하고, 새로 보내지 않으면 `api`도 유지한다. 직접 입력(`internal`)의 기본값은 그대로 64000/4096 |
| D-4 | 모델 서버 등록부 `auth/model-servers.json`. 프로파일이 서버·모델을 고르면 그 프로파일의 `models.json`에 **고른 것만** 쓴다. 서버를 고치면 쓰는 모든 프로파일을 다시 쓴다. 쓰이는 서버·모델의 삭제는 거절(409). Pi 내장 제공자 이름과 `internal`은 서버 이름으로 쓸 수 없다. 모델 항목의 `contextWindow`·`maxTokens`를 비우면 쓰지 않아 Pi 기본값(128000/16384)이 적용된다 |
| D-4 채팅 | 세션 `meta.json`에 고른 모델을 기록하고, 실행 중이면 RPC `set_model`로 바꾼다. 허용 목록은 **관문에서** 검사한다 |
| D-5 | MCP 등록부 `auth/mcp-servers.json`. HTTP(streamable)와, `MCP_COMMAND_SERVERS=true`인 관문에서는 명령(stdio) 서버(등록·수정 때 비밀번호 재입력, 감사 로그에 명령·인자, 컨테이너 프로파일에는 배정 불가). 원격 서버는 고정 토큰 헤더(Pi 이스케이프), 설명·노출 방식(direct/codemode)·숨길 도구. 프로파일이 서버를 고르면 `agent/mcp.json`에 쓴다 |
| D-6 | 스킬 보관함 `skill-library/<이름>/`. 올릴 때 파일 50개·합계 2MiB·한 파일 1MiB와 `SKILL.md` 머리말을 Pi 규칙대로 검사한다. 프로파일이 고르면 `agent/skills/<이름>/`로 **복사**한다. 스킬은 2026-12-14부터 복사하지 않고, 한도도 파일 2000개·합계 50MiB·한 파일 20MiB로 바뀌었다. `2026-12-14-skill-library-reference-design.md` |
| D-7 | 프로파일별 `settings.json` 여섯 값, 시스템 프롬프트 대체(`SYSTEM.md`)/덧붙이기(`APPEND_SYSTEM.md`), 프롬프트 템플릿 `agent/prompts/<이름>.md` |
| D-8 | 에이전트 서버가 턴이 끝날 때마다 RPC `get_session_stats`로 그 턴의 증가분을 `usage/`에 기록. 관리자 사용량 탭, 채팅 머리의 컨텍스트 % |
| D-9 | 프로파일의 `runtimeVersion`이 1.5 미만이면 D-2 스위치 끄기, 다중 모델·모델 서버 선택, 스킬, MCP, Pi 설정, 프롬프트 템플릿을 화면에서 잠그고 서버가 같은 쓰기를 422로 거절한다 |

계획 단계에서 문서·코드와 어긋나 조정한 것(번호는 계획 0.5):

| # | 조정 |
|---|---|
| R1 | `--no-extensions`는 내장 확장(MCP·codemode)도 끈다. `piExtensions:false`이면서 MCP를 쓰면 `-e builtin:mcp`(codemode면 `-e builtin:codemode`, deferred 서버가 있으면 `-e builtin:tool-search`)를 함께 준다. 경로 차단은 `-e <경로>`라 계속 로드된다 |
| R2 | `--tools`에 일반 이름만 있으면 direct MCP 도구는 선언되지 않는다. 그래서 `profile.json`에 `mcpTools`를 두고 `piMcp`일 때 `--tools`에 덧붙인다(`TOOL_NAME_RE`가 `mcp__x__*`를 거절하므로 별도 필드) |
| R3 | 토큰은 `models.json`과 같은 이스케이프로 저장(실험 E7-0이 확인) |
| R4 | `usage/<YYYY-MM>-<서버 id>.jsonl`: 서버마다 파일이 따로여야 한 NFS 파일에 여러 서버가 덧붙이며 줄이 섞이지 않는다(감사 로그가 인스턴스별 파일인 이유와 같다). 읽을 때 합친다 |
| R5 | Pi의 통계는 세션 누적이고 다시 띄운 세션·포크는 이어받는다. 기록은 프로세스 시작 때 값을 기준으로 뺀 **턴별 증가분** |
| R6 | 스킬 업로드(2MiB, base64로 약 2.8MB)는 관문 전역 본문 상한(1.1MB)보다 커서 그 경로만 4MiB 상한을 둔다 |
| R7 | `runtimeAtLeast15`: `runtimeVersion` 앞의 `major.minor`를 읽는다. 읽을 수 없는 이름(직접 지은 폴더 이름)은 지원으로 보고, `"1"`은 1.0이라 미지원 |
| R8 | 내장 제공자 이름 목록은 문서에 없어 pi-ai의 `KnownProvider`에서 가져온다(`src/gateway/pi-providers.ts`). 런북 8장(Pi 업데이트)에 다시 확인하라고 적는다 |
| R9 | 생각 수준은 D-4와 D-7에 모두 나오지만 한 번만 구현한다(`settings.json`의 `defaultThinkingLevel`) |
| R10 | "본문을 기록하지 않는다"와 "로그인 실패 기록"의 충돌: 로그인 실패의 대상은 형식 검사를 통과한 아이디만 `target`으로 남기고 비밀번호·키는 남기지 않는다 |
| R11 | 인증키 원문 보기도 감사 로그에 남긴다(위 C-11) |
| R12 | 등록부 모델은 비운 값을 쓰지 않아 Pi 기본값이 적용되고, 직접 입력 `internal`은 예전 값을 유지한다 |
| R13 | 빈 `SYSTEM.md`는 없는 것과 같다(E5-1). 웹이 새 프로파일에 빈 파일을 만들어도 되므로 적용하지 않는다 |
| R14 | `mcp__`로 시작하는 도구는 경로 차단이 검사하지 않는다(E7-4: 검사하면 모든 MCP 호출이 막혔다) |
| 보충 | 프로파일 `profile.json` 직접 편집은 `modelRefs`·`skills`·`mcpServers`·`mcpTools`(그리고 `piMcp`·`piMcpLocal`)를 바꿀 수 없다(400). 사용 중 표시·재작성·삭제 거절의 근거가 되는 값이 어긋나지 않게 한다 |
| 보충 | 사용량 파일은 400일 보관한다(감사 로그 90일과 같은 방식으로 정리) |
| 보충 | `piMcp`는 도출값이다: 등록 서버를 하나 이상 골랐거나 `piMcpLocal`(손으로 적은 MCP 서버도 사용)이 켜져 있을 때만 true. 손으로 적은 서버(stdio 포함)는 `piMcpLocal`을 켤 때만 돈다(켤 때 확인) |

### 3.2 등록부 규칙 — "사용하는 곳" 하나의 원천

`profile.json`이 프로파일이 고른 것을 기록하고, 이 필드가 다시 쓰기·"사용 중" 표시·삭제 거절의 **유일한 원천**이다.

| 필드 | 타입 | 쓰는 화면 | 뜻 |
|---|---|---|---|
| `modelRefs` | `서버/모델 id` 배열 | 모델 서버 선택 | `models.json`에 복사된 등록부 모델 |
| `skills` | 보관함 스킬 이름 배열 | 스킬 선택 | `agent/skills/<이름>/`로 복사된 스킬 |
| `mcpServers` | 등록 이름 배열 | MCP 선택 | `agent/mcp.json`에 쓰인 서버 |
| `mcpTools` | 문자열 배열(계산값) | MCP 선택 | `--tools`에 덧붙일 MCP 항목(`mcp__<서버>__*`, `codemode`, `tool_search`) |
| `piContextFiles`·`piMcp`·`piExtensions`·`piMcpLocal` | 불리언 | 도구·실행 설정, MCP 선택 | 폴더 자동 로드 스위치와 MCP 도출값 |

- **파급(fan-out) 순서**는 항상 (1) 전부 검사, (2) 등록부 파일 쓰기, (3) 프로파일을 하나씩 다시 쓰기다. 원자적이지 않으므로 일부 실패는 200과 `{ ok: true, rewritten, failed:[{profile,error}] }`로 알리고, 같은 항목을 다시 저장하면 재시도한다(다시 쓰기는 멱등).
- 등록부 파일은 `readJson`/`writeJson`(임시 파일 후 이름 바꾸기)으로 읽고 쓴다. 잠금이 없어 두 관리자가 동시에 저장하면 하나가 사라질 수 있다(`keys.json`과 같은 알려진 한계). **[바뀜 2026-12-02]** 모델 서버·MCP 등록부는 `withLock` 아래에서 읽고 쓰고, 다시 쓰는 프로파일마다 그 프로파일의 잠금을 잡는다(`docs/superpowers/specs/2026-12-02-platform-expansion-design.md` 1단계 D6).
- 심볼릭 링크이거나 깨진 JSON이면 해당 프로파일만 `failed`에 나오고(422) 나머지는 성공한다.

### 3.3 Pi의 값 해석과 이스케이프

Pi는 `models.json`의 `apiKey`·헤더 값과 `mcp.json`의 헤더 값에서 `$NAME`·`${NAME}`을 환경변수로 바꾸고 값 전체가 `!`로 시작하면 명령으로 실행한다. `$$`, `$!`가 글자 그대로의 `$`, `!`다. 관리 화면이 받은 값을 그대로 저장하면 정상 키가 깨지고(D-1에서 실제 Pi로 재현), `!명령`은 에이전트 서버에서 실행된다. 그래서 저장할 때 `$`→`$$`, 맨 앞 `!`→`$!`로 바꾸고(`piLiteral`), 읽을 때는 되돌릴 수 있는 값만 되돌린다(`fromPiLiteral`). 되돌릴 수 없는 값(고치기 전에 그대로 저장된 키)은 "키를 다시 입력하세요"로 표시하고 연결 시험은 보내지 않는다. 같은 처리가 모델 서버의 키·헤더 값과 MCP 토큰에 들어 있다.

### 3.4 모델 서버 등록과 채팅 중 모델 전환

- `syncProfileModels`가 관리하는 제공자의 **유일한 쓰기 주체**다. 프로파일의 `models.json`에서 이전에 관리하던 제공자를 빼고, 고른 서버마다 `{baseUrl, api, apiKey, headers?, compat?, models:[고른 것만]}`을 넣는다. 손으로 넣은 다른 제공자와 `internal`(직접 입력)은 보존하고, 같은 이름의 손으로 만든 제공자가 있으면 409다.
- 순서: `models.json`을 먼저, `profile.json`을 나중에 쓴다. 존재하지 않는 모델을 가리키는 `profile.json`은 프로세스 시작을 깨뜨리지만, 반대 순서는 안 쓰는 모델이 남을 뿐이기 때문이다.
- **모델 목록 불러오기**(`fetch-models`)가 연결 시험을 겸한다: 관문이 `GET <주소>/models`를 부른다(관리자 전용, 10초, 리다이렉트는 실패, 응답 1MiB까지, 모델 ID 최대 500개). API 종류별 인증 헤더(`Bearer` / `x-api-key` / `x-goog-api-key`)를 쓰고, 저장된 키·헤더는 **저장된 서버와 같은 출처**로만 보내며 오류 문구에서 키를 가린다.
- **채팅 중 전환**: 허용 목록은 프로파일 `GET /v1/profiles`의 `models`(기본 모델이 첫째, 그다음 `models.json`의 모든 모델)이다. `PUT /v1/sessions/:profile/:id/model`은 관문에서 목록을 검사한 뒤(밖은 400, 1.5 미만 422) 에이전트 서버의 내부 경로로 넘긴다. 에이전트 서버는 세션 `meta.json`에 모델을 기록하고 실행 중인 Pi에는 RPC `set_model`을 **턴 사이에** 보낸다. 다시 띄울 때는 기록된 모델이 `--model`로 간다(실험 E4: `--model`이 시작 때 이긴다). 프로파일에서 빠진 모델은 기본 모델로 시작한다.

### 3.5 폴더 자동 로드 스위치와 MCP 인자

`piArgs`의 순서는 고정이다: `--tools <기본 도구 + (piMcp이면 mcpTools)>`, `--no-context-files`, `--no-extensions`(+ `-e builtin:mcp`·`-e builtin:codemode`·`-e builtin:tool-search`가 필요한 때), `--no-mcp`, `-e <경로 차단>`. 세 플래그가 모두 켜져 있고 `mcpTools`가 비어 있으면 결과는 예전과 바이트까지 같다(손으로 만든 기존 프로파일이 바뀌지 않는다). Pi 1.5 미만 런타임에는 이 인자를 넘기지 않는다(옛 Pi가 모르는 옵션으로 거부할 수 있다).

MCP 도구는 도구 허용 목록(`allowShellWithoutContainer`)과 경로 차단 밖에서 **원격 서버가** 실행한다. 서버가 할 수 있는 일은 등록하는 관리자가 책임진다. codemode 스크립트는 `--tools` 집합과 숨기지 않은 MCP 도구에만 닿으므로(E7-6) 허용 목록이 유지된다.

### 3.6 감사 로그와 사용량 — 같은 저장 방식

- 둘 다 `<NFS>/agent/` 아래의 **서비스 인스턴스별 JSON 줄 파일**이다(감사: `audit/<YYYY-MM-DD>-<호스트-포트>.jsonl` UTC 날짜, 관문이 씀. 사용량: `usage/<YYYY-MM>-<서버 id>.jsonl` UTC 월, 에이전트 서버가 씀). 여러 서버가 한 파일에 덧붙이지 않는다.
- 쓰기는 한 약속 사슬로 순서를 지키고, 실패해도 요청·답은 실패하지 않는다(분당 한 번 경고). 로그인 실패·잠금처럼 인증 없이 만들 수 있는 줄은 프로세스당 하루 64 MiB 상한이 있다.
- 읽기는 파일마다 끝의 일부만 읽고(감사 16 MiB, 사용량 64 MiB) 넘으면 "일부만" 안내를 띄운다. 감사 로그 조회 기간은 최대 92일, 사용량은 366일.
- 보관: 감사 90일(관문이 기동 때와 하루마다 정리), 사용량 400일(에이전트 서버가 정리 — 관문 계정은 사용량을 읽기만 한다).
- 사용량 줄: `{at, profile, sessionId, subject, inputTokens, outputTokens, cost, contextPct}`. 2026-12-18부터 `prompts`(그 턴이 돈 플랫폼 고정 글과 버전, 예: `lot@1;material@1;tools@1`)가 있을 때 더 실린다. 읽는 쪽(`src/gateway/usage.ts`)은 이 칸을 쓰지 않는다. `subject`는 관문이 모든 요청에 보내는 `x-caller-subject`를 에이전트 서버가 읽어 넘긴다. 토큰은 모델 서버가 스트리밍 응답에 사용량을 넣어 줄 때만, 비용은 모델에 단가가 있을 때만 센다. 컨텍스트 %는 채팅 `done` 이벤트의 `contextPct`와 `meta.json`에 실려 채팅 머리의 배지가 된다(요약 직후에는 `null`이라 배지를 숨긴다).

### 3.7 스킬 보관함

- 올리기 본문은 `{files:[{path, content(base64)}]}`. 경로는 6단계 이하·`A-Za-z0-9._-`·대소문자만 다른 중복 불가, 루트에 `SKILL.md` 하나, 한 파일 1MiB, 합계 2MiB, 파일 50개, 보관함 200개까지. 폴더 이름이 스킬 이름이며 `SKILL.md` 머리말 `name`과 같아야 한다.
- `SKILL.md` 머리말 검사는 Pi의 YAML 파서와 맞춘 보수적 부분집합이다(`description` 필수). 실험 E6이 근거다.
- 프로파일이 스킬을 고르면 `agent/skills/<이름>/`로 복사하고, 보관함 스킬을 다시 올리면 쓰는 프로파일의 사본을 다시 복사한다. 손으로 둔 `agent/skills/` 폴더는 "프로파일 전용"으로 보이며 건드리지 않는다. 쓰이는 스킬은 지울 수 없다(409).
- 알려진 한계: 스킬을 부르면 Pi가 `<skill location=…>`로 펼쳐 에이전트 서버 로컬의 `SKILL.md` 경로가 채팅 기록에 남는다(경로 문자열일 뿐 내용은 아니다).

### 3.8 이번 단계 이전의 변경 (요약)

- **비밀번호 로그인**(`7845eed`): 아이디·비밀번호는 `auth/users.json`에 scrypt 해시로만 저장한다. 로그인이 켜진 관문은 비밀번호 계정이 하나도 없으면 기동 때 `admin`/`pass00`을 만든다. 이어서 로그인 시도 제한(C-4)이 들어와 같은 아이디가 5번 연속 실패하면 5분 잠긴다(관문 프로세스별, 본인 비밀번호 변경도 같은 제한). 본인 비밀번호는 `POST /auth/password`, 관리자는 `PUT /v1/admin/users/:subject/password`. 기본 비밀번호를 쓰는 동안 `GET /v1/admin/warnings`가 화면에 경고를 띄운다.
- **인증키 원문 보기**: `COOKIE_SECRET`에서 유도한 키로 AES-256-GCM 암호문(`enc`)을 `keys.json`에 함께 저장해 관리자가 다시 볼 수 있다. `COOKIE_SECRET`이 없으면 해시만 남는다.
- **채팅 권한**(`chat`): 쿠키 로그인 사용자의 채팅 화면·`/v1/*`(관리자 API 제외) 사용 여부. 새 사용자는 꺼짐, 필드가 없는 옛 기록은 켜짐, 관리자는 항상 켜짐. Bearer 키·MCP·메신저에는 적용되지 않는다.
- **단일 노드 실행**(`d757b0c`, `eb7c640`): `start.sh`/`start.bat`이 `single-node.env` 하나로 네 서비스를 모두 띄운다(`NFS_ROOT` 기본: Windows `C:/nfs`, Linux `data/nfs`).

## 4. 데이터 파일

| 파일 | 쓰는 쪽 → 읽는 쪽 | 내용 |
|---|---|---|
| `auth/keys.json` | 관문 | 키 해시, `enc`(암호화된 원문, 선택), 대상, 프로파일, 관리자 권한, 만료, 발급일 |
| `auth/users.json` | 관문 | 사용자별 권한(`admin`, `profiles`, `disabled`, `chat`), `passwordHash`(선택), 마지막 로그인 |
| `auth/model-servers.json` | 관문 | `{servers:{<이름>:{baseUrl, api, apiKey(이스케이프), headers?, compat?, models:[…], updatedAt}}}` |
| `auth/mcp-servers.json` | 관문 | `{servers:{<이름>:{url, tokenHeader, token?(헤더 값 전체, 이스케이프), description?, exposure, hiddenTools?, timeoutSec?, updatedAt}}}`. 명령 서버 항목은 `url`·`tokenHeader`·`token` 대신 `command, args?, env?`(값은 적은 그대로 저장, `mcp.json`에 쓸 때 `env` 값만 이스케이프) |
| `skill-library/<이름>/…` | 관문 | 스킬 보관함(`SKILL.md` + 보조 파일) |
| `audit/<YYYY-MM-DD>-<호스트-포트>.jsonl` | 관문 | 감사 로그. `{at, event, subject, method, route(템플릿), status, target?, profile?, id?, lot?}`, event = `admin`·`login`·`login_failed`·`lockout`·`password_change`·`password_change_failed`·`key_reveal`. **[바뀜 2026-11-28]** 이후 `session_paths`(쓰기 경로가 든 세션 만들기, 필드 `extraWrite`)와 `upload`(세션에 파일 올리기)가 더해졌다(`src/gateway/http.ts`, `src/gateway/audit.ts`) |
| `usage/<YYYY-MM>-<서버 id>.jsonl` | 에이전트 서버 → 관문 | 턴별 사용량(3.6) |
| `profiles/<p>/profile.json` | 관문 | 기존 필드 + `modelRefs`, `skills`, `mcpServers`, `mcpTools`, `piContextFiles`, `piMcp`, `piExtensions`, `piMcpLocal` |
| `profiles/<p>/agent/models.json` | 관문(관리하는 제공자) | 등록부에서 만든 제공자 + 손으로 넣은 제공자 |
| `profiles/<p>/agent/settings.json` | 관문 | 화면의 여섯 값만 고치고 다른 키는 그대로 둔다 |
| `profiles/<p>/agent/mcp.json` | 관문 | 고른 MCP 서버 + 손으로 적은 항목(`enabled:false`와 표시 `x-agent-gateway`로 끌 수 있음) |
| `profiles/<p>/agent/prompts/<이름>.md`, `skills/<이름>/…`, `SYSTEM.md`/`APPEND_SYSTEM.md` | 관문 | 프롬프트 템플릿, 복사된 스킬, 시스템 프롬프트 |
| `sessions/<p>/<id>/meta.json` | 에이전트 서버 | 기존 필드 + `model`(채팅에서 고른 모델), `contextPct` |

권한 규칙(`docs/runbook.md` 1장): `auth/`·`audit/`·`skill-library/`는 관문 계정만, `usage/`는 에이전트 서버 쓰기·관문 읽기, 에이전트 계정은 `auth/`에 접근할 수 없다.

## 5. 경로

모두 관리자 전용이며(표시한 것 제외) 관문에서 처리한다. 응답 모양과 상태 코드는 `docs/ops-manual.html` 부록 13.4가 기준이다.

| 묶음 | 경로 |
|---|---|
| 로그인 | `POST /auth/password-login`, `/auth/key-login`, `/auth/password`(본인), `/auth/logout`, `GET /auth/me` |
| 키 | `POST·GET /v1/admin/keys`, `PUT·DELETE /v1/admin/keys/:id`, `GET /v1/admin/keys/:id/key` |
| 사용자 | `GET /v1/admin/users`, `PUT·DELETE /v1/admin/users/:subject`, `PUT /v1/admin/users/:subject/password`, `GET /v1/admin/warnings` |
| 프로파일 | `GET·POST /v1/admin/profiles`, `GET·PUT·DELETE /v1/admin/profiles/:name`, `PUT …/model`, `POST …/model-test`, `GET /v1/admin/runtimes` |
| 모델 서버 | `GET·POST /v1/admin/model-servers`, `PUT·DELETE /v1/admin/model-servers/:name`, `POST …/fetch-models`, `PUT /v1/admin/profiles/:name/models` |
| MCP | `GET·POST /v1/admin/mcp-servers`, `GET /v1/admin/mcp-servers/options`, `PUT·DELETE /v1/admin/mcp-servers/:name`, `POST …/tools`, `PUT /v1/admin/profiles/:name/mcp` |
| 스킬 | `GET /v1/admin/skills`, `GET·PUT·DELETE /v1/admin/skills/:name`, `PUT /v1/admin/profiles/:name/skills` |
| Pi 설정·프롬프트 | `GET·PUT /v1/admin/profiles/:name/settings`, `GET …/prompts`, `GET·PUT·DELETE …/prompts/:prompt`, `PUT …/profiles/:name`의 `promptMode` |
| 현황 | `GET /v1/admin/servers`, `/lots`, `/bridge`, `/audit`, `/usage` |
| 이후 더한 것 | `GET·PUT /v1/admin/limits`(하루 한도), `GET /v1/admin/feedback`(답 평가), `GET·PUT /v1/admin/library`(자료 라이브러리 등록부), `POST /v1/admin/profiles/:name/restart`, `GET /v1/admin/profiles/:name/extensions`, **[바뀜 2026-11-28]** `GET /v1/admin/scripts`(서버에 있는 스크립트 묶음 이름, `2026-11-28-run-script-design.md`) |
| 세션 | `GET /v1/profiles`(`models` 포함, 인증된 사용자), `PUT /v1/sessions/:profile/:id/model` |
| 에이전트 서버 내부 | `PUT /internal/sessions/:profile/:id/model` 등 기존 `/internal/...`(토큰 필요) |

관리 화면의 탭은 채팅, 사용자, 인증키, 프로파일 관리, 모델 서버, 세션, 현황, 서버, 스킬, MCP, 사용량, 감사 로그이고, 현재 탭은 주소의 `#` 뒤에 남는다. **[바뀜 2026-11-19 이후]** 위쪽 탭이 왼쪽 메뉴가 됐다: 채팅, 라이브러리, 그리고 관리 화면 13개(사용자·접근: 사용자, 인증키, 감사 로그 / 에이전트 설정: 프로파일 관리, 모델 서버, 스킬, MCP, 라이브러리 / 운영 현황: 세션, 서버, 현황, 사용량, 답 평가). 순서는 `web/src/App.tsx`의 `GROUPS`다. 저장하지 않은 편집이 있는 탭·프로파일을 떠나면 확인을 묻는다.

## 6. 알려진 한계와 위험

- 로그인 잠금 횟수·감사 로그·사용량 파일은 관문/에이전트 서버 프로세스마다 따로 센다·쓴다.
- 등록부(모델 서버·MCP·스킬)와 하루 한도(`limits.json`) 저장은 잠금 없이 읽고-쓰기라 두 관리자가 동시에 저장하면 하나가 사라질 수 있다. **[바뀜]** `keys.json`·`users.json`과 자료 라이브러리 등록부(`library.json`)는 잠금 폴더(`<파일>.lock`) 안에서 저장한다(`src/shared/json-file.ts`의 `withLock`). **[바뀜 2026-12-02]** 모델 서버·MCP 등록부와 프로파일 저장도 잠금 아래다. 스킬 보관함과 `limits.json`은 여전히 잠금이 없다.
- 프로파일을 지우는 도중 실패하면 파일 일부가 남을 수 있다. 프로파일 삭제는 세션이 있으면 거절한다(409).
- 등록부를 고친 뒤 관문이 죽으면 일부 프로파일의 `models.json`·`mcp.json`이 예전 값으로 남는다. 항목을 한 번 더 저장하면 다시 쓴다.
- 스킬을 부르면 에이전트 서버 로컬의 `SKILL.md` 경로가 채팅 기록에 남는다.
- 운영(NFS) 구성의 `audit/`·`usage/`·`skill-library/` 권한 명령과 컨테이너 격리 프로파일의 MCP는 실제 NFS·컨테이너에서 확인하지 않았다.
- 로그인 잠금은 계정 단위라 공격자가 남의 아이디를 잠글 수 있다(키 로그인으로 우회하거나 관문을 재시작한다).

## 7. 시험과 확인

- 단계마다 단위·통합 시험(`npm test`, 실제 Pi를 쓰는 시험은 `PI_CLI`가 있을 때만), 형식 검사(`npx tsc --noEmit`, `npx tsc --noEmit -p web`), 화면 빌드를 통과시켰다. 화면 외부 주소 금지 시험(`test/web/no-external.test.ts`)은 모든 단계에서 유지된다.
- 실제 Pi 1.5.2와 가짜 모델로 확인한 결과는 `2026-11-18-pi15-experiments.md`다. 단계별 브라우저 확인은 `docs/improve1.md`의 표에 있다.
