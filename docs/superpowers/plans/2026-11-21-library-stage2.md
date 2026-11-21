# 자료 라이브러리 2·3단계 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 라이브러리를 사람이 본다: 관문에 조회·관리 엔드포인트를 더하고, 웹에 라이브러리 화면과 관리 화면을 만들고, 코드 저장소를 목록에 한 카테고리로 보여 준다.

**Architecture:** 관문은 `src/shared/library.ts`의 등록부를 위치 검사 없이 읽어(관문은 원본 폴더를 보지 않는다) 카테고리 목록을 주고, 항목과 위키는 결과 폴더(`agent/lots`, `agent/library/<카테고리>`)에서 읽는다. 지금의 lot 위키 처리(`src/gateway/wiki.ts`)를 카테고리 위치로 일반화하고 `/v1/lots/*`는 그대로 둔다. 관리자는 `PUT /v1/admin/library`로 등록부를 쓴다. 웹의 위키 화면은 카테고리와 항목을 받게 넓힌다.

**Tech Stack:** Node 22+ TypeScript, Fastify(관문), React(웹), `node --test`.

**Spec:** `docs/superpowers/specs/2026-11-21-library-design.md` ("관문과 화면 (2단계)", "코드 저장소 (3단계)")

## Global Constraints

- 기존 엔드포인트(`/v1/lots/:lot/wiki*`, `/v1/admin/lots`, 세션의 `lot`)의 경로·응답은 바꾸지 않는다. 기존 테스트는 고치지 않고 통과해야 한다.
- 권한: 조회 엔드포인트는 로그인과 채팅 권한(`/v1` 훅). `profiles`를 제한한 카테고리는 그 프로파일 가운데 하나를 쓸 수 있는 호출자와 관리자만 본다. 볼 수 없으면 **없는 것과 같은 404** `category not found`. 관리 엔드포인트는 관리자만.
- 관문은 카테고리의 원본 폴더(`source`)를 읽지 않는다. 응답에 `source` 경로를 넣는 것은 관리 엔드포인트뿐이다.
- 위키 읽기의 안전 규칙은 지금 lot과 같다: 이름 검사(`assertName`), 단계마다 `lstat`(심볼릭 링크 거절), 페이지 1 MiB 한도, `log.md` 제외 규칙.
- 응답 모양(아래 "Wire Shapes")을 그대로 지킨다. 웹과 예제가 이 모양에 맞춰 동시에 만들어진다.
- 공개 엔드포인트가 늘어난다: `AGENTS.md`의 두 규칙(예제를 같이 바꾼다, 변경은 문서와 함께 끝낸다)에 따라 예제·테스트·문서를 이 브랜치에서 함께 고친다.
- 코드 주석은 영어, 한 줄, "왜"만. 화면 문구는 한국어. 문서에 실제 경로·기기 이름·사용자 이름·비밀 값을 쓰지 않는다.
- 여러 에이전트가 같은 작업 폴더에서 동시에 일한다: 자기 파일만 `git add <경로>`로 커밋하고, `npm test` 전체는 돌리지 않는다(동시에 돌리면 멈춘다). 자기 테스트 파일과 `npx tsc --noEmit`만 돌린다. 전체 테스트는 조정자가 마지막에 돌린다. 뒤에서 도는 프로세스를 남기지 않는다.
- 커밋 메시지 끝:
  ```
  Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01JpRwVfKyUJHxZig5uuysjQ
  ```

## Wire Shapes

```
GET /v1/library
  200 { "categories": [ { "name": string, "description": string, "kind": "lot" | "library" | "code", "wiki": boolean } ] }
  순서: lot, 등록부의 카테고리(파일 순서), 마지막에 code(호출자가 쓸 수 있는 프로파일 가운데 codeRepos가 비지 않은 것이 있을 때만).
  code: { name: "code", description: "git 저장소 코드. 세션에서 code_at 도구로 읽는다.", kind: "code", wiki: false }

GET /v1/library/:category/items
  200 { "items": [ { "name": string, "pages": number | null, "wikiUpdatedAt": string | null } ] }
  이름순, 최대 500개. 항목은 결과 폴더의 하위 폴더다. pages: log.md를 뺀 위키 페이지 수(읽지 못하면 null).
  code: 호출자가 쓸 수 있는 프로파일들의 codeRepos 합집합(이름순), pages와 wikiUpdatedAt은 null.
  404 { "error": "category not found" }

GET /v1/library/:category/:item/wiki          200 { "pages": [ { "path", "title", "bytes", "updatedAt" } ] }   (lot 위키와 같은 모양)
GET /v1/library/:category/:item/wiki/*        200 { "path": string, "content": string }
  404 category not found / page not found, 400 invalid page path, 413 page too large — lot 위키와 같은 문구. code 카테고리는 404 category not found.

GET /v1/admin/library
  200 { "categories": RawCategory[], "error": string | null,
        "status": [ { "category": string, "kind": "lot" | "library", "wiki": boolean, "items": number | null, "pages": number | null,
                      "unprocessed": number | null, "wikiUpdatedAt": string | null } ] }
  categories: 파일에 적힌 그대로(모양이 맞을 때). 파일이 없으면 []. 파일이 틀리면 categories는 [] 이고 error에 모양 오류 문구.
  status: lot과 등록부의 카테고리마다 한 줄. items: 결과 폴더의 항목 수, pages: 모든 항목의 위키 페이지 합, unprocessed: state.json의 unprocessed 합.

PUT /v1/admin/library     body { "categories": RawCategory[] }
  200 { "categories": RawCategory[] }      (저장한 내용)
  400 { "error": "library.json: ..." }     (parseLibrary의 모양 오류 문구 그대로)
RawCategory = { name, source?, description?, wiki?, guide?, profiles? }  (src/shared/library.ts)
```

---

### Task 1: 관문 조회 엔드포인트

**Files:**
- Modify: `src/shared/library.ts`(위치 검사 없는 읽기), `src/gateway/wiki.ts`, `src/gateway/http.ts`(등록)
- Test: `test/gateway/library.test.ts`(신규), `test/shared/library.test.ts`

**Interfaces (Produces):** `Library.registry(): Promise<Category[]>` — 내장 lot과, 파일의 모양이 맞는 카테고리 전부(위치 검사 없음, `sourceRoot`는 파일에 적힌 값, `outRoot`는 `agent/library/<name>`). 틀린 파일·못 읽는 파일의 처리는 `categories()`와 같다.

- [ ] **Step 1: 실패하는 테스트를 쓴다**(`test/gateway/wiki.test.ts`의 방식).
  - `GET /v1/library`: 등록부 없음 → lot 하나. 카테고리 둘(하나는 `profiles: ["other"]`) → 호출자가 `other`를 쓸 수 없으면 그 카테고리가 없고, 관리자는 본다. 호출자의 프로파일에 `codeRepos`가 있으면 마지막에 `code`.
  - `items`: 결과 폴더의 하위 폴더만 나오고, 위키가 있는 항목은 `pages`와 `wikiUpdatedAt`이 채워진다. `lot` 카테고리는 `agent/lots`를 읽는다. 볼 수 없는 카테고리·없는 카테고리 → 404 `category not found`. 501개 → 500개. `code` → 프로파일들의 저장소 이름.
  - 위키 두 엔드포인트: 새 카테고리의 페이지 목록과 본문. 심볼릭 링크 폴더, `..` 경로, 1 MiB 초과, 틀린 이름은 lot 위키와 같은 응답. 볼 수 없는 카테고리 → 404. `lot` 카테고리로 부르면 `/v1/lots/:lot/wiki`와 같은 결과.
  - 기존 `/v1/lots/*` 테스트는 그대로 통과.
  - `registry()`: `roots: []`여도 파일의 카테고리가 모두 나온다.
- [ ] **Step 2: 구현한다.** `wiki.ts`의 `root`·`checkChain`·`head`를 "결과 폴더 + 항목"을 받는 도우미로 일반화하고 lot 경로가 그것을 쓰게 한다(응답은 그대로). 감사 기록: `req.audit = { lot: item }`인 지금 방식에 `category`를 더한다(lot 엔드포인트는 그대로).
- [ ] **Step 3: 확인.** 두 테스트 파일, `test/gateway/wiki.test.ts`, `npx tsc --noEmit`.
- [ ] **Step 4: 커밋.** `feat(gateway): library endpoints - categories, items and wiki pages`

### Task 2: 관문 관리 엔드포인트

**Files:**
- Modify: `src/gateway/admin.ts`
- Test: `test/gateway/admin.test.ts` 또는 `test/gateway/library.test.ts`

- [ ] **Step 1: 실패하는 테스트를 쓴다.**
  - `GET /v1/admin/library`: 파일 없음 → `categories: []`, `error: null`, `status`에 lot 한 줄. 올바른 파일 → 그대로. 틀린 파일 → `categories: []`, `error`가 `library.json:`으로 시작. `status`의 `items`·`pages`·`unprocessed`·`wikiUpdatedAt`이 결과 폴더와 맞는다.
  - `PUT`: 올바른 본문 → 200, 파일이 그 내용으로 바뀌고 다음 `GET`에 보인다. 모양 오류(중복 이름, 상대 경로, 201자 설명, `wiki: true`인데 `guide` 없음, `lot` 항목의 `source`) → 400이고 파일은 그대로다. 본문이 `{ categories: [...] }` 모양이 아니면 400.
  - 관리자가 아니면 두 엔드포인트 모두 지금의 관리 엔드포인트와 같은 거절.
  - `PUT`은 감사 기록에 남는다(카테고리 이름 목록만, 경로와 지침 글은 넣지 않는다).
- [ ] **Step 2: 구현한다.** 검사는 `parseLibrary(JSON.stringify(body.categories))`. 저장은 `writeJson`(임시 파일 + 이름 바꾸기). `status`는 `/admin/lots`의 계산을 카테고리 결과 폴더에 대해 돌린 합계다(`backlogBytes`는 원본이 필요하므로 넣지 않는다).
- [ ] **Step 3: 확인.** 테스트 파일, `npx tsc --noEmit`.
- [ ] **Step 4: 커밋.** `feat(gateway): admin endpoints for the library registry`

### Task 3: 웹 화면

**Files:**
- Modify: `web/src/Wiki.tsx`, `web/src/App.tsx`(메뉴), `web/src/admin/Status.tsx`(카테고리별 현황), 관리 화면에 새 파일 `web/src/admin/Library.tsx`, 새 파일 `web/src/Library.tsx`, 순수 도우미 `web/src/library.ts`
- Test: `test/web/library.test.ts`

- [ ] **Step 1: 순수 도우미와 실패하는 테스트.** `web/src/library.ts`: 위키 주소 만들기(`wikiUrl(category, item, path?)` — `lot` 카테고리는 지금의 `/v1/lots/...` 주소가 아니라 새 `/v1/library/lot/...` 주소를 쓴다), 관리 폼 ↔ `RawCategory` 변환(프로파일 목록의 쉼표 글자 ↔ 배열, 빈 `guide`·`profiles`는 필드를 뺀다, `lot` 행은 `source`·`profiles`를 보내지 않는다), 저장 전 간단한 확인(이름 비었음, 중복 이름 — 서버 검사가 최종이다).
- [ ] **Step 2: 화면.**
  - `Wiki`/`WikiDialog`가 `{ category, item }`을 받는다. 지금 lot으로 부르던 두 곳(`Chat.tsx`, `admin/Status.tsx`)은 `category="lot"`으로 부른다. 화면 동작은 그대로다.
  - 왼쪽 메뉴 "채팅" 아래에 "라이브러리": 카테고리 목록(이름, 설명, 위키 있음/없음) → 고르면 항목 목록(이름, 페이지 수, 마지막 갱신) → 항목을 누르면 위키 보기. `code` 카테고리는 저장소 이름 목록과 "세션에서 code_at 도구로 읽습니다" 안내만. 위키가 없는 카테고리는 "이 카테고리는 원본만 있습니다. 세션에서 읽을 수 있습니다." 안내.
  - 관리 메뉴 "에이전트 설정"에 "라이브러리": 카테고리 표와 편집 폼(이름, 자료 위치, 설명, 위키 적용, 정리 지침, 볼 수 있는 프로파일), 추가·삭제, 저장. `lot` 행은 설명·위키 적용·정리 지침만 고칠 수 있다. 저장하지 않은 변경 표시와 서버 오류 표시는 기존 관리 화면 방식(`unsaved.ts`, 기존 오류 영역)을 따른다. 위키를 켜는 행을 저장할 때 "쌓여 있는 자료 전체를 정제합니다" 확인(기존 `Confirm` 컴포넌트). 삭제는 "만든 위키는 지워지지 않습니다" 안내와 확인.
  - 현황 화면(`Status.tsx`)의 lot 표 위에 카테고리별 요약 표(카테고리, 항목 수, 페이지 수, 미처리, 마지막 갱신).
  - 기존 컴포넌트·클래스·레이아웃을 그대로 쓴다. 새 스타일은 꼭 필요할 때만 `style.css`에 기존 규칙을 따라 더한다. 키보드 조작, 레이블 연결, 포커스 복귀는 기존 화면 수준을 지킨다.
- [ ] **Step 3: 확인.** `test/web/library.test.ts`, `npx tsc --noEmit`, 웹 빌드(`npm --prefix web run build`).
- [ ] **Step 4: 커밋.** `feat(web): library screen and admin editing of categories`

### Task 4: 예제

**Files:**
- Modify: `examples/agent-api/client.ts`·`README.md`, `examples/web-client/agent-web.js`·`README.md`, `test/examples/*.test.ts`

- [ ] **Step 1: 실패하는 테스트.** 두 모듈에 `library()`, `libraryItems(category)`, `wikiPages(category, item)`, `wikiPage(category, item, path)`를 더하고, 기존 예제 테스트 방식(로컬 테스트 서버 또는 가짜 서버)으로 주소와 반환 모양을 확인한다. 404는 지금의 `ApiError`로 던져진다.
- [ ] **Step 2: 구현과 README.** 타입(`LibraryCategory`, `LibraryItem`, `WikiPageInfo`)을 두 예제에 각각 둔다(예제끼리 코드를 가져다 쓰지 않는다). README에 사용 예 몇 줄. `examples/mcp-client/`는 MCP 도구가 바뀌지 않으므로 고치지 않고, 그 사실을 보고에 적는다.
- [ ] **Step 3: 확인.** `test/examples/*.test.ts`, `npx tsc --noEmit`.
- [ ] **Step 4: 커밋.** `docs(examples): library endpoints in the agent-api and web-client examples`

### Task 5: 문서를 최종 코드에 맞춘다

**Files:** `docs/superpowers/specs/2026-11-21-library-design.md`(2·3단계를 구현된 사실로), `docs/runbook.md`, `docs/ops-manual.html`, `docs/design-overview.html`, `docs/profile-session-faq.md`, `docs/library-cautions.md`, 예제 README(Task 4에서 빠진 것)

- [ ] **Step 1:** `git diff main...HEAD -- src web examples`로 최종 코드를 읽는다.
- [ ] **Step 2:** 설계 문서의 2·3단계를 "구현하지 않음"에서 구현된 내용으로 바꾼다(엔드포인트 표, 권한, 화면).
- [ ] **Step 3:** 운영 문서: 등록을 "파일을 손으로 고친다"에서 "관리 화면에서 한다(파일을 직접 고쳐도 된다)"로, 새 엔드포인트 설명, 라이브러리 화면, 관리 화면에서 위키를 켜고 끌 때의 동작, 현황 표. 주의사항 문서: "아직 만들지 않은 것"에서 2·3단계를 빼고, 새로 생긴 주의점(관리자가 화면으로 자료 위치를 적는다 → `LIBRARY_ROOTS`가 막는다, 관문은 원본을 읽지 않아 위키 없는 카테고리의 항목은 화면에 안 보인다 등 코드에서 확인된 것)을 적는다.
- [ ] **Step 4:** 문서에 적은 경로·응답 필드·화면 문구를 코드에서 `grep`으로 대조한다. 예제 규칙 확인 결과를 보고에 적는다.
- [ ] **Step 5: 커밋.** `docs: data library stages 2 and 3`
