# 앱 화면 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 데스크탑 앱(MAGENTA Cowork)이 관문의 웹 화면 대신 자기 화면(`desktop/web/`, 앱 화면)을 띄운다. 기능은 웹 화면과 같고, 배치는 넓은 창에 맞추고, 색은 눈이 편한 짙은 마젠타다.

**Architecture:** `web/`을 `desktop/web/`으로 통째로 복사해 시작한다(기능이 빠지지 않게). 그 위에서 색과 배치를 바꾸고 앱 전용 기능(시작 카드, 찾아보기, 설정)을 더한다. 관문은 고치지 않고, 앱이 `cowork.env`의 `WEB_DIR`에 화면 폴더를 적는다. 창과 화면 사이에는 함수 셋만 내주는 preload를 둔다.

**Tech Stack:** React 18.3.1, Vite 8.3.5, TypeScript 7.0.2, 순수 CSS(모두 `web/package.json`과 같은 판), Electron 45.6.1, electron-builder 26.18.0, Node 22.19 이상, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-04-app-screen-design.md` (결정의 이유는 `docs/adr/0006-app-screen-is-a-separate-copy-of-the-web-screen.md`, 용어는 `GLOSSARY.md`의 "화면"). 실행하는 사람은 이 계획과 함께 읽는다.

## Global Constraints

- `web/`, `src/`, `tools/`, `test/web/`, `examples/`는 한 줄도 바꾸지 않는다. 각 작업 끝에 `git diff main --stat -- web src tools test/web examples`가 비어 있어야 한다.
- `desktop/web/`의 어떤 파일도 `web/`을 가져오지 않는다(`../../web`, `../web` 금지).
- 새 서버 API를 만들지 않는다. 새 UI 라이브러리를 넣지 않는다. 더하는 npm 패키지는 `pretendard`(판 고정)와 그림 변환용 `sharp`(개발 의존, 판 고정) 둘뿐이다.
- 화면 문구와 오류 문구는 복사한 것을 그대로 쓴다. 새 문구는 이 계획과 설계 문서에 적힌 것만 더한다.
- 색은 설계 문서의 "색" 표 값 그대로다. 강조색은 고른 메뉴, 주 단추, 내 말풍선, 링크, 고른 항목의 선에만 쓴다.
- 모서리 6~8px. 그림자 대신 1px 선.
- 창 최소 크기 1024×700. 그보다 좁은 배치, 서랍 메뉴, 휴대폰 배치는 없다.
- 실제 데이터 폴더(`C:\Users\solus\AppData\Local\MagentaCowork`)를 건드리지 않는다. `AppData\Local\Programs`에 설치하지 않는다. 띄울 때는 `MAGENTA_COWORK_DATA`를 `C:\Users\solus\AppData\Local\Temp\mc-screen\` 아래 새 폴더로 준다. 만든 임시 폴더는 지우지 말고 보고에 적는다.
- 첫 로그인 값은 `tools/single-node.mjs`에서 읽어 127.0.0.1에서만 쓰고 보고에 적지 않는다.
- 문서는 한국어, 코드 주석과 커밋 메시지는 영어. 커밋 메시지 끝에 두 줄을 붙인다: `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`, `Claude-Session: https://claude.ai/code/session_01JpRwVexg4Z2QRBMXnKsKHM`.
- 브랜치 `feat/app-screen`에 커밋한다. 푸시와 병합은 하지 않는다.
- 각 작업 끝에 `npm run typecheck`와 `npm test`를 돌린다(`npm --prefix web ci`와 `npm --prefix desktop/web ci`가 되어 있어야 한다). `test/review-bridge/main.test.ts`는 CPU가 바쁠 때 가끔 실패한다. 그것만 실패하면 한 번 다시 돌린다.
- 작업 1~9 동안 앱은 웹 화면을 쓴다. 앱 화면은 환경 변수 `MAGENTA_COWORK_APP_SCREEN=1`을 주었을 때만 뜬다. 작업 10에서 기본으로 바꾼다.

## Review Focus

1. **포트가 바뀐 날**(47080이 쓰이는 중): 시작 카드가 그대로 보여야 한다. → 작업 3의 `cards-file` 시험(파일은 포트와 무관), 작업 10의 실제 실행.
2. **깨진 `start-cards.json`**(손으로 고쳤거나 반쯤 써진 파일): 화면이 뜨고, 카드가 없는 것으로 보이고, 저장하기 전에는 파일을 덮어쓰지 않아야 한다. → 작업 3 시험.
3. **경로를 적다 만 관리 화면에서 찾아보기**: 저장하지 않은 입력이 있어도 폴더 선택 창이 뜨고 값이 들어가야 한다. → 작업 8의 실제 실행 항목.
4. **앱 화면 폴더가 없는 설치**(빌드가 빠졌거나 지워짐): 앱이 뜨고 웹 화면이 보여야 한다. 관문이 `WEB_DIR has no index.html`로 끝나면 안 된다. → 작업 2 시험.
5. **입력 칸에 글이 있는데 시작 카드를 누름**: 묻지 않고 덮어쓰면 안 된다. → 작업 7 시험.

---

### Task 1: `desktop/web`을 복사해 세우기

**Files:**
- Create: `desktop/web/`(`web/`의 `package.json`, `package-lock.json`, `vite.config.ts`, `tsconfig.json`, `index.html`, `src/` 전체를 복사), `desktop/web/README.md`
- Create: `test/desktop-web/`(`test/web/*.test.ts` 35개를 복사하고 가져오는 경로만 `../../desktop/web/src/`로 바꾼다)
- Modify: `.gitignore`(`desktop/web/dist`, `desktop/web/node_modules`), 루트 `package.json`(스크립트 `build:app-web`: `npm --prefix desktop/web ci && npm --prefix desktop/web run build`)

**Interfaces:**
- Produces: 빌드 결과 `desktop/web/dist/index.html`. 이후 모든 작업이 이 폴더의 `src/`를 고친다.

- [x] **Step 1:** `main`의 커밋 `b53b81d`에서 위 파일을 복사한다. `desktop/web/package.json`의 `name`만 `magenta-cowork-web`으로 바꾼다(`"type": "module"`은 그대로 있어야 한다).
- [x] **Step 2:** `test/web`을 `test/desktop-web`으로 복사하고 경로를 바꾼다. `no-external.test.ts`는 보는 dist 경로를 `desktop/web/dist`로 바꾼다.
- [x] **Step 3:** `desktop/web/README.md`를 쓴다: 복사한 커밋(`b53b81d`), 만드는 법, "`web/`을 가져오지 않는다", 그 뒤 웹 화면의 변경을 찾는 명령(`git log b53b81d.. -- web`).
- [x] **Step 4:** Run: `npm --prefix desktop/web ci && npm --prefix desktop/web run build`. Expected: `desktop/web/dist/index.html`이 생긴다.
- [x] **Step 5:** Run: `grep -rn "\.\./\.\./web\|\.\./web/" desktop/web/src test/desktop-web`. Expected: 출력 없음.
- [x] **Step 6:** Run: `npm run typecheck && npm test`. Expected: 통과, 시험 수가 복사한 만큼 늘어난다. `git diff main --stat -- web src tools test/web examples`는 비어 있다.
- [x] **Step 7:** Commit `feat(app-screen): desktop/web starts as a copy of web at b53b81d`.

### Task 2: 앱이 화면 폴더를 정한다

**Files:**
- Modify: `desktop/lib/layout.mjs`, `desktop/lib/settings.mjs`, `desktop/main.mjs`
- Test: `test/desktop/settings.test.ts`, `test/desktop/pages.test.ts`(layout 시험이 여기 있다)

**Interfaces:**
- Produces:
  - `runtimeLayout({ packaged, resourcesPath, repoDir })` → `{ nodeExe, platformDir, appWebDir }`. `appWebDir`은 설치판 `<resourcesPath>/app-web`, 개발 `<repoDir>/desktop/web/dist`.
  - `ownedSettings(dataDir, gatewayPort, agentPort, appWebDir?)`: `appWebDir`이 주어지면 `WEB_DIR`(절대 경로, `/` 구분)을 더한다. 없으면 열한 개 그대로.
  - `removeKeys(text: string, keys: string[]): string`: 그 키의 살아 있는 줄만 지운다. 주석 줄과 다른 줄은 그대로.
  - `useAppWeb({ appWebDir, packaged, env, exists })` → `boolean`: `<appWebDir>/index.html`이 있고, 설치판이거나 `env.MAGENTA_COWORK_APP_SCREEN === "1"`일 때 참. (작업 10에서 "개발에서도 기본으로 참"으로 바꾼다.)

- [x] **Step 1: 실패하는 시험을 쓴다**
  - `removeKeys("A=1\n# WEB_DIR=x\nWEB_DIR='c:/a'\nB=2\n", ["WEB_DIR"])` === `"A=1\n# WEB_DIR=x\nB=2\n"`. 키가 없으면 글이 그대로다.
  - `ownedSettings(d, 1, 2)`의 키는 11개이고 `WEB_DIR`이 없다. `ownedSettings(d, 1, 2, "C:\\x\\app-web").WEB_DIR === "C:/x/app-web"`.
  - `runtimeLayout`의 `appWebDir` 두 경우.
  - `useAppWeb`: index.html 없음 → false, 개발 + 환경 변수 없음 → false, 개발 + `"1"` → true, 설치판 → true.
- [x] **Step 2:** Run: `node --test test/desktop/`. Expected: 새 시험이 실패.
- [x] **Step 3:** 구현한다. `main.mjs`는 `useAppWeb`이 참이면 `WEB_DIR`을 써넣고, 거짓이면 `cowork.env`에서 `removeKeys`로 지운다. `BrowserWindow`에 `minWidth: 1024, minHeight: 700`을 더한다.
- [x] **Step 4:** Run: `node --test test/desktop/`. Expected: 통과.
- [x] **Step 5: 실제 실행.** `MAGENTA_COWORK_DATA`를 임시 폴더로, `MAGENTA_COWORK_APP_SCREEN=1`로 `npm --prefix desktop start`. 창에 화면이 뜨고 `cowork.env`에 `WEB_DIR`이 있다. 끄고 환경 변수 없이 다시 켜면 `WEB_DIR` 줄이 없고 웹 화면이 뜬다. `desktop/web/dist`를 다른 이름으로 바꾸고 `=1`로 켜도 앱이 뜬다(끝나면 이름을 되돌린다).
- [x] **Step 6:** Commit `feat(desktop): the app points WEB_DIR at its own screen, and removes the line when the folder is missing`.

### Task 3: preload와 시작 카드 파일

**Files:**
- Create: `desktop/preload.cjs`(샌드박스 창의 preload는 CommonJS여야 한다), `desktop/lib/cards-file.mjs`, `desktop/web/src/bridge.ts`
- Modify: `desktop/main.mjs`, `desktop/electron-builder.yml`(`files`에 `preload.cjs`)
- Test: `test/desktop/cards-file.test.ts`, `test/desktop-web/bridge.test.ts`

**Interfaces:**
- Produces (주 프로세스, `desktop/lib/cards-file.mjs`):
  - `type Card = { title: string; note: string; text: string; profile: string }`(`profile` 빈 문자열 = 모든 프로파일)
  - `checkCards(v: unknown): string | null`: 오류 문구 또는 null. 규칙: 배열, 최대 50, 항목은 위 네 키만, 모두 문자열, `title` 1~40자, `note` 0~80자, `text` 1~4000자, `profile` 0~64자.
  - `readCards(file): { cards: Card[]; error?: string }`: 파일 없음 → `{ cards: [] }`. 읽을 수 없거나 `{ version: 1, cards }` 모양이 아니거나 `checkCards` 실패 → `{ cards: [], error }`.
  - `writeCards(file, cards): void`: `checkCards` 실패면 던진다. `<file>.tmp-<pid>`에 쓰고 이름을 바꾼다. 폴더가 없으면 만든다.
  - 파일 위치: `<데이터>\app\start-cards.json`.
- Produces (화면, `window.cowork`, preload가 `contextBridge`로 내준다):
  - `pickFolder(): Promise<string | null>`(취소 = null)
  - `readCards(): Promise<{ cards: Card[]; error?: string }>`
  - `writeCards(cards: Card[]): Promise<void>`(실패하면 오류 문구로 거절)
- Produces (화면 쪽, `desktop/web/src/bridge.ts`): `bridge(): typeof window.cowork | null`(없으면 null. 개발 중 브라우저).

- [x] **Step 1: 실패하는 시험을 쓴다**(`test/desktop/cards-file.test.ts`)
  - 파일 없음 → `{ cards: [] }`, `error` 없음.
  - `"{"`(깨진 JSON), `{"version":2,"cards":[]}`, 51장, `title` 41자, 모르는 키 → 각각 `cards`가 비고 `error`가 있다.
  - `writeCards` 뒤 `readCards`가 같은 값을 돌려준다. 임시 파일이 남지 않는다.
  - 깨진 파일을 `readCards`한 뒤 파일 내용이 그대로다(읽기는 고치지 않는다).
  - `writeCards(file, [{ title: "" , ...}])`는 던지고 파일을 만들지 않는다.
- [x] **Step 2:** Run: `node --test test/desktop/cards-file.test.ts`. Expected: 실패.
- [x] **Step 3:** `cards-file.mjs`를 구현한다. `main.mjs`에 `ipcMain.handle`을 셋 건다(`cowork:pick-folder`, `cowork:read-cards`, `cowork:write-cards`). 각 처리기는 `event.senderFrame.url`의 출처가 앱의 관문 주소와 같을 때만 답하고 아니면 던진다. 폴더 선택은 `dialog.showOpenDialog(win, { properties: ["openDirectory"] })`. 창에 `webPreferences.preload`를 준다(`contextIsolation`, `sandbox`, `nodeIntegration: false`는 그대로).
- [x] **Step 4:** Run: `node --test test/desktop/`. Expected: 통과.
- [x] **Step 5: 실제 실행(설계의 시험판).** 앱을 띄우고 창의 개발자 도구나 CDP로 관문 주소의 쪽에서 `await window.cowork.readCards()`가 `{cards: []}`를 주는지, `writeCards` 뒤 파일이 생기는지, 시작 쪽(`data:` 주소)에서는 세 함수가 모두 거절되는지 본다. `pickFolder`는 창이 뜨는 것까지만 본다(고르는 것은 사람 손이 필요하다. 보고에 적는다).
- [x] **Step 6:** Commit `feat(desktop): a preload with three functions, start cards kept in a data-folder file`.

### Task 4: 표지 그림과 시작 쪽

**Files:**
- Create: `desktop/scripts/brand.mjs`, 파생 그림(`desktop/web/public/brand/` 아래 `icon.png` 256px 투명 모서리, `logo-dark.webp`, `logo-light.webp`, `logo-light-full.webp`), `desktop/build/icon.png`(512px, 설치 파일용), `desktop/pages/splash.webp`
- Modify: `desktop/lib/pages.mjs`, `desktop/main.mjs`, `desktop/package.json`(개발 의존 `sharp`, 스크립트 `brand`), `desktop/electron-builder.yml`(`win.icon: build/icon.png`, `files`에 `pages/**`), `desktop/README.md`
- Test: `test/desktop/pages.test.ts`

**Interfaces:**
- Consumes: 원본 `desktop/brand/*.png`(고치지 않는다).
- Produces: `npm --prefix desktop run brand`가 파생 그림을 다시 만든다(만든 결과는 커밋한다. 빌드는 `sharp` 없이 된다). `startingPage()`와 `stoppingPage()`는 지금처럼 문자열을 돌려주되, 창은 `data:` 주소가 아니라 앱에 든 파일로 띄운다.

- [x] **Step 1:** `brand.mjs`: 아이콘은 둥근 네모 밖의 검정을 투명하게 한다(둥근 네모 마스크를 씌운다). 로고는 바탕을 투명하게 한다. 결과를 눈으로 보고 가장자리에 띠가 남으면 그 로고는 투명하게 하지 않고 원래 바탕색을 둔다(화면에서는 같은 색의 판 위에 올린다. 어느 쪽으로 했는지 README에 적는다).
- [x] **Step 2:** 시작 쪽: 스플래시를 창 가운데에 높이에 맞춰 두고(`object-fit: contain`), 바탕은 그림 가장자리 색, 지금의 흐르는 별 세 겹은 그대로 둔다. 행성, 달, 별똥별, 성운, 글자("시작하는 중" 제목)는 뺀다. 그림에 "Loading..."이 있기 때문이다. 화면 읽기 프로그램을 위해 `<h1>`은 보이지 않게 남긴다. "끄는 중"과 실패 쪽은 같은 짙은 바탕과 밝은 글자로 바꾼다.
- [x] **Step 3:** 띄우는 방법을 바꾼다. 실패 쪽은 내용이 그때마다 다르므로 고정 파일로 둘 수 없다. 주 프로세스가 쪽의 HTML을 `<데이터>apppage.html`에 쓰고 `loadFile`로 띄운다. 스플래시는 앱에 든 `pages/splash.webp`의 `file:` 주소(`pathToFileURL`)로 가리킨다. `data:` 주소의 쪽은 `file:` 그림을 읽지 못하고, 그림을 주소에 넣으면 주소 길이 한도를 넘는다. `will-navigate`의 `cowork:open-logs`, `cowork:retry` 처리는 "지금 주소가 앱의 쪽 파일인가"로 가른다(지금은 `data:`로 시작하는가로 가른다).
- [x] **Step 4:** 시험을 고친다: 시작 쪽에 `splash`와 `@keyframes drift`가 있고 `<script`가 없다. 실패 쪽의 이스케이프와 링크 시험은 그대로 통과해야 한다.
- [x] **Step 5:** Run: `node --test test/desktop/`. 앱을 띄워 시작 쪽, 실패 쪽(설정 파일에 틀린 값을 넣어 만든다), 창 아이콘을 찍어 본다.
- [x] **Step 6:** Commit `feat(desktop): the owner's splash on the starting page, the app icon, logo files for the screen`.

### Task 5: 색, 글꼴, 틀, 로그인

**Files:**
- Modify: `desktop/web/src/style.css`(색 변수와 틀), `desktop/web/src/App.tsx`, `desktop/web/src/Login.tsx`, `desktop/web/src/theme.ts`, `desktop/web/src/nav-mini.ts`(지운다), `desktop/web/src/main.tsx`, `desktop/web/index.html`, `desktop/web/package.json`(`pretendard` 판 고정)
- Test: `test/desktop-web/contrast.test.ts`, `test/desktop-web/theme.test.ts`, `test/desktop-web/nav-mini.test.ts`(지운다)

**Interfaces:**
- Produces: CSS 변수 `--bg --card --raise --line --text --dim --acc --acc-text --acc-ink --acc-soft`(값은 설계의 "색" 표. `--acc-ink`는 `#FFFFFF`). 저장 키 `cowork.theme`. 위쪽 메뉴 종류 `Top = "chat" | "library" | "admin" | "settings"`. 주소는 지금처럼 `#<VIEWS의 키>`이고 새 키 `settings`를 더한다.

- [x] **Step 1: 대비 시험을 먼저 고친다.** 두 화면에서: 글/바탕, 글/카드, 흐린 글/바탕, 흐린 글/카드, `--acc-ink`/`--acc`, `--acc-text`/바탕, `--acc-text`/카드 ≥ 4.5. 선/바탕 ≥ 1.2(구분선. 소유자가 정한 색표로는 1.25~1.45). 오류·경고·성공 색을 정해 같은 시험에 넣는다.
- [x] **Step 2:** Run: `node --test test/desktop-web/contrast.test.ts`. Expected: 실패.
- [x] **Step 3:** 색 변수를 바꾼다. `theme.ts`의 키를 `cowork.theme`으로 바꾸고 시험을 맞춘다.
- [x] **Step 4:** 틀을 바꾼다: 위쪽 막대 52px(왼쪽 아이콘 28px + "MAGENTA", 알약 메뉴, 오른쪽에 프로파일·모델(세션이 열렸을 때만)·계정). 관리는 `me.admin`일 때만. 왼쪽 접히는 메뉴, 서랍, `PHONE`·`MID` 분기와 그 CSS를 지운다.
- [x] **Step 5:** Pretendard를 넣는다(`main.tsx`에서 패키지의 CSS를 가져온다. 글꼴 파일이 `dist`에 들어가고 바깥 주소를 부르지 않는지 `no-external.test.ts`로 본다). 라이선스를 `desktop/web/public/licenses/pretendard.txt`로 둔다.
- [x] **Step 6:** 로그인 화면: 가운데 판, 위에 로고(어두운 화면 `logo-dark`, 밝은 화면 `logo-light`), 문구와 동작은 그대로.
- [x] **Step 7:** Run: `npm --prefix desktop/web run build && npm run typecheck && npm test`. 앱을 `MAGENTA_COWORK_APP_SCREEN=1`로 띄워 로그인과 틀을 두 화면으로 찍는다.
- [x] **Step 8:** Commit `feat(app-screen): magenta tokens, Pretendard, a top bar with pill tabs, the login screen`.

### Task 6: 채팅

**Files:**
- Modify: `desktop/web/src/Chat.tsx`, `Sessions.tsx`, `Orb.tsx`, `style.css`와 채팅이 쓰는 부품(`MsgMeta.tsx`, `Attach.tsx`, `SlashMenu.tsx`, `Feedback.tsx`, `CopyBtn.tsx`)
- Create: `desktop/web/docs/parity.md`(기능 목록)

**Interfaces:**
- Produces: 빈 화면 부품 `EmptyChat`(작업 7이 입력 칸과 카드를 여기에 넣는다. 지금은 도형과 "세션을 선택하세요."만).

- [x] **Step 1: 기능 목록을 만든다.** 복사한 `Chat.tsx`, `Sessions.tsx`와 부품을 읽어 `parity.md`에 "할 수 있는 일"을 한 줄씩 적는다(단추, 입력, 오류 문구, 확인 창, 단축키). 라이브러리와 관리 화면의 칸도 제목만 만들어 둔다.
- [x] **Step 2:** 배치를 바꾼다: 왼쪽 268px 세션 목록(고른 세션은 `--acc-soft` 바탕과 왼쪽 2px `--acc` 선), 대화는 최대 800px 가운데, 내 글은 `--acc` 바탕 풍선(오른쪽), 답은 선만 있는 풍선(왼쪽), 도구 사용은 흐린 한 줄, 입력 칸은 아래 고정.
- [x] **Step 3:** 도형의 색 변수(`--orb-dot`, `--orb-core`, `--orb-glow`)를 마젠타로 바꾼다. 움직임 줄이기와 느린 화면 처리는 건드리지 않는다(`test/desktop-web/orb.test.ts`가 그대로 통과).
- [x] **Step 4:** 앱을 띄워 `parity.md`의 채팅 줄을 하나씩 눌러 보고 표시한다. 모델이 필요한 줄은 시험용 모델 서버가 없으면 "확인 못 함"으로 적는다.
- [x] **Step 5:** Run: `npm run typecheck && npm test`. 두 화면으로 빈 채팅, 대화, 새 세션 창을 찍는다.
- [x] **Step 6:** Commit `feat(app-screen): the chat layout, bubbles, a magenta orb, the parity list`.

**여기서 멈춘다.** 찍은 화면을 소유자에게 보이고 답을 받은 뒤 작업 7로 간다.

### Task 7: 설정, 시작 카드, 빈 채팅에서 보내기

**Files:**
- Create: `desktop/web/src/start-cards.ts`, `desktop/web/src/Settings.tsx`
- Modify: `desktop/web/src/App.tsx`, `Chat.tsx`(또는 `EmptyChat`), `style.css`
- Test: `test/desktop-web/start-cards.test.ts`

**Interfaces:**
- Consumes: 작업 3의 `bridge()`, `Card`.
- Produces (`start-cards.ts`, DOM 없이 시험할 수 있는 순수 함수):
  - `visibleCards(cards: Card[], profile: string): Card[]`: `profile`이 비었거나 같은 것만, 순서대로, 최대 6.
  - `move(cards: Card[], i: number, d: -1 | 1): Card[]`
  - `parseImport(text: string): { cards: Card[] } | { error: string }`: `{ version: 1, cards }` 모양과 길이를 검사한다(작업 3의 규칙과 같다. 화면 쪽에 따로 둔다. `desktop/lib`을 가져오지 않는다).
  - `exportText(cards: Card[]): string`
  - `fill(current: string, card: Card): { text: string; ask: boolean }`: 입력 칸이 비었으면 `ask: false`, 글이 있으면 `ask: true`.

- [x] **Step 1: 실패하는 시험을 쓴다**: 위 다섯 함수. `visibleCards`는 7장 가운데 6장, 프로파일 거르기. `parseImport`는 깨진 글, 판 번호 다름, 51장, 긴 제목을 `error`로. `fill("초안", card).ask === true`, `fill("  ", card).ask === false`.
- [x] **Step 2:** Run: `node --test test/desktop-web/start-cards.test.ts`. Expected: 실패.
- [x] **Step 3:** 구현한다.
- [x] **Step 4:** 설정 화면(`#settings`): 왼쪽 "시작 카드", "화면", "정보". 시작 카드는 더하기·고치기·지우기·위아래·저장·내보내기(파일 내려받기)·가져오기(바꾸기 전에 묻는다). 읽은 값에 `error`가 있으면 그 까닭을 보이고 "저장하면 지금 파일을 덮어씁니다."를 붙인다. `bridge()`가 null이면 "앱에서만 저장할 수 있습니다."를 보이고 저장을 끈다. 화면은 밝기 고르기(위쪽 막대의 밝기 단추는 지운다). 정보는 로고(어두운 화면 `logo-dark`, 밝은 화면 `logo-light-full`)와 앱 이름.
- [x] **Step 5:** 빈 채팅: 도형 아래에 제목 "무엇을 맡길까요", 입력 칸, 시작 카드(3열, 최대 6장, 카드가 없으면 "카드 추가" 링크 → `#settings`). 카드를 누르면 `fill`대로 입력 칸을 채우고 `ask`면 "입력한 글을 카드의 글로 바꿉니까?"를 묻는다. 세션 없이 보내면 지금 고른 프로파일로 `POST /v1/sessions`(워크스페이스, lot, 이름 없이)를 부르고 그 세션에 글을 보낸다. 세션 만들기가 실패하면 글을 입력 칸에 남기고 오류를 보인다(복사한 `errText`).
- [x] **Step 6:** Run: `npm run typecheck && npm test`. 앱에서: 카드 만들기 → 앱 다시 켜기 → 그대로 있음. 카드 누르기 → 채워지고 보내지지 않음. 세션 없이 보내기 → 세션이 생기고 목록에 보임.
- [x] **Step 7:** Commit `feat(app-screen): settings, start cards, sending from the empty screen starts a session`.

### Task 8: 찾아보기

**Files:**
- Create: `desktop/web/src/Browse.tsx`
- Modify: `desktop/web/src/Sessions.tsx`, `admin/Library.tsx`, `admin/Profiles.tsx`, `workspaces.ts`(또는 `extra-paths.ts`)
- Test: `test/desktop-web/workspaces.test.ts`(더한다)

**Interfaces:**
- Consumes: `bridge().pickFolder()`.
- Produces: `<Browse onPick={(path: string) => void} />`(`bridge()`가 null이면 아무것도 그리지 않는다). `subPathUnder(root: string, picked: string): string | null`: `picked`가 `root`와 같으면 `""`, 그 아래면 하위 부분(구분자는 `root`의 것), 밖이면 null. Windows에서는 대소문자를 가리지 않는다.

- [x] **Step 1: 실패하는 시험을 쓴다**: `subPathUnder("D:\\work", "D:\\work\\a\\b") === "a\\b"`, `subPathUnder("D:\\work", "d:\\WORK") === ""`, `subPathUnder("D:\\work", "D:\\workshop") === null`, `subPathUnder("D:\\", "D:\\x") === "x"`, `subPathUnder("/srv", "/srv/a") === "a"`.
- [x] **Step 2:** Run: `node --test test/desktop-web/workspaces.test.ts`. Expected: 실패.
- [x] **Step 3:** 구현하고 여덟 칸에 단추를 단다: `Sessions.tsx`의 묶음 워크스페이스 셋(고칠 때 값, 절대 경로, 하위 경로), 세션의 워크스페이스 둘(절대 경로, 하위 경로), 세션의 추가 경로, `admin/Library.tsx`의 자료 위치, `admin/Profiles.tsx`의 추가 경로. 하위 경로 칸에서 고른 폴더가 상위 폴더 밖이면 넣지 않고 "고른 폴더가 <상위 폴더> 안에 있지 않습니다."를 보인다. 복사본에서 줄 번호가 달라졌을 수 있으니 `grep`으로 경로 입력 칸을 다시 찾아 빠진 곳이 없는지 본다.
- [x] **Step 4:** Run: `npm run typecheck && npm test`.
- [x] **Step 5: 실제 실행.** 관리의 프로파일 추가 경로를 적다 만 상태(저장하지 않은 입력이 있음)에서 찾아보기를 눌러 창이 뜨는지 본다. 고르는 것은 사람 손이 필요하므로, 창이 뜨는 것까지 확인하고 나머지는 "확인 못 함"으로 보고한다.
- [x] **Step 6:** Commit `feat(app-screen): a browse button on the eight folder fields`.

### Task 9: 라이브러리와 관리 화면

**Files:**
- Modify: `desktop/web/src/Library.tsx`, `Wiki.tsx`, `Source.tsx`, `admin/*.tsx`, `style.css`, `desktop/web/docs/parity.md`

- [x] **Step 1:** `parity.md`의 라이브러리와 관리 14개 화면 칸을 채운다(복사한 코드에서).
- [x] **Step 2:** 라이브러리: 왼쪽에 카테고리와 항목, 오른쪽에 위키나 원본. 관리: 왼쪽에 세 묶음(사용자·접근, 에이전트 설정, 운영 현황)의 14개, 오른쪽에 본문. 표, 입력, 단추, 확인 창을 새 색과 모서리에 맞춘다. 문구와 동작은 바꾸지 않는다.
- [x] **Step 3:** 앱을 띄워 `parity.md`의 줄을 하나씩 눌러 보고 표시한다. 화면마다 두 밝기로 찍는다.
- [x] **Step 4:** Run: `npm run typecheck && npm test`.
- [x] **Step 5:** Commit `feat(app-screen): the library and the fourteen admin screens in the new layout`.

### Task 10: 바꾸기, 설치 파일, 문서

**Files:**
- Modify: `desktop/lib/layout.mjs`(`useAppWeb`: 환경 변수 조건을 뺀다. 폴더에 `index.html`이 있으면 참), `desktop/scripts/dist.mjs`, `desktop/electron-builder.yml`, `AGENTS.md`, `desktop/README.md`, `desktop/web/README.md`, `docs/runbook.md`(25장), `docs/ops-manual.html`(15장), `docs/design-overview.html`, `docs/desktop-app-cautions.md`, `docs/superpowers/specs/2026-12-04-desktop-app-design.md`, `docs/superpowers/specs/2026-12-04-app-screen-design.md`("구현에서 정한 것"을 더한다)
- Test: `test/desktop/pages.test.ts`(`useAppWeb`), `test/desktop/settings.test.ts`

- [x] **Step 1:** `useAppWeb` 시험을 바꾼다(개발 + 환경 변수 없음 → index.html이 있으면 true). 구현을 맞춘다.
- [x] **Step 2:** `dist.mjs`: 낯선 파일 검사의 `SOURCES`에 `desktop/web`, `EXPECTED`에 `!! desktop/web/node_modules/`, `!! desktop/web/dist/`를 더한다. `npm run build:app-web`을 돌리고 `desktop/web/dist`를 `desktop/stage/app-web`으로 복사한다. 포장 뒤 비교를 `platform`과 `app-web` 둘 다 한다. `electron-builder.yml`의 `extraResources`에 `{ from: stage/app-web, to: app-web, filter: ["**/*"] }`를 더한다.
- [x] **Step 3:** Run: `npm --prefix desktop run dist`. Expected: 설치 파일이 생기고 비교가 통과한다. `C:\Users\solus\AppData\Local\Temp\mc-screen\install\`에 조용히 설치해(`/S /D=`) 임시 데이터 폴더로 띄운다. 본다: 앱 화면이 뜬다, 아이콘, 시작 쪽, 시작 카드가 다시 켠 뒤에도 있다, `resources\app-web`을 다른 이름으로 바꾸고 켜면 웹 화면이 뜬다(되돌린다), 닫으면 프로세스가 남지 않는다.
- [x] **Step 4:** 문서를 코드와 맞춘다. `AGENTS.md`의 "엔드포인트를 바꾸면" 표에 줄을 더한다: `desktop/web/`의 `src/api.ts`와 그 엔드포인트를 쓰는 화면, `test/desktop-web/`. 운영 문서에는: 앱 화면과 웹 화면이 다르다는 것, 열두 개의 값(`WEB_DIR`), 시작 카드 파일의 위치, 찾아보기, 시험 전에 `npm --prefix desktop/web ci`가 필요하다는 것. `docs/desktop-app-cautions.md`에는 확인하지 않은 것과 남은 위험(밝기는 포트가 바뀌면 기본값으로 보임, 웹 화면의 새 기능은 저절로 오지 않음, `parity.md`의 "확인 못 함" 줄).
- [x] **Step 5:** Run: `npm run typecheck && npm test`, `git diff main --stat -- web src tools test/web examples`(비어 있어야 한다).
- [x] **Step 6:** Commit `feat(desktop): the app shows its own screen by default; installer, docs`.

## 진행 기록 (2026-12-05)

모든 단계에 표시했다. 작업 1~9는 계획의 커밋 메시지와 같은 커밋이 이 브랜치에 있는 것을 보고 표시했다(d53a0a1, cc1d067, a937448, 88e0414, cf2f988, d3129c2, f2e3dd8, a0daf97, 38be5ae와 고침 커밋 d007895, 5dd1f26, 81f92e7, 893ed58). 각 작업에서 확인한 것과 못 한 것은 `desktop/web/docs/parity.md`에 있다.

작업 10에서 계획과 다른 것:

- 3단계: 설치 파일을 조용히 설치하지 않았다(소유자가 설치 파일 실행과 `AppData\Local\Programs` 설치를 금함). `desktop\dist\win-unpacked`를 `MAGENTA_COWORK_DATA`의 임시 폴더로 띄워 CDP로 봤다. `resources\app-web`의 이름을 바꿔 웹 화면이 뜨는 것도 그 폴더에서 봤다. 시작 카드가 다시 켠 뒤에도 남는지는 이번에 보지 않았다.
- 더한 것: 실행 파일 아이콘(`electron-builder.yml`의 `signExecutable: false`, `toolsets.winCodeSign: "1.1.0"`), `.pick` 들여쓰기 고침, `parity.md`의 전체 셈.
- 4단계의 `docs/design-overview.html`은 5장 "데스크탑 앱" 절의 첫 문단만 고쳤다.
