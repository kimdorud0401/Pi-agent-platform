# 데스크탑 앱 자유 프로파일의 기본 제공 패키지: 설계

날짜: 2026-12-07. 브랜치: `feat/bundled-library`. 이 문서는 소유자의 결정까지 반영한 최종 상태입니다(처음 권고안과 달라진 곳은 "바뀐 결정"에 적었습니다). **최종 결정: pi-subagents는 설치 파일에 싣지만 기본으로 끄고, superpowers는 기본으로 켠다.**

## 왜

데스크탑 앱(MAGENTA Cowork)을 설치하면 자유 프로파일에서 obra/superpowers의 스킬과 확장, pi-subagents 확장을 바로 쓸 수 있게 한다. 서버로 운영하는 플랫폼 배치에는 영향을 주지 않는다. 프로파일로 파일을 복사하지 않는다(세션마다 프로파일의 `agent/` 폴더가 통째로 복사되므로, 붙인 것이 크면 세션 시작이 느려진다).

## 정해진 것

| 결정 | 내용 |
|---|---|
| 범위 | 데스크탑 앱의 자유 프로파일(`free`)만. `src/`와 `tools/single-node.mjs`는 바꾸지 않는다 |
| 붙이는 방식 | 복사가 아니라 경로 참조. Pi 설정 파일(`<프로파일>/agent/settings.json`)의 `packages`에 설치 폴더의 절대 경로를 **문자열**로 적는다(객체 꼴이나 필터 없음) |
| 기본 동작 | 패키지의 기본 동작 그대로. 스킬은 `<available_skills>`로 모델에 보이고 모델이 고르며, superpowers 확장은 요청마다 안내 글을 끼운다 |
| 패키지 | superpowers v7.0.2(커밋 `22f0b463e7a5e579904dd6211a520321035526f7`)의 스킬 15개와 Pi 확장, pi-subagents 0.90.0 |
| 켜고 끄기 | 패키지마다 상태가 있고 기본은 superpowers 켬, pi-subagents 끔(`DEFAULT_ON`, `desktop/lib/bundled.mjs` 한 곳) |
| `piExtensions` | 어느 패키지든 처음 붙을 때 프로파일의 `piExtensions`를 한 번 `true`로 하고, 표식에 적어 이후 다시 켜거나 되돌리지 않는다 |
| 다른 에이전트용 내용 | Pi에 관한 것만 남긴다(아래 "싣는 것") |

### 바뀐 결정 (처음 설계 대비)

- superpowers의 Pi 확장을 싣지 않고 스킬만 싣기로 했던 것을 되돌렸다. 확장과 스킬 모두 패키지 그대로 싣는다(스킬에 `disable-model-invocation`을 넣는 안도 쓰지 않는다. SKILL.md는 태그와 바이트까지 같다).
- superpowers의 객체 꼴 항목(`{"source", "extensions": []}`)은 쓰지 않는다.
- pi-subagents도 기본 켬으로 했다가, 실제 Pi 1.8.0과 가짜 모델로 한 PC에서 돌려 본 뒤 **기본 끔으로 바꿨다**(설치 파일에는 그대로 싣는다). 이유는 아래 "pi-subagents를 기본으로 끈 이유". `piExtensions`는 어느 패키지든 처음 붙을 때 켠다(두 패키지 모두 확장을 가지고, 기본으로 붙는 superpowers의 안내 글 끼우기에 필요하다).
- 켜고 끄는 화면은 만들지 않았다. 켜고 끄려면 표식 파일 `<데이터>\app\bundled-packages.json`에서 그 패키지의 `"on"`을 `true` 또는 `false`로 고치고(기록이 없으면 `"pi-subagents": { "on": true }`를 더한다) 앱을 다시 시작한다. 앱의 항목 판정은 표식에 적힌 경로 또는 지금 기본 제공 경로와 같은 경로 문자열이라 어떻게 고쳐 적어도(`path` 생략, `null`, 같은 기록 다시 쓰기, 표식 파일 삭제) 끄면 항목이 빠진다. 손으로 `settings.json`의 항목을 지울 때는 `"packages": []`로 둔다(키째 지우면 처음처럼 다시 붙는다). `test/desktop/bundled.test.ts`의 "pi-subagents를 켜는 방법"과 그 아래 시험들이 이를 보인다.
- 앞선 빌드를 쓰던 설치(표식에 `on`이 없고 `settings.json`에 앱이 쓴 pi-subagents 항목이 있음)는 기본이 끔이므로 다음 시작에 그 항목이 빠진다. `"on": true`를 직접 적은 사람은 그대로다.
- 이미 설치해 쓰는 앱의 자유 프로파일에도 처음 한 번 적용한다.
- 다른 에이전트용 내용(하네스별 도구 설명, 다른 회사 CLI를 띄우는 에이전트)을 뺀다.

## 확인된 사실 (실제 Pi 1.8.0과 1.5.2, 가짜 모델로 설계 때 실행)

- `settings.json`의 `"packages": ["<절대 경로>"]`는 복사, 설치, 네트워크 없이 그 자리에서 패키지를 읽는다. 공백이 든 경로도 된다.
- 플랫폼은 `piExtensions`가 false면 Pi에 `--no-extensions`를 넘기고, 이 플래그는 `packages`의 확장도 끈다. 스킬은 그대로 읽힌다.
- 경로가 통째로 없으면 Pi는 경고 없이 건너뛴다. 확장이 읽다가 실패하면 Pi가 종료 코드 1로 죽고, 그 프로파일의 새 세션이 모두 실패한다. 그래서 파일이 온전하지 않으면 항목을 뺀다.
- 플랫폼에서 `settings.json`을 쓰는 곳은 `src/gateway/pi-settings.ts`의 `mergeSettings` 하나이고 다른 키를 보존한다. `packages`는 살아남는다.
- 세션은 `<프로파일>/agent` 전체의 사본을 쓴다(`src/agent-server/session-start.ts`). 참조 방식이면 복사되는 것은 `settings.json` 하나다.
- 이번 구현에서 읽어 확인한 것: Pi 1.8.0의 스킬 읽기(`loadSkillsFromDir`)가 vendored 스킬 15개를 진단 없이 읽는다. pi-subagents는 내장 에이전트를 `agents/` 폴더를 훑어 찾고(`src/agents/agents.js`), `BUILTIN_AGENT_NAMES`는 런타임 에이전트 이름 충돌 검사에만 쓴다. superpowers 확장은 자기 위치 기준 `../../skills/using-superpowers/SKILL.md`를 읽는다.

## 비용

앞선 조사와 설계 때의 값(패키지 정리 전이고 다시 재지 않음): 첫 요청 본문 기본 6,281자, 확장 자동 로드만 켬 9,219자, 두 패키지 전체 27,044자. 세션 시작은 0.3초 → 약 1.4초(컴파일 캐시가 없으면 2.5~3.8초). superpowers의 안내 글은 파일에서 센 값으로 4,184자였고 줄이기 전 실측은 4,367자였다.

마지막 실행의 값(실제 Pi 1.8.0과 가짜 모델, 한 PC, **두 패키지를 모두 켠 상태**). 위의 옛 값을 대신한다:

| 항목 | 값 |
|---|---|
| 첫 요청 본문 | 약 6,311자 → 26,550자 |
| `using-superpowers` 안내 글 | 모델 요청마다 4,152자 |
| 스킬 목록 | 17개(superpowers 15개, `council-mode`, `pi-subagents`) |
| 세션 시작(만들기에서 첫 사건까지) | 패키지 없음 약 0.4초, 둘 다 켜고 캐시가 데워짐 약 2~3초, 컴파일 캐시가 차가움 4~6초 |

- **superpowers만 켠 기본 상태의 비용은 마지막 실행에서 재지 않았다.** 그 요청 크기는 적지 않는다. 앞선 조사에서 superpowers만 켜고(안내 글을 줄이기 전) 잰 세션 시작은 약 0.49초였다.
- `piExtensions`를 켜면 Pi 내장 도구(`codemode`, `tool_search`)와 `<프로파일>/agent/extensions`에 손으로 넣은 확장도 함께 읽힌다. 맡긴 일의 자식 세션에도 붙는다.
- 설치 파일: 압축 전 약 24 MB 증가(추정).

## pi-subagents를 기본으로 끈 이유

켜 두고 관찰한 것(실제 Pi 1.8.0과 가짜 모델, 한 PC):

- `subagent`는 기본이 분리된 백그라운드 실행이다. 자식이 끝나면 확장이 부모 Pi에 새 턴을 스스로 시작시킨다.
- 그 턴이 도는 동안 플랫폼은 세션이 돌고 있지 않다고 알리고, 열린 화면은 다시 열거나 새로고침하기 전까지 갱신되지 않는다.
- 그 사이 보낸 사용자 메시지는 `Agent is already processing`으로 "internal error"가 되어 기록되지 않는다.
- 중단은 자식에도 그 턴에도 듣지 않는다. 자식의 모델 호출과 그 턴은 사용량 기록에 없다.
- 세션을 지우거나 앱의 서버를 멈추면 자식 프로세스는 끝났다.
- pi-subagents 자신의 `asyncByDefault: false` 설정은 문서에 있지만 써 보지 않았다.
- 플랫폼이 Pi가 시작한 턴을 다루게 되기 전까지, 켜는 것은 사용자의 책임이다.

깨진 파일의 위험(재현함): 온전함 검사는 파일이 있는지만 본다. 검사를 통과한 파일(예: `bundle/index.js`)이 깨져 있으면 켜진 패키지가 있는 프로파일의 모든 세션이 502 "agent failed to start"로 실패하고 화면에는 원인이 나오지 않는다. 해결은 다시 설치(복구)하거나 표식에서 그 패키지를 `"on": false`로 하는 것이다(검사가 온전하다고 해도 항목이 빠진다는 것은 시험으로 확인).

## 설계

### 1. 싣는 것

- `desktop/bundled/superpowers/`: v7.0.2에서 Pi가 읽는 것만(`skills/`, `.pi/extensions/superpowers.ts`, 원래의 `package.json`, `LICENSE`). 다른 에이전트용 내용을 뺀다: `skills/using-superpowers/references/`의 `antigravity`, `claude-code`, `codex`, `gemini`, `hermes`, `muse` 도구 설명 여섯 파일을 지우고, `using-superpowers`의 "Platform Adaptation" 목록은 Pi 줄만, `writing-skills`의 12번 줄은 첫 문장만 남긴다(지운 파일을 가리키던 링크가 없어지게). `diagnosing-superpowers`는 하네스가 내놓는 세션 기록을 읽는 일반적인 스킬이라 둔다. 나머지는 태그와 바이트까지 같다. `desktop/scripts/vendor-superpowers.mjs`가 임시 폴더에 태그를 받아(받은 코드는 실행하지 않는다) 복사하고 지우고 고친다. 기대한 글이 없으면 멈춘다. `SOURCE.md`에 저장소, 태그, 커밋, 날짜, 지운 파일과 고친 곳 전부를 적는다. `desktop/bundled/**`는 `.gitattributes`에서 줄 끝 변환을 하지 않는다.
- `desktop/bundled/pi-subagents/`: `package.json`(비공개, 의존 `pi-subagents` `0.90.0` 하나)과 `package-lock.json`(빈 설정 파일과 임시 캐시로 `npm install --package-lock-only --ignore-scripts --omit=peer`; 모든 항목에 레지스트리 주소와 무결성 값)만 커밋한다. `node_modules`는 커밋하지 않는다. 잠금 파일의 패키지: pi-subagents 0.90.0(MIT), @js-temporal/polyfill 0.5.1(ISC), acorn 8.18.0(MIT), jiti 2.7.0(MIT), jsbi 4.3.2(Apache-2.0), undici 8.12.4(MIT), yaml 2.8.3(ISC).
- `desktop/bundled/THIRD-PARTY-NOTICES.md`: 두 패키지와 의존의 이름, 버전, 라이선스, 출처. superpowers 사본이 일부만 복사하고 고친 것임을 적는다.
- `desktop/lib/prune-subagents.mjs`: pi-subagents에서 다른 회사 CLI를 띄우는 내장 에이전트 파일 여섯(`agents/` 아래 `claude-code`, `codex-exec`, `cursor-agent`와 각각의 `-writer`)을 지운다. 이미 없는 파일은 건너뛴다. 외부 CLI 실행 코드는 그대로다(그래서 사용자가 쓴 에이전트 정의가 `runner: external-cli`를 지정하면 여전히 실행된다). 온전함 검사는 이 파일들에 기대지 않는다.
- `desktop/scripts/dist.mjs`: `desktop/bundled`(`node_modules` 제외)를 `stage/bundled`로 복사하고, `stage/bundled/pi-subagents`에서 플랫폼과 같은 방식으로 `npm ci --ignore-scripts --omit=peer`를 돌리고, 위 정리를 부른다(여섯 파일이 다 없으면 멈춘다). 깨끗한 트리 점검(`SOURCES`)에 `desktop/bundled`를 더하고(예외 `desktop/bundled/pi-subagents/node_modules/`), 스테이지와 패키지의 파일 비교에 `bundled`를 더한다.
- `desktop/electron-builder.yml`: `stage/bundled → bundled`, `node_modules` 전용 항목, 점 폴더 `superpowers/.pi` 항목을 `extraResources`에 더한다. 폴더 전체 항목이 `node_modules`를 말없이 뺀다는 기존 주석이 그대로 적용되고, 점 파일과 `.md`가 남는지는 위 파일 비교가 알려 준다.
- 개발 모드(`npm --prefix desktop start`)는 `desktop/bundled`를 그대로 쓴다. pi-subagents는 그 폴더에서 `npm ci --ignore-scripts --omit=peer`와 `node desktop/scripts/prune-subagents.mjs`를 해야 생기고, 없으면 아래 확인에서 빠진다.

### 2. 붙이는 것 (`desktop/lib/bundled.mjs`)

`desktop/lib/layout.mjs`에 `bundledDir`를 더한다(설치본 `resources/bundled`, 개발 `desktop/bundled`).

`attachBundled({ bundledDir, profileDir, markerFile, log })`는 `profile.json`이 있고 `free: true`일 때만 다음을 한다. 앞으로 가는 빗금 경로를 쓰고, 비교할 때는 빗금 방향, 끝의 빗금, 대소문자를 무시한다.

| 상황 | 하는 일 |
|---|---|
| 온전함 확인 | superpowers: `skills/using-superpowers/SKILL.md`와 `.pi/extensions/superpowers.ts`. pi-subagents: `node_modules/pi-subagents/package.json`과 그 `pi.extensions`가 가리키는 파일 모두, 그리고 옆의 `package-lock.json`의 `packages`에 적힌 모든 패키지의 `node_modules/<이름>/package.json`(잠금 파일이 없거나 읽을 수 없으면 온전하지 않음). 아니면 "없음" |
| 켬(기본은 superpowers만)이고 온전함, 항목 없음 | `packages` 끝에 경로 문자열을 더한다(없으면 `settings.json`을 만든다) |
| 켬이고 온전함, 항목 있음(표식의 옛 경로 포함) | 다른 경로면 지금 경로로 바꾼다. 같은 경로면 그대로 |
| 표식에 경로가 있는데 설정에 없음 | 사용자가 지운 것: 끔으로 기록하고 다시 넣지 않는다. 단 `settings.json`이나 `packages` 목록이 아예 없으면(프로파일을 다시 만듦) 처음처럼 붙이고 `piExtensions`도 한 번 더 켠다. 표식에 경로가 없던 같은 경로의 객체 항목(필터 등)은 사용자 것이라 앱 것으로 기록하지 않는다. 같은 경로의 문자열 항목은 앱 것으로 본다 |
| 끔이거나 온전하지 않음 | 앱의 항목(표식에 적힌 경로, 또는 지금 기본 제공 경로와 같은 문자열)만 뺀다(깨진 패키지가 세션을 막지 않게). 표식 기록이 `{ "on": false }`든 `{ "path": null, "on": false }`든 표식 파일이 없어 기본값이 끔이든 같다. 표식에 경로가 없는 객체 항목은 그대로 둔다. 켬 상태는 그대로라 파일이 돌아오면 다시 붙는다 |
| 처음 어느 패키지가 붙음 | `profile.json`의 `piExtensions`를 `true`로 하고(이미 `true`면 쓰지 않음) 표식에 `piExtensionsSet`을 적는다. 이후 다시 켜지도 되돌리지도 않는다 |
| 읽기·쓰기·파싱 문제, 모양이 다른 파일 | 던지지 않고 로그 한 줄, 파일은 그대로. 반환 `null` |

- 표식 파일 `<데이터>\app\bundled-packages.json`: `{ "packages": { "<이름>": { "path": 앱이 쓴 경로 또는 null, "on": 켜고 끈 기록(사용자가 켜고 끄거나 지웠을 때만) } }, "piExtensionsSet": 불리언 }`. `path`, `on` 모두 생략할 수 있다(`path` 없음은 null). `on`이 없으면 `DEFAULT_ON`이 적용되므로, 기본값을 나중에 바꾸면 기록이 없는 설치에 반영된다. 모양이 틀린 기록(객체가 아님, `on`이 불리언이 아님, `path`가 문자열도 null도 아님)은 로그 한 줄을 남기고 기록이 없는 것으로 본다. 표식 파일을 지우면 기록이 모두 없는 것이라 기본값이 적용되고 `piExtensions`도 한 번 더 켤 수 있다.
- `settings.json`과 표식은 임시 파일에 쓴 뒤 이름을 바꾼다. 다른 키와 다른 `packages` 항목은 그대로 두고, 바꿀 것이 없으면 쓰지 않는다.
- 나중의 설정 화면을 위해 `bundledState`(읽기)와 `setBundledOn`(켜고 끄기: 표식에 기록하고 바로 적용)을 내보낸다. 지금은 화면이 없다.

부르는 때는 두 번이다(`desktop/main.mjs`의 `attachPackages`). 러너를 띄우기 전(프로파일이 이미 있는 경우)과, 첫 실행처럼 그때 프로파일이 없었으면 서버가 준비된 직후 창을 열기 전. 두 번째는 관문이 떠 있는 상태에서 잠금 없이 쓰지만 창이 열리기 전이라 겹칠 일이 드물다. 실패는 앱 시작을 막지 않고 `<데이터>\logs\bundled.log`에 한 줄 남긴다.

### 3. 바꾸지 않는 것

- 플랫폼(`src/`, `tools/single-node.mjs`), 공개 엔드포인트, 예제, 웹 화면, 앱 화면(`desktop/web/`). 앱의 `/` 명령 목록과 프로파일 스킬 탭은 이후 `settings.json` `packages`의 절대 경로 패키지 스킬도 파일에서 읽어 보여 준다(`packageSkills`, `src/gateway/skills.ts`; 패키지 프롬프트·확장 명령은 여전히 없다).
- 스킬 보관함과 확장 보관함. 관리 화면의 프로파일 확장 탭은 지금도 `packages`를 읽기 전용으로 보여 준다.
- `default` 프로파일과 사용자가 만든 다른 프로파일.

## 알려진 위험 (주의사항 문서에 적었다)

- `piExtensions`를 켜면 Pi 내장 도구(`codemode`, `tool_search`)와 `<프로파일>/agent/extensions`에 손으로 넣어 둔 확장도 읽힌다.
- pi-subagents의 `subagent`는 기본이 분리 비동기고, 끝나면 확장이 플랫폼이 모르는 부모 턴을 시작시킨다(위 "기본으로 끈 이유"). 그래서 기본으로 끈다.
- 켠 경우 하위 에이전트의 모델 호출과 그 부모 턴은 사용량 기록에 없었다. 중단은 자식에 듣지 않았다.
- pi-subagents에는 세션을 GitHub Gist로 올리기와 SSH 원격 실행 기능이 들어 있다. 다른 회사 CLI용 내장 에이전트는 지웠지만 실행 코드는 남아 있다. 자유 프로파일은 원래 경로 차단이 없으므로 새 종류의 위험은 아니지만, 기능이 기본으로 놓인다.
- 설치된 pi-subagents는 지운 여섯 파일만 레지스트리 압축 파일과 다르다. 지우는 일은 패키지가 내장 에이전트를 폴더를 훑어 찾는 것(코드로 읽음)에 기댄다.
- 플랫폼의 `delegate`(일 나눠 맡기기)와 `subagent`가 같은 일을 한다. 맡긴 일의 자식 세션도 같은 프로파일이라 `subagent`를 받는다.
- `<프로파일>/agent/extensions/subagent`(플랫폼의 옛 확장)를 손으로 넣어 둔 프로파일에서는 도구 이름이 겹친다. 결과는 확인하지 않았다.
- 남의 코드와 지시문이 세션 안에서 돈다. 버전을 올릴 때마다 다시 검토한다.
- superpowers의 안내 글이 모델 요청마다 붙는다(4,152자, 위 비용). 기본 상태(superpowers만)의 세션 시작은 마지막 실행에서 재지 않았다.

## 검증

- 단위 시험: `test/desktop/bundled.test.ts`(설정 병합과 다른 키·항목 보존, 경로 바꾸기, 지운 항목을 다시 넣지 않기, 파일이 없으면 빼고 돌아오면 다시 붙이기, `piExtensions` 한 번만 켜기, 깨진 파일과 쓰기 오류), `test/desktop/prune-subagents.test.ts`, `test/desktop/pages.test.ts`의 `runtimeLayout`.
- 이 작업에서 한 것: vendored 스킬 15개를 Pi 1.8.0의 스킬 읽기로 읽어 진단이 없는 것, 복사한 파일이 태그와 같은지 비교(지운 것과 고친 두 곳만 다름), 잠금 파일로 임시 폴더에서 `npm ci --ignore-scripts --omit=peer`가 되고 `pi.extensions`의 파일이 있는 것.
- 표식 편집으로 pi-subagents를 켜고 끄기, 앞선 빌드의 항목 빼기, 깨진 파일을 표식에서 끄기: `test/desktop/bundled.test.ts`.
- 확인하지 못하는 것: 설치 파일 만들기(`stage/bundled`와 `extraResources`가 점 폴더와 `.md`를 포함해 빠짐없이 실리는지는 만들 때의 파일 비교가 알려 준다), Electron 창, 실제 모델, 기존 설치 위에 올렸을 때의 동작, 앱에서 실제 Pi가 두 패키지를 읽는 것, superpowers만 켠 기본 상태의 비용을 다시 재는 것, 설치한 앱에서 pi-subagents를 켠 동작.
