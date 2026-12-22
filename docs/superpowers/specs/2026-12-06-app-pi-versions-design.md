# 데스크탑 앱에서 Pi 버전 설치와 삭제

날짜: 2026-12-06. 대상: 데스크탑 앱(MAGENTA Cowork)만. 서버 설치와 웹 화면은 바뀌지 않습니다.

## 무엇을 왜

앱은 Pi 한 버전(`tools/pi-runtime`의 1.8.0)을 설치 파일에 넣고, 처음 켤 때 실행기가 그것을 `<데이터>\nfs\agent\runtime\pi\1.8.0`으로 복사합니다. 다른 버전을 쓰려면 지금까지는 손으로 그 옆에 npm 설치를 해야 했습니다. 앱 사용자는 Node도 npm도 없는 경우가 많으므로, 관리자가 앱 안에서 버전을 더하고 지우게 합니다.

## 소유자가 정한 것

1. 설치와 삭제는 Electron 주 프로세스가 합니다. 앱 화면(`desktop/web/`)에 관리 화면 하나("Pi 버전")를 더합니다. `src/`, `web/`, `examples/`, `tools/single-node.mjs`는 고치지 않고 관문 엔드포인트도 새로 만들지 않습니다.
2. 앱이 알려 주는 곳은 공개 npm 레지스트리 `https://registry.npmjs.org/` 하나뿐이고, 패키지 이름은 `@earendil-works/pi-coding-agent`로 고정, 정확한 버전과 그 의존 패키지만 요청합니다. 다만 의존 패키지가 다른 주소의 타르볼이나 git 주소를 가리키면 npm은 앱의 검사(아래 설치 5)보다 먼저 그 주소에서 받아 옵니다. 검사가 설치를 거절하고 임시 폴더를 지우므로 그 파일은 실행되지도 남지도 않지만, 다른 주소에 아무 요청도 가지 않는다는 보장은 아닙니다. 설치 스크립트는 돌리지 않습니다(`--ignore-scripts`). 무결성은 npm이 레지스트리의 값으로 검사하며 이를 끄는 설정은 없습니다. 레지스트리나 미러를 고르는 설정은 없습니다.
3. npm은 설치 파일이 `node.exe` 옆(`resources\node\node_modules\npm`)에 넣고, 앱은 그 `node.exe`로 돌립니다. 개발 실행은 PATH의 `node` 옆 npm을 씁니다.
4. 보이는 버전은 1.5.0 이상의 정식 `x.y.z`뿐이고, 레지스트리에 있는 것에서 고릅니다(버전을 적는 칸은 없습니다). 시험한 버전(1.5.2, 1.8.0. 목록은 `desktop/lib/pi-versions.mjs`의 `TESTED` 한 곳)은 "시험함", 나머지는 "시험하지 않은 버전"으로 보입니다.
5. 지우기는 그 버전을 쓰는 프로파일이 있으면(이름을 보이고 먼저 바꾸라고 안내), 설치된 버전이 그것 하나뿐이면, 앱에 포함된 버전이면(다음에 켤 때 실행기가 다시 복사합니다) 거절합니다. 강제로 지우는 방법은 없고, 지울 때는 한 번 묻습니다.
6. 한 번에 하나만 합니다. 취소 단추는 없고 진행 중임을 보입니다. 10분을 넘긴 설치는 멈추고 실패로 알립니다. 중간에 끊긴 설치나 삭제는 설치된 것으로 보이지 않습니다.

## 데이터

- **설치된 버전**: `<NFS_ROOT>\agent\runtime\pi\<버전>\node_modules\@earendil-works\pi-coding-agent\dist\bundle\cli.js`가 있는 폴더. 관문의 `GET /v1/admin/runtimes`(`src/gateway/admin.ts`)가 같은 규칙으로 목록을 만들고, 프로파일은 `profile.json`의 `runtimeVersion`으로 하나를 가리킵니다. 폴더 안은 실행기가 복사하는 `tools/pi-runtime`과 같은 모양입니다(정확한 버전을 적은 `package.json`, `package-lock.json`, `node_modules`).
- **앱에 포함된 버전**: 설치 폴더의 `resources\platform\tools\pi-runtime`에 든 Pi의 버전(`pi-manager.mjs`의 `bundledVersion`).
- **쓰는 프로파일**: `<NFS_ROOT>\agent\profiles\<이름>\profile.json`의 `runtimeVersion`. 화면의 목록에서는 읽지 못하는 파일을 건너뜁니다. 지우기는 그렇지 않고 읽지 못하면 거절합니다("삭제" 순서).
- **진행 중인 작업과 마지막 결과**: 주 프로세스의 메모리에만 둡니다(앱을 다시 켜면 없음).

## 모듈

| 파일 | 하는 일 |
|---|---|
| `desktop/lib/pi-versions.mjs` | 순수 규칙: 버전 이름 검사(`parseVersion`, 앞에 0 없는 `x.y.z`만), 숫자 순서, 설치 대상(1.5.0 이상), 지우기 규칙(`removalProblem`), 설치 뒤 `package-lock.json` 검사(`lockProblem`), 끝나지 않은 버전 폴더의 문구(`incompleteProblem`), npm 명령줄(`npmArgs`)과 환경(`npmEnv`), 설치된 버전과 프로파일 읽기 |
| `desktop/lib/pi-manager.mjs` | 레지스트리 목록 읽기, 설치, 삭제, 한 번에 하나, 10분 제한, 로그. 시험용 매개변수(`registry`, `timeoutMs`, `retryMs`, `env`, `fetch`, `rename`, `renameWaitMs`, `kill`, `killGraceMs`)는 코드로만 줄 수 있고 앱은 주지 않습니다. 앱은 `dataDir`(연결 검사의 기준)를 줍니다 |
| `desktop/lib/admin-check.mjs` | 창의 쿠키로 관문 `/auth/me`를 물어 관리자인지 봅니다 |
| `desktop/main.mjs`, `desktop/preload.cjs` | IPC 세 개를 잇기만 합니다 |
| `desktop/web/src/admin/PiVersions.tsx`, `admin/pi-versions.ts` | 화면과 그 문구 |

## 설치와 삭제의 순서

설치:

0. 모든 설치와 삭제는 먼저 `runtime\pi`와 npm 작업 폴더(`<데이터>\app\npm`)의 실제 경로(`realpath`, 없는 폴더는 있는 가장 깊은 위쪽 폴더까지)가 데이터 폴더의 실제 경로 아래의 같은 자리인지 봅니다. 다르면(junction이나 symlink) "데이터 폴더 안의 폴더가 다른 곳을 가리키는 연결이라 멈췄습니다."로 거절하고 실제 경로는 로그에 적습니다. 확인과 쓰기 사이에 바뀌는 것은 막지 않습니다. 앱이 닫히기 시작했으면(`stop()`) 모든 새 작업을 거절합니다.
1. 버전 이름이 `parseVersion`과 1.5.0 이상을 통과하고, 마지막으로 읽은 레지스트리 목록에 있어야 합니다(목록이 없으면 그때 읽습니다). 목록 읽기는 다른 주소로 넘기는 답을 따라가지 않고(`redirect: "error"`) 실패로 보며, 깨진 JSON이나 `versions`가 없는 답은 빈 목록이 아니라 "npm 레지스트리의 버전 목록을 읽지 못했습니다."입니다. 화면이 보낸 값은 믿지 않습니다.
2. `<버전>` 폴더가 이미 있으면 거절합니다.
3. `<버전>.tmp-<앱 주 프로세스 pid>\pkg\`에 정확한 버전을 적은 `package.json`을 쓰고 그 안에서 npm을 돌립니다. 바깥 이름은 실행기의 남은 폴더 규칙(`.tmp-<pid>`이고 그 pid가 살아 있지 않으면 다음 시작에 지움)에 맞추고, `cli.js`는 한 단계 더 안쪽에 생기므로 관문이 그 폴더를 설치된 버전으로 보지 않습니다. 요청의 모양(형제 임시 폴더 `<버전>.tmp-<pid>`)에서 한 단계를 더한 까닭이 이것입니다: npm이 `cli.js`를 풀어 놓은 순간부터 이름을 바꾸기 전까지 `1.6.1.tmp-1234`가 관문의 이름 규칙(`^[0-9A-Za-z._-]+$`)을 통과해 프로파일 화면에 버전으로 보였을 것입니다.
4. 설치된 패키지의 `package.json` 버전이 요청한 버전과 같고 `cli.js`가 있는지 봅니다.
5. npm이 쓴 `pkg\package-lock.json`을 읽어 `packages`에 Pi 패키지 자신의 항목(`node_modules/@earendil-works/pi-coding-agent`)이 요청한 버전으로 있고, 뿌리(`""`)가 아닌 모든 항목이 레지스트리 주소(`https://registry.npmjs.org/`)로 시작하는 `resolved`와 비어 있지 않은 `integrity`를 가졌는지 봅니다(`pi-versions.mjs`의 `lockProblem`). 받아들이는 모양은 둘입니다. 레지스트리 주소와 무결성 값이 모두 있는 항목, 그리고 npm이 `inBundle`로 표시한 항목(레지스트리 패키지의 타르볼 안에 들어 있어 부모 항목의 무결성 값이 덮고, 잠금 파일에 두 값이 없습니다). 뒤의 것은 키에서 마지막 `node_modules/<이름>`을 뗀 부모 항목이 검사를 이미 통과했을 때만 받아들입니다(맨 위 항목이거나 부모가 없거나 부모가 거절되면 거절). 그래서 항목이 하나도 없거나 Pi 항목이 없는 빈 잠금 파일도 거절합니다. 거절 문구에 든 `resolved`는 로그에 방식, 호스트, 경로만 적고 계정, 질의, 조각은 적지 않습니다. 거절하는 것은 URL 타르볼과 git 주소(`resolved`가 레지스트리 밖), 무결성 값이 없는 항목, `resolved`가 없는 선택(optional) 항목, 다른 폴더를 가리키는 `link` 항목, 읽지 못하거나 모양이 틀린 잠금 파일입니다. 앱에 든 `tools/pi-runtime`의 잠금 파일 122개 항목(뿌리 하나와 레지스트리 항목 121개)은 모두 받아들이는 모양입니다. 거절하면 임시 폴더를 지우고 "의존 패키지 가운데 npm 레지스트리 밖에서 받았거나 무결성 값이 없는 것이 있어 설치를 거절했습니다."와 로그 안내를 보이며 어느 항목인지는 로그에만 적습니다.
6. `pkg`를 `<버전>`으로 이름을 바꿉니다(같은 디스크라 한 번에 바뀝니다). Windows에서 백신이 막 풀린 파일 약 16,000개를 검사하는 동안 폴더 이름 바꾸기가 `EPERM`, `EBUSY`, `EACCES`로 잠깐 거절될 수 있어, 이 세 코드는 0.25초 간격으로 20번(약 5초)까지 다시 해 보고 그 밖의 오류는 곧바로 실패로 칩니다. 기다림은 비동기라 창이 멈추지 않습니다. 삭제의 이름 바꾸기도 같습니다. 그 뒤 바깥 임시 폴더를 지웁니다. 실패하면 임시 폴더만 지웁니다.

설치된 모양이 아닌 폴더: `runtime\pi\<버전>`이 있는데 `cli.js`가 없으면(손으로 하던 설치가 끝나지 않은 것일 수 있습니다. `tools/single-node.mjs`도 그렇게 봅니다) 설치할 수 있는 버전 표에 "설치할 수 없음"으로 두고 그 폴더 경로와 "직접 마저 설치하거나 지운 뒤 새로고침하세요"를 보입니다. 앱은 그 폴더를 덮어쓰거나 지우지 않습니다.

삭제: 쓰는 프로파일은 `nfs\agent\profiles`를 읽어 정합니다. 폴더나 `profile.json`을 읽지 못하면(없는 프로파일 폴더는 "없음", `profile.json`이 없는 폴더는 프로파일이 아님, 관문의 `listProfiles`와 같습니다) "프로파일 폴더(<경로>)…를 읽지 못해 … 지우지 않았습니다."로 거절합니다(목록 화면은 읽지 못한 것을 건너뜁니다). 확인과 폴더 옮기기 사이에 관리자가 프로파일을 저장하는 경합은 받아들입니다(`docs/desktop-app-cautions.md`). 이름 검사와 지우기 규칙을 통과하면 `<버전>.tmp-<pid>\`를 만들고 `<버전>`을 그 안으로 옮긴 뒤 통째로 지웁니다. 옮기기가 실패하면(파일 사용 중) 아무것도 바뀌지 않습니다. 지우기가 덜 되면 남은 것은 이름이 바뀐 임시 폴더라 목록에 나오지 않고, 다음에 켤 때 실행기가 지웁니다.

앱을 닫으면(`pi.stop()`) 먼저 닫히는 중이라는 표시를 하고 돌던 npm을 끝냅니다. 기다리던 설치(목록 읽기, 캐시 지우기)는 npm을 띄우기 전과 이름을 바꾸기 전에 그 표시를 보고 실패로 끝나며 임시 폴더를 지웁니다. 끝나지 못한 임시 폴더는 다음에 켤 때 실행기가 지웁니다. 10분이 지나 끝낼 때는 `taskkill`(`SystemRoot`가 절대 경로이고 있을 때만 거기서, 아니면 `C:\Windows`) 뒤에 `kill()`도 부르고, 5초 안에 끝나지 않으면 그 npm은 포기한 채 설치를 실패로 알리고 작업 중 표시를 풉니다(로그에 적고, 그 npm이 잡은 폴더는 기다리지 않고 지우기를 시도만 합니다). npm은 `node` 옆 `node_modules/npm`이나 `../lib/node_modules/npm`(Linux의 Node 설치, 2026-12-22)에서 찾으며, 찾지 못하면 "npm을 찾지 못해 설치할 수 없습니다."입니다.

로그에는 이 PC의 절대 경로가 적히고, 설치가 끝나지 않은 폴더의 경로는 화면에도 보입니다. 폴더를 관리자에게 알리는 것이 이 설계의 요구라 그대로 둡니다.

## npm을 사용자 설정에서 떼어 놓기

| 설정이 들어오는 곳 | 막는 법 |
|---|---|
| 사용자 `.npmrc`(토큰, 다른 레지스트리, 프록시, `ignore-scripts=false`, `script-shell`) | `--userconfig=<데이터>\app\npm\user-npmrc`(빈 파일). 또 `HOME`, `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`가 모두 `<데이터>\app\npm\home` 아래를 가리킵니다 |
| 전역 `npmrc`(`<prefix>\etc\npmrc`) | `--globalconfig=<데이터>\app\npm\global-npmrc`(빈 파일. npm은 한 파일을 둘에 쓰지 못하게 합니다) |
| 프로젝트 `.npmrc` | npm은 `package.json`이 있는 가장 가까운 폴더(앱이 막 만든 `pkg\`, 거기에는 `.npmrc`가 없음)를 프로젝트로 보지만, 거기서 멈추지 않고 위 폴더를 계속 올라가 그 폴더의 `package.json`이 `workspaces`로 `pkg\`를 가리키면 그 폴더를 작업 공간 뿌리로 삼아 그곳에 설치하고 그곳의 `.npmrc`(범위 레지스트리, 토큰, 프록시, `strict-ssl`, `cafile`)를 읽습니다(`@npmcli/config`의 `loadLocalPrefix`, 이 PC의 npm 11.12.1에서 읽음). `--workspaces=false`가 그 걸음을 멈추는 스위치라 명령줄에 넣었습니다. 그러면 위 폴더(`runtime\pi`, 데이터 폴더, 그 위 어느 폴더)의 `.npmrc`는 읽히지 않고 거기에 아무것도 쓰이지 않습니다. 시험은 데이터 폴더의 윗 폴더에 `"workspaces": ["**"]`인 `package.json`과 다른 레지스트리를 가리키는 `.npmrc`를 두고, 그 서버가 받은 요청이 0개이고 윗 폴더에 `node_modules`와 `package-lock.json`이 생기지 않는 것을 보며, 스위치를 빼면 실패합니다 |
| 환경 변수(`npm_config_*`, `NODE_OPTIONS`, `HTTP(S)_PROXY`, `NODE_TLS_REJECT_UNAUTHORIZED`, `PATH` 등) | 자식의 환경은 허용 목록(`SystemRoot`, `windir`, `ComSpec`, `PATHEXT`, `NUMBER_OF_PROCESSORS`, `PROCESSOR_ARCHITECTURE`, `OS`)과 위의 집 폴더만으로 새로 만듭니다(이름은 대소문자를 가리지 않고 찾습니다) |
| npm 자체의 `npmrc`(설치 폴더의 npm 옆. 명령줄로 끌 수 없습니다) | `desktop/scripts/dist.mjs`가 만드는 PC의 이 파일이 Node 설치 때의 한 줄 `prefix=${APPDATA}\npm`과 다르면 설치 파일을 만들지 않습니다. 그 한 줄은 `APPDATA`(앱의 집 폴더) 아래를 가리킵니다. 개발 실행은 개발자의 npm이라 이 검사가 없습니다 |
| 명령줄 | `--workspaces=false`, `--registry=https://registry.npmjs.org/`, `--cache=<데이터>\app\npm\cache`, `--ignore-scripts`, `--no-audit`, `--no-fund`, `--omit=dev`, `--no-update-notifier`, `--no-progress`. 셸 없이(`spawn`, 인자 배열, `shell: false`, `windowsHide: true`) 돌립니다 |

`<데이터>\app\npm\`(집 폴더, 캐시, 빈 설정 파일)은 작업마다 새로 만들고 끝나면 지웁니다. npm의 출력은 `<데이터>\logs\pi-versions.log`에만 쓰고 화면에는 짧은 문장만 보입니다.

시험(`test/desktop/pi-manager.test.ts`)은 집 폴더의 `.npmrc`, `AppData\Roaming\npm\etc\npmrc`, 데이터 폴더와 `runtime\pi`의 `.npmrc`에 다른 레지스트리, 범위 레지스트리(`@earendil-works:registry=`), 그 가짜 레지스트리 주소의 토큰, `ignore-scripts=false`, `script-shell`, 프록시를 적고, 환경 변수 `npm_config_registry`, `NPM_CONFIG_IGNORE_SCRIPTS=false`, `npm_config_userconfig`, `NODE_OPTIONS=--require <표시 파일을 쓰는 스크립트>`, `HTTP(S)_PROXY`를 준 채로 설치합니다. 다른 레지스트리 자리의 서버가 받은 요청이 0개이고, 가짜 레지스트리가 받은 요청에 `authorization` 머리글이 없고, 설치 스크립트와 `NODE_OPTIONS` 스크립트의 표시 파일이 생기지 않는 것을 봅니다.

## 의존 패키지의 고정

앱에 포함된 버전(1.8.0)은 잠금 파일(`package-lock.json`)로 의존 패키지가 고정되어 있지만, 그 밖의 버전에는 그런 고정이 없습니다. 의존 패키지는 설치하는 날 레지스트리에서 새로 정해지므로, 같은 버전을 다른 날 설치하면 하위 의존 패키지의 버전이 다를 수 있습니다. 앱은 npm이 끝난 뒤 npm이 쓴 `package-lock.json`을 읽어, 모든 패키지가 레지스트리 주소에서 왔고 무결성 값이 있을 때만 설치를 받아들입니다(`inBundle` 항목은 검사를 통과한 항목 아래에 있을 때만, 규칙은 위 설치 5). 의존 패키지가 URL 타르볼이나 git 주소를 가리키면 npm은 앱의 검사보다 먼저 그 주소에서 받아 오고, 앱은 그 뒤에 설치를 거절하며 지웁니다. 그 파일은 실행되지도 남지도 않지만, 다른 주소에 닿지 않는다는 보장은 아닙니다. 잠금 파일을 읽지 못해도 거절합니다.

## 로그

`logs\pi-versions.log`는 작업을 시작할 때 1MiB를 넘었으면 끝의 256KiB만 남기고 줄입니다(데스크탑 코드에는 다른 로그를 줄이는 방식이 없어 이 파일에만 둡니다). npm은 실패하면 캐시 폴더(`_logs`)의 자세한 로그를 가리키는데 그 폴더는 작업이 끝나며 지워지므로, 실패한 설치에서는 그 로그의 끝 16KiB를 `pi-versions.log`에 옮겨 적습니다.

## 화면과 IPC

- `cowork:pi-versions`(상태), `cowork:pi-install`(버전), `cowork:pi-remove`(버전). 상태는 설치된 버전(앱에 포함, 시험함, 쓰는 프로파일, 지울 수 없는 까닭), 레지스트리에서 설치할 수 있는 버전 또는 읽지 못한 까닭, 진행 중인 작업, 마지막 결과입니다.
- 셋 다 다른 IPC처럼 관문의 출처에서 온 요청만 받고(`fromGateway`), 더해서 창에 로그인한 사용자가 관리자여야 합니다. 주 프로세스가 창 세션의 쿠키(`session.cookies.get`)로 관문 `/auth/me`를 묻고 `admin`이 `true`일 때만 답합니다. 실패하면 모두 "관리자만 쓸 수 있습니다."입니다. 또 앱이 켠 서버가 준비되었다고 알려진 동안(앱의 상태가 `ready`, 서버가 끝나면 `failed`, 이 상태는 앱을 닫을 때만 벗어나므로 다시 켜야 합니다)에만 답하고, 그 밖에는 "서버가 켜져 있을 때만 쓸 수 있습니다."입니다. 앱의 상태는 실행기가 끝날 때만 `ready`를 벗어납니다. 관문만 끝나면 실행기가 5초 뒤(`RESTART_MS`) 다시 띄우는 동안에도 `ready`이고, 그 사이에 다른 프로그램이 그 포트를 잡으면 실행기가 서비스를 끄는 데 15초까지(`STOP_WAIT_MS`) 쓴 뒤에야 `failed`가 되므로 이 확인이 닫히지 않는 틈은 몇 초에서 많게는 25초쯤입니다. 이 틈을 쓰려면 같은 PC의 프로그램이 그 포트를 잡고 사용자가 창을 새로고침해 그 프로그램에 로그인해야 합니다. 서버가 끝난 뒤 그 포트를 다른 프로그램이 잡아도 그 프로그램의 `/auth/me` 답으로 관리자가 되지 못하게 하기 위해서입니다.
- 설치할 수 있는 버전 가운데 설치된 어느 버전보다 숫자로 높은 것에는 "설치된 어느 버전보다 높아, 설치하면 구독 로그인과 갱신이 이 버전의 코드로 바뀝니다."를 한 줄 보이고, 그 줄의 **설치**는 같은 문장으로 한 번 묻습니다(`admin/pi-versions.ts`의 `takesOverLogin`. 숫자로 시작하지 않는 이름의 폴더는 관문이 모든 버전보다 낮게 보므로 비교에서 뺍니다). 관문이 구독 로그인과 갱신을 설치된 버전 가운데 가장 높은 것으로 하기 때문입니다(`src/gateway/subscriptions.ts`의 `highest`). 단추는 버전 이름이 든 이름("Pi 1.6.1 설치", "Pi 1.6.1 지우기")을 갖고, "불러오는 중…"은 `role="status"`입니다.
- 앱 밖(브라우저, `window.cowork`가 없음)에서는 메뉴에 없고 `#piVersions`는 채팅으로 갑니다(`views.ts`의 `groupsFor`, `fromHash`).
- 프로파일 화면은 열릴 때마다 `GET /v1/admin/runtimes`를 읽으므로, 설치나 삭제 뒤 프로파일 관리로 옮기면 새 목록이 보입니다(고친 곳 없음).

## 하지 않은 것

- 취소 단추, 강제 삭제, 버전을 직접 적는 칸, 레지스트리·미러·프록시 설정. 사내 프록시나 TLS 가로채기가 있는 망에서는 설치가 되지 않습니다(`docs/desktop-app-cautions.md`).
- 서버 설치의 같은 기능. 서버 설치는 runbook 2장과 8장대로 손으로 설치합니다.
- 진행률(퍼센트). 진행 중이라는 문장만 보입니다.
