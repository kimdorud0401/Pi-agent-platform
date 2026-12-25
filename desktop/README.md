# MAGENTA Cowork 데스크탑 앱

설치 파일 하나(Windows는 `.exe`, RHEL 8 이상 Linux는 `.rpm`)로 플랫폼을 이 PC에서만 씁니다. 앱을 켜면 서버(`tools/single-node.mjs`)가 뜨고 창 하나에 앱 화면(이 폴더의 `web/`, 관문이 `WEB_DIR`로 내보냅니다)이 열리며, 창을 닫으면 서버가 내려갑니다. 앱 화면은 관문의 웹 화면(저장소의 `web/`)을 복사해 따로 고친 것이고, 설계는 `docs/superpowers/specs/2026-12-04-app-screen-design.md`, 결정의 이유는 `docs/adr/0006-app-screen-is-a-separate-copy-of-the-web-screen.md`입니다. 앱의 설계는 `docs/superpowers/specs/2026-12-04-desktop-app-design.md`, 결정의 이유는 `docs/adr/0005-desktop-app-launches-the-unchanged-server-with-its-own-node.md`, 사용자용 안내는 `docs/runbook.md` 25장에 있습니다.

이 폴더는 자기 `package.json`을 가집니다(`web/`과 같은 방식). 루트의 `npm ci`, `npm test`, `npm run typecheck`는 Electron을 받지 않습니다.

Pi 버전: 앱 화면의 관리 → Pi 버전에서 관리자가 npm 레지스트리(`registry.npmjs.org`)의 다른 Pi 버전을 데이터 폴더에 설치하고 지웁니다. 주 프로세스가 설치 파일에 든 `node.exe`와 npm으로 하고, 앱 화면은 IPC로 부르기만 합니다. 설계는 `docs/superpowers/specs/2026-12-06-app-pi-versions-design.md`, 안내는 `docs/runbook.md` 25장 "Pi 버전", 위험은 `docs/desktop-app-cautions.md`. 웹 화면과 서버 설치에는 없는 기능입니다. 받는 곳: npm에는 레지스트리 주소 하나만 알려 주고 버전 목록도 그 주소에서만 읽지만(다른 주소로 넘기면 따라가지 않고 실패로 봅니다), 의존 패키지가 다른 주소의 타르볼이나 git 주소를 가리키면 npm은 앱의 검사보다 먼저 그 주소에서 받아 옵니다. 앱은 npm이 끝난 뒤 `package-lock.json`을 보고 설치를 거절하며, 그렇게 받은 파일은 실행하지도 남기지도 않습니다.

확장: 앱 화면에도 관리 → 확장과 프로파일 편집의 확장 칸이 있습니다(웹 화면 파일의 사본. 앱 창에서는 보지 않았습니다). Pi 버전과 달리 주 프로세스가 아니라 앱이 띄운 관문이 npm을 돌립니다. 관문은 설치 파일의 `resources\node\node.exe`로 돌므로 그 옆의 npm(`resources\node\node_modules\npm`)을 그대로 쓰고, Electron 쪽 코드는 바뀌지 않습니다. 같은 격리 규칙(`--ignore-scripts`, 빈 npm 설정, 고른 환경 변수, `package-lock.json` 검사)이 `lib/pi-versions.mjs`·`lib/pi-manager.mjs`와 `src/gateway/npm-install.ts` 두 곳에 있고, `test/gateway/npm-parity.test.ts`가 둘이 같은 인자와 검사를 내는지 묶습니다. 이 폴더의 npm 코드를 고치면 그 시험을 돌립니다. 안내는 `docs/runbook.md` 3장 "참고: 확장 보관함"과 25장 "확장", 결정은 `docs/adr/0008-gateway-runs-npm.md`, 위험은 `docs/extension-library-cautions.md`.

구독 로그인: 앱 화면의 관리 → 모델 서버 맨 위에 구역 "구독 로그인"이 있고, 프로파일 편집의 "사용할 모델"에 Anthropic·OpenAI 구독 카탈로그의 모델이 모델 서버의 모델과 나란히 나옵니다. "로그인 페이지 열기"는 `main.mjs`의 `setWindowOpenHandler`가 기본 브라우저로 엽니다. 안내는 `docs/runbook.md` 3장 "참고: 구독 로그인"과 25장, 위험은 `docs/subscription-login-cautions.md`(앱에서는 셸이 있는 세션이 토큰 파일을 읽을 수 있습니다).

## 폴더

| 파일 | 하는 일 |
|---|---|
| `main.mjs` | Electron 주 프로세스. 한 벌만 뜨게 하고, 포트를 고르고, `cowork.env`를 준비하고, 실행기를 띄우고, 창을 연다. 시작·끄는 중·실패 쪽은 HTML을 `<데이터>\app\page.html`에 써서 `loadFile`로 띄운다(`data:` 주소는 `file:` 그림을 읽지 못하고 그림을 주소에 넣으면 길이 한도를 넘는다). 쓰기가 실패하면(디스크가 가득 참, 파일이 잠김) 스플래시 그림을 뺀 같은 HTML을 `data:` 주소로 띄우고(`lib/page-source.mjs`), 끄는 일과 실패 처리는 그 때문에 멈추지 않는다. 쪽의 두 링크(`cowork:open-logs`, `cowork:retry`)는 지금 주소가 `file:`이나 `data:`이면 처리한다(경로에 `%`, `[`, `]`가 있어도 맞는다) |
| `preload.cjs` | 창과 화면 사이 통로. 화면에 `window.cowork`의 함수 일곱(`pickFolder`, `readCards`, `writeCards`, `piVersions`, `installPi`, `removePi`, `attention`)만 내준다. 샌드박스 창의 preload라 CommonJS이고 `contextBridge`와 `ipcRenderer`만 쓴다. 주 프로세스는 요청을 보낸 쪽 주소가 관문의 출처일 때만 답하고, Pi 버전 셋은 창에 로그인한 사용자가 관리자일 때만 답한다(창의 쿠키로 관문 `/auth/me`를 묻는다). `attention(on)`은 불리언 하나만 받아, 켜면 창 제목을 `확인 필요 · <원래 제목>`으로 바꾸고 창에 초점이 없으면 작업 표시줄을 깜빡이며, 끄거나 창이 초점을 얻으면 깜빡임을 끈다(끄면 제목을 되돌린다) |
| `lib/pi-versions.mjs` | Pi 버전의 순수 규칙: 버전 이름 검사(앞에 0 없는 `x.y.z`), 숫자 순서, 설치 대상(1.5.0 이상), 시험한 버전 목록 `TESTED`(1.5.2, 1.8.0. 이 한 곳에만 있다), 지우기 규칙, 설치 뒤 `package-lock.json` 검사(`lockProblem`), npm 명령줄(`--workspaces=false` 포함)과 환경, 설치된 버전과 프로파일이 쓰는 버전 읽기 |
| `lib/pi-manager.mjs` | Pi 버전 설치·삭제. 한 번에 하나, 10분 제한, `<버전>.tmp-<pid>\pkg`에 설치한 뒤 이름 바꾸기(Windows에서 잠깐 거절되면 약 5초까지 다시 함), 삭제는 임시 폴더로 옮긴 뒤 지우기. 큰 폴더 지우기는 비동기. 설치는 npm이 쓴 `package-lock.json`에 요청한 버전의 Pi 패키지 항목이 있고, 모든 패키지가 레지스트리 주소와 무결성 값을 가졌을 때만 받아들임(`inBundle` 항목은 검사를 통과한 항목 아래에 있을 때만, `link`는 거절). 설치와 삭제 전에 `runtime\pi`와 npm 작업 폴더가 데이터 폴더 밖을 가리키는 연결(junction, symlink)이 아닌지 보고, 앱이 닫히기 시작하면(`stop()`) 새 npm을 띄우거나 이름을 바꾸지 않고 실패로 끝내며, 종료 요청을 듣지 않는 npm은 잠시 뒤 포기하고 작업 중 표시를 풂. 지우기는 프로파일 폴더를 읽지 못하면 거절. npm의 출력은 `<데이터>\logs\pi-versions.log`에(1MiB를 넘으면 끝 256KiB만 남김) |
| `lib/admin-check.mjs` | 창의 쿠키로 관문 `/auth/me`를 물어 관리자인지 본다. 실패는 모두 아니라고 본다 |
| `lib/cards-file.mjs` | 시작 카드 파일(`<데이터>\app\start-cards.json`)의 검사·읽기·쓰기(모르는 항목은 상속된 이름 `constructor` 등까지 거절). 읽기는 파일을 고치지 않고, 쓰기는 임시 파일에 쓴 뒤 이름을 바꾼다 |
| `lib/settings.mjs` | 데이터 폴더의 기본 자리(`defaultDataDir`), 앱이 정하는 값(`ownedSettings`)과 설정 파일 덮어쓰기(`setKeys`), 줄 지우기(`removeKeys`: 앞 공백, `export `, `=` 둘레 공백이 있는 줄도 `parseEnv`가 그 키로 읽으므로 지운다) |
| `lib/linux-parts.mjs` | Linux 판에 싣는 라이브러리 이름(`LIBS`), 모든 RHEL 8에 있어 싣지 않는 것(`BASE_LIBS`), 빠진 것 찾기(`missingLibs`) |
| `lib/bundled-env.mjs` | 앱의 환경에 더하는 것(`bundledEnv`): 실은 `rg`·`fd`(Linux는 `git`·`xdg-open`도)를 `PATH` 맨 뒤에 |
| `windows-tools.json`, `scripts/windows-tools.mjs`, `lib/unpack.mjs` | Windows 판에 싣는 `rg.exe`·`fd.exe`를 꺼낼 압축 파일의 주소와 sha256, 받아서 `stage/windows`로 모으는 스크립트, 압축 푸는 함수 |
| `scripts/pinned-files.mjs` | 주소와 sha256으로 못박은 파일 받기(`~/.cache/magenta-cowork-dist/`에 남겨 다시 받지 않음) |
| `linux-packages.json`, `scripts/linux-parts.mjs` | 그것을 꺼낼 Rocky 8·EPEL 8 패키지의 주소와 sha256, 받아서 `stage/linux`와 `stage/fonts`로 모으는 스크립트 |
| `linux/` | rpm의 설치·제거 스크립트와, PC에 없는 라이브러리만 앱 폴더에 잇는 `link-libs.sh` |
| `lib/portable-node.mjs` | Linux 판에 실을 node가 RHEL 8(glibc 2.28)에서 뜨는지: 요구하는 glibc 판과 배포판 라이브러리에 기대는지를 본다(`scripts/dist.mjs`가 부른다) |
| `lib/page-source.mjs` | 쪽 파일을 쓰지 못할 때 `data:` 주소로 바꾸는 판단 |
| `lib/ports.mjs` | `pickPort`: 원하는 포트가 비어 있으면 그것, 아니면 운영체제가 주는 빈 포트 |
| `lib/readiness.mjs` | 관문 `/healthz`가 200이고 에이전트 서버 포트에 접속되면 준비된 것 |
| `lib/runner.mjs` | 실행기를 IPC 통로와 함께 띄우고, `"stop"`을 보내고, 늦으면 프로세스 트리를 끝낸다(Windows `taskkill`, Linux는 실행기의 프로세스 그룹에 `SIGKILL`) |
| `lib/state.mjs` | 앱 상태 하나: `starting → ready → stopping → stopped`, 그리고 `failed` |
| `lib/layout.mjs` | 설치판과 개발 실행이 다른 유일한 곳: 어떤 `node`, 어떤 npm(설치판 `resources\node\node_modules\npm`, 개발은 PATH의 `node` 옆), 어떤 플랫폼 폴더, 어떤 앱 화면 폴더(설치판 `resources\app-web`, 개발 `desktop/web/dist`), 어떤 기본 제공 패키지 폴더(`bundledDir`: 설치판 `resources\bundled`, 개발 `desktop/bundled`)를 쓰는가(`runtimeLayout`). `useAppWeb`은 그 폴더에 `index.html`이 있는지만 본다. 있으면 `cowork.env`의 `WEB_DIR`을 그 폴더로 쓰고, 없으면 `WEB_DIR` 줄을 지워 관문이 웹 화면을 내보내게 한다 |
| `lib/bundled.mjs` | 자유 프로파일에 기본 제공 패키지를 붙이는 규칙(아래 "기본 제공 패키지"). 파일을 읽고 쓰지만 `electron`은 모르며 던지지 않는다. `attachBundled`, 켜고 끄기 `setBundledOn`, 상태 읽기 `bundledState`, 기본값 `DEFAULT_ON`(superpowers 켬, pi-subagents 끔) |
| `lib/prune-subagents.mjs`, `scripts/prune-subagents.mjs` | pi-subagents에서 다른 회사 CLI를 띄우는 내장 에이전트 파일 여섯을 지운다(만들기가 부르고, 개발 실행은 손으로 부른다) |
| `bundled/` | 설치 파일에 실리는 남의 패키지: `superpowers/`(복사해 커밋), `pi-subagents/`(`package.json`과 `package-lock.json`만 커밋), `THIRD-PARTY-NOTICES.md`. `scripts/vendor-superpowers.mjs`가 superpowers를 다시 가져온다 |
| `web/` | 앱 화면. 자기 `package.json`과 빌드를 가진다. `web/README.md`와 기능 목록 `web/docs/parity.md` |
| `lib/pages.mjs` | "시작하는 중"(소유자의 스플래시 그림 `pages/splash.webp`를 가운데에, 뒤에 CSS로만 흐르는 별, 스크립트 없음), "끄는 중", 실패 쪽(이유, 로그 끝줄, "로그 폴더 열기", 화면만 못 열었을 때 "다시 열기"). 셋 다 앱 화면과 같은 짙은 바탕 |
| `pages/splash.webp`, `pages/icon.png`, `build/icon.png` | 소유자의 원본(`brand/`)에서 만든 파생 그림(스플래시, 창의 아이콘, 설치 파일의 아이콘). `build/`는 포장 파일에 들지 않으므로 창은 `pages/icon.png`를 쓴다(`main.mjs`는 설치판과 개발 실행에서 같은 경로). 실행 파일과 설치 파일의 아이콘은 electron-builder가 `build/icon.png`로 넣는다(`electron-builder.yml`의 `signExecutable: false`: 서명만 하지 않는다). `scripts/brand.mjs`가 만든다 |
| `scripts/brand.mjs` | `npm --prefix desktop run brand`: `brand/`의 원본에서 파생 그림을 다시 만든다(`sharp` 필요, 개발 의존). 결과는 커밋하므로 빌드에는 `sharp`가 필요 없다 |
| `lib/app-version.mjs` | 만들 때 올리는 버전 번호: 다음 번호(`nextVersion`)와 `package.json`·`package-lock.json`의 새 글(`packageText`, `lockText`). 파일은 읽고 쓰지 않는 순수 함수 |
| `scripts/dist.mjs` | 설치 파일을 만드는 명령(버전 번호도 올린다) |
| `electron-builder.yml` | 포장 설정 |

`lib/`는 `electron`을 가져오지 않으므로 루트 `npm test`가 `test/desktop/`에서 그대로 시험합니다.

## 표지 그림

원본 다섯 장은 `brand/`에 그대로 둡니다(고치지 않습니다). `npm --prefix desktop run brand`가 파생 그림을 만듭니다.

| 파생 | 어떻게 |
|---|---|
| `web/public/brand/icon.png` (256), `build/icon.png`와 `pages/icon.png` (512) | 둥근 네모 밖의 검정을 투명하게. 모서리에서 어두운 픽셀을 따라 닿는 곳을 바깥으로 보고 마스크를 조금 줄여 검은 띠가 남지 않게 했다 |
| `web/public/brand/logo-dark.webp` | **투명하게 했다.** 검은 바탕: 가장 밝은 채널을 투명도로 삼고 색을 그 값으로 나눈다(어두운 화면 위에서만 쓴다) |
| `web/public/brand/logo-light.webp`, `logo-light-full.webp` | **투명하게 했다.** 밝은 바탕(254,252,253)을 흰색으로 맞춘 뒤 흰색을 투명으로 바꾼다(밝은 화면 위에서만 쓴다) |
| `pages/splash.webp` | 투명하게 하지 않고 높이 1200px로 줄이기만 했다. 시작 쪽에서 양옆을 바탕에 녹인다 |

## 개발 중 실행

저장소를 그대로 플랫폼 폴더로, PATH의 `node`(22.19 이상)를 서버 실행에 씁니다. 포장하지 않습니다.

```sh
npm ci                        # 저장소 루트
npm run build:web             # 웹 화면(web/dist). 앱 화면이 없을 때 대신 뜹니다
npm run build:app-web         # 앱 화면(desktop/web/dist). 없으면 창에 웹 화면이 뜹니다
npm run setup:pi              # 채팅을 하려면(Pi 런타임)
npm --prefix desktop ci
npm --prefix desktop/bundled/pi-subagents ci --ignore-scripts --omit=peer   # pi-subagents를 쓰려면(없으면 그 패키지는 붙지 않습니다)
node desktop/scripts/prune-subagents.mjs                                     # 설치 파일과 같게 다른 회사 CLI용 에이전트를 지웁니다
npm --prefix desktop start
```

진짜 `%LOCALAPPDATA%\MagentaCowork`를 건드리지 않으려면 데이터 폴더를 바꿉니다.

```sh
MAGENTA_COWORK_DATA='C:\Users\me\Temp\mc-data' npm --prefix desktop start   # PowerShell: $env:MAGENTA_COWORK_DATA='...'
```

## 설치 파일 만들기

**Linux(`.rpm`).** 같은 명령을 64비트 Linux에서 돌리면 `desktop/dist/magenta-cowork-<버전>.x86_64.rpm`이 나옵니다. 두 운영체제의 파일은 각자의 운영체제에서만 만듭니다(그 PC의 node, npm과 운영체제별 패키지가 들어가므로). 아래 순서는 Windows로 적었고 Linux에서 다른 것은 다음과 같습니다. 쓰는 사람의 안내는 `docs/runbook.md` 25장 "Linux (RHEL 8)".

- nodejs.org의 Node 압축 파일로 만들어야 합니다. 1단계에서 node가 glibc 2.28보다 새 것을 요구하거나 배포판 라이브러리에 기대면 멈추고, `rpmbuild`(RHEL `rpm-build`, Ubuntu `rpm`)가 없어도 멈춥니다.
- npm은 `<node>/../lib/node_modules/npm`에서 가져와 `stage/node/node_modules/npm`에 둡니다(`node`는 `stage/node/node`). 그 폴더에 `npmrc`가 있으면(빈 파일 말고) 멈춥니다.
- 모은 뒤 모든 파일을 누구나 읽게 맞추고(설치된 파일은 root 것), 심볼릭 링크가 절대 경로이거나 깨졌으면 멈춥니다.
- electron-builder의 fpm은 자기 OpenSSL을 `LD_LIBRARY_PATH`로 물려주는데, RHEL 8의 `rpmbuild`는 그러면 뜨지 않습니다. 그래서 그 변수를 지우고 진짜 `rpmbuild`를 부르는 작은 스크립트(`stage/shims/rpmbuild`)를 `PATH` 맨 앞에 두고 포장합니다. 패키지에는 들어가지 않습니다.
- 폐쇄망에서도 깔리게 외부 의존을 두지 않습니다. `linux-packages.json`의 패키지를 `~/.cache/magenta-cowork-dist/`로 받아 sha256을 견주고 `stage/linux`에 풉니다(`curl`, `rpm2cpio`, `cpio`, `readelf`가 필요하고 없으면 1단계에서 멈춥니다). 마지막에 실은 파일과 앱이 찾는 라이브러리 가운데 빠진 것이 있으면 멈춥니다. Electron을 올린 뒤 여기서 멈추면 `LIBS`와 `linux-packages.json`에 더합니다.
- 포장된 폴더는 `dist/linux-unpacked`입니다.

```sh
npm --prefix desktop ci
npm --prefix desktop run dist             # 끝자리를 올립니다: 0.1.0 -> 0.1.1
npm --prefix desktop run dist -- minor    # 가운데를 올리고 끝자리는 0으로: 0.1.1 -> 0.2.0
npm --prefix desktop run dist -- major    # 앞자리를 올리고 나머지는 0으로: 0.2.0 -> 1.0.0
npm --prefix desktop run dist -- same     # 그대로: 다른 운영체제에서 이미 만든 버전의 짝을 만들 때
```

**버전 번호.** 만들 때마다 번호가 저절로 올라갑니다(시험으로 만든 것도 올라갑니다). 기준은 `desktop-v0.1.0` 표지가 붙은 커밋의 0.1.0이고, 그 뒤 첫 판이 0.1.1입니다. `patch`, `minor`, `major`, `same` 밖의 인자는 아무것도 쓰기 전에 오류로 멈춥니다. 새 번호는 `desktop/package.json`의 `version`과 `desktop/package-lock.json` 맨 위의 두 `version`(최상위와 `packages[""]`)에 쓰고(들여쓰기와 줄 끝은 그대로), `[dist] version 0.1.0 -> 0.1.1`로 보입니다. 설치 파일 이름(`MAGENTA-Cowork-Setup-<버전>.exe`)과 창 제목(`MAGENTA Cowork 0.1.1`)이 이 번호를 따릅니다. 번호가 올라간 `package.json`과 `package-lock.json`은 만들기가 잘 끝난 뒤 **커밋해야 합니다**(안 하면 다음에 만들 때 같은 번호를 다시 씁니다). 아래 점검이 끝난 뒤 `npm run build:web` 앞에서 올리고, 그 뒤 어느 단계든 실패하면(멈춤, 예외, 자식 명령의 실패, Ctrl-C) 두 파일을 만들기 전 글 그대로 되돌리고 `[dist] build failed: version stays 0.1.0`을 보인 뒤 실패로 끝납니다. 실패한 만들기는 번호를 쓰지 않습니다.

순서는 다음과 같습니다. 어느 단계든 실패하면 거기서 멈춥니다. 1~3은 번호를 올리기 전이고, 올리는 일은 3과 4 사이입니다.

1. 이 PC의 Node가 22.19 이상인지 봅니다. 설치 파일에 들어가는 `node.exe`가 이 Node이기 때문입니다.
2. `tools/pi-runtime/node_modules`가 없으면 `npm run setup:pi`를 안내하고 멈춥니다.
3. 설치 파일에 들어갈 폴더(`src/`, `extensions/`, `skills/`, `tools/single-node.mjs`, `tools/pi-runtime/`, `web/`, `desktop/web/`, 루트의 `package.json`·`package-lock.json`·`single-node.env.example`)에 git이 모르는 파일(추적하지 않는 파일과 무시하는 파일)이 있으면 그 목록을 보이고 멈춥니다(`git status --porcelain --ignored`). 예외는 npm이 만드는 `tools/pi-runtime/node_modules/`, `web/node_modules/`, `web/dist/`, `desktop/web/node_modules/`, `desktop/web/dist/`뿐입니다. 고쳤지만 커밋하지 않은 파일은 멈추지 않고 고친 그대로 들어갑니다. 그래서 git이 있어야 하고, 저장소가 아닌 폴더에서는 만들 수 없습니다.
4. `npm run build:web`과 `npm run build:app-web`. 각각 `npm --prefix web ci`, `npm --prefix desktop/web ci`로 `node_modules`를 지우고 다시 받고, `web/dist`와 `desktop/web/dist`를 새로 만듭니다.
5. `desktop/stage/`를 지우고 `desktop/stage/platform/`에 `src/`, `extensions/`, `skills/`, `tools/single-node.mjs`, `tools/pi-runtime/`(`node_modules` 포함), `web/dist/`, `package.json`, `package-lock.json`, `single-node.env.example`을 복사하고, `desktop/web/dist/`를 `desktop/stage/app-web/`으로 복사한 뒤(플랫폼 폴더 밖입니다. 플랫폼 폴더는 서버 코드 그대로입니다), `stage/platform`에서 `npm ci --omit=dev`를 합니다(저장소의 `node_modules`는 건드리지 않습니다). `desktop/bundled`(`node_modules` 제외)를 `stage/bundled/`로 복사하고 `stage/bundled/pi-subagents`에서 `npm ci --ignore-scripts --omit=peer`를 한 뒤(남의 설치 스크립트는 돌리지 않습니다) `lib/prune-subagents.mjs`로 내장 에이전트 여섯 파일을 지웁니다(하나라도 없으면 패키지 구성이 바뀐 것이므로 멈춥니다). 3단계의 점검에 `desktop/bundled`도 들어가며, 예외는 `desktop/bundled/pi-subagents/node_modules/`입니다.
6. 이 PC의 `node.exe`를 `desktop/stage/node/node.exe`로, 그 Node에 딸린 npm(`node.exe` 옆의 `node_modules\npm`)을 `desktop/stage/node/node_modules/npm`으로 복사합니다. 앱이 Pi 버전을 설치할 때 쓰는 npm입니다. npm 폴더에 `bin/npm-cli.js`나 `LICENSE`가 없거나, 그 폴더의 `npmrc`가 Node 설치 때의 한 줄(`prefix=${APPDATA}\npm`)이 아니면 1단계 무렵(빌드 전에) 멈춥니다. npm은 그 파일을 명령줄과 상관없이 읽으므로, 만드는 PC에서 그곳에 적은 토큰이나 프록시가 모든 앱에 실려 가지 않게 하려는 것입니다. 이 PC(Node 24.15.0)의 npm은 11.12.1, 파일 1,740개, 10,520,303바이트입니다. npm의 라이선스는 Artistic-2.0이고, 그 `LICENSE`와 의존 패키지(MIT, ISC, Apache-2.0, BlueOak-1.0.0, BSD-2/3-Clause, CC0-1.0, CC-BY-3.0)의 라이선스 파일이 폴더째 함께 들어갑니다(앱이 따로 모아 보이는 고지 목록은 없습니다).
   `windows-tools.json`의 `rg.exe`와 `fd.exe`를 받아 라이선스(ripgrep 자체의 것은 crates.io의 소스 묶음에서)와 함께 `desktop/stage/windows/`에 둡니다. 8단계에서 `dist/win-unpacked/resources/windows`와 견줍니다.
7. `desktop/dist/`를 지운 뒤(전에 만든 파일이 아래 비교를 통과시키지 않게) electron-builder가 `desktop/dist/MAGENTA-Cowork-Setup-<버전>.exe`(사용자별 NSIS, 서명 없음)를 만듭니다. 실행 파일에는 아이콘과 버전 정보를 넣습니다(서명만 하지 않습니다. `signExecutable: false`). 그 도구(rcedit)는 처음 만들 때 electron-builder가 내려받습니다(`winCodeSign-2.6.0`). 플랫폼은 asar 밖 `resources/platform/`에, 앱 화면은 `resources/app-web/`에, `node.exe`와 npm은 `resources/node/`(`node.exe`, `node_modules/npm/`)에 들어갑니다. 창 코드(`main.mjs`, `preload.cjs`, `lib/`, `pages/`)는 `resources/app.asar` 안에 있습니다.
8. `stage/platform`과 `dist/win-unpacked/resources/platform`, `stage/app-web`과 `dist/win-unpacked/resources/app-web`, `stage/bundled`와 `dist/win-unpacked/resources/bundled`(점으로 시작하는 폴더 `superpowers/.pi`와 `.md` 파일 포함), `stage/node`와 `dist/win-unpacked/resources/node`의 파일을 하나씩 견줍니다. electron-builder는 `node_modules`를 말없이 빼는 일이 있어서, 빠진 파일이 있으면 목록을 보이고 실패로 끝냅니다. 빠져도 되는 것은 `scripts/dist.mjs`의 `MAY_BE_MISSING`에 이름으로 적은 것뿐입니다(지금은 의존 패키지의 시험 폴더에 있는 빈 표시 파일 `.gitkeep`).

만들기가 저장소에 쓰는 곳은 `web/node_modules`, `web/dist`, `desktop/web/node_modules`, `desktop/web/dist`, `desktop/stage`, `desktop/dist` 여섯입니다. `desktop/dist`, `desktop/stage`, `desktop/node_modules`는 git에 올리지 않습니다.

조용히 설치하려면 `MAGENTA-Cowork-Setup-<버전>.exe /S /D=<설치 폴더>`입니다(`/D=`는 맨 끝에 두고 따옴표를 쓰지 않습니다).

## 기본 제공 패키지 (자유 프로파일)

설치 파일에는 남의 Pi 패키지 둘이 들어 있고, 자유 프로파일(`free`)에는 이 가운데 **superpowers만 기본으로 붙습니다. pi-subagents는 설치 파일에 들어 있지만 기본으로 꺼져 있습니다**(이유와 켜는 방법은 아래). 서버로 운영하는 플랫폼과 `default` 등 다른 프로파일에는 영향이 없습니다. 프로파일로 파일을 복사하지 않고(세션마다 프로파일의 `agent/`가 통째로 복사되므로), `<프로파일>\agent\settings.json`의 `packages`에 설치 폴더의 절대 경로를 문자열로 적습니다(앞으로 가는 빗금). 시작할 때 `profile.json`이 있고 `free: true`일 때만 하며, 첫 실행처럼 프로파일이 아직 없으면 서버가 준비된 직후 창을 열기 전에 한 번 더 합니다(`main.mjs`의 `attachPackages`). 실패(깨진 JSON, 쓰기 오류, 모양이 다른 파일)는 시작을 막지 않고 `logs\bundled.log`에 한 줄 남기고 파일을 그대로 둡니다.

| 패키지 | 버전 | 들어 있는 것 | 붙는 경로 |
|---|---|---|---|
| superpowers (obra), 기본 켬 | v7.0.2, 커밋 `22f0b463e7a5e579904dd6211a520321035526f7` | 스킬 15개, Pi 확장 `.pi/extensions/superpowers.ts` | `<bundled>/superpowers` |
| pi-subagents (nicobailon), 기본 끔 | 0.90.0 (의존 6개: 이름, 버전, 라이선스는 `bundled/THIRD-PARTY-NOTICES.md`) | 확장(`subagent` 도구 등), 스킬 2개, 프롬프트, 내장 에이전트 | `<bundled>/pi-subagents/node_modules/pi-subagents` |

스킬 15개: `brainstorming`, `diagnosing-superpowers`, `dispatching-parallel-agents`, `executing-plans`, `finishing-a-development-branch`, `receiving-code-review`, `requesting-code-review`, `subagent-driven-development`, `systematic-debugging`, `test-driven-development`, `using-git-worktrees`, `using-superpowers`, `verification-before-completion`, `writing-plans`, `writing-skills`.

**기본 동작은 패키지 그대로입니다.** 스킬은 Pi가 `<available_skills>`로 모델에 보여 주고 모델이 스스로 고릅니다. superpowers의 확장은 모델 요청마다 `using-superpowers` 안내 글(4,152자)을 끼웁니다(두 패키지를 모두 켜고 실제 Pi 1.8.0과 가짜 모델로 잰 값. 이전의 4,184자, 4,367자는 정리 전이거나 파일에서 센 값이었습니다). 사용자가 이름으로 부를 때는 채팅 입력에 `/skill:<이름>`을 손으로 칩니다. 앱의 `/` 명령 목록(`src/gateway/commands.ts`)은 프로파일 자신의 `agent/skills`에 더해 `settings.json`의 `packages`에 절대 경로로 적힌 패키지의 스킬도 파일에서 읽어 나열하므로 기본 제공 스킬도 거기에 나오고, 프로파일 스킬 탭에는 "패키지에서 온 스킬"로 읽기 전용으로 보입니다. 패키지의 프롬프트와 확장이 등록한 명령은 나오지 않습니다.

**붙이는 규칙** (패키지마다. 표식 `<데이터>\app\bundled-packages.json`에 앱이 쓴 경로와, 켜고 끈 기록이 있으면 그 상태를 적습니다):

| 상황 | 하는 일 |
|---|---|
| 처음, 기록 없음 | 기본값(`DEFAULT_ON`: superpowers 켬, pi-subagents 끔)대로 켜는 것만 `packages` 끝에 더한다 |
| 켬이고 파일이 온전함 | 항목이 있게 한다. 표식에 적힌 옛 경로(앱을 올리거나 설치 폴더를 옮김)의 항목은 지금 경로로 바꾼다 |
| 표식에 경로가 있는데 `settings.json`에 없음 | 사용자가 지운 것: 끔으로 기록하고 다시 넣지 않는다. 단 `settings.json`이 없거나 `packages` 목록이 없으면(프로파일을 다시 만들었거나 `nfs` 폴더를 지움) 지운 것으로 보지 않고 처음처럼 붙인다 |
| 앱의 항목이란 | 표식에 적힌 경로와 같은 항목, 또는 지금 기본 제공 경로와 같은 **경로 문자열**(표식에 경로가 없어도, 표식 파일이 없어도). 필터가 든 객체 모양의 항목은 표식에 그 경로가 적혀 있을 때만 앱 것이고, 아니면 사용자가 직접 적은 것이라 끄거나 온전하지 않아도 지우지 않고 바꾸지도 않는다 |
| 끔이거나 파일이 온전하지 않음 | 앱의 항목만 뺀다(표식에 경로가 있든 없든, 표식 기록이 `{ "on": false }`든 `{ "path": null, "on": false }`든, 표식 파일이 없어 기본값이 끔이든). 사용자가 직접 적은 객체 항목과 다른 키는 그대로. 온전하지 않은 쪽은 켬 상태를 유지하므로 파일이 돌아오면 다시 붙는다 |
| 표식의 기록 모양 | `{ "path": 문자열 또는 null, "on": true 또는 false }`이고 둘 다 생략할 수 있다(`path`가 없으면 null). 모양이 틀린 기록(객체가 아님, `on`이 불리언이 아님, `path`가 문자열도 null도 아님)은 `bundled.log`에 한 줄 남기고 기록이 없는 것으로 본다(나머지는 계속 처리한다) |
| 어느 패키지든 처음 붙음(기본값으로는 superpowers: 그 확장의 안내 글 끼우기에 필요함) | `profile.json`의 `piExtensions`를 한 번 `true`로 하고 표식에 적는다. 이후 관리자가 끄거나 껐다 켜도 다시 켜지 않고 되돌리지도 않는다. 단 `settings.json`에 `packages` 목록이 없을 때(다시 만든 프로파일) 붙이면 처음으로 보고 한 번 더 켠다 |
| 온전함의 기준 | superpowers: `skills/using-superpowers/SKILL.md`와 `.pi/extensions/superpowers.ts`. pi-subagents: `node_modules/pi-subagents/package.json`과 그 `pi.extensions`가 가리키는 파일, 그리고 옆의 `package-lock.json`의 `packages`에 적힌 모든 패키지의 `node_modules/<이름>/package.json`(잠금 파일이 없거나 읽을 수 없으면 온전하지 않음) |

앱이 설치 폴더가 바뀐 뒤 옛 경로의 항목을 지금 경로로 바꿀 때 사용자가 그 항목에 붙여 둔 필터(객체 모양의 `skills`, `extensions` 등)는 사라집니다(의도한 동작). 코드는 이름이 `free`인 프로파일 폴더만 보고(`profile.json`이 `free: true`여야 함), 그 프로파일이 나중에 자유 프로파일이 아니게 되어도 이미 적힌 항목과 `piExtensions: true`는 그대로 남습니다.

`settings.json`은 임시 파일에 쓴 뒤 이름을 바꾸고(다른 키와 항목은 그대로, 바꿀 것이 없으면 쓰지 않음) 없으면 만듭니다. 켜고 끄는 함수(`setBundledOn`)와 상태 읽기(`bundledState`)는 있지만 아직 화면이 없습니다.

**비용** (실제 Pi 1.8.0과 가짜 모델로 한 PC에서 잰 값입니다. 두 패키지를 모두 켠 상태이고 PC와 모델에 따라 다릅니다): 첫 요청 본문 약 6,311자 → 26,550자. 스킬 목록은 17개(superpowers 15개, `council-mode`, `pi-subagents`)이고 `using-superpowers` 안내 글 4,152자가 모델 요청마다 붙습니다. 세션 시작(만들기에서 첫 사건까지)은 패키지가 없으면 약 0.4초, 둘 다 켜고 컴파일 캐시가 데워져 있으면 약 2~3초, 캐시가 차가우면 4~6초입니다. **superpowers만 켠 상태(기본값)는 마지막 실행에서 재지 않았습니다.** 그래서 그 요청 크기는 적지 않습니다. 앞선 조사에서 superpowers만 켜고(안내 글을 줄이기 전) 잰 세션 시작은 약 0.49초였습니다. 맡긴 일의 자식 세션에도 붙습니다. `piExtensions`를 켜면 Pi 내장 도구(`codemode`, `tool_search`)와 `<프로파일>\agent\extensions`에 손으로 넣어 둔 확장도 함께 읽힙니다.

**pi-subagents를 기본으로 끈 이유** (켜 두고 관찰한 것): `subagent`는 기본이 분리된 백그라운드 실행이고, 자식이 끝나면 확장이 부모 Pi에 새 턴을 스스로 시작시킵니다. 이 턴이 도는 동안 플랫폼은 세션이 돌고 있지 않다고 알리고, 열려 있는 화면은 다시 열거나 새로고침하기 전까지 갱신되지 않으며, 그 사이 보낸 사용자 메시지는 `Agent is already processing`으로 "internal error"가 되어 기록되지 않고, 중단은 자식에도 그 턴에도 듣지 않으며, 자식의 모델 호출과 그 턴은 사용량에 잡히지 않았습니다. 세션을 지우거나 앱의 서버를 멈추면 자식 프로세스는 끝났습니다. pi-subagents 자신의 `asyncByDefault: false` 설정은 문서에 있지만 써 보지 않았습니다. 플랫폼이 Pi가 시작한 턴을 다루기 전까지 켜는 것은 사용자의 책임입니다.

**pi-subagents를 켜고 끄는 방법** (화면은 아직 없습니다): 앱을 끄고 `<데이터>\app\bundled-packages.json`을 열어 `packages`에서 그 패키지의 `"on"`을 `true`(켬) 또는 `false`(끔)로 고치고(기록이 없으면 `"pi-subagents": { "on": true }`를 더합니다) 앱을 다시 시작합니다. 켜면 시작할 때 `settings.json`에 항목이 들어가고, 끄면 파일이 온전해도 항목이 빠집니다(`test/desktop/bundled.test.ts`의 "pi-subagents를 켜는 방법"과 "path가 없는 기록"). 이미 켜져 있는데 켬을 다시 적거나 `path`를 `null`로 적어도 끄면 항목이 빠집니다.

**깨진 파일의 위험** (재현함): 온전함 검사는 파일이 있는지만 봅니다. 검사를 통과한 파일(예: `bundle/index.js`)이 깨져 있으면 그 프로파일의 모든 세션이 502 "agent failed to start"로 실패하고 화면에는 원인이 나오지 않습니다. 고치려면 앱을 다시 설치(복구)하거나, 표식 파일에서 그 패키지를 `"on": false`로 하고 다시 시작합니다(검사가 온전하다고 해도 항목이 빠집니다. 테스트로 확인).

**다른 에이전트용 내용은 뺐습니다.**
- superpowers: Pi가 읽는 것(`skills/`, `.pi/`, `package.json`, `LICENSE`)만 복사하고, `skills/using-superpowers/references/`의 antigravity, claude-code, codex, gemini, hermes, muse 도구 설명 여섯 파일을 지웠으며, `using-superpowers`의 "Platform Adaptation" 목록은 Pi 줄만, `writing-skills`의 12번 줄은 첫 문장만 남겼습니다. 나머지는 태그와 바이트까지 같고, 지운 파일과 고친 곳 전부는 `bundled/superpowers/SOURCE.md`에 있습니다. 다시 가져오기: `node desktop/scripts/vendor-superpowers.mjs`(임시 폴더에 받아 복사하고 고치며, 기대한 글이 없으면 멈춥니다. 받은 코드는 실행하지 않습니다).
- pi-subagents: 내장 에이전트 `claude-code`, `codex-exec`, `cursor-agent`와 각각의 `-writer`(`agents/*.md` 여섯 파일)를 지웁니다. 패키지는 내장 에이전트를 `agents/` 폴더를 훑어 찾으므로(`src/agents/agents.js`) 지우면 그 에이전트가 없을 뿐이고, 다른 곳에 기본값으로 이름이 적혀 있지 않습니다(`BUILTIN_AGENT_NAMES`는 런타임 에이전트의 이름 충돌 검사에만 쓰입니다). 그래서 설치된 패키지는 이 파일들만 레지스트리 압축 파일과 다릅니다. 외부 CLI 실행 코드(`src/runs/shared/*-adapter.js`)는 그대로이므로 사용자가 직접 쓴 에이전트 정의가 `runner: external-cli`를 지정하면 여전히 그 CLI를 띄울 수 있습니다. 또 pi-subagents는 에이전트 정의를 앱 데이터 폴더 밖(`%USERPROFILE%.agents`, 프로파일의 `agent/agents/`, 믿은 프로젝트의 `.agents/`, 전역 npm 패키지)에서도 읽으므로 거기서도 그런 정의가 들어올 수 있습니다(`docs/desktop-app-cautions.md`). 설치 파일을 만들 때의 번들용 `npm ci`는 만드는 PC의 npm 설정을 따르고(플랫폼 단계와 같음), 무결성은 잠금 파일이 고정합니다.
- pi-subagents 버전을 올릴 때: `bundled/pi-subagents/package.json`의 버전을 고치고 빈 설정 파일(`--userconfig`)과 임시 `--cache`로 `npm install --package-lock-only --ignore-scripts --omit=peer`를 돌려 잠금 파일을 다시 만들고, 모든 항목에 레지스트리 주소와 무결성 값이 있는지, `THIRD-PARTY-NOTICES.md`의 버전과 라이선스, 지울 파일 목록(`lib/prune-subagents.mjs`)이 그대로 맞는지 봅니다.

**지우려면**: 가장 쉬운 길은 위처럼 표식에서 `"on": false`로 끄는 것입니다. 손으로 `settings.json`의 `packages`에서 그 항목을 지울 때는 목록을 비운 `"packages": []`로 두세요. 앱이 다음 시작부터 다시 넣지 않고 표식에 끔으로 남깁니다(표식에 경로가 적혀 있을 때). `packages` 키째 지우면 새 프로파일로 보아 다시 붙이고 `piExtensions`도 한 번 더 켭니다. 관리 화면의 프로파일 확장 탭은 `packages`를 읽기만 합니다. 다시 붙이려면 표식에서 그 패키지를 `"on": true`로 합니다.

**표식 파일을 지우면**(시험으로 확인): 켜고 끈 기록과 경로 기록이 모두 없어지므로 기본값(superpowers 켬, pi-subagents 끔)이 다시 적용됩니다. pi-subagents의 경로 문자열 항목은 빠지고(끈 것을 켜 두었던 사람도 다시 켜야 합니다), superpowers는 이미 있으면 그대로 두고 없으면 다시 넣으며, 필터가 든 객체 항목은 건드리지 않습니다. `piExtensions`는 표식의 "한 번 켰음" 기록도 없어져 다시 켜질 수 있습니다(관리자가 꺼 두었어도 붙은 것이 있으면 한 번 더 `true`가 됩니다).

**확인한 것과 확인하지 않은 것**: 두 패키지를 넣은 설치 파일은 0.1.2에서 만들어 보았습니다(2026-12-07). `stage/bundled`와 포장된 `resources/bundled`의 파일 수가 1,416개로 같았고, 점 폴더 `superpowers/.pi`, 스킬 15개, 중첩된 `node_modules`가 들어 있으며 pi-subagents의 내장 에이전트는 정리한 뒤의 7개만 남았습니다. 설치 파일을 실행해 깔아 보는 것과 설치한 앱(Electron 창)에서의 동작은 확인하지 않았습니다. 이 규칙으로 실제 Pi에서 두 패키지가 읽히는 것은 설치 파일이 아니라 앞선 실행에서 한 PC로만 보았습니다. 위험은 `docs/desktop-app-cautions.md`에 있습니다.

## 데이터 폴더

`%LOCALAPPDATA%\MagentaCowork\`(`MAGENTA_COWORK_DATA`가 있으면 그 폴더). 지울 때도 남습니다. 새 판은 설치 폴더에 덮어 깔고 이 폴더는 그대로 씁니다.

| 항목 | 내용 |
|---|---|
| `cowork.env` | 설정 파일. 서버 설치의 `single-node.env`와 같은 형식 |
| `nfs\` | `NFS_ROOT`. 프로파일, 세션, 계정, 서버 등록 등 모든 상태(`nfs\agent\`) |
| `logs\runner.log` | 실행기의 출력(앱이 이어 씁니다) |
| `logs\<서비스>.log` | 서비스별 실행 로그(`RUN_LOG_DIR`) |
| `logs\bundled.log` | 기본 제공 패키지를 붙이다 생긴 문제 한 줄(시각 포함). 문제가 없으면 없습니다 |
| `app\bundled-packages.json` | 앱이 자유 프로파일 `settings.json`에 써 넣은 경로와 켜고 끈 기록, `piExtensions`를 켠 적이 있는지(위 "기본 제공 패키지") |
| `logs\pi-versions.log` | Pi 버전 설치·삭제의 기록과 npm의 출력(실패하면 npm 디버그 로그의 끝). 1MiB를 넘으면 다음 작업 때 끝 256KiB만 남깁니다 |
| `nfs\agent\runtime\pi\<버전>\` | 설치된 Pi 버전. 앱에 포함된 버전은 실행기가 처음 켤 때 복사하고, 다른 버전은 관리 → Pi 버전에서 설치합니다. 버전 하나에 약 125MB(파일 약 16,000개) |
| `app\npm\` | Pi 버전을 설치하는 동안만 있는 npm의 집 폴더, 캐시, 빈 설정 파일. 끝나면 지웁니다 |
| `lot-logs\` | `LOG_ROOT` |
| `run\`, `wiki-run\` | `LOCAL_RUN_DIR`, `WIKI_RUN_DIR` |
| `electron\` | Electron의 저장 폴더(쿠키, 캐시, 앱 화면의 밝기 `cowork.theme`가 든 `localStorage`). 앱이 준비되기 전에 여기로 정합니다 |
| `app\start-cards.json` | 시작 카드(설정의 "시작 카드"에서 저장). 없으면 카드가 없는 것입니다 |
| `app\page.html` | 시작하는 중·끄는 중·실패 쪽. 앱이 띄울 때마다 다시 씁니다 |

## `cowork.env`에서 앱이 덮어쓰는 값

앱은 켤 때마다 아래 열네 개의 줄만 다시 씁니다(`lib/settings.mjs`의 `ownedSettings`와 `setKeys`). 그 줄이 없거나 주석뿐이면 파일 끝에 새 줄을 더하고, 다른 줄은 한 글자도 바꾸지 않습니다. 이 열네 개를 고쳐도 다음에 켤 때 되돌아옵니다.

값은 따옴표로 감싸 씁니다(`NFS_ROOT='C:/Users/.../nfs'`). 따옴표가 없으면 실행기가 쓰는 `node:util`의 `parseEnv`가 `#` 뒤를 주석으로 잘라, 사용자 이름이나 폴더 이름에 `#`이 있을 때 모든 경로가 틀어집니다. 작은따옴표를 쓰고, 값에 작은따옴표가 있으면 `` ` ``, 그것도 있으면 큰따옴표를 씁니다(큰따옴표 안에서는 `\n`이 줄바꿈으로 바뀌므로 그런 값에는 쓰지 않습니다). 어느 것으로도 그대로 되읽히지 않는 값이면 앱은 설정 파일을 쓰지 않고 실패 화면에 "cowork.env에 NFS_ROOT 값을 쓸 수 없습니다: <값>"을 보입니다. Windows 경로에는 큰따옴표가 들어갈 수 없으므로 데이터 폴더 경로로는 이 경우가 생기지 않습니다(`setKeys`가 멈추는 것만 자동 시험합니다).

| 키 | 값 |
|---|---|
| `NFS_ROOT` | `<데이터>/nfs` |
| `LOG_ROOT` | `<데이터>/lot-logs` |
| `RUN_LOG_DIR` | `<데이터>/logs` |
| `LOCAL_RUN_DIR` | `<데이터>/run` |
| `WIKI_RUN_DIR` | `<데이터>/wiki-run` |
| `GATEWAY_PORT`, `AGENT_PORT` | 47080, 47081. 쓰이고 있을 때만 운영체제가 주는 빈 포트 |
| `PUBLIC_URL` | `http://127.0.0.1:<GATEWAY_PORT>`(창이 여는 주소와 같은 문자열) |
| `LISTEN_HOST` | `127.0.0.1` |
| `ALLOW_FREE_PROFILES` | `1` |
| `ALLOW_ORCHESTRATION` | `1`. 자유 프로파일에서 "일 나눠 맡기기 허용"을 켜면 에이전트가 태스크를 같은 프로파일의 새 세션들에 맡깁니다(`docs/runbook.md` 25장 "일 나눠 맡기기") |
| `LIBRARY_ANY_SOURCE` | `true`. 라이브러리 카테고리의 원본이 `LIBRARY_ROOTS` 없이 이 PC의 어느 폴더든 될 수 있습니다(금지 구역은 빠짐. `docs/runbook.md` 25장 "라이브러리") |
| `CODE_LOCAL_REPOS` | `true`. 관리 화면 **코드 저장소**에 원격 주소 말고 이 PC의 git 저장소 폴더(`C:/…`)도 적을 수 있습니다(`docs/runbook.md` 25장 "코드 저장소"). `CODE_REPOS_FILE`은 쓰지 않습니다. 손으로 적었다면 그 파일이 우선합니다 |
| `WEB_DIR` | 앱 화면 폴더의 절대 경로(설치판 `<설치 폴더>/resources/app-web`). 그 폴더에 `index.html`이 없으면 앱은 이 줄을 써넣지 않고 지웁니다(`removeKeys`). 그러면 관문이 웹 화면을 내보냅니다. 남겨 두면 관문이 `WEB_DIR has no index.html`로 끝나기 때문입니다 |

그 밖의 값(모델, 메신저, `MAX_ACTIVE` 등)은 `cowork.env`를 메모장으로 고치고 앱을 다시 켜면 됩니다. 값의 뜻은 `docs/runbook.md` 16장과 `single-node.env.example`에 있습니다.

## 시험

`test/desktop/`와 `test/desktop-web/`(루트 `npm test`가 돌립니다). 앞의 것은 `lib/`를, 뒤의 것은 앱 화면의 로직(`web/src`)을 시험하며, 뒤의 것과 루트 `npm run typecheck`는 `npm --prefix desktop/web ci`가 되어 있어야 통과합니다. `test/desktop/`: `setKeys`, `removeKeys`, `useAppWeb`, 시작 카드 파일, 앱이 정하는 값, `pickPort`, 준비 확인, 상태 전이, Pi 버전(규칙, 관리자 확인, 그리고 127.0.0.1에 띄운 가짜 npm 레지스트리로 개발자의 npm이 실제로 설치하는 시험: 정상 설치, 무결성 값이 틀린 버전, 받을 파일이 없는 버전, 시간 초과, 윗 폴더의 `workspaces`와 `.npmrc` 무시, URL 타르볼 의존 패키지 거절, 폴더 이름 바꾸기 다시 하기, 끝나지 않은 버전 폴더, 로그 줄이기, 사용자 `.npmrc`·환경 변수·`NODE_OPTIONS` 무시, 설치 스크립트가 돌지 않음, 버전 이름 장난, 지우기 규칙, 동시에 두 작업. 진짜 `registry.npmjs.org`에는 닿지 않습니다. npm은 받기에 실패하면 10초, 60초를 기다려 다시 받아 보므로 시험만 그 기다림을 50ms로 줄입니다(`retryMs`)), 그리고 Electron 없이 앱과 같은 함수로 실행기를 띄워 준비되고 `default`·`free` 프로파일이 생기고 `127.0.0.1`에서만 듣고 `"stop"`에 끝나는지 보는 시험. Electron 창(`main.mjs`)과 설치 파일은 자동 시험이 없고 `docs/desktop-app-cautions.md`의 "확인하지 않은 것"에 적었습니다.
