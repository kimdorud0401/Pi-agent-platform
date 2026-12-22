# 데스크탑 앱 설계

용어는 `GLOSSARY.md`의 **데스크탑 앱**, **서버 설치**, **자유 프로파일**을 따른다. 결정의 이유는 `docs/adr/0005-desktop-app-launches-the-unchanged-server-with-its-own-node.md`에 있다.

## 왜

한 사람이 자기 PC에서 플랫폼을 쓰려면 지금은 Node를 깔고, 저장소를 받고, 의존 패키지와 Pi 런타임을 설치하고, `start.bat`을 켠 뒤 브라우저로 열어야 한다. 설치 파일 하나로 끝나게 한다. 서버 설치는 그대로 두고(실행기의 기본 프로파일 하나만 예외, 아래 "서버 쪽에 더하는 것") 실행 방법을 하나 더한다.

## 하는 것과 하지 않는 것

- 한다: Windows용 설치 파일, 켜면 서버가 뜨고 창이 열림, 창을 닫으면 서버가 내려감, 이 PC 안에서만 접속, 처음 켤 때 기본 프로파일 두 개.
- 하지 않는다(첫 판): 자동 업데이트, 트레이 상주, 폴더 고르기 창, 코드 서명, 앱 안의 설정 화면, 데이터 변환 도구, macOS와 Linux, 스스로 로그인, 모델 넣기 전용 화면.
- **[바뀜 2026-12-05]** 창은 이제 웹 화면이 아니라 앱 화면(`desktop/web/`)을 띄우고, 앱 화면에는 폴더 찾아보기와 설정(시작 카드, 밝기)이 있다. 설계는 `docs/superpowers/specs/2026-12-04-app-screen-design.md`, 이유는 ADR 0006. 아래에서 "웹 화면"이라고 쓴 창의 동작(창의 길, 권한, 끄는 중의 떠나기 막기)은 앱 화면에도 그대로다. 웹 화면과 서버 설치는 바뀌지 않았다.
- **[바뀜 2026-12-22]** Linux 판이 있다(RHEL 8 이상 x64, `.rpm`). 아래 "Linux 판"을 본다. macOS는 여전히 하지 않는다.
- 바꾸지 않는다: 공개 엔드포인트(`/v1/*`, `/auth/*`, `/mcp`), 웹 화면(로고 "Agent Chat" 포함). 서버 설치의 기본 동작은 하나만 바뀐다: 실행기가 프로파일이 없는 NFS에 기본 프로파일을 만든다(아래, 소유자가 승인한 변경).

## 고른 방식

| 방식 | 내용 | 판단 |
|---|---|---|
| Electron 창 + 따로 넣은 `node.exe`로 실행기를 띄움 | 앱은 `tools/single-node.mjs`를 그대로 부르고 관문 주소를 창에 연다 | 고름. 서버 코드가 한 벌이고, Node 판이 Electron에 묶이지 않는다 |
| Electron 안의 Node로 서버를 돌림 | 서비스를 Electron 프로세스에서 직접 실행 | 버림. 플랫폼은 Node 22.19 이상의 TypeScript 직접 실행에 기대는데 Electron의 Node 판과 실행 방식이 다르다 |
| Tauri | 껍데기를 Rust로 | 버림. Node와 Pi 런타임 약 300MB는 그대로라 작다는 이점이 거의 없고 언어가 하나 는다 |
| 화면만 감싸기 | 떠 있는 서버에 접속하는 창 | 버림. 설치 파일 하나로 끝낸다는 목적과 맞지 않는다 |

## 얼개

```
MAGENTA Cowork.exe (Electron, desktop/)
  └─ resources/node/node.exe  resources/platform/tools/single-node.mjs  <데이터>/cowork.env     (IPC로 "stop")
        ├─ node.exe src/agent-server/main.ts   127.0.0.1:<에이전트 포트>
        └─ node.exe src/gateway/main.ts        127.0.0.1:<관문 포트>   ← 창이 여는 주소
```

- 앱 코드는 저장소의 `desktop/`에 두고 자기 `package.json`을 가진다(`web/`과 같은 방식). 루트의 `npm ci`와 `npm test`는 Electron을 받지 않는다.
- 플랫폼(`src/`, `tools/`, `web/dist`, `extensions/`, `skills/`, 실행에 필요한 `node_modules`, `tools/pi-runtime`, `package.json`, `single-node.env.example`)은 asar 밖의 `resources/platform/`에 넣는다. 따로 넣은 `node.exe`는 asar를 읽지 못한다.
- 넣는 `node.exe`는 설치 파일을 만드는 PC의 Node다. 만들 때 판이 22.19 이상인지 확인하고 아니면 멈춘다.

## 앱이 하는 일

Electron 주 프로세스(`desktop/main.mjs`)의 순서다.

1. 한 벌만 뜨게 한다(`requestSingleInstanceLock`). 두 번째로 켜면 이미 있는 창을 펼치고(최소화돼 있으면) 포커스를 요청한 뒤 끝낸다.
2. 데이터 폴더 `%LOCALAPPDATA%\MagentaCowork\`를 만든다. Electron 자신의 저장 폴더(`userData`: 쿠키, 캐시)도 그 아래 `electron\`으로 정한다.
3. 포트 둘을 고른다. 기본은 47080(관문), 47081(에이전트 서버)이고, 쓰이고 있을 때만 운영체제가 주는 빈 포트를 쓴다. 포트가 바뀔 때마다 서버 등록부에 옛 주소의 줄이 남으므로(관리 화면에 "stale"로 보임) 되도록 같은 포트를 쓴다.
4. 설정 파일 `<데이터>\cowork.env`를 준비한다. 없으면 `single-node.env.example`을 복사하고, 있으면 그대로 두되 **앱이 정하는 값**만 매번 덮어쓴다(아래 표). 나머지 줄은 사용자가 고친 그대로 남는다.
5. `node.exe tools/single-node.mjs <데이터>\cowork.env`를 IPC 통로와 함께 띄운다. 실행기의 출력은 `<데이터>\logs\runner.log`에 남긴다.
6. "시작하는 중"을 보이며 `http://127.0.0.1:<관문 포트>/healthz`가 200이고 에이전트 서버 포트에 접속될 때까지 기다린다. 관문만 보면 안 된다. 에이전트 서버는 신선한 서버 등록 파일이 남아 있으면 같은 주소의 서버가 살아 있는지 20초 동안 확인한 뒤에 듣기 시작하고(`session-manager.ts`의 `assertNoTwin`), 그동안 세션 만들기는 503이다. 실행기가 끄면서 그 파일을 지우므로 창을 닫아 끈 뒤에는 기다리지 않고, 앱이 강제로 끝난 직후에만 생긴다. 처음 켤 때는 실행기가 Pi 런타임을 데이터 폴더로 복사한다. 실행기가 먼저 끝나거나 정한 시간을 넘기면 오류 문구와 "로그 폴더 열기" 단추를 보인다.
7. 창에 `http://127.0.0.1:<관문 포트>/`를 연다. 메뉴와 주소창은 없다. 창은 관문의 `/`(웹 화면은 `#보기`로만 화면을 바꾼다)에만 머문다. 관문의 다른 경로로 가는 링크는 막고, 다른 주소의 `http`·`https` 링크와 새 창, `mailto:`는 PC의 기본 프로그램으로 넘기고, 그 밖의 형식은 버린다.
8. 창을 닫으면 "끄는 중"을 보이고 실행기에 `"stop"`을 보내고 끝나기를 기다린 뒤 앱을 끝낸다. 정한 시간 안에 끝나지 않으면 강제로 끝낸다.

### 앱이 정하는 값

| 키 | 값 | 까닭 |
|---|---|---|
| `NFS_ROOT` | `<데이터>\nfs` | 설치 폴더는 새 판을 깔 때 지워진다 |
| `LOG_ROOT` | `<데이터>\lot-logs` | 실행기의 기본값은 저장소 기준 상대 경로다 |
| `RUN_LOG_DIR` | `<데이터>\logs` | 위와 같다 |
| `LOCAL_RUN_DIR`, `WIKI_RUN_DIR` | `<데이터>\run`, `<데이터>\wiki-run` | 기본값은 임시 폴더이고 포트마다 폴더가 쌓인다 |
| `GATEWAY_PORT`, `AGENT_PORT` | 고른 포트 | |
| `PUBLIC_URL` | `http://127.0.0.1:<관문 포트>` | 창이 여는 주소와 글자까지 같아야 한다(`localhost`는 `::1`로 풀릴 수 있다) |
| `LISTEN_HOST` | `127.0.0.1` | 이 PC 안에서만 접속 |
| `ALLOW_FREE_PROFILES` | `1` | 자유 프로파일이 기본이다 |
| `LIBRARY_ANY_SOURCE` | `true` | 라이브러리 원본이 `LIBRARY_ROOTS` 없이 어느 폴더든 될 수 있다(아래 "라이브러리에서 정한 것") |
| `WEB_DIR` | 앱 화면 폴더(설치판 `resources\app-web`, 개발 `desktop/web/dist`). **[더함 2026-12-05]** | 창에 앱 화면을 띄운다. 폴더에 `index.html`이 없으면 이 줄을 지운다(남기면 관문이 `WEB_DIR has no index.html`로 끝난다) |

- 덮어쓰기는 순수 함수 하나(`setKeys(text, values)`: 그 키의 줄이 있으면 값만 바꾸고, 주석 처리된 줄뿐이면 새 줄을 더한다)로 하고 시험한다.
- 설정 파일이 없을 때 앱이 `single-node.env.example`을 복사해 만든다(실행기에 맡기면 설치 폴더 기준으로 찾는다). 시험판에서 다섯 번 켜고 세션을 만든 뒤에도 설치 폴더에는 아무것도 쓰이지 않았다. 실행기에 더할 키는 없다.

## 서버 쪽에 더하는 것

`LISTEN_HOST`는 비워 두면 지금과 같다. 기본 프로파일은 서버 설치의 기본 동작을 바꾼다: `start.bat`·`start.sh`로 띄우는 사람도 Pi 런타임이 있고 프로파일이 하나도 없으면 `default`를 받고, 설정에 `ALLOW_FREE_PROFILES=1`이 이미 있으면 `free`도 받는다. 이미 쓰던 그런 설치는 새 코드로 올린 뒤 다음 시작에 받는다. 의도한 변경이고 소유자가 승인했다.

### 듣는 주소 `LISTEN_HOST`

- 관문, 에이전트 서버, 메신저 연결, 리뷰 연결의 `listen`이 `LISTEN_HOST`를 쓴다. 비어 있으면 지금과 같은 `0.0.0.0`이다. IP 주소가 아닌 값이면 시작을 거절한다.
- 실행기는 설정 파일의 `LISTEN_HOST`를 서비스에 그대로 넘긴다(지금도 모든 키를 넘긴다).
- `single-node.env.example`과 운영 문서에 적는다.

### 실행기의 기본 프로파일

- `NFS_ROOT/agent/profiles/`에 프로파일이 하나도 없고 Pi 런타임이 준비됐을 때만 만든다. 하나라도 있으면 아무것도 하지 않는다(지운 프로파일이 되살아나지 않게, 처음 한 번만 만든 표시를 `NFS_ROOT/agent/`에 남긴다).
- `default`: 읽기 도구만 있는 갇힌 프로파일(관리 화면에서 새로 만든 프로파일과 같은 내용).
- `free`: 자유 프로파일(`"free": true`). 설정에 `ALLOW_FREE_PROFILES=1`이 있을 때만 만든다. 서버 설치로 처음 띄운 사람에게 자유 프로파일이 저절로 생기지 않게 한다.
- 프로파일에는 모델이 꼭 있어야 하는데(`profile.ts`), 처음 켠 PC에는 모델 서버가 없다. 만들어 두는 프로파일은 아직 없는 모델 이름으로 시작하고, 관리자가 모델 서버를 등록한 뒤 프로파일의 모델 화면에서 고른다. 그 전에는 Pi가 뜨지 못한다. 설치한 앱에서 본 것: 세션을 열면 채팅 화면에 빨간 `agent failed to start`와 **대화 다시 불러오기**가 보이고, 메시지를 보내도 보내지지 않고 입력 칸에 남는다. API로 보내면 HTTP 502 `{"error":"agent failed to start"}`이고 스트림 사건은 없다. 까닭은 `logs\agent-server.log`의 `Error: Model "internal/unset" not found.`에만 있다. 서버 코드는 고치지 않고 안내서의 첫 시작 순서와 "안 될 때"에 적는다.
- 내용은 관문의 프로파일 만들기(`src/gateway/admin.ts`)와 같은 모양이어야 하고, 실제 해석기(`loadProfile`)로 읽히는 것을 시험한다.
- 문서에 적는다: `start.bat`으로 처음 띄우는 사람도 이제 `default` 프로파일을 받는다.

## 끄기와 남는 프로세스

- 정상: 창을 닫으면 `"stop"` → 실행기가 서비스를 내리고 끝난다.
- Electron이 죽은 경우: 실행기는 IPC 통로가 끊기면(`disconnect`) 스스로 내린다. 실행기에 이 한 줄을 더한다(IPC 없이 띄운 `start.bat`에는 영향이 없다).
- 시험판에서는 Electron을 강제로 끝내면 실행기와 서비스도 함께 끝났다(Windows가 부모와 묶어 끝낸 것으로 보인다). 고침 판의 설치한 앱에서는 Pi가 모델의 답을 기다리는 중에 창을 닫아도, Electron 주 프로세스를 강제로 끝내도 5초 안에 Pi까지 모두 끝났고, 실행기만 강제로 끝내도 서비스가 함께 끝났다. Node(libuv)가 Windows에서 자식을 작업 개체(job object)에 넣어 부모가 끝나면 함께 끝내기 때문으로 보인다(추론). 그래서 끄기 전에 프로세스 트리를 따로 끝내는 코드는 더하지 않았다. 그래도 서비스가 남으면 다음에 켤 때 기본 포트가 쓰이고 있어 다른 포트로 뜨고, 같은 데이터 폴더에 서버 두 벌이 붙는다. 이 경우를 막는 잠금 파일은 첫 판에 넣지 않고 주의사항 문서에 적는다.

## 포트가 바뀌어도 되는가

시험판에서 확인했다. 포트 둘과 `PUBLIC_URL`을 함께 바꾸면 로그인, 세션 목록, 옛 포트에서 만든 세션이 그대로 된다. `PUBLIC_URL`이 옛 포트로 남으면 로그인과 모든 쓰기가 403 `cross-site request`다. 그래서 앱은 세 값을 켤 때마다 함께 써넣는다. 옛 주소의 서버 등록은 남지만 길 찾기를 깨지 않는다.

## 설치 파일

- electron-builder의 NSIS, 사용자별 설치(관리자 권한 없음, `%LOCALAPPDATA%\Programs\MAGENTA Cowork\`), 서명 없음.
- 만드는 명령 하나: `npm --prefix desktop run dist`. 순서는 웹 빌드 → 플랫폼을 임시 폴더에 모으고 `npm ci --omit=dev` → `node.exe` 복사 → electron-builder.
- 지울 때 데이터 폴더는 남긴다.
- electron-builder는 `extraResources`의 맨 위 `node_modules`와 `.md`·`.d.ts`·`test` 폴더 같은 것을 말없이 뺀다. `node_modules`는 걸러내지 않는 항목(`filter: ["**/*"]`)으로 따로 넣고, 만든 뒤 모은 폴더와 포장된 폴더의 파일 수를 비교해 다르면 실패로 끝낸다.
- Electron의 저장 폴더는 앱이 준비되기 전에 정한다. 늦으면 `%APPDATA%` 아래에 빈 폴더가 생긴다.
- 시험판에서 잰 값: 설치 파일 174MB, 설치 뒤 593MB(파일 2만 1천 개), 조용한 설치 약 90초, 처음 켜기 약 9초, 다시 켜기 약 1초(그때는 끈 직후에 위의 20초가 더해졌다. 지금은 강제로 끝난 직후에만 더해진다). 가장 긴 경로는 사용자 이름이 20자일 때 설치 폴더에서 242자, 데이터 폴더에서 233자로 259자 안이다.
- 새 판은 덮어 깐다. 데이터 형식이 바뀌는 판은 서버 설치의 올리기 절차를 따른다.

## 시험과 확인

- 자동 시험(루트 `npm test`가 돌림): 설정 덮어쓰기 함수, 포트 고르기, 실행기의 기본 프로파일(만드는 조건, 해석기로 읽힘, 두 번째 실행에서 다시 만들지 않음), `LISTEN_HOST`(기본값, 주는 값, 틀린 값), IPC가 끊기면 실행기가 내림.
- 직접 확인(이 PC): 설치 파일을 만들어 깔고, 켜서 로그인하고, 프로파일 둘을 보고, 세션을 만들고, 서비스 프로세스의 실행 파일이 넣은 `node.exe`인지 보고, 시스템 Node를 `PATH`에서 뺀 채로 켜 보고, 끈 뒤와 Electron을 강제로 끝낸 뒤 남은 프로세스가 없는지 본다.
- 확인하지 못하는 것은 `docs/desktop-app-cautions.md`에 적는다.

## 문서

`GLOSSARY.md`(넣음), 이 문서, ADR 0005, `docs/runbook.md`의 새 장, `docs/ops-manual.html`, `docs/design-overview.html`, `docs/desktop-app-cautions.md`, `single-node.env.example`, `desktop/README.md`.

## 구현에서 정한 것

설계가 열어 둔 것을 구현하면서 정한 것이다. 설계와 다르게 한 곳은 없다. 두 번째 고침(리뷰와 설치한 앱의 확인 뒤)에서 정한 것은 맨 아래 "고침에서 정한 것"에 있다.

- **파일 배치:** 앱은 `desktop/main.mjs` 하나이고, Electron을 가져오지 않는 순수 모듈은 `desktop/lib/`(`settings`, `ports`, `readiness`, `runner`, `state`, `pages`, `layout`)에 둔다. `desktop/package.json`은 `"type": "module"`, 주 프로세스는 `main.mjs`다. 시험(`test/desktop/*.test.ts`)은 이 모듈을 가져오되, 이 저장소의 다른 JS 가져오기처럼 `// @ts-expect-error`를 붙인다(`tsconfig.json`에 `allowJs`를 켜면 기존 시험의 같은 지시문이 깨진다).
- **개발 실행과 설치판의 차이:** `lib/layout.mjs`의 함수 하나(`runtimeLayout`)가 `{ nodeExe, platformDir, appWebDir }`를 준다. 설치판은 `resources/node/node.exe`, `resources/platform`, `resources/app-web`, 개발은 PATH의 `node`, 저장소, `desktop/web/dist`다(앱 화면 폴더는 2026-12-05에 더함).
- **데이터 폴더:** 환경 변수 `MAGENTA_COWORK_DATA`가 있으면 그 폴더, 없으면 `%LOCALAPPDATA%\MagentaCowork`. `userData`는 `<데이터>\electron`으로, 단일 인스턴스 잠금을 요청하기 전에 정한다. 설치판과 개발 실행 모두에서 `%APPDATA%` 아래에 새 폴더가 생기지 않는 것을 확인했다.
- **설정 파일 줄:** 경로는 `cowork.env`에 슬래시(`C:/...`)로 쓴다(예시 파일의 `C:/nfs`와 같은 모양). `setKeys`는 같은 키의 줄이 둘이면 모두 바꾸고(뒤 줄이 이기므로), 선두의 BOM은 실행기처럼 뗀다. 값은 따옴표로 감싼다(아래 "고침에서 정한 것").
- **포트:** 관문이 먼저, 에이전트 서버가 다음이고, 둘이 같은 수가 되면 에이전트 쪽을 다시 고른다(`pickPorts`).
- **기다리는 시간:** 준비를 120초까지 기다린다. 끄기는 `"stop"`을 보내고 20초 안에 끝나지 않으면 `taskkill /t /f`로 프로세스 트리를 끝낸다. 시간 초과 때도 실행기를 같은 방식으로 끈다.
- **상태 기계:** 사건은 `ready`, `timeout`, `runnerExit`, `close`, `stopped`. `failed`에서 닫으면 `stopping`으로 가고, 이미 끝난 실행기에는 바로 돌아온다. 늦게 온 `runnerExit`나 `ready`는 상태를 바꾸지 않는다. 창의 `close`와 앱의 `before-quit`은 같은 `shutdown()`을 부른다.
- **로컬 화면:** "시작하는 중", "끄는 중", 실패 화면은 `data:` 주소로 읽는다. 실패 화면의 "로그 폴더 열기"는 링크 `cowork:open-logs`이고 주 프로세스가 `will-navigate`에서 가로챈다(지금 화면이 `data:`일 때만). 그래서 preload가 없다. **[바뀜 2026-12-05]** 지금은 스플래시 그림을 띄우려고 `<데이터>\app\page.html`에 써서 `loadFile`로 읽고(쓰지 못하면 그림 없이 `data:`), 링크는 `file:`이나 `data:` 쪽에서 처리한다. 앱 화면을 위한 preload(`preload.cjs`)가 생겼고 함수 셋(`pickFolder`, `readCards`, `writeCards`)만 내준다(`desktop/README.md`). 창의 `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`.
- **창 제목:** 웹 화면의 `<title>`("Agent Chat")이 창 제목을 바꾸지 못하게 해서 `MAGENTA Cowork`로 둔다. 웹 화면은 고치지 않는다.
- **실행기 출력:** 파이프 없이 `<데이터>\logs\runner.log`의 파일 핸들을 자식의 표준 출력과 오류로 준다. 실패 화면은 그 파일의 끝 16KB에서 마지막 20줄을 보인다.
- **설치 파일 만들기(`desktop/scripts/dist.mjs`):** 모은 폴더는 `desktop/stage/`(git 제외)이다. `tools/`는 `single-node.mjs`와 `pi-runtime/`만 모은다(`tools/bench`는 개발용이라 뺀다). `package-lock.json`에 맞춰 `npm ci --omit=dev`를 모은 폴더에서 한다. 포장 뒤 파일 수 비교에서 빠져도 되는 것은 이름을 적은 `.gitkeep`뿐이다(의존 패키지의 시험 폴더에 든 빈 표시 파일 둘이 실제로 빠졌다. 모은 폴더 21,537개, 포장 21,535개).
- **포장 설정:** `signAndEditExecutable: false`(서명하지 않고, Windows에서 심볼릭 링크 권한이 필요한 서명 도구 내려받기를 피한다)라서 실행 파일에 버전 정보와 사용자 아이콘이 없다. **[바뀜 2026-12-05]** `signExecutable: false`로 바꿨다. 서명은 여전히 하지 않고, 실행 파일에 아이콘과 버전 정보를 넣는다. 그 도구 묶음(`winCodeSign-2.6.0`)은 electron-builder 26.18.0에서 이 PC에서 풀렸다. 앱 ID는 `com.magenta.cowork`, 설치 파일 이름은 `MAGENTA-Cowork-Setup-<버전>.exe`.
- **실측(이 PC, 첫 판):** 설치 파일 181,981,476바이트, 설치 뒤 593MB(파일 21,610개), 조용한 설치 102초, 처음 켜서 관문 `/healthz` 200까지 약 13초, 끄고 바로(또는 25초 뒤에) 다시 켜면 관문은 0.8초에 열리지만 에이전트 서버까지 준비되기까지 20.6~20.7초, 강제로 끝낸 뒤 몇 분 지나 켠 한 번은 0.9초(간격은 재지 않음).
- **실측(이 PC, 고침 판):** 설치 파일 181,983,188바이트, 설치 뒤 621,423,325바이트(파일 21,610개), 첫 판 위에 덮어 쓴 조용한 설치 118초, 처음 켜서(데이터 폴더 `...\d#ta 한글`) 관문 12.3초·에이전트 서버 12.6초, 창을 닫고 바로 다시 켜면 둘 다 1.7초, Electron 주 프로세스를 강제로 끝내고 바로 다시 켜면 관문 1.4초·에이전트 서버 20.8초. 자세한 것과 확인하지 않은 것은 `docs/desktop-app-cautions.md`.

### 고침에서 정한 것

리뷰와 설치한 앱의 확인에서 나온 것을 고치며 정한 것이다.

- **설정 값의 따옴표:** 실행기가 읽는 `node:util`의 `parseEnv`는 따옴표 없는 값을 `#`에서 자른다(`A=C:/Users/C#dev/x`는 `C:/Users/C`). `setKeys`는 값을 `'...'`로 쓰고, 값에 `'`가 있으면 `` `...` ``, 그것도 있으면 `"..."`로 쓴다. `"..."` 안에서는 `\n`이 줄바꿈으로 바뀌므로 그런 값에는 쓰지 않는다. 어느 것으로도 그대로 되읽히지 않으면(줄바꿈, 세 따옴표가 다 든 값) 쓰지 않고 "cowork.env에 <키> 값을 쓸 수 없습니다: <값>"으로 시작을 멈춘다. 규칙은 `parseEnv`로 표를 만들어 정했고(따옴표마다 `#`, 빈칸, `=`, `'`, `"`, `` ` ``, `$`, 역슬래시, 한글), 실행 중에 `parseEnv`를 불러 고르지 않는다. Electron 안의 Node와 실행기의 `node.exe`는 판이 다를 수 있기 때문이다. 시험은 `parseEnv`로 되읽어 값이 같은지 본다.
- **서버 등록 파일:** Windows에서 실행기의 `kill()`은 서비스를 바로 끝내므로 에이전트 서버가 자기 등록 파일을 지우지 못하고, 다음 시작이 `assertNoTwin`에서 20초를 기다렸다. 실행기는 `stop()` 중에 자기가 띄운 에이전트 서버가 끝나면 그 파일을 지운다. 파일에 적힌 `pid`와 `host`가 그 프로세스일 때만 지우므로, 같은 주소로 살아 있는 다른 서버(쌍둥이)의 파일은 건드리지 않는다. 죽은 서비스를 다시 띄우는 길에서는 지우지 않는다. 파일 이름 규칙은 `paths().serverFile(serverId)` 하나로 옮겨 실행기와 세션 관리자가 같이 쓴다. Linux에서는 서버가 먼저 지우므로 읽기가 실패하고 아무 일도 하지 않는다. 실행기 자신이 강제로 끝나면 파일이 남고, 그 직후의 시작은 여전히 20초를 기다린다.
- **Pi 복사 옆 폴더:** 첫 시작에 창을 닫아 Pi 복사(약 142MB, 동기)가 끊기면 `runtime/pi/<버전>.tmp-<pid>`가 남았다. 실행기는 시작할 때 pid가 이 PC에 살아 있지 않은 옆 폴더만 지운다. 같은 `NFS_ROOT`에 다른 실행기가 복사하는 중일 수 있어 "모두 지우기"는 고르지 않았다. 다른 호스트의 실행기가 같은 NFS를 쓰면 그 pid는 이 PC에서 볼 수 없으므로, 그런 배치에서는 지울 수 있다(코드의 shortcut 주석).
- **남는 Pi:** 위 "끄기와 남는 프로세스"대로 남지 않아 프로세스 트리를 끝내는 코드는 더하지 않았다.
- **상태와 실패:** 실패 처리는 그 실패가 속한 상태에서만 한다. 준비된 뒤(`ready`) 웹 화면 읽기가 실패하면 서버를 끄지 않고 "화면을 열지 못했습니다(<코드>)."와 **다시 열기**(`cowork:retry`)를 보인다. 다른 화면이 앞의 읽기를 대신해 생긴 실패는 무시한다. 창을 만들기 전에 던져진 오류(데이터 폴더 아래에 폴더를 만들 수 없음, 포트, 창)는 Windows 오류 창 "앱을 시작하지 못했습니다."(이유와 데이터 폴더)를 보이고 `app.exit(1)`로 끝낸다. 창 없이 단일 인스턴스 잠금을 쥔 채 남지 않게 한다.
- **실행기 오류:** `runner.mjs`는 `error`를 계속 듣고, pid가 없는 실패(띄우지 못함)만 끝난 것으로 본다. `"stop"`은 콜백과 함께 보내 끝나 가는 실행기로 보내는 실패(EPIPE)가 `error`로 가지 않게 한다.
- **끄는 중:** 닫으면 "끄는 중"을 띄운다. 웹 화면의 관리 화면은 저장하지 않은 입력이 있으면 `beforeunload`로 떠나기를 막는데, 그러면 서버를 내린 뒤에도 창이 닫히지 않아 앱이 잠금을 쥔 채 남았다(개발 실행에서 확인). 끄는 중과 끈 뒤에는 `will-prevent-unload`에서 이를 무시한다. 저장하지 않은 입력은 묻지 않고 버린다.
- **Windows 세션 끝(로그오프, 끄기):** Electron 45.6.1의 `shell/browser/native_window_views_win.cc`를 읽었다. `WM_QUERYENDSESSION`은 `query-session-end`만 내고 앱이 막지 않으면 허락한다. `WM_ENDSESSION`은 창마다 `session-end`를 낸 뒤 앱이 끝나는 중이 아니면 프로세스를 바로 끝낸다(`TerminateCurrentProcessImmediately`). `close`는 내지 않으므로 창의 `close` 처리가 로그오프를 막거나 늦추지 않는다. 그래서 따로 처리하지 않는다. Electron이 끝나면 실행기는 IPC 통로가 끊겨 스스로 내린다. 실제 로그오프로는 해 보지 않았다.
- **권한:** 웹 화면의 복사 단추(`navigator.clipboard.writeText`)는 `clipboard-sanitized-write`를 요청한다(개발 실행에서 처리기가 받은 것을 기록해 확인). 관문 주소에서 온 그 하나만 허락하고 나머지 권한 요청과 확인은 모두 거절한다.
- **창의 길:** 웹 화면은 `/` 한 주소에서 `#보기`로 화면을 바꾸고(`web/src/App.tsx`), 로그인과 로그아웃은 `fetch`라 주 화면을 옮기지 않는다. 그래서 주 화면의 이동은 관문의 `/`만 허락한다. 관문의 다른 경로는 막기만 한다(기본 브라우저는 로그인 쿠키가 없어 401만 보인다). 다른 주소의 `http`·`https`와 `mailto:`는 기본 프로그램으로 열고, `file:`과 그 밖의 형식은 버린다. 내보내기(`blob:`과 `download`)는 이동이 아니라 내려받기라 이 규칙을 타지 않는다. SAML 로그인은 `web/`에도 관문에도 길이 없어(`src/gateway/http.ts`의 주석뿐) 열어 둘 경로가 없다.
- **설치 파일 만들기:** `desktop/dist`를 지운 뒤 electron-builder를 부른다. 설치 파일에 들어갈 폴더(`src`, `extensions`, `skills`, `tools/single-node.mjs`, `tools/pi-runtime`, `web`, 루트의 `package.json`·`package-lock.json`·`single-node.env.example`)에 추적하지 않거나 무시하는 파일이 있으면 멈춘다(npm이 만드는 `tools/pi-runtime/node_modules/`, `web/node_modules/`, `web/dist/`는 예외). 고쳤지만 커밋하지 않은 파일로는 그대로 만든다. 개발 중에 고친 것을 바로 설치해 보는 일을 막지 않기 위해서다.

### 라이브러리에서 정한 것

- **원본 위치:** 앱은 `LIBRARY_ROOTS`를 두지 않는다. 드라이브 뿌리는 쓸 수 없다(`parseExtraRoots`가 데이터 폴더나 설치 폴더를 품는 루트를 거절한다). 그래서 서버에 설정 `LIBRARY_ANY_SOURCE`를 더했다. 정확히 `true`일 때만 켜지고, 켜면 에이전트 서버와 로그 구조화 서비스가 카테고리 원본의 "루트 하나의 안" 조건만 보지 않는다. 기존 폴더인지, 경로 구분자·제어 문자, 금지 구역, 스크립트 뿌리, 카테고리끼리 겹침은 그대로 본다. 앱은 이 값을 앱이 정하는 값(열한 개째)으로 쓴다. 값이 없으면 서버 설치는 전과 같은 길을 탄다. 관문의 원본 보기는 이 값으로 켜지지 않는다.
- **위험:** 켜면 관리자는 금지 구역 밖이면 서비스 계정이 읽을 수 있는 어느 폴더든 모든 프로파일의 세션에 읽게 할 수 있다. 앱에서는 자유 프로파일이 이미 그만큼 읽는다. 서버 설치에는 권하지 않는다.
- **위키:** 앱에는 `lot-wiki` 프로파일이 없어 로그 구조화 서비스가 뜨지 않는다. 위키를 켠 카테고리는 세션 안내문이 없는 위키를 가리키므로, 앱에서는 위키 적용을 끈 채로 둔다(`docs/desktop-app-cautions.md`). 코드는 고치지 않았다.

## Linux 판 (2026-12-22)

소유자의 PC가 RHEL 8이라 그것을 가장 낮은 기준(glibc 2.28)으로 삼는다. 서버 코드와 앱 화면은 바꾸지 않았고, `desktop/`에서 운영체제에 따라 갈라지는 곳은 다음뿐이다.

| 곳 | Windows | Linux |
|---|---|---|
| 형식 | 사용자별 NSIS `.exe` | `.rpm`(`/opt/MAGENTA Cowork`, root 소유) |
| 싣는 node | `node/node.exe` | `node/node`. npm은 둘 다 그 옆 `node/node_modules/npm`이라 관문의 `findNpm`이 그대로 찾는다 |
| 데이터 폴더(`defaultDataDir`) | `%LOCALAPPDATA%\MagentaCowork` | `$XDG_DATA_HOME/MagentaCowork`, 없으면 `~/.local/share/MagentaCowork`. 모드 700, `cowork.env`는 600 |
| 늦은 끄기 | `taskkill /t /f` | 실행기를 자기 프로세스 그룹으로 띄우고 그룹에 `SIGKILL` |

- **왜 `.rpm`인가:** 경로가 고정되고, Chromium 샌드박스를 켠 채 돌릴 수 있다. AppImage는 켤 때마다 경로가 바뀌어 프로파일에 적는 기본 제공 패키지 경로가 매번 달라지고, `LD_LIBRARY_PATH`를 세션까지 물려준다. 그래서 하지 않았다. `.deb`는 쓰는 곳이 없어 만들지 않는다.
- **외부 의존 없음(폐쇄망):** rpm의 `Requires`는 비어 있고, 최소 설치 RHEL 8에 없는 것을 `resources/linux`에 싣는다. Rocky 8·EPEL 8의 패키지에서 꺼내며 주소와 sha256은 `desktop/linux-packages.json`, 라이브러리 이름은 `lib/linux-parts.mjs`의 `LIBS`다.
  - 라이브러리는 PC에 없는 것만 `linux/link-libs.sh`가 앱 폴더에 잇는다. Electron 실행 파일의 라이브러리 경로(`RPATH=$ORIGIN`)가 앱 폴더를 먼저 보므로 환경 변수가 필요 없고, 세션의 셸에 새지 않는다. 늘 실은 것을 쓰지 않는 까닭은 PC의 입력기(한글)·테마 모듈이 PC의 GTK와 맞아야 하고 보안 갱신도 PC의 것이 따라가기 때문이다. NSS는 판마다 속이 달라 전부 PC의 것이거나 전부 실은 것이다.
  - GTK가 없는 PC에는 폴더 창에 필요한 설정 스키마와 MIME 자료도 만들어 `XDG_DATA_DIRS` 뒤에 붙인다. 없으면 폴더 창을 여는 순간 앱이 죽는다.
  - `rg`, `fd`, `git`, `xdg-open`은 `PATH` 맨 뒤에 붙인다(`bundledEnv`). Windows 판도 `rg.exe`와 `fd.exe`를 같은 방법으로 싣는다(`resources/windows`, `desktop/windows-tools.json`). Windows의 git은 싣지 않는다.
  - 만들 때 실은 파일과 실행 파일이 찾는 라이브러리가 `LIBS`와 `BASE_LIBS`(모든 RHEL 8에 있는 것) 안에 있는지 보고, 아니면 멈춘다(`missingLibs`). 실행 중에 여는 것(`dlopen`)은 이 검사에 보이지 않는다.
  - 설치 스크립트는 electron-builder의 것 대신 `linux/after-install.sh`, `after-remove.sh`를 쓴다. 기본 제거 스크립트는 올릴 때도 돌아 새 판의 `/usr/bin` 링크를 지운다.
- **만드는 node:** 만드는 PC의 node를 싣기 때문에 `lib/portable-node.mjs`가 glibc 2.28보다 새 것을 요구하는 node와 배포판 라이브러리에 기대는 node를 거절한다.
- **링크:** 모을 때 심볼릭 링크를 적힌 그대로 옮긴다(`verbatimSymlinks`). `cpSync`의 기본은 상대 링크를 만드는 PC의 절대 경로로 바꾼다.
