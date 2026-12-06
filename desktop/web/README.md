# 앱 화면 (desktop/web)

데스크탑 앱(MAGENTA Cowork)이 창에 띄우는 화면입니다. 관문의 웹 화면(`web/`)과 따로 갑니다. 앱은 이 화면의 빌드 폴더(개발 실행은 `desktop/web/dist`, 설치판은 `resources\app-web`)에 `index.html`이 있으면 `cowork.env`의 `WEB_DIR`을 그 폴더로 써서 이 화면을 띄우고, 없으면 `WEB_DIR` 줄을 지워 웹 화면을 띄웁니다(`desktop/lib/layout.mjs`의 `useAppWeb`). 따로 켜고 끄는 설정은 없습니다. 서버 설치는 `WEB_DIR`을 쓰지 않으므로 늘 웹 화면입니다. 결정의 이유는 `docs/adr/0006-app-screen-is-a-separate-copy-of-the-web-screen.md`, 설계는 `docs/superpowers/specs/2026-12-04-app-screen-design.md`입니다.

## 출발점

`main`의 커밋 `b53b81d`에서 `web/`의 `package.json`, `package-lock.json`, `vite.config.ts`, `tsconfig.json`, `index.html`, `src/`를 그대로 복사해 시작했습니다(`package.json`의 `name`만 `magenta-cowork-web`).

## 만들기

```sh
npm run build:app-web      # 저장소 루트. npm --prefix desktop/web ci 뒤 vite build. 결과는 desktop/web/dist/
```

시험(`test/desktop-web/`)과 루트 `npm run typecheck`를 돌리기 전에도 `npm --prefix desktop/web ci`가 필요합니다. 설치 파일을 만드는 `npm --prefix desktop run dist`는 이 빌드를 스스로 하고 결과를 `resources\app-web`에 넣습니다.

## 규칙

- 이 폴더의 어떤 파일도 `web/`을 가져오지 않습니다(`../../web`, `../web` 금지). 시험(`test/desktop-web/`)도 `desktop/web/src`만 봅니다.
- 웹 화면에 생긴 변화는 저절로 오지 않습니다. 복사한 뒤 웹 화면이 바뀐 곳은 이 명령으로 찾습니다.

```sh
git log b53b81d.. -- web
```

## 기능 목록

`docs/parity.md`는 웹 화면에서 복사한 기능을 한 줄씩 적고 앱에서 확인했는지 표시한 목록입니다. 화면을 바꾸면 그 줄을 다시 확인합니다.

모델 서버 화면 맨 위의 구역 "구독 로그인"(`src/admin/SubscriptionLogin.tsx`, 로직은 `src/admin/subscription-form.ts`)과 프로파일 "사용할 모델"에 함께 나오는 구독 카탈로그 모델(`src/admin/Profiles.tsx`)은 웹 화면의 같은 파일을 복사했습니다. `subscription-form.ts`와 `chat-error.ts`는 웹 화면과 글자까지 같습니다. 앱에서 확인한 것은 `docs/parity.md`의 SL1~SL6입니다.

확장 보관함 화면(관리 > 확장, 프로파일 편집의 확장 칸)은 웹 화면의 같은 파일(`src/admin/Extensions.tsx`, `ProfileLibraryExtensions.tsx`, `extension-form.ts`)을 복사했고 글자까지 같습니다. `Profiles.tsx`의 확장 칸 연결도 웹 화면과 같습니다. 화면 문구는 설계 문서(`docs/superpowers/specs/2026-12-06-extension-library-design.md`)의 "화면" 절, 확인 표시는 `docs/parity.md`의 EX1~EX7에 있습니다. 앱 창에서는 보지 않았습니다(빌드와 단위 시험 `test/desktop-web/extension-form.test.ts`만). 앱에서는 npm 설치를 앱이 띄운 관문이 앱에 든 npm으로 합니다(서버 API는 웹 화면과 같습니다).

## 웹 화면과 다른 점

- 색은 설계 문서의 "색" 표(짙은 마젠타, 어두운 화면 기본)이고 `test/desktop-web/contrast.test.ts`가 값과 대비를 고정합니다. 컨트롤 테두리(`--edge`), 오류·경고·성공 색, 코드 강조 색(`--code-kw`)은 표에 없어 이 화면이 정했습니다.
- 글꼴은 Pretendard(`pretendard` 패키지, 판 고정)의 가변 글꼴 한 파일을 빌드에 넣습니다. 라이선스는 `public/licenses/pretendard.txt`입니다.
- 위쪽 막대(52px)에 알약 메뉴 넷(채팅 / 라이브러리 / 관리 / 설정)을 둡니다. 관리는 관리자에게만 보이고, 열면 왼쪽에 세 묶음의 관리 화면 목록이 나옵니다. 프로파일과 모델(세션이 열렸을 때)은 위쪽 막대 오른쪽에 있습니다.
- 창 최소 크기가 1024×700이므로 휴대폰·중간 폭 배치, 서랍 메뉴, 접히는 왼쪽 메뉴가 없습니다.
- 밝기는 `localStorage`의 `cowork.theme`에 둡니다(웹 화면은 `theme`). 같은 주소의 저장소를 함께 쓰므로 키를 나눴습니다.
- 표지 그림은 `public/brand/`(만드는 법은 `desktop/README.md`)에 있고, 위쪽 막대에는 아이콘과 글자 "MAGENTA", 로그인에는 밝기에 맞는 로고를 씁니다.
- 채팅은 왼쪽 268px에 새 세션 칸(맨 위)과 세션 묶음·세션 목록, 오른쪽에 대화(최대 800px)입니다. 내 글은 강조색 풍선(오른쪽), 답은 풍선 없이 바탕 위의 글로 읽는 폭 전체를 쓰고(웹 화면은 카드), 도구 사용은 흐린 한 줄입니다. 빈 채팅은 `EmptyChat.tsx`입니다.
- 새 세션 칸에 lot 입력이 없습니다. 앱 화면에서는 lot 세션을 만들 수 없고, 이미 있는 lot 세션의 배지와 검색은 그대로입니다. 세션 검색 칸의 글은 "이름·작업 폴더 검색"이고(웹 화면은 "이름·lot·작업 폴더 검색"), 검색은 lot 값에도 일치합니다.
- 내장 lot 카테고리가 보이지 않습니다. 라이브러리 화면의 카테고리 목록에도, 위키 검색 결과에도(이름이 `lot`인 결과를 뺍니다. 서버는 검색 한도를 lot부터 쓰므로 lot 위키가 많으면 보이는 결과가 적은데도 "일부만 찾았습니다"가 나올 수 있습니다), 관리 화면 라이브러리의 표와 편집 칸에도 없습니다. 관리 화면 저장은 파일에 있던 lot 항목을 받은 그대로 다시 보내서 다른 카테고리를 고쳐도 lot 항목은 그대로이고, 새 카테고리 이름을 `lot`으로 쓰면 저장 전에 막습니다. 등록 파일이 올바르지 않으면 lot 항목을 보내지 못해 lot이 기본값으로 돌아가며, 앱에서는 lot 설정을 바꿀 수 없으므로 등록 파일(`<데이터 폴더>\nfs\agent\registry\library.json`)을 손으로 고칩니다(`docs/desktop-app-cautions.md`). 보이는 카테고리가 없으면 라이브러리 화면에 "아직 자료가 없습니다…"가 나옵니다.
- 라이브러리는 왼쪽 380px에 카테고리와 항목, 오른쪽에 연 위키나 원본입니다. 웹 화면의 덮개 창 대신 오른쪽 쪽에 열고, 닫기와 Esc는 그대로입니다. 채팅과 현황의 위키는 덮개 창 그대로입니다.
- 관리 화면 **Pi 버전**(`src/admin/PiVersions.tsx`, 문구는 `src/admin/pi-versions.ts`)은 앱에만 있고 웹 화면에 짝이 없습니다. 관문 API가 아니라 `window.cowork`(`src/bridge.ts`의 `piVersions`, `installPi`, `removePi`)로 데스크탑 앱의 주 프로세스를 부르며, 규칙(버전 고르기, 지우기 거절, 시험한 버전 목록)은 모두 주 프로세스(`desktop/lib/pi-versions.mjs`, `pi-manager.mjs`)에 있고 화면은 받은 그대로 보입니다. 앱 밖(`bridge()`가 `null`)에서는 관리 메뉴에 없고 `#piVersions`는 채팅으로 갑니다(`src/views.ts`의 `groupsFor`, `fromHash`). 앱에서는 프로파일 편집의 "Pi 런타임 … 설치되어 있지 않아" 경고도 서버 명령 대신 이 화면을 가리킵니다. 설계는 `docs/superpowers/specs/2026-12-06-app-pi-versions-design.md`, 확인한 것은 `docs/parity.md`의 PV1~PV13입니다. 설치된 어느 버전보다 높은 버전에는 구독 로그인을 넘겨받는다는 한 줄과 설치 확인이 붙고(`takesOverLogin`), 끝나지 않은 폴더가 있는 버전은 설치가 잠깁니다(`blocked`).
- 일 나눠 맡기기 화면은 앱에만 있고 웹 화면에 짝이 없습니다. 오케스트레이터 대화 위의 "맡긴 일" 목록(`src/Tasks.tsx`, 문구와 순수 함수는 `src/tasks.ts`, `GET /v1/sessions/<프로파일>/<id>/tasks`를 읽고 자식은 `POST …/abort`로 멈춤), 자식 세션 위의 부모 표시(`맡긴 세션: <부모 이름>`, 부모가 목록에 없으면 `맡긴 일로 만든 세션`)와 오케스트레이터 메시지의 `timeoutSec: 3600`(`src/Chat.tsx`), 세션 목록의 부모 아래 들여쓰기(맡긴 순서, 화면 읽기 프로그램용 숨김 문구 `맡긴 일: `. `src/session-groups.ts`의 `nestChildren`, `src/Sessions.tsx`), 자식이 있는 세션의 삭제 확인 `삭제할까요? 맡긴 일 세션 <수>개도 함께 지워집니다.`(`src/session-groups.ts`의 `deleteQuestion`, 관리 화면 **세션**의 여러 개 삭제는 `src/admin/AllSessions.tsx`), 프로파일 편집의 "일 나눠 맡기기 허용"(`src/admin/Profiles.tsx`, 저장 값은 `src/extra-paths.ts`의 `withOrchestrate`)입니다. 서버의 설정과 프로파일 값은 `GET /v1/extra-paths`의 `orchestration`·`orchestrate`로 압니다. 설계는 `docs/superpowers/specs/2026-12-06-app-orchestration-design.md`, 확인한 것은 `docs/parity.md`의 OR1~OR13(모두 앱 창에서 확인 못 함)입니다. 다시 읽은 대화(`src/history.ts`)는 도구 줄마다 결과에 따라 `완료`·`실패`를 붙이고 실패 까닭을 펼침에 보입니다(앱 화면만. 웹 화면에는 없습니다).
- 강조색은 고른 메뉴, 주 단추, 내 말풍선(옅은 강조색 바탕과 테두리), 링크, 고른 항목의 선에만 씁니다. 그래서 체크 상자와 라디오(`accent-color`)는 글자색, 관리자 배지는 보통 배지, 새로 발급한 키 칸은 성공 색, 누른 평가 단추는 진한 면과 글자색 테두리, 끌어다 놓는 테두리는 글자색입니다.
