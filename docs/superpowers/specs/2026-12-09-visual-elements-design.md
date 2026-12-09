# 채팅의 시각 요소와 글 복사 설계

날짜: 2026-12-09 · 브랜치: `feat/visual-elements` · 상태: 승인 대기

## 왜

에이전트의 답을 글만이 아니라 그림, 도표, 꾸민 문서로 정리해서 보고 싶다. 지금 채팅은 ` ```svg `와 ` ```mermaid ` 블록만 그림으로 보여 주고, 이미지는 지우며, HTML은 글자로 보여 준다. 답을 다른 곳에 붙여 넣을 때 마크다운 기호 없이 복사할 길도 없다.

## 지금 동작 (코드로 확인)

- 답은 `web/src/md.ts`의 `Md`가 그린다(`react-markdown`). 앱 화면(`desktop/web/src/md.ts`)은 같은 내용의 사본이다.
- ` ```svg `(256KB 이하, `<svg`로 시작해 `</svg>`로 끝남)와 ` ```mermaid `(50,000자 이하)는 `data:` 주소의 `<img>`로 그린다. 스크립트나 마크업이 페이지에 닿지 않게 하려는 것이다.
- 이미지는 `disallowedElements: ["img"]`로 지운다.
- 답 안의 HTML 태그는 실행하지 않고 글자로 둔다.
- 관문이 화면에 주는 보안 정책(`src/gateway/http.ts`의 `WEB_CSP`)은 `default-src 'self'; img-src 'self' data:; script-src 'self'; style-src 'self' 'unsafe-inline'; …`다. 바깥 주소의 이미지와 페이지 안의 스크립트를 막는다.
- 세션의 파일을 화면으로 읽어 오는 엔드포인트는 없다(올리기 `POST /v1/sessions/<p>/<id>/files`만 있다).
- 답 아래 "답 복사"(`web/src/CopyBtn.tsx`)는 마크다운 원문을 복사한다.
- 같은 `Md`를 대화 내보내기(`md-html.ts`의 `mdHtml`)와 라이브러리의 위키 보기가 쓴다.

## 목표와 목표가 아닌 것

목표
- 답 안의 이미지와 HTML을 그림으로 보여 준다. SVG와 Mermaid는 그대로 두고 보는 도구를 붙인다.
- 답의 글을 기호 없이 복사할 수 있다.
- 웹 화면과 앱 화면이 같다(ADR 0006).

목표가 아닌 것 (이번에 넣지 않음)
- HTML 안의 스크립트(Q2). 다음 단계.
- 바깥 주소의 이미지(Q1).
- 사용자가 올린 파일을 사용자 메시지에 그림으로 보여 주기.
- 수식(LaTeX), 차트 전용 문법.
- 위키 보기에서 위키 폴더의 이미지 파일을 보여 주기(위키 보기는 SVG, Mermaid, HTML, `data:` 이미지만 얻는다).
- 에이전트의 시스템 프롬프트를 자동으로 바꾸기(Q6).

하면 안 되는 것
- 답이 화면의 스크립트를 실행하거나, 로그인한 사용자의 권한으로 요청을 보내거나, 대화 내용을 바깥으로 내보내는 길이 생기면 실패다.
- 이미지 읽기가 이미지가 아닌 파일이나 세션 밖의 파일을 읽는 길이 되면 실패다.

## 접근

| 안 | 내용 | 판정 |
|---|---|---|
| A. 답의 HTML을 페이지에 그대로 넣고 걸러 내기 | 허용 태그 목록으로 걸러 페이지에 삽입 | 버림. 걸러 내기 한 번의 실수가 곧 화면 탈취다. 스타일이 채팅 화면을 덮을 수도 있다 |
| B. 분리된 틀(iframe) 안에 스크립트 없이 그리기 | ` ```html ` 블록을 `sandbox` 틀의 `srcdoc`으로 | **채택**. 화면 쪽만 고치고, 틀이 스타일과 권한을 가둔다 |
| C. 관문에 HTML 전용 격리 경로를 두고 스크립트까지 허용 | 다른 보안 정책을 주는 경로에서 실행 | 다음 단계. 검토할 위험이 크다 |

이미지는 "바깥 주소 허용"(버림, 내용 유출), "답 안의 `data:`만"(부족, 에이전트가 만든 파일을 못 봄), "세션의 파일을 읽는 엔드포인트 + `data:`"(**채택**) 가운데서 골랐다.

## 결정

| # | 결정 |
|---|---|
| Q1 | 이미지는 세션의 파일과 답 안의 `data:` 이미지만. 바깥 주소는 계속 막고 링크로만 보인다 |
| Q2 | HTML은 스크립트 없이, 분리된 틀 안에 |
| Q3 | HTML은 ` ```html ` 코드 블록으로만. 이미지는 마크다운 이미지 문법. 문장 사이의 HTML 태그는 글자 그대로 |
| Q4 | 시각 요소마다 코드 보기, 크게 보기, 내려받기 |
| Q5 | 채팅(웹·앱), 대화 내보내기, 위키 보기에 모두 적용 |
| Q6 | 에이전트 안내는 자동으로 넣지 않고 문서에 예시 문구로 |
| Q7 | 세션 파일 이미지는 **워크스페이스와 그 세션에 붙은 추가 경로** 안의 파일 |
| Q8 | PNG, JPEG, GIF, WebP, SVG. 파일당 8MB. 확장자와 실제 형식이 둘 다 맞아야 함 |
| Q9 | HTML 틀은 내용 높이에 맞추되 최대 600px, 넘으면 틀 안 스크롤. 안전하게 잴 수 없으면 고정 480px |
| Q10 | HTML 안에서 바깥 자원과 입력 폼은 막고, 링크는 새 탭 |
| Q11 | 내보내기는 세션 파일 이미지를 파일 안에 넣음. 전체 20MB까지, 넘으면 글로 남김 |
| Q12 | "글 복사"를 더함. 기호 없는 글, 표는 탭 구분, 시각 요소는 표시로. 기존 원문 복사는 그대로 |

## 설계

### 1. 세션 파일 이미지를 읽는 엔드포인트

`GET /v1/sessions/<profile>/<id>/image?path=<경로>`

- 권한: 그 세션의 대화 기록을 읽을 수 있는 호출자(`GET …/messages`와 같은 검사).
- 관문은 에이전트 서버의 `GET /internal/sessions/<profile>/<id>/image?path=`로 넘긴다. 세션 프로세스(Pi)를 띄우지 않는다.
- 경로 풀기(에이전트 서버):
  - 상대 경로는 그 세션의 워크스페이스(세션을 시작할 때의 작업 자리와 같은 규칙: 워크스페이스를 정했으면 그 폴더, lot 세션이면 lot 결과 폴더, 아니면 세션의 기본 자리) 기준.
  - 절대 경로도 받는다(에이전트가 절대 경로로 적을 수 있다).
  - 실제 경로(`realpath`)가 워크스페이스 또는 그 세션의 추가 경로(프로파일의 `extraPaths`와 세션이 고른 추가 경로, `confinement.ts`가 세션 시작 때 정하는 것과 같은 목록) 안이어야 한다. 그 밖의 읽기 허용 폴더(다른 lot의 결과, 원본 로그, 스킬, 실행 경로)는 대상이 아니다.
  - 비밀 파일(`auth/`), 프로파일 폴더는 위 범위에 들지 않으므로 닿지 않는다.
- 형식: 확장자가 `.png .jpg .jpeg .gif .webp .svg` 가운데 하나이고 파일 앞부분이 그 형식이어야 한다(SVG는 `visual.ts`의 `SVG_START`와 같은 규칙). 8MB 이하. 보통 파일만(폴더, 장치 아님).
  - 앞의 두 글자가 각각 `/` 또는 `\`인 경로(UNC, `\\?\`, `\\.\`)는 어느 운영체제에서나 파일 시스템을 부르기 전에 거절한다(SMB로 나가지 않게).
  - 파일은 한 번 열어 그 핸들로 확인하고 읽는다: 연 뒤에 경로를 다시 풀어 여전히 범위 안이고 연 파일과 같은 파일(dev/ino)인지 보고, 8MB + 1바이트까지만 읽는다.
- 응답: 200과 본문. 머리글 `Content-Type`(형식에 맞게), `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox`(SVG를 주소로 직접 열어도 스크립트가 돌지 않게), `Cache-Control: private, no-cache`. 관문은 이 세 머리글을 자기 값으로 붙이고 `Cross-Origin-Resource-Policy: same-origin`을 더한다. 에이전트 서버에서는 `Content-Type`만 받고, 다섯 이미지 형식이 아니면 404 `image not found`.
- 오류: 400 `path is required`(없거나 비었음), 404 `image not found`(없음, 범위 밖, 형식 아님, 4096자 초과를 구분하지 않음: 어느 파일이 있는지 알려 주지 않으려는 것), 413 `image is larger than 8 MB`, 그 밖은 기존 세션 경로와 같음(401, 403, 404 세션 없음).
- 감사 기록에는 남기지 않는다(대화 기록 읽기와 같음).

### 2. 이미지 그리기 (`Md`)

- `Md`에 선택 인자 `files`(세션의 이미지 주소를 만드는 함수)를 더한다. 채팅만 준다.
- `![설명](주소)`의 처리:
  - `data:image/png|jpeg|gif|webp;base64,…`(2MB 이하): 그대로 그린다. `data:image/svg+xml`은 기존 SVG 그림과 같은 길로.
  - `http:`, `https:`, 그 밖의 스킴: 그리지 않고 `이미지: 설명 (주소)` 링크로 보인다.
  - 그 밖(상대 경로, 절대 경로): `files`가 있으면 1의 주소로 그린다. 없으면(위키 보기) 글로 둔다.
- 읽지 못하면 `이미지를 불러올 수 없습니다: <경로>`를 보인다. 퍼센트 인코딩을 푼 경로로 분류하며, 풀어서 `/`·`\` 두 개로 시작하거나 NUL이 든 경로는 요청하지 않고 이 글을 보인다.
- 그림 너비는 대화 폭을 넘지 않는다.

### 3. HTML 그리기

- ` ```html ` 블록(256KB 이하)을 그린다. Mermaid처럼 글이 멎고 300ms 뒤에 그린다(답이 흘러나오는 중에 깜빡이지 않게). 한도를 넘으면 코드로 둔다.
- 틀: `<iframe sandbox="allow-popups allow-popups-to-escape-sandbox" srcdoc=…>`. `allow-scripts`, `allow-forms`, `allow-top-navigation`은 주지 않는다. 높이를 재려고 `allow-same-origin`을 더할지는 구현 때 정한다: 스크립트가 없으면 틀 안에서 코드가 돌 수 없지만, 더하기 전에 아래 "보안 확인"을 통과해야 하고 통과하지 못하면 고정 480px(Q9).
- `srcdoc` 앞에 화면이 넣는 것: `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; form-action 'none'">`, `<base target="_blank">`, 화면 테마에 맞춘 기본 글자색과 바탕색.
- 관문의 `WEB_CSP`가 `srcdoc` 틀을 막으면 `frame-src 'self'`를 더한다(브라우저로 확인).
- 앱 창(Electron)에서 새 탭 링크가 기본 브라우저로 열리는지 확인한다.

### 4. 보는 도구

네 가지 시각 요소 위에 같은 줄을 둔다.
- **코드 보기 / 그림 보기**: 원본 코드와 그림을 바꿔 본다(이미지는 경로를 보인다).
- **크게 보기**: 화면을 덮는 창에 크게 보인다. Esc와 닫기 단추로 닫고, 닫으면 초점이 눌렀던 단추로 돌아온다.
- **내려받기**: SVG와 Mermaid는 `.svg`, HTML은 `.html`, 이미지는 원래 파일.

### 5. 글 복사

- 답 아래에 **원문 복사**(지금의 "답 복사", 이름만 바꿈)와 **글 복사**를 나란히 둔다.
- 글 복사는 마크다운을 읽어 만든 글이다(화면 DOM이 아니라 원문에서 만든다: 시험할 수 있고 그림이 그려졌는지와 무관).
  - 강조·링크 기호를 뺀다. 링크는 `글 (주소)`.
  - 제목과 문단 사이는 빈 줄, 목록은 `- `와 번호 유지.
  - 표는 줄마다 칸을 탭으로 잇는다.
  - 코드 블록은 코드 그대로(울타리 없이).
  - 시각 요소는 `[Mermaid 다이어그램]`, `[SVG 그림]`, `[HTML 문서]`, `[이미지: <설명 또는 파일 이름>]`. 화면이 그리지 않는 ` ```svg `·` ```html ` 블록(닫힌 `<svg>`가 아님, 한도 초과)은 화면과 같은 판단(`visual.ts`의 `isSvg`, `htmlFits`)으로 코드 그대로 둔다.
  - 자동 링크(`a@b.co`, `www.example.com`)는 쓴 글 그대로(`mailto:`, `http://`를 붙이지 않고 두 번 쓰지 않는다).

### 6. 내보내기

- 내보낼 때 답에 있는 세션 파일 이미지를 읽어 `data:` 주소로 바꿔 넣는다. 합계 20MB까지 넣고, 넘거나 읽지 못한 것은 `이미지: <파일 이름>` 글로 남긴다. 화면과 같은 경로(`visual.ts`의 `filePath`: 퍼센트 인코딩을 푼 것, 풀어서 UNC·NUL이 되면 요청하지 않음)를 요청하고, 같은 경로는 한 번만 받으며, 한도를 다 쓰면 더 받지 않는다.
- HTML 블록은 같은 `sandbox` 틀로 들어간다.

### 7. 에이전트 안내 (문서)

운영 안내서에 시스템 프롬프트에 붙일 예시 문구를 둔다: 도표는 ` ```mermaid `, 그림은 ` ```svg `, 꾸민 문서는 스크립트 없는 ` ```html `, 만든 이미지 파일은 `![설명](상대 경로)`로 적으라는 내용.

### 8. 바꿀 곳

- 서버: `src/agent-server/http.ts`와 세션 관리(경로 풀기는 `confinement.ts`·`session-start.ts`의 기존 규칙을 다시 쓴다), `src/gateway/http.ts`·`ops.ts`.
- 화면(두 벌 같은 내용): `md.ts`, `CopyBtn.tsx`, `Chat.tsx`, 내보내기, `style.css`, `api.ts`. 글 복사는 순수 모듈(`plain-text.ts`).
- 예제(AGENTS.md, 공개 엔드포인트 추가): `examples/agent-api/client.ts`에 이미지 읽기 함수와 `README.md`, `examples/web-client/server.mjs`의 넘기는 경로. `examples/mcp-client`는 영향 없음을 확인한다.
- 시험: `test/agent-server`, `test/gateway`, `test/web`, `test/desktop-web`, `test/examples`.
- 문서: `docs/runbook.md`, `docs/ops-manual.html`, `docs/design-overview.html`, `docs/examples-guide.md`, 새 `docs/visual-elements-cautions.md`, `desktop/web/docs/parity.md`, `GLOSSARY.md`.

## 보안 확인 (구현과 리뷰에서 반드시 볼 것)

- HTML 블록이 스크립트(`<script>`, `on…` 속성, `javascript:` 주소), 폼 제출, 위 창 이동, 바깥 자원 요청, 관문 API 요청을 하지 못한다. 브라우저에서 직접 확인한다.
- 이미지 읽기: `../`, 절대 경로, 심볼릭 링크·정션, 윈도우 대소문자와 장치 이름, 확장자만 이미지인 파일, 8MB 초과, 다른 사용자의 세션, 실행 경로·비밀 파일·프로파일 폴더.
- SVG 파일을 주소로 직접 열어도 스크립트가 돌지 않는다.
- 이미지 주소로 내용을 내보내는 길(바깥 주소, 주소에 실은 값)이 없다.

## 알려진 한계

- HTML 안에서는 눌러서 움직이는 것이 안 된다.
- 세션 파일 이미지는 파일이 지워지거나 바뀌면 지난 답의 그림도 사라지거나 바뀐다(답에는 경로만 있다).
- 컨테이너 격리 세션의 이미지도 에이전트 서버가 서버 계정으로 읽는다. 컨테이너 안에만 있는 경로(`/tmp` 등)의 파일은 볼 수 없다.
- 내보낸 파일의 Mermaid는 지금처럼 코드로 남는다(기존 동작, 이번에 바꾸지 않음).
- 위키 보기에서는 파일 이미지가 보이지 않는다.

## 검증

- 단위·통합 시험(위 8), `npm run typecheck`, `npm test`, 두 화면 빌드.
- 브라우저(Aside)에서 두 화면: 네 가지 시각 요소, 보는 도구, 글 복사, 내보내기, 보안 확인 항목.
- Opus 리뷰, 최종 검수(Fable 5.2와 Codex 한 번).

## 구현에서 달라진 점

위 설계 본문은 고치지 않고 남긴다. 구현(`6ea5b3d..HEAD`)이 본문과 다르게 된 곳은 아래와 같다. 근거는 코드다.

| 본문 | 구현 | 까닭 |
|---|---|---|
| Q9: 내용 높이에 맞추되 최대 600px | **고정 480px**(`style.css`의 `.html-frame`). 틀 안 스크롤. 크게 보기의 틀은 창 높이 | 스크립트 없이, `allow-same-origin` 없이는 안쪽 높이를 잴 수 없다. 본문이 허용한 "안전하게 잴 수 없으면 고정 480px" 쪽이다 |
| 설계 3: `<base target="_blank">`로 링크를 새 탭 | 모델이 적은 `<base>`·`<meta>`·`<link>`는 `<wbr>`로 바꾸고, `target`·`srcdoc`·`shadowroot(mode)`는 마지막 글자를 문자 참조로 바꾼다(`visual.ts`의 `neutralize`). SVG·MathML 링크가 든 문서는 틀 대신 코드로 둔다(`selfLinks`). 문서 앞에 `x-dns-prefetch-control: off`도 넣고 틀에 `referrerpolicy="no-referrer"`를 준다 | 모델의 HTML이 앞에 둔 정책과 새 탭 규칙을 덮지 못하게 하려는 것 |
| 설계 6: HTML 블록은 같은 `sandbox` 틀로 내보낸 파일에 들어간다 | **내보낸 마크다운에서 HTML 블록은 코드 블록 그대로**다. Mermaid도 그대로다 | 내보내기는 마크다운 파일이라 틀을 담을 수 없다. 이미지만 `data:`로 바꿔 넣는다 |
| 설계 4: 내려받기, HTML은 `.html` | 내려받는 파일은 모델의 HTML 그대로가 아니라 **화면이 틀에 넣은 문서**(`htmlDoc`: 정책 meta, 위 무력화를 거친 글)다. 이름 `document.html`. 정책은 meta CSP뿐이고 `sandbox` 틀 밖에서 열린다 | `docs/visual-elements-cautions.md` |
| 설계 4: SVG·Mermaid는 `.svg` | SVG 그림은 `image.svg`(화면이 그리는 `data:` SVG와 같은 글), Mermaid는 `diagram.svg`. 내려받은 `.svg`는 모델이 적은 SVG 그대로라 디스크에서 열면 스크립트가 돌 수 있다 | 같은 문서 |
| 이미지 엔드포인트의 400 | `path`가 없거나 비면 **세션 권한을 보기 전에** 관문이 400 `path is required`로 답한다(`src/gateway/http.ts`: 경로 검사가 `ops.image`보다 앞). 본문이 적은 "4096자 초과"는 400이 아니라 404 `image not found`다 | 관문의 인증(키·쿠키)은 그보다 앞서 지난다 |
| 이미지 엔드포인트의 머리글 | 관문이 `X-Content-Type-Options`, `Content-Security-Policy`, `Cache-Control`, `Cross-Origin-Resource-Policy: same-origin`을 **자기 값으로** 붙이고 에이전트 서버의 머리글은 옮기지 않는다. 에이전트 서버에서는 `Content-Type`만 받고 다섯 이미지 형식이 아니면 404 `image not found`(본문의 "관문은 세 머리글을 붙이고 CORP를 더한다"를 같은 뜻으로 확정) | 위쪽의 설계 1에 이미 적혔고 코드가 그대로다 |
| 설계 1: 에이전트 서버의 경로 풀이 | 상대 경로의 기준 폴더는 Pi의 작업 폴더와 같은 함수(`session-start.ts`의 `sessionCwd`)로 정한다. Windows에서는 드라이브 글자 뒤의 `:`가 더 있는 경로(`file.png:stream`, `\.\…`)도 거절한다 | 본문의 UNC·장치 경로 거절을 같은 줄에서 처리한다 |
| 설계 5: 글 복사의 시각 요소 | 화면이 그리지 않는 ` ```svg `·` ```html ` 블록은 코드 그대로(본문대로). 그러나 SVG·MathML 링크가 든 HTML 블록과 50,000자를 넘는 Mermaid 블록은 화면에서는 코드인데 글 복사는 `[HTML 문서]`·`[Mermaid 다이어그램]` 표시로 바꾼다 | 화면의 판단 일부(`selfLinks`, Mermaid 한도)는 브라우저가 있어야 해서 순수 모듈이 쓰지 않는다 |
| 설계 6: 화면과 같은 경로(`filePath`)를 요청 | 화면은 react-markdown이 정리한 주소(홀로 있는 `%`는 `%25`)를, 내보내기는 마크다운 원문의 주소를 `filePath`에 넣는다. 올바른 퍼센트 인코딩과 홀로 있는 `%`가 한 경로에 섞이면 두 길이 서로 다른 경로를 요청할 수 있다(코드를 읽은 판단, 시험하지 않음) | `docs/visual-elements-cautions.md` |
