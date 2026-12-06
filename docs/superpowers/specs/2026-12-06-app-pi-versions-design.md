# 데스크탑 앱에서 Pi 버전 설치와 삭제

날짜: 2026-12-06. 대상: 데스크탑 앱(MAGENTA Cowork)만. 서버 설치와 웹 화면은 바뀌지 않습니다.

## 무엇을 왜

앱은 Pi 한 버전(`tools/pi-runtime`의 1.8.0)을 설치 파일에 넣고, 처음 켤 때 실행기가 그것을 `<데이터>\nfs\agent\runtime\pi\1.8.0`으로 복사합니다. 다른 버전을 쓰려면 지금까지는 손으로 그 옆에 npm 설치를 해야 했습니다. 앱 사용자는 Node도 npm도 없는 경우가 많으므로, 관리자가 앱 안에서 버전을 더하고 지우게 합니다.

## 소유자가 정한 것

1. 설치와 삭제는 Electron 주 프로세스가 합니다. 앱 화면(`desktop/web/`)에 관리 화면 하나("Pi 버전")를 더합니다. `src/`, `web/`, `examples/`, `tools/single-node.mjs`는 고치지 않고 관문 엔드포인트도 새로 만들지 않습니다.
2. 받는 곳은 공개 npm 레지스트리 `https://registry.npmjs.org/`뿐이고, 패키지 이름은 `@earendil-works/pi-coding-agent`로 고정, 정확한 버전과 그 의존 패키지만 받습니다. 설치 스크립트는 돌리지 않습니다(`--ignore-scripts`). 무결성은 npm이 레지스트리의 값으로 검사하며 이를 끄는 설정은 없습니다. 레지스트리나 미러를 고르는 설정은 없습니다.
3. npm은 설치 파일이 `node.exe` 옆(`resources\node\node_modules\npm`)에 넣고, 앱은 그 `node.exe`로 돌립니다. 개발 실행은 PATH의 `node` 옆 npm을 씁니다.
4. 보이는 버전은 1.5.0 이상의 정식 `x.y.z`뿐이고, 레지스트리에 있는 것에서 고릅니다(버전을 적는 칸은 없습니다). 시험한 버전(1.5.2, 1.8.0. 목록은 `desktop/lib/pi-versions.mjs`의 `TESTED` 한 곳)은 "시험함", 나머지는 "시험하지 않은 버전"으로 보입니다.
5. 지우기는 그 버전을 쓰는 프로파일이 있으면(이름을 보이고 먼저 바꾸라고 안내), 설치된 버전이 그것 하나뿐이면, 앱에 포함된 버전이면(다음에 켤 때 실행기가 다시 복사합니다) 거절합니다. 강제로 지우는 방법은 없고, 지울 때는 한 번 묻습니다.
6. 한 번에 하나만 합니다. 취소 단추는 없고 진행 중임을 보입니다. 10분을 넘긴 설치는 멈추고 실패로 알립니다. 중간에 끊긴 설치나 삭제는 설치된 것으로 보이지 않습니다.

## 데이터

- **설치된 버전**: `<NFS_ROOT>\agent\runtime\pi\<버전>\node_modules\@earendil-works\pi-coding-agent\dist\bundle\cli.js`가 있는 폴더. 관문의 `GET /v1/admin/runtimes`(`src/gateway/admin.ts`)가 같은 규칙으로 목록을 만들고, 프로파일은 `profile.json`의 `runtimeVersion`으로 하나를 가리킵니다. 폴더 안은 실행기가 복사하는 `tools/pi-runtime`과 같은 모양입니다(정확한 버전을 적은 `package.json`, `package-lock.json`, `node_modules`).
- **앱에 포함된 버전**: 설치 폴더의 `resources\platform\tools\pi-runtime`에 든 Pi의 버전(`pi-manager.mjs`의 `bundledVersion`).
- **쓰는 프로파일**: `<NFS_ROOT>\agent\profiles\<이름>\profile.json`의 `runtimeVersion`. 읽지 못하는 파일은 건너뜁니다.
- **진행 중인 작업과 마지막 결과**: 주 프로세스의 메모리에만 둡니다(앱을 다시 켜면 없음).

## 모듈

| 파일 | 하는 일 |
|---|---|
| `desktop/lib/pi-versions.mjs` | 순수 규칙: 버전 이름 검사(`parseVersion`, 앞에 0 없는 `x.y.z`만), 숫자 순서, 설치 대상(1.5.0 이상), 지우기 규칙(`removalProblem`), npm 명령줄(`npmArgs`)과 환경(`npmEnv`), 설치된 버전과 프로파일 읽기 |
| `desktop/lib/pi-manager.mjs` | 레지스트리 목록 읽기, 설치, 삭제, 한 번에 하나, 10분 제한, 로그. 시험용 매개변수(`registry`, `timeoutMs`, `retryMs`, `env`, `fetch`)는 코드로만 줄 수 있고 앱은 주지 않습니다 |
| `desktop/lib/admin-check.mjs` | 창의 쿠키로 관문 `/auth/me`를 물어 관리자인지 봅니다 |
| `desktop/main.mjs`, `desktop/preload.cjs` | IPC 세 개를 잇기만 합니다 |
| `desktop/web/src/admin/PiVersions.tsx`, `admin/pi-versions.ts` | 화면과 그 문구 |

## 설치와 삭제의 순서

설치:

1. 버전 이름이 `parseVersion`과 1.5.0 이상을 통과하고, 마지막으로 읽은 레지스트리 목록에 있어야 합니다(목록이 없으면 그때 읽습니다). 화면이 보낸 값은 믿지 않습니다.
2. `<버전>` 폴더가 이미 있으면 거절합니다.
3. `<버전>.tmp-<앱 주 프로세스 pid>\pkg\`에 정확한 버전을 적은 `package.json`을 쓰고 그 안에서 npm을 돌립니다. 바깥 이름은 실행기의 남은 폴더 규칙(`.tmp-<pid>`이고 그 pid가 살아 있지 않으면 다음 시작에 지움)에 맞추고, `cli.js`는 한 단계 더 안쪽에 생기므로 관문이 그 폴더를 설치된 버전으로 보지 않습니다. 요청의 모양(형제 임시 폴더 `<버전>.tmp-<pid>`)에서 한 단계를 더한 까닭이 이것입니다: npm이 `cli.js`를 풀어 놓은 순간부터 이름을 바꾸기 전까지 `1.6.1.tmp-1234`가 관문의 이름 규칙(`^[0-9A-Za-z._-]+$`)을 통과해 프로파일 화면에 버전으로 보였을 것입니다.
4. 설치된 패키지의 `package.json` 버전이 요청한 버전과 같고 `cli.js`가 있는지 봅니다.
5. `pkg`를 `<버전>`으로 이름을 바꾸고(같은 디스크라 한 번에 바뀝니다) 바깥 임시 폴더를 지웁니다. 실패하면 임시 폴더만 지웁니다.

삭제: 이름 검사와 지우기 규칙을 통과하면 `<버전>.tmp-<pid>\`를 만들고 `<버전>`을 그 안으로 옮긴 뒤 통째로 지웁니다. 옮기기가 실패하면(파일 사용 중) 아무것도 바뀌지 않습니다. 지우기가 덜 되면 남은 것은 이름이 바뀐 임시 폴더라 목록에 나오지 않고, 다음에 켤 때 실행기가 지웁니다.

앱을 닫으면 돌던 npm을 끝냅니다(`pi.stop()`). 그 임시 폴더는 다음에 켤 때 실행기가 지웁니다.

## npm을 사용자 설정에서 떼어 놓기

| 설정이 들어오는 곳 | 막는 법 |
|---|---|
| 사용자 `.npmrc`(토큰, 다른 레지스트리, 프록시, `ignore-scripts=false`, `script-shell`) | `--userconfig=<데이터>\app\npm\user-npmrc`(빈 파일). 또 `HOME`, `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`가 모두 `<데이터>\app\npm\home` 아래를 가리킵니다 |
| 전역 `npmrc`(`<prefix>\etc\npmrc`) | `--globalconfig=<데이터>\app\npm\global-npmrc`(빈 파일. npm은 한 파일을 둘에 쓰지 못하게 합니다) |
| 프로젝트 `.npmrc` | npm은 `package.json`이 있는 가장 가까운 폴더를 프로젝트로 봅니다. 그 폴더는 앱이 막 만든 `pkg\`이고 거기에는 `.npmrc`가 없습니다. 위 폴더(`runtime\pi`, 데이터 폴더)의 `.npmrc`는 읽지 않습니다 |
| 환경 변수(`npm_config_*`, `NODE_OPTIONS`, `HTTP(S)_PROXY`, `NODE_TLS_REJECT_UNAUTHORIZED`, `PATH` 등) | 자식의 환경은 허용 목록(`SystemRoot`, `windir`, `ComSpec`, `PATHEXT`, `NUMBER_OF_PROCESSORS`, `PROCESSOR_ARCHITECTURE`, `OS`)과 위의 집 폴더만으로 새로 만듭니다(이름은 대소문자를 가리지 않고 찾습니다) |
| npm 자체의 `npmrc`(설치 폴더의 npm 옆. 명령줄로 끌 수 없습니다) | `desktop/scripts/dist.mjs`가 만드는 PC의 이 파일이 Node 설치 때의 한 줄 `prefix=${APPDATA}\npm`과 다르면 설치 파일을 만들지 않습니다. 그 한 줄은 `APPDATA`(앱의 집 폴더) 아래를 가리킵니다. 개발 실행은 개발자의 npm이라 이 검사가 없습니다 |
| 명령줄 | `--registry=https://registry.npmjs.org/`, `--cache=<데이터>\app\npm\cache`, `--ignore-scripts`, `--no-audit`, `--no-fund`, `--omit=dev`, `--no-update-notifier`, `--no-progress`. 셸 없이(`spawn`, 인자 배열, `shell: false`, `windowsHide: true`) 돌립니다 |

`<데이터>\app\npm\`(집 폴더, 캐시, 빈 설정 파일)은 작업마다 새로 만들고 끝나면 지웁니다. npm의 출력은 `<데이터>\logs\pi-versions.log`에만 쓰고 화면에는 짧은 문장만 보입니다.

시험(`test/desktop/pi-manager.test.ts`)은 집 폴더의 `.npmrc`, `AppData\Roaming\npm\etc\npmrc`, 데이터 폴더와 `runtime\pi`의 `.npmrc`에 다른 레지스트리, 범위 레지스트리(`@earendil-works:registry=`), 그 가짜 레지스트리 주소의 토큰, `ignore-scripts=false`, `script-shell`, 프록시를 적고, 환경 변수 `npm_config_registry`, `NPM_CONFIG_IGNORE_SCRIPTS=false`, `npm_config_userconfig`, `NODE_OPTIONS=--require <표시 파일을 쓰는 스크립트>`, `HTTP(S)_PROXY`를 준 채로 설치합니다. 다른 레지스트리 자리의 서버가 받은 요청이 0개이고, 가짜 레지스트리가 받은 요청에 `authorization` 머리글이 없고, 설치 스크립트와 `NODE_OPTIONS` 스크립트의 표시 파일이 생기지 않는 것을 봅니다.

## 화면과 IPC

- `cowork:pi-versions`(상태), `cowork:pi-install`(버전), `cowork:pi-remove`(버전). 상태는 설치된 버전(앱에 포함, 시험함, 쓰는 프로파일, 지울 수 없는 까닭), 레지스트리에서 설치할 수 있는 버전 또는 읽지 못한 까닭, 진행 중인 작업, 마지막 결과입니다.
- 셋 다 다른 IPC처럼 관문의 출처에서 온 요청만 받고(`fromGateway`), 더해서 창에 로그인한 사용자가 관리자여야 합니다. 주 프로세스가 창 세션의 쿠키(`session.cookies.get`)로 관문 `/auth/me`를 묻고 `admin`이 `true`일 때만 답합니다. 실패하면 모두 "관리자만 쓸 수 있습니다."입니다.
- 앱 밖(브라우저, `window.cowork`가 없음)에서는 메뉴에 없고 `#piVersions`는 채팅으로 갑니다(`views.ts`의 `groupsFor`, `fromHash`).
- 프로파일 화면은 열릴 때마다 `GET /v1/admin/runtimes`를 읽으므로, 설치나 삭제 뒤 프로파일 관리로 옮기면 새 목록이 보입니다(고친 곳 없음).

## 하지 않은 것

- 취소 단추, 강제 삭제, 버전을 직접 적는 칸, 레지스트리·미러·프록시 설정. 사내 프록시나 TLS 가로채기가 있는 망에서는 설치가 되지 않습니다(`docs/desktop-app-cautions.md`).
- 서버 설치의 같은 기능. 서버 설치는 runbook 2장과 8장대로 손으로 설치합니다.
- 진행률(퍼센트). 진행 중이라는 문장만 보입니다.
