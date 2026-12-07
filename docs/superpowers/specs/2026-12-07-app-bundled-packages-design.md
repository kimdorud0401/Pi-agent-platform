# 데스크탑 앱 자유 프로파일의 기본 제공 패키지: 설계

날짜: 2026-12-07. 브랜치: `feat/bundled-library`.

## 왜

데스크탑 앱(MAGENTA Cowork)을 설치하면 자유 프로파일에서 obra/superpowers의 스킬과 pi-subagents 확장을 바로 쓸 수 있게 한다. 서버로 운영하는 플랫폼 배치에는 영향을 주지 않는다. 프로파일로 파일을 복사하지 않는다(세션마다 프로파일의 `agent/` 폴더가 통째로 복사되므로, 붙인 것이 크면 세션 시작이 느려진다).

## 정해진 것

| 결정 | 내용 |
|---|---|
| 범위 | 데스크탑 앱의 자유 프로파일(`free`)만. `src/`와 `tools/single-node.mjs`는 바꾸지 않는다 |
| 붙이는 방식 | 복사가 아니라 경로 참조. Pi 설정 파일(`<프로파일>/agent/settings.json`)의 `packages`에 설치 폴더의 절대 경로를 적는다 |
| superpowers | 스킬 15개만. 안내 글을 요청마다 끼워 넣는 Pi 확장은 싣지 않는다(고정 토큰이 커서 뺌). 모델이 스킬 설명을 보고 스스로 고른다 |
| pi-subagents | 패키지 전체(확장, 스킬 2개, 프롬프트) |
| 버전 | superpowers v7.0.2(커밋 `22f0b463e7a5e579904dd6211a520321035526f7`), pi-subagents 0.90.0 |

아래 셋은 권고안으로 적었고 소유자의 확인을 기다린다.

| 번호 | 권고 |
|---|---|
| Q1 | 앱이 자유 프로파일의 "확장 자동 로드"(`piExtensions`)를 처음 한 번 켠다. 관리자가 끄면 다시 켜지 않는다 |
| Q2 | 이미 설치해 쓰는 앱의 자유 프로파일에도 처음 한 번 적용한다 |
| Q3 | pi-subagents의 "따로 돌고, 끝나면 부모 세션에 스스로 턴을 시작" 동작은 그대로 싣고, 구현 뒤 앱 화면에서 확인해 보고한다 |

## 확인된 사실 (실제 Pi 1.8.0과 1.5.2, 가짜 모델로 실행)

- `settings.json`의 `"packages": ["<절대 경로>"]`는 복사, 설치, 네트워크 없이 그 자리에서 패키지를 읽는다. 공백이 든 경로도 된다.
- 객체 꼴 `{"source": "<경로>", "extensions": []}`는 그 패키지의 스킬만 읽는다.
- 플랫폼은 `piExtensions`가 false면 Pi에 `--no-extensions`를 넘기고, 이 플래그는 `packages`의 확장도 끈다. 스킬은 그대로 읽힌다.
- 경로가 통째로 없으면 Pi는 경고 없이 건너뛴다. 확장이 읽다가 실패하면 Pi가 종료 코드 1로 죽고, 그 프로파일의 새 세션이 모두 실패한다.
- 플랫폼에서 `settings.json`을 쓰는 곳은 `src/gateway/pi-settings.ts`의 `mergeSettings` 하나이고 다른 키를 보존한다. `packages`는 살아남는다.
- 세션은 `<프로파일>/agent` 전체의 사본을 쓴다(`src/agent-server/session-start.ts`). 참조 방식이면 복사되는 것은 `settings.json` 하나다.

## 비용 (글자 수는 실측, 나눈 몫은 빼기로 구한 추정)

| 구성 | 첫 요청 본문 |
|---|---|
| 지금 기본 | 6,281자 |
| 확장 자동 로드만 켬 | 9,219자 |
| 두 패키지 전체(안내 글 포함) | 27,044자 |
| 이 설계(안내 글 4,367자 제외) | 약 22,700자 (추정) |

- 늘어나는 약 16,400자의 몫(추정): superpowers 스킬 목록 약 6,400자, 확장 자동 로드로 생기는 내장 도구 약 2,900자, pi-subagents(도구 4개, 스킬 2개 등) 약 7,100자.
- 세션 시작 시간: 지금 약 0.3초 → pi-subagents 포함 약 1.4초(임시 폴더의 컴파일 캐시가 없을 때 2.5~3.8초). 맡긴 일의 자식 세션에도 붙는다.
- 설치 파일: 압축 전 약 24 MB 증가(추정).

## 설계

### 1. 싣는 것

- `desktop/bundled/superpowers/`: v7.0.2에서 `skills/`, `package.json`, `LICENSE`만 복사해 커밋한다(약 650 KB). Pi 확장(`.pi/`)과 다른 도구용 파일은 넣지 않는다. 출처와 커밋을 적은 `SOURCE.md`를 둔다.
- `desktop/bundled/pi-subagents/`: `package.json`(의존 `pi-subagents` `0.90.0` 하나)과 `package-lock.json`만 커밋한다. `node_modules`는 커밋하지 않는다.
- `desktop/bundled/THIRD-PARTY-NOTICES.md`: 두 패키지와 pi-subagents의 의존 6개의 이름, 버전, 라이선스(MIT, ISC, Apache-2.0), 출처.
- `desktop/scripts/dist.mjs`: `desktop/bundled`를 스테이지로 복사하고, 스테이지의 `pi-subagents`에서 `npm ci --ignore-scripts --omit=peer`를 돌린다. 스테이지와 패키지의 파일 비교 목록에 `bundled`를 더한다.
- `desktop/electron-builder.yml`: `stage/bundled → bundled`와, `node_modules` 전용 항목을 `extraResources`에 더한다.
- 개발 모드(`npm --prefix desktop start`)는 `desktop/bundled`를 그대로 쓴다. pi-subagents는 그 폴더에서 `npm ci`를 한 번 해야 생기고, 없으면 아래 확인에서 빠진다.

### 2. 붙이는 것 (`desktop/lib/bundled.mjs`, 새 모듈)

`desktop/lib/layout.mjs`에 `bundledDir`를 더한다(설치본 `resources/bundled`, 개발 `desktop/bundled`).

앱이 시작할 때 `free` 프로파일(`profile.json`이 있고 `free: true`)에 대해 다음을 한다.

1. 패키지마다 필요한 파일이 있는지 확인한다. superpowers는 `skills/using-superpowers/SKILL.md`, pi-subagents는 `node_modules/pi-subagents/package.json`과 그 `pi.extensions`가 가리키는 파일. 없으면 그 패키지는 "없음"으로 본다.
2. `agent/settings.json`의 `packages`를 고친다.
   - superpowers: `{"source": "<bundled>/superpowers", "extensions": []}`
   - pi-subagents: `"<bundled>/pi-subagents/node_modules/pi-subagents"`
   - 다른 키와 다른 `packages` 항목은 그대로 둔다. 임시 파일에 쓰고 이름을 바꾼다.
3. 표식 파일 `<data>\app\bundled-packages.json`에 앱이 써 넣은 경로를 적는다.
   - 표식에 있는 옛 경로가 설정에 있으면 지금 경로로 바꾼다(앱 올림, 설치 폴더 변경).
   - 표식에는 있는데 설정에 없으면 사용자가 지운 것이다. 다시 넣지 않는다.
   - "없음"인 패키지의 항목은 설정에서 뺀다(깨진 패키지가 세션을 막지 않게).
4. 처음 한 번만 `profile.json`의 `piExtensions`를 true로 바꾼다(표식에 기록). 이후에는 건드리지 않는다.

부르는 때는 두 번이다. 러너를 띄우기 전(프로파일이 이미 있는 경우)과, 첫 실행처럼 그때 프로파일이 없었으면 서버가 준비된 직후 창을 열기 전. 두 번째는 관문이 떠 있는 상태에서 잠금 없이 쓰지만 창이 열리기 전이라 겹칠 일이 드물다.

실패(읽기·쓰기 오류, 모양이 다른 설정 파일)는 앱 시작을 막지 않는다. 로그에 한 줄 남기고 넘어간다.

### 3. 바꾸지 않는 것

- 플랫폼(`src/`, `tools/single-node.mjs`), 공개 엔드포인트, 예제, 웹 화면.
- 스킬 보관함과 확장 보관함. 관리 화면의 프로파일 확장 탭은 지금도 `packages`를 읽기 전용으로 보여 준다.
- `default` 프로파일과 사용자가 만든 다른 프로파일.

## 알려진 위험 (주의사항 문서에 적는다)

- 확장 자동 로드를 켜면 Pi 내장 도구(`codemode`, `tool_search`)와 `<프로파일>/agent/extensions`에 손으로 넣어 둔 확장도 읽힌다.
- pi-subagents의 `subagent`는 기본이 분리 비동기다. 끝나면 확장이 부모 Pi에 스스로 새 턴을 시작시키는데, 플랫폼은 보낸 메시지의 턴만 화면에 중계한다. 화면에서 어떻게 보이는지는 구현 뒤 확인한다.
- 하위 에이전트의 모델 호출은 플랫폼 사용량에 잡히지 않을 것으로 본다(추정). 세션을 멈춘 뒤 분리된 실행기가 남을 수 있다(추정).
- pi-subagents에는 세션을 GitHub Gist로 올리기, 외부 CLI 실행, SSH 원격 실행 기능이 들어 있다. 자유 프로파일은 원래 경로 차단이 없으므로 새 종류의 위험은 아니지만, 기능이 기본으로 놓인다.
- 플랫폼의 `delegate`(일 나눠 맡기기)와 `subagent`가 같은 일을 한다. 맡긴 일의 자식 세션도 같은 프로파일이라 `subagent`를 받는다.
- `<프로파일>/agent/extensions/subagent`(플랫폼의 옛 확장)를 손으로 넣어 둔 프로파일에서는 도구 이름이 겹친다. 결과는 확인하지 않았다.
- 남의 코드와 지시문이 세션 안에서 돈다. 버전을 올릴 때마다 다시 검토한다.

## 검증

- 단위 시험(`test/desktop/bundled.test.ts`): 설정 병합(다른 키·항목 보존), 경로 바꾸기, 지운 항목을 다시 넣지 않기, 파일이 없으면 빼기, `piExtensions` 한 번만 켜기, 깨진 설정 파일.
- 실제 Pi 계약 시험(선택): `packages`의 객체 꼴이 스킬만 읽히게 하는지(우리가 만든 시험용 패키지로).
- 빌드: 설치 파일에 `resources/bundled`가 실리는지(파일 수 비교), 라이선스 파일 포함.
- 실행: 임시 데이터 폴더에서 러너와 헤드리스 브라우저로 자유 프로파일 세션을 열어 스킬 목록과 `subagent` 도구, `subagent` 호출 뒤 화면 동작을 본다(가짜 모델).
- 확인하지 못하는 것: Electron 창, 실제 모델, 기존 설치 위에 올렸을 때의 동작.
