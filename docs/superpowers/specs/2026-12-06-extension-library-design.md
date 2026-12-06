# 확장 보관함 설계

날짜: 2026-12-06. 상태: 승인됨, 구현됨(서버 쪽. 화면은 아직 없음). 구현과 다른 곳은 코드에 맞춰 고쳤습니다. 기준 코드는 `src/gateway/extension-library.ts`, `src/gateway/npm-install.ts`, `src/shared/extension-library.ts`, `src/agent-server/session-start.ts`입니다.

## 무엇을, 왜

전에는 Pi 확장을 관리자가 공유 저장소에 손으로 넣어야 했습니다(`docs/guide-extensions.md`). 화면은 읽기 전용 목록만 보여 줬습니다. 스킬은 이미 "보관함에 올리고 프로파일에서 고르기"가 됩니다. 확장도 같은 흐름으로 화면에서 설치하고 붙이게 합니다.

플랫폼(관문, 에이전트 서버, 웹 화면)에 만들고, 데스크탑 앱은 앱 화면에 같은 화면을 넣어 그대로 씁니다. 앱이 띄우는 관문이 앱에 든 npm을 쓰므로 Electron 쪽 코드는 바뀌지 않습니다.

결정의 이유는 `docs/adr/0008-gateway-runs-npm.md`, 알려진 한계는 `docs/extension-library-cautions.md`, 운영 안내는 `docs/runbook.md` 3장 "참고: 확장 보관함", 따라 하기는 `docs/guide-extensions.md`에 있습니다.

## 목표와 목표가 아닌 것

- 목표: 관리자가 화면에서 확장을 보관함에 설치하고, 지우고, 프로파일에 붙이고 뗀다.
- 목표가 아님: Git 주소나 압축 파일 설치, 설치 스크립트 실행, 확장의 도구를 자동으로 켜기, 확장 코드 검사, 사용자(관리자가 아닌 계정)의 설치.
- 하면 실패인 것: 손으로 넣어 둔 기존 확장이 바뀌거나 사라지는 것, "확장 자동 로드"를 끈 프로파일에서 손으로 둔 확장이 살아나는 것, 설치 중에 임의 코드가 도는 것.

## 정해진 것 (소유자 결정)

| 번호 | 결정 |
|---|---|
| Q16 | 플랫폼에 만들고 앱이 그것을 쓴다 |
| Q17 | 받는 것은 확장 파일 하나(`.ts`, `.js`. 구현은 `.mjs`도 받음)와 npm 패키지(이름과 정확한 버전) |
| Q18 | 설치 스크립트는 실행하지 않는다(`--ignore-scripts`) |
| Q19 | 보관함에 설치하고 프로파일에서 골라 붙인다. 쓰이는 확장은 지우지 못한다 |
| Q20 | 관리자 전용. 설치할 때마다 경고를 보여 주고 확인을 받는다 |
| Q21 | 레지스트리 주소는 서버 설정 값으로 바꿀 수 있다. 없으면 공식 레지스트리 |
| Q22 | 붙인 확장은 "확장 자동 로드"와 무관하게 실린다. 그 스위치는 손으로 둔 확장에만 적용된다 |
| Q23 | 확장이 만든 도구는 관리자가 프로파일의 도구 목록에 이름을 적어 켠다 |
| Q24 | 패키지에 든 스킬과 프롬프트는 함께 읽힌다. 목록과 확인 창에 알린다 |

## 접근 방식

세 가지를 놓고 골랐습니다.

1. **프로파일 폴더로 복사**(스킬과 같은 방식). 세션이 시작될 때마다 `agent` 폴더 전체가 복사되므로 큰 패키지가 세션 시작을 느리게 합니다. 버림.
2. **`settings.json`에 절대 경로 적기**(안내서의 방법 C). 관문과 에이전트 서버가 공유 저장소를 다른 경로로 보면 깨지고, "확장 자동 로드"를 켜야 해서 손으로 둔 확장까지 살아납니다. 버림.
3. **에이전트 서버가 실행 인자 `-e`로 넘기기.** 프로파일에는 이름만 적고, 에이전트 서버가 자기 경로로 보관함 위치를 계산합니다. 경로 차단, `code_at`, `run_script`가 이미 이 방식입니다. **채택.** 설계 때 Pi 1.8.0과 1.5.2에서 `--no-extensions`와 함께여도 파일과 패키지 폴더를 읽는 것을 실행해 확인했습니다. 저장소의 계약 시험(`test/contract/extension-library-pi.test.ts`)은 기본 Pi(1.8.0)를 쓰며 1.5.2로는 돌리지 않았습니다.

## 보관함

위치는 `<NFS>/agent/extension-library/<이름>/`입니다(`src/shared/paths.ts`의 `extensionLibrary`). 이름은 소문자·숫자와 하이픈(`^[a-z0-9]+(-[a-z0-9]+)*$`), 64자 이하이고 200개까지 둡니다. 200개가 찬 상태에서 새 이름을 올리거나 설치하면 409 `at most 200 extensions in the library`입니다. npm 설치는 끝난 뒤 한 번 더 세고, 그사이 찼으면 "보관함이 가득 찼습니다(200개)."로 실패합니다.

| 종류 | 폴더 내용 | Pi에 넘기는 경로 |
|---|---|---|
| 파일 | 올린 파일 하나, `meta.json` | `<이름>/<파일 이름>` |
| npm | `package.json`, `package-lock.json`, `node_modules/`, `meta.json` | `<이름>/node_modules/<패키지>` |

- `meta.json`은 `{kind, file | package+version, entry, carries:{skills, prompts}, size, addedAt}`입니다. `size`는 바이트 수입니다(파일은 그 파일, npm은 설치 폴더 전체). `entry`는 폴더 안의 상대 경로이고 `/`로 나눈 평범한 이름(`A-Za-z0-9@._~-`)만 됩니다. 읽을 때 `entry`가 이 규칙에 어긋나거나 가리키는 것이 없으면 그 확장을 오류로 봅니다(목록의 `valid: false`와 `error`).
- npm 설치 폴더 자체(`<이름>/`)를 넘기면 Pi가 실패하므로 반드시 안쪽 패키지 폴더를 넘깁니다(실행해 확인).
- 같은 이름에 다시 올리거나 설치하면 교체입니다. 쓰는 프로파일에는 다음 세션 시작부터 반영됩니다.
- 쓰기는 작업 폴더(`.incoming-<밀리초>-<uuid>`)에 한 뒤 이름을 바꿉니다. 교체할 때는 옛 폴더를 `.old-<밀리초>-<uuid>`로 옮긴 뒤 새 폴더를 들이고 옛 폴더를 지웁니다. 삭제도 먼저 `.old-…`로 옮긴 뒤 지웁니다. 이름의 시각이 한 시간 넘은 `.incoming-`·`.old-` 폴더는 다음 올리기나 설치 때 치웁니다. `.`으로 시작하는 것은 목록에 나오지 않습니다.
- Windows에서 이름 바꾸기가 잠깐 거절되면(`EPERM`, `EBUSY`, `EACCES`) 0.25초 간격으로 20번까지 다시 합니다.
- 설치 상태 파일은 `.install.json`, 설치 임대 파일은 `.install.lease.json.<세대>`입니다(`src/shared/lease.ts`의 세대 파일).
- 권한은 `registry/`와 같은 모델입니다. 관문 계정이 쓰고 에이전트 서버 계정이 읽습니다.
- `carries`는 패키지의 `package.json`에 `pi` 객체가 있고 그 안에 `extensions`, `skills`, `prompts`, `themes` 가운데 하나라도 적혀 있으면 `pi.skills`·`pi.prompts`만으로 판정합니다. 없으면 관례 폴더(`skills/`, `prompts/`)가 있는지로 판정합니다. 파일 확장은 늘 둘 다 `false`입니다.

## npm 설치

- npm은 관문을 돌리는 `node` 옆에서 찾습니다(`node_modules/npm/bin/npm-cli.js`, 없으면 `../lib/node_modules/npm/bin/npm-cli.js`). 설정 값 `NPM_CLI_PATH`가 있으면 그 파일만 봅니다. 찾지 못하면 npm 설치만 503 `npm not found on the gateway; set NPM_CLI_PATH`로 거절하고 파일 올리기는 됩니다.
- 레지스트리는 설정 값 `EXTENSION_NPM_REGISTRY`, 비어 있으면 `https://registry.npmjs.org/`입니다. 화면에서는 바꿀 수 없습니다. 관문은 시작할 때 이 값을 검사합니다. `http://`나 `https://`가 아니거나 사용자 이름, 비밀번호, 질의(`?`), 조각(`#`)이 있으면 `invalid EXTENSION_NPM_REGISTRY (need http:// or https:// without user, password, query or fragment)`를 내고 시작하지 않습니다. 끝에 `/`가 없으면 붙입니다(잠금 검사가 주소의 앞부분으로 비교하므로).
- 격리와 검사는 Pi 버전 관리(`desktop/lib/pi-versions.mjs`, `pi-manager.mjs`)와 같습니다.
  - 설치 스크립트를 돌리지 않습니다(`--ignore-scripts`). `--no-audit --no-fund --omit=dev --omit=peer --no-update-notifier --no-progress --workspaces=false`를 함께 넘깁니다.
  - 이 PC의 npm 설정을 읽지 않습니다. 설치마다 OS 임시 폴더에 작업 폴더(`ext-npm-*`)를 만들고, 그 안의 빈 파일을 `--userconfig`·`--globalconfig`로, 그 안의 `cache`를 `--cache`로 줍니다. 작업 폴더는 설치가 끝나면 지웁니다.
  - 환경 변수는 Windows와 Node가 시작에 필요한 것(`SystemRoot`, `windir`, `ComSpec`, `PATHEXT`, `NUMBER_OF_PROCESSORS`, `PROCESSOR_ARCHITECTURE`, `OS`)만 넘기고, `HOME`·`USERPROFILE`·`APPDATA`·`LOCALAPPDATA`·`TEMP`·`TMP`·`TMPDIR`은 작업 폴더 안을 가리킵니다. `npm_config_*`, `NODE_OPTIONS`, `*_PROXY`, `PATH`는 넘기지 않습니다.
  - npm이 끝난 뒤 설치된 패키지의 `package.json` 버전이 요청한 버전인지 봅니다. 그리고 `package-lock.json`에서 요청한 패키지 항목이 그 버전인지, 나머지 모든 항목이 그 레지스트리 주소로 시작하는 `resolved`와 무결성 값(`integrity`)을 가졌는지 검사합니다. 묶음(`inBundle`) 항목은 그것을 담은 패키지가 통과했을 때만 받고, 다른 폴더를 가리키는 연결(`link`)은 거절합니다. 하나라도 어긋나면 설치를 버립니다.
- 코드는 `src/gateway/npm-install.ts`로 베꼈고, 두 사본이 같은 인자와 같은 검사를 내는지 `test/gateway/npm-parity.test.ts`로 묶습니다. 의도한 차이는 `--omit=peer`, 잠금 검사가 패키지 이름을 받는 것, 환경에 `TMPDIR`을 더하는 것 셋입니다. `src`는 `desktop/lib`를 가져다 쓸 수 없습니다(설치본에 들어가지 않음).
- Pi 본체가 확장 옆에 통째로 깔리지 않게 peer 의존을 빼는 인자(`--omit=peer`)를 더합니다. 가짜 레지스트리의 패키지로 시험합니다(`test/gateway/extension-library.test.ts`).
- 패키지 이름은 npm 이름 규칙(소문자, 앞에 `@범위/` 허용, 214자 이하), 버전은 정확한 `x.y.z`(뒤에 `-사전배포` 허용, 64자 이하)만 받습니다. 범위(`^1.0.0`)와 태그(`latest`)는 400 `version must be an exact x.y.z (ranges and tags are refused)`, 이름이 틀리면 400 `invalid npm package name`입니다.
- 제한: 10분, 설치 결과 200 MiB. 넘으면 버립니다. 크기는 npm이 끝난 뒤 설치 폴더를 세어 잽니다(링크는 따라가지 않음).
- 한 번에 하나만 설치합니다. 관문이 여러 대일 수 있으므로 임대(`src/shared/lease.ts`, 30초, 10초마다 갱신)로 막고, 진행 상태는 보관함의 상태 파일에 적어 어느 관문에서 조회해도 같게 합니다. 같은 관문에서 막 끝난 설치가 결과를 적는 중에 온 새 요청은 409를 받지 않고 그 끝을 기다립니다.
- 상태 파일이 `running`인데 임대를 쥔 관문이 없으면(관문이 죽었거나 임대를 잃음) 조회 결과는 `failed`이고 오류는 "설치가 중간에 끊겼습니다(관문이 멈췄거나 임대를 잃었습니다). 다시 설치하세요."입니다.
- 관문이 내려갈 때 npm 자식 프로세스를 끝내고(Windows는 `taskkill /t /f`를 전체 경로로) 그 설치를 실패로 적습니다. 끝내기를 기다리는 시간은 예약 실행 정리와 합쳐 5초입니다.
- 실패한 설치의 오류 문구(상태의 `error`)와 감사 기록의 `code`:

| `code` | 문구 |
|---|---|
| `npm` | `npm이 설치에 실패했습니다(<종료 코드>): <npm의 마지막 오류 줄>` (줄이 없으면 콜론 없이 `.`로 끝남) |
| `timeout` | `10분 안에 끝나지 않아 설치를 멈췄습니다.` |
| `version` | `설치된 패키지가 <패키지> <버전>이 아닙니다(<설치된 버전>).` |
| `lock` | `레지스트리 밖에서 받았거나 무결성 값이 없는 패키지가 있어 설치를 거절했습니다: <이유>` |
| `size` | `설치 결과가 200 MiB를 넘어 설치를 거절했습니다.` |
| `full` | `보관함이 가득 찼습니다(200개).` |
| `stopped` | `관문이 멈춰 설치를 멈췄습니다.` |
| `lease` | `설치 임대를 잃어 설치를 멈췄습니다.` |
| `error` | `설치하지 못했습니다(<오류 코드나 메시지>).` (그 밖의 예기치 않은 오류. 관문 로그에 스택) |

## 엔드포인트 (모두 관리자 전용)

| 요청 | 하는 일 |
|---|---|
| `GET /v1/admin/extensions` | `{extensions, install, registry, npm}`. `extensions`는 이름순 목록(`name, kind, package, version, file, size, updatedAt, usedBy, carries, valid, error`. 읽지 못한 것은 `kind: null`, `valid: false`, `error`), `install`은 설치 상태(`{state:"idle"}` 또는 `{state:"running"/"done"/"failed", name, package, version, startedAt, endedAt?, error?}`), `registry`는 레지스트리 주소, `npm`은 npm을 쓸 수 있는지 |
| `PUT /v1/admin/extensions/<이름>` | 파일 올리기. 본문 `{file:{name, content(base64)}}`, 요청 본문 2 MiB까지(다른 요청은 1.1 MB). 파일 1 MiB까지. 파일 이름은 영문·숫자로 시작하고 `A-Za-z0-9._-`로 된 `.ts`/`.js`/`.mjs`(확장자 앞 100자 이하), Windows 장치 이름 불가. 답은 `{ok:true, created}` |
| `POST /v1/admin/extensions/<이름>/install` | npm 설치 시작. 본문 `{package, version}`. 202 `{install}`로 답합니다. 이 관문이나 다른 관문에서 설치 중이면 409 `an extension install is already running`, npm이 없으면 503, 관문이 멈추는 중이면 503 `gateway is stopping` |
| `DELETE /v1/admin/extensions/<이름>` | 삭제(204). 없으면 404 `extension not found`. 쓰는 프로파일이 있으면 409 `{error:"extension in use", usedBy}`. 읽을 수 없는 `profile.json`이 있으면 409 `{error:"profile.json unreadable in some profiles; fix them first", usedBy:[], skipped}` |
| `PUT /v1/admin/profiles/<프로파일>/extensions` | 붙일 이름 목록 저장. 본문 `{extensions:[…]}`(50개까지, 중복은 400). 보관함에 없는 이름은 422 `unknown extension "<이름>"`, 있지만 읽지 못하는 것은 422 `extension "<이름>" is not usable: <이유>`, `profile.json`이 깨졌으면 422 `profile.json is not valid; fix it first`, Pi 1.5 미만이면 422 `이 기능은 Pi 1.5 이상 프로파일에서만 쓸 수 있습니다`. 빈 목록은 `extensions` 칸을 지우고 버전을 보지 않음 |

- 설치 중인 이름에 올리기나 삭제를 하면 409 `extension is being installed; wait until it ends`입니다(어느 관문이 설치하든 상태 파일로 봄).
- 잘못된 이름은 400 `invalid extension name`, 틀린 파일 이름은 400 `파일 이름은 영문·숫자·._- 로 된 .ts, .js, .mjs 파일이어야 합니다`, 틀린 base64는 400 `base64가 올바르지 않습니다`, 1 MiB를 넘는 파일은 400 `파일이 1MiB를 넘습니다`, 2 MiB를 넘는 요청 본문은 413입니다.
- 기존 `GET /v1/admin/profiles/<프로파일>/extensions`(손으로 둔 확장의 읽기 전용 목록)는 그대로 둡니다. 프로파일 상세 응답(`GET /v1/admin/profiles/<프로파일>`)에 `extensions`(붙인 이름)를 더합니다.
- 감사 기록: 올리기, 설치 요청, 삭제, 붙이기는 다른 관리 쓰기처럼 `event: "admin"` 한 줄입니다(대상은 확장 이름. 붙이기는 프로파일 이름). 설치가 끝나면 한 줄을 더 씁니다. 성공은 `event: "extension_install"`(`status` 200), 실패는 `event: "extension_install_failed"`(`status` 400, `code`는 위 표)입니다. 둘 다 `route`는 `/v1/admin/extensions/:name/install`, `target`은 `<이름> <패키지>@<버전>`, `subject`는 요청한 관리자입니다.
- 예제(`examples/*`)는 관리자 엔드포인트를 다루지 않아 고칠 것이 없습니다(확인함).

## 프로파일과 에이전트 서버

- `profile.json`에 `extensions: string[]`을 더합니다(50개까지, 중복 없음, 이름 규칙은 보관함과 같음. 어기면 그 프로파일은 `extensions must be an array (max 50, no duplicates) of extension library names`로 거부). 원본 편집기로는 바꿀 수 없습니다(400 `modelRefs, subscriptionRefs, skills, extensions, mcpServers, mcpTools, piMcp and piMcpLocal are changed on their own screens`).
- Pi 1.5 미만 차단은 관문에서만 합니다(붙이기와 원본 편집기 저장). 에이전트 서버는 런타임 버전을 보지 않고 `extensions`를 `-e`로 넘깁니다. 손으로 고친 1.5 미만 프로파일의 `extensions`도 넘어갑니다.
- 에이전트 서버는 세션 시작 때 이름마다 `meta.json`을 읽어 경로를 만들고 `-e`로 넘깁니다(경로 차단, `code_at`, `run_script` 뒤). 폴더나 진입점이 없거나 `meta.json`이 틀리면 로그에 `profile <프로파일>: extension "<이름>" skipped: <이유>`를 남기고 건너뜁니다(Pi는 없는 경로를 받으면 시작하지 못하므로).
- 컨테이너 격리 프로파일은 붙인 확장 폴더(`extension-library/<이름>/`)를 하나씩 읽기 전용으로 마운트합니다.
- 경로 차단의 허용 폴더에는 보관함을 넣지 않습니다. 허용 폴더는 쓰기도 되므로, 넣으면 에이전트가 확장 코드를 고칠 수 있게 됩니다.
- 자유 프로파일은 `--tools *`로 뜨므로 확장이 만든 도구가 도구 목록에 적지 않아도 켜집니다(코드로 확인).
- lot 위키 실행에는 붙인 확장을 싣지 않습니다(위키 실행은 확장을 끄는 것이 기존 규칙).

## 화면 (웹 화면과 앱 화면에 같은 것)

이 절은 설계입니다. 화면은 아직 만들지 않았고, 만든 뒤 문구를 이 절과 운영 문서에 맞춥니다.

- **관리 > 확장**(새 화면): 파일 올리기, npm 설치(패키지, 버전, 보관함 이름), 진행 상태, 목록, 삭제.
  - 설치 확인 창: "확장은 경로 차단 밖에서 코드로 실행됩니다. 믿을 수 있는 것만 설치하세요." npm이면 "패키지에 든 스킬과 프롬프트도 함께 읽힙니다."를 더합니다.
  - 목록에 종류, 버전, 스킬·프롬프트 포함 여부, 쓰는 프로파일을 보여 줍니다.
- **프로파일 > 확장**(새 칸): 보관함에서 골라 저장. 안내 문구 "확장이 도구를 만들면 도구 목록에 그 이름을 더해야 켜집니다."
- 기존 읽기 전용 "확장 목록"은 제목을 "손으로 넣은 확장"으로 바꾸고, "확장 자동 로드" 설명을 "손으로 넣은 확장에만 적용됩니다"로 고칩니다.

## 알려진 한계

`docs/extension-library-cautions.md`에 자세히 적었습니다. 요약:

- 읽히다 실패하는 확장을 붙이면 그 프로파일의 세션이 시작하지 못합니다. 미리 알 수 없고, 프로파일에서 떼면 풀립니다.
- 설치 스크립트가 필요한 패키지(네이티브 모듈)는 반쯤 설치된 채 남아 동작하지 않을 수 있습니다. 이런 것은 안내서의 손 설치를 씁니다.
- npm은 관문 PC의 운영체제에 맞는 파일을 고릅니다. 순수 자바스크립트 확장만 다른 운영체제의 에이전트 서버와 컨테이너에서 안전합니다.
- 패키지의 한 의존 항목이 다른 주소를 가리키면 npm이 일단 내려받고, 그 뒤 검사가 설치를 버립니다(Pi 버전 관리와 같은 한계).
- 요청한 패키지만 버전이 고정됩니다. 그 아래 의존 패키지는 설치하는 날의 레지스트리에 따라 달라질 수 있습니다.
- 패키지에 든 스킬과 프롬프트는 `--no-skills`로도 막히지 않습니다. 그 스킬의 파일은 경로 차단이 있는 프로파일에서 에이전트가 읽지 못할 수 있습니다.
- 크기 한도는 npm이 끝난 뒤에 잽니다. 큰 패키지는 한도를 넘어도 먼저 다 받습니다.
- 채팅의 `/` 메뉴에는 확장이 만든 명령이 나오지 않습니다(기존 동작. 직접 치면 됩니다).

## 문서

`docs/runbook.md`(용어, 폴더, 권한, 본문, 잠금, 화면, 백업, 복구), `docs/ops-manual.html`, `docs/design-overview.html`, `docs/guide-extensions.md`(화면 설치를 첫 방법으로), `single-node.env.example`(두 설정 값), 새 `docs/extension-library-cautions.md`, `docs/desktop-app-cautions.md`, `desktop/README.md`, `desktop/web/README.md`, `desktop/web/docs/parity.md`, ADR 0008 "관문이 npm을 실행한다".

## 시험

- 관문(`test/gateway/extension-library.test.ts`): 이름·파일·패키지·버전 검사, 교체, 1 MiB 파일과 413, 삭제 거절, 붙이기(없는 이름, Pi 1.5 미만, 원본 편집기), 동시 설치 거절(같은 관문, 다른 관문의 임대), 설치 중인 이름의 올리기·삭제 409, 관문이 멈출 때 npm 끝내기, 임대 없는 `running`, 시간 제한, 가짜 레지스트리로 설치 성공(스크립트 안 돎, peer 안 깔림, 스킬 포함 표시)과 잠금 검사·크기 한도 실패, 감사 기록. npm을 찾지 못하면 npm을 쓰는 시험은 건너뜁니다.
- 공용(`test/shared/extension-library.test.ts`): `entry` 규칙, `meta.json` 읽기 오류.
- 에이전트 서버(`test/agent-server/session-start.test.ts`, `pi-adapter.test.ts`): `-e` 인자 구성, 없는 확장 건너뛰기, 허용 경로에 넣지 않음, 컨테이너 마운트 목록.
- 실제 Pi(`test/contract/extension-library-pi.test.ts`, `test:pi`): 보관함의 파일 확장과 패키지 확장이 `--no-extensions`에서도 명령으로 나오고 패키지의 스킬·프롬프트도 읽히는지, 도구가 허용 목록에 따라 켜지고 꺼지는지. 저장소의 기본 Pi(`tools/pi-runtime`, 1.8.0)로 돕니다. Pi 1.5.2로는 돌리지 않았습니다.
- 두 npm 코드 사본의 동등성(`test/gateway/npm-parity.test.ts`).
- 화면 시험(웹, 앱): 화면을 만들 때.
- 구현 뒤 실제 레지스트리의 작은 패키지 하나로 설치해 봅니다. 결과는 `docs/extension-library-cautions.md`의 "확인 기록"에 적습니다.

## 구현자에게 맡긴 것

상태 파일의 형식, 화면의 배치, 시험 파일 나누기, 오류 문구(문서에는 코드의 문구를 옮겨 적는다).

## 확인하지 못한 것

컨테이너 안에서의 실제 로드, Linux의 npm 위치, 앞단 프록시의 요청 시간 제한, `-e`가 패키지의 테마를 읽는지, Pi 1.5.2에서의 계약 시험, 데스크탑 앱에서 관문이 npm을 찾는지, 실제 레지스트리 설치. `docs/extension-library-cautions.md`의 "확인하지 않은 것"에 같은 목록이 있습니다.
