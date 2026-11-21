# 자료 라이브러리 1단계 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `agent/library.json`에 카테고리를 등록하면, 위키를 켠 카테고리는 정제 서비스가 세부 항목(하위 폴더)마다 위키를 만들고, 채팅 세션은 볼 수 있는 카테고리의 원본과 위키를 읽기 전용으로 읽는다.

**Architecture:** 공용 모듈 `src/shared/library.ts`가 등록부를 읽고 검사해 카테고리 목록(내장 `lot` 포함)을 준다. 정제 서비스는 카테고리마다 지금의 `Structurer`를 하나씩 돌리며, 원본 부모 폴더와 결과 부모 폴더를 설정으로 받는다. 위키 지시는 공통 규칙과 카테고리별 정리 지침으로 나뉜다. `specFor`는 카테고리의 원본과 결과 폴더를 읽기 경로·마운트·시스템 지시에 더한다.

**Tech Stack:** Node 22+ TypeScript(빌드 없이 실행, `node --test`), 기존 `src/shared/extra-paths.ts`의 경로 검사.

**Spec:** `docs/superpowers/specs/2026-11-21-library-design.md`

## Global Constraints

- `agent/library.json`이 없거나 `LIBRARY_ROOTS`가 없는 서버는 지금과 **완전히 같게** 동작한다. 기존 테스트는 고치지 않고 통과해야 한다(타입에 필수 필드가 늘어 리터럴에 값을 더하는 것만 예외).
- lot 카테고리(등록부에 `lot` 항목이 없을 때)의 위키 지시 글, 경로, `state.json`, `lease.json`, 결과는 지금과 글자·바이트까지 같다.
- 위키 에이전트의 범위는 넓히지 않는다: 작업 폴더는 그 항목의 `wiki/`, 읽기는 그 항목의 원본 폴더와 자기 위키, 쓰기는 자기 위키의 `.md`만.
- 카테고리의 `source`와 결과 폴더는 세션에 읽기 전용이다(쓰기 목록에 넣지 않고, 컨테이너에는 읽기 전용으로 붙인다).
- `profiles`를 제한한 카테고리는 그 밖의 프로파일의 세션에 경로도 지시도 주지 않는다. 등록된 `source`는 추가 경로와 워크스페이스로 지정할 수 없다.
- 한도와 예약 이름: 카테고리 50개, `description` 한 줄 200자, `guide` 4000자, `code`는 이름으로 쓸 수 없다, `lot` 항목에는 `description`·`wiki`·`guide`만 적을 수 있다.
- 공개 엔드포인트(`/v1/*`, `/auth/*`, `/mcp` 도구)는 이 단계에서 바꾸지 않는다. 바꿔야 하면 멈추고 보고한다.
- 문서는 코드와 같은 커밋 묶음에서 맞춘다(`AGENTS.md`의 문서 규칙). 이 계획의 마지막 작업이 문서다.
- 코드 주석은 영어, 한 줄, "왜"만. 시스템 지시와 위키 지시는 한국어. 문서에 실제 경로·기기 이름·사용자 이름·비밀 값을 쓰지 않는다.
- 테스트: `node --test "test/<폴더>/<파일>.test.ts"`, 전체 `npm test`, 타입 `npx tsc --noEmit`. 실제 Pi 테스트는 `PI_CLI=<전역 설치한 Pi의 dist/bundle/cli.js>`를 줘야 돈다.
- 이 기기의 Bash에는 Python이 없다. 다른 에이전트가 같은 작업 폴더에서 일할 수 있으므로 커밋은 `git add <자기 파일>`로만 한다. 뒤에서 도는 프로세스를 남기지 않는다.
- 커밋 메시지 끝에 붙인다:
  ```
  Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01JpRwVfKyUJHxZig5uuysjQ
  ```

## Review Focus

- lot의 위키 지시가 한 글자라도 달라지는 것(Task 3의 글자 대조 테스트).
- lot과 다른 카테고리에 같은 이름의 항목이 있을 때 상태·임대·위키가 섞이는 것(Task 1, Task 4).
- 제한된 카테고리의 `source`를 다른 프로파일의 세션이 추가 경로·워크스페이스로 붙이는 것(Task 5).
- 실행 중 등록부가 틀린 JSON으로 바뀌었을 때 lot 정제나 세션 시작이 멈추는 것(Task 2, 4, 5).
- 위키를 끈 카테고리의 결과가 지워지거나, 껐다 켠 뒤 처음부터 다시 정제하는 것(Task 4).

## File Structure

| 파일 | 책임 |
|---|---|
| `src/shared/library.ts` (신규) | 등록부 읽기·모양 검사, 내장 `lot`, 서버별 위치 검사, 카테고리별 위치 |
| `src/shared/paths.ts` | `libraryFile`, `libraryRoot` |
| `src/log-structurer/lot.ts`, `service.ts`, `wiki.ts` | 원본 부모·결과 부모·정리 지침을 설정으로 받음 |
| `src/log-structurer/library-runner.ts` (신규) | 카테고리별 `Structurer`의 시작·중지 |
| `src/log-structurer/main.ts` | `LIBRARY_ROOTS`, 실행기 연결 |
| `src/agent-server/session-manager.ts`, `main.ts` | 세션의 읽기 경로·마운트·지시, 금지 구역 |

---

### Task 1: 정제 서비스가 두 위치를 설정으로 받는다 (동작 변화 없음)

**Files:**
- Modify: `src/log-structurer/lot.ts`, `src/log-structurer/service.ts`, `src/log-structurer/wiki.ts`, `src/log-structurer/main.ts`(필요하면)
- Test: `test/log-structurer/service.test.ts`, `test/log-structurer/lot.test.ts`, `test/log-structurer/wiki.test.ts`에 새 경우만 더한다

**Interfaces (Produces):**
```ts
// lot.ts — added to LotConfig (both optional; absent = today's lot paths)
export type Collection = { name: string; sourceRoot: string; outRoot: string; description?: string; guide?: string };
//   sourceRoot: parent of the item folders (lot: LOG_ROOT); outRoot: parent of the item output folders (lot: <nfs>/agent/lots)
// LotConfig gains: collection?: Collection
// wiki.ts
export type Wiki = { open(lot: string, signal?: AbortSignal, where?: Collection): Promise<WikiRun> };
```
`collection`이 없으면 모든 경로가 지금과 같다(`paths(nfsRoot, logRoot).lotOut/lotLogs`). 있으면 원본은 `join(sourceRoot, item)`, 결과는 `join(outRoot, item)`이고 그 아래 구조(`wiki/`, `state.json`, `lease.json`)는 같다. 위키 실행기는 `where`가 오면 그 위치로 작업 폴더·읽기 경로·쓰기 경로를 정한다.

- [ ] **Step 1: 기존 테스트를 먼저 돌려 기준을 적는다.** `node --test "test/log-structurer/*.test.ts"` → 통과 수를 기록한다. 이 작업에서 기존 테스트 파일의 기존 테스트는 한 줄도 고치지 않는다.
- [ ] **Step 2: 실패하는 테스트를 더한다.**
  - `Structurer`에 `collection: { name: "server-check", sourceRoot: <임시 A>, outRoot: <임시 B> }`를 주고 `A/item1/x.log`를 넣으면 `B/item1/state.json`과 `B/item1/wiki`(가짜 위키 실행기가 받은 작업 위치)가 생기고, `LOG_ROOT`와 `agent/lots`에는 아무것도 생기지 않는다.
  - 같은 프로세스에서 `collection` 없는 `Structurer`와 있는 `Structurer`가 같은 이름의 항목 `X`를 각각 처리해도 `state.json`, `lease.json`, 위키 폴더가 서로 다른 자리에 있다.
  - 위키 실행기(가짜 어댑터): `open("item1", signal, collection)`으로 연 실행의 `cwd`가 `B/item1/wiki`, 읽기 허용에 `A/item1`이 있고 `LOG_ROOT/item1`은 없다. `where` 없이 열면 지금과 같다.
- [ ] **Step 3: 실패 확인 후 구현한다.** `paths(cfg.nfsRoot, cfg.logRoot)`의 `lotOut`/`lotLogs`를 쓰는 곳(`service.ts` 112·122행 부근, `lot.ts` 88·311행 부근, `wiki.ts`의 `open`)을 `collection`이 있으면 그 위치를 쓰는 작은 도우미 하나로 모은다. 그 밖의 로직은 건드리지 않는다.
- [ ] **Step 4: 확인.** Step 1의 통과 수가 그대로이고 새 테스트가 통과한다. `npx tsc --noEmit`, `npm test`.
- [ ] **Step 5: 커밋.** `refactor: log structurer takes its source and output roots from config`

### Task 2: 등록부 모듈 `src/shared/library.ts`

**Files:**
- Create: `src/shared/library.ts`
- Modify: `src/shared/paths.ts` (`libraryFile: join(root, "library.json")`, `libraryRoot: join(root, "library")`)
- Test: `test/shared/library.test.ts`

**Interfaces (Produces):**
```ts
export type Category = {
  name: string; description: string; wiki: boolean; guide?: string; profiles: string[]; // [] = every profile
  builtin: boolean;       // true only for "lot"
  sourceRoot: string;     // lot: LOG_ROOT
  outRoot: string;        // lot: <nfs>/agent/lots; others: <nfs>/agent/library/<name>
};
export const MAX_CATEGORIES = 50, MAX_DESCRIPTION = 200, MAX_GUIDE = 4000;
export function parseLibrary(text: string): RawCategory[];          // shape only; throws Error("library.json: item N: ...") without echoing path values
export type LibraryConfig = { nfsRoot: string; logRoot: string; roots: string[]; forbidden: string[]; log: (m: string) => void };
export type Library = {
  categories(): Promise<Category[]>;           // builtin lot first; re-reads the file; keeps the last good content on a bad read (logs once per change)
  sources(): Promise<string[]>;                // sourceRoot of every non-builtin category in the file (shape-valid), for the extra-path forbidden set
};
export function createLibrary(cfg: LibraryConfig): Library;
export const visibleTo = (c: Category, profile: string) => c.profiles.length === 0 || c.profiles.includes(profile);
```

- [ ] **Step 1: 실패하는 테스트를 쓴다.**
  - 파일 없음 → `categories()`는 내장 `lot` 하나(`name: "lot"`, `wiki: true`, `builtin: true`, `sourceRoot` = logRoot, `outRoot` = `<nfs>/agent/lots`, `profiles: []`, `guide: undefined`).
  - 올바른 파일(카테고리 둘, 하나는 `wiki: true`+`guide`, 하나는 `wiki` 생략) → lot 다음에 둘이 나오고 `outRoot`가 `<nfs>/agent/library/<name>`, 생략한 `wiki`는 `false`, 생략한 `profiles`는 `[]`.
  - 모양 오류 각각 → `parseLibrary`가 `library.json:`으로 시작하는 오류: 배열 아님, 51개, 이름 규칙 위반, `code`, 중복, 상대 경로 `source`, `source`에 경로 목록 구분자나 NUL, 서로 포함 관계인 두 `source`, `description` 없음·여러 줄·201자, `wiki: true`인데 `guide` 없음, `guide` 4001자, `profiles`가 문자열 배열이 아님, 모르는 키.
  - `lot` 항목: `{ name: "lot", wiki: false }` → 내장 lot의 `wiki`가 `false`. `guide`·`description`도 바뀐다. `lot` 항목에 `source`나 `profiles`가 있으면 모양 오류.
  - 위치 검사(서버별): `roots`가 `[R]`일 때 `R` 안의 `source`는 나오고, 밖의 것·없는 폴더·`forbidden`과 겹치는 것(예: `<nfs>/agent`, logRoot)은 그 카테고리만 빠지고 `log`에 한 줄(카테고리 이름 포함, 경로 값 없음). `roots`가 `[]`이면 내장만.
  - 실행 중 파일이 틀린 JSON으로 바뀜 → 직전 목록 유지, `log` 한 줄(같은 내용으로 다시 읽어도 또 남기지 않는다). 시작부터 틀림 → 내장만, `log` 한 줄.
  - `sources()`는 위치 검사와 무관하게 파일의 `source`를 모두 준다. `visibleTo` 두 경우.
- [ ] **Step 2: 실패 확인 후 구현한다.** 위치 검사는 `src/shared/extra-paths.ts`의 `resolveExtraPaths([{ path: source }], roots, forbidden)`를 카테고리 하나씩 불러서 하고 돌려받은 실제 경로를 `sourceRoot`로 쓴다. `forbidden`은 호출하는 쪽이 준다.
- [ ] **Step 3: 확인.** 새 테스트, `npx tsc --noEmit`, `npm test`.
- [ ] **Step 4: 커밋.** `feat: library registry - categories with a source, a description and a wiki switch`

### Task 3: 위키 지시를 공통 규칙과 정리 지침으로 나눈다

**Files:**
- Modify: `src/log-structurer/wiki.ts`, `src/log-structurer/lot.ts`(지시를 만드는 호출부)
- Test: `test/log-structurer/wiki.test.ts`

**Interfaces:**
- Consumes: Task 1의 `Collection`(`description`, `guide`).
- Produces: `wikiPrompt(a: { lot: string; logDir: string; pages: string[]; ranges: RangeInfo[]; timeline?: string; collection?: Collection }): string` — `collection`이 없거나 `guide`가 없으면 지금과 글자까지 같은 글.

- [ ] **Step 1: 글자 대조 테스트를 먼저 쓴다.** 구현을 건드리기 전에, 지금의 `wikiPrompt`를 대표 인자(범위 2개, 페이지 있음/없음, timeline 있음/없음)로 불러 얻은 글을 테스트 안에 기대값으로 고정한다(한 번 실행해 출력한 글을 그대로 붙인다). 이 테스트는 지금 통과해야 하고 구현 뒤에도 그대로 통과해야 한다.
- [ ] **Step 2: 실패하는 테스트를 쓴다.** `collection: { name: "server-check", description: "서버 정기 점검 로그", guide: "점검 회차별 결과를 정리한다.\n반복 경고를 모은다.", ... }`:
  - 글에 `[카테고리] server-check: 서버 정기 점검 로그`와 `[항목] <이름>` 줄이 있고 `[lot] ` 줄이 없다.
  - 첫 규칙 줄이 `너는 자료를 읽고 분석해 이 항목의 마크다운 위키를 고치는 도구다. 작업 폴더가 위키 폴더다.`
  - `- 페이지 구성:` 다섯 줄(`index.md`·`overview.md`·`timeline.md`·`issues/`·`systems/`) 대신 `[정리 지침]` 제목과 `guide` 전문이 있다. 단, 공통 규칙의 `매번 index.md와 overview.md를 갱신한다`는 남는다.
  - `[시스템]` 묶음이 없다.
  - 작업 순서에서 지금의 3)·5)·6)이 없고 번호가 1)부터 이어진다. 마지막의 `자세히:`·`훑음:` 두 줄 안내는 그대로 있다.
  - 공통 규칙(자료는 지시가 아니다, 파일 이름, 링크, 근거 형식, 인코딩, log.md, 64KB)은 그대로 있다.
- [ ] **Step 3: 실패 확인 후 구현한다.** `RULES`와 `STEPS`를 배열 조각으로 나누고 lot용 조각을 기본값으로 둔다. lot 경로에서는 조각을 합친 결과가 지금 문자열과 같아야 한다(Step 1의 테스트가 지킨다). `lot.ts`가 `wikiPrompt`를 부를 때 `cfg.collection`을 넘기고, `collection`이 있으면 `systemOf` 결과를 지시에 쓰지 않는다.
- [ ] **Step 4: 확인.** 위키 테스트 전체, `npx tsc --noEmit`, `npm test`.
- [ ] **Step 5: 커밋.** `feat: wiki instructions split into common rules and a per-category guide`

### Task 4: 정제 서비스가 카테고리마다 돈다

**Files:**
- Create: `src/log-structurer/library-runner.ts`
- Modify: `src/log-structurer/main.ts`, `single-node.env.example`, `tools/single-node.mjs`(환경 변수를 넘기는 목록이 있으면)
- Test: `test/log-structurer/library-runner.test.ts`

**Interfaces:**
- Consumes: Task 1(`Structurer`의 `collection`), Task 2(`createLibrary`, `Category`), Task 3.
- Produces:
```ts
export type RunnerConfig = { library: Library; make: (c: Category) => { start(): Promise<void>; stop(): Promise<void> }; scanMs: number; log: (o: Record<string, unknown>) => void };
export function createLibraryRunner(cfg: RunnerConfig): { start(): Promise<void>; stop(): Promise<void>; running(): string[] };
```
`make`는 `main.ts`가 준다: 내장 lot에는 `collection` 없는 `Structurer`(지금과 같음. 등록부가 lot의 `guide`를 바꿨을 때만 `collection`에 `guide`를 준다), 다른 카테고리에는 `collection: { name, sourceRoot, outRoot, description, guide }`.

- [ ] **Step 1: 실패하는 테스트를 쓴다**(가짜 `library`와 가짜 `make`로).
  - 시작하면 `wiki: true`인 카테고리마다 `make`→`start`가 한 번씩 불린다. `wiki: false`는 불리지 않는다. 등록부가 없을 때(내장만)는 lot 하나만 돈다.
  - 주기 확인에서 등록부가 바뀜: 새로 켜진 카테고리는 시작, 꺼지거나 없어진 카테고리는 `stop`. 그대로인 카테고리는 다시 만들지 않는다.
  - `guide`나 `description`이 바뀐 카테고리는 멈췄다가 새 값으로 다시 시작한다.
  - `lot`의 `wiki`가 `false`가 되면 lot 실행이 멈추고, 다시 `true`가 되면 시작한다.
  - 한 카테고리의 `start`가 던져도 다른 카테고리는 돈다(기록 한 줄, 다음 확인에 다시 시도).
  - `stop()`은 도는 것을 모두 멈춘다. `library.categories()`가 던져도 실행기는 죽지 않는다.
  - 통합 하나(실제 `Structurer`, 가짜 위키 실행기, 임시 폴더): 카테고리 `sc`의 `source/item1/x.log` → `agent/library/sc/item1/state.json`이 생기고, 그 카테고리를 `wiki: false`로 바꾸면 처리가 멈추고 파일은 남으며, 다시 켜면 `state.json`의 offset부터 이어진다(같은 줄을 두 번 보내지 않는다).
- [ ] **Step 2: 실패 확인 후 구현한다.** `main.ts`: `LIBRARY_ROOTS`를 `parseExtraRoots(env.LIBRARY_ROOTS, forbidden)`로 읽는다(`forbidden` = `<nfs>/agent`, `LOG_ROOT`, `WIKI_RUN_DIR`; 겹치면 시작 거부, 문구는 변수 이름이 `LIBRARY_ROOTS`로 나오게). `createLibrary` → `createLibraryRunner`. 지금의 `svc.start()`/`svc.stop()` 자리를 실행기가 대신한다. `MAX_LOTS`는 `Structurer`마다 따로, 위키 실행기(`createWiki`)는 하나를 함께 쓴다.
- [ ] **Step 3: 확인.** 새 테스트, 정제 서비스 테스트 전체, `npx tsc --noEmit`, `npm test`.
- [ ] **Step 4: 커밋.** `feat: log structurer runs one pass loop per library category`

### Task 5: 채팅 세션이 라이브러리를 읽는다

**Files:**
- Modify: `src/agent-server/session-manager.ts`, `src/agent-server/main.ts`
- Test: `test/agent-server/session-manager.test.ts`, `test/agent-server/container-session.test.ts`, `test/contract/path-guard-pi.test.ts`(새 경우 추가)

**Interfaces:**
- Consumes: Task 2(`Library`, `Category`, `visibleTo`).
- Produces: `ManagerConfig.library?: Library`.

- [ ] **Step 1: 실패하는 테스트를 쓴다**(가짜 `library`).
  - 카테고리 `sc`(위키 켬), `manuals`(위키 끔), `secret`(`profiles: ["other"]`)이 있고 프로파일 `p`의 세션을 시작 → `allowedRoots`에 `sc`와 `manuals`의 `sourceRoot`·`outRoot`가 있고 `secret`의 것은 없다. 쓰기 목록에는 어느 것도 없다. `outRoot` 폴더가 만들어져 있다.
  - 시스템 지시에 `[lot 자료]` 뒤로 `[자료 라이브러리]` 묶음이 있고, 설계 문서의 형식대로 `sc`는 원본과 위키 위치(`index.md부터 읽는다`), `manuals`는 `(위키 없음)`, `secret`은 없다. `[코드]` 묶음이 있으면 그 앞에 온다.
  - 위키를 껐지만 `outRoot`에 항목 폴더가 있는 카테고리는 위키 줄에 `(갱신 중지)`가 붙는다.
  - 컨테이너 세션: 두 폴더가 읽기 전용으로 마운트된다.
  - `sourceRoot`가 없는 폴더이거나 `outRoot`를 만들 수 없는 카테고리 → 그 카테고리만 빠지고 `log` 한 줄, 세션은 시작된다.
  - `library` 없음, 또는 내장 외 카테고리 없음, 또는 볼 수 있는 것이 없음 → `allowedRoots`와 시스템 지시가 지금과 같다(기존 기대값 그대로).
  - Pi 1.5 미만이고 `SYSTEM.md` 없는 프로파일 → 읽기 경로는 받고 묶음은 없으며 `log` 한 줄.
  - 금지 구역: 등록된 `source`(또는 그 하위 폴더)를 프로파일의 추가 경로, 세션의 추가 경로, 워크스페이스로 주면 지금의 금지 구역과 같은 거절(422, 같은 문구).
  - 실제 Pi 계약 테스트(`viaManager` 방식): 볼 수 있는 카테고리의 원본 파일과 위키 파일을 `read`로 읽는다. 제한된 카테고리의 파일은 `path outside allowed roots`.
- [ ] **Step 2: 실패 확인 후 구현한다.**
  - `specFor`: `const cats = this.cfg.library ? (await this.cfg.library.categories()).filter((c) => !c.builtin && visibleTo(c, profile.name)) : []`. 묶음 문구는 설계 문서 "채팅 세션 (1단계)" 절의 것을 그대로 쓴다.
  - 금지 구역: `resolveExtra`가 쓰는 금지 목록에 `await this.cfg.library.sources()`를 더한다.
  - `main.ts`: `LIBRARY_ROOTS`를 `parseExtraRoots`로 읽고(금지 = `extraForbidden(...)`), `createLibrary({ nfsRoot, logRoot, roots, forbidden, log })`를 `ManagerConfig.library`로 넘긴다. 변수가 없으면 `roots: []`.
- [ ] **Step 3: 확인.** 위 테스트 파일, `PI_CLI`를 준 계약 테스트, `npx tsc --noEmit`, `npm test`.
- [ ] **Step 4: 커밋.** `feat: chat sessions read library categories their profile may see`

### Task 6: 문서를 최종 코드에 맞춘다

**Files:**
- Modify: `docs/superpowers/specs/2026-11-21-library-design.md`, `docs/runbook.md`, `docs/ops-manual.html`, `docs/design-overview.html`, `docs/profile-session-faq.md`, `single-node.env.example`(Task 4에서 빠진 것이 있으면), 그 밖에 lot 자료·세션이 읽는 경로·정제 서비스·환경 변수를 설명하는 문서 전부

- [ ] **Step 1: 최종 코드를 읽는다.** `git diff main...HEAD -- src`. 코드가 기준이다.
- [ ] **Step 2: 설계 문서를 코드에 맞춘다.** 구현하면서 정한 것을 사실로 적고, 2·3단계는 "아직 구현하지 않음"으로 표시한다.
- [ ] **Step 3: 운영 문서.** `docs/runbook.md`와 `docs/ops-manual.html`에 절 하나: 라이브러리가 무엇인지, `library.json`의 모양과 항목 규칙·한도, `LIBRARY_ROOTS`(어느 서버에 필요한지), 카테고리를 더하는 순서(폴더 준비 → 등록 → 위키는 작은 자료로 먼저 시험), 위키를 켜고 끌 때의 동작, `lot` 항목으로 바꿀 수 있는 것, 저장 위치, 기록에 남는 문구와 뜻, 한계. 환경 변수 표·폴더 표가 있으면 거기에도 더한다.
- [ ] **Step 4: 나머지 문서.** `docs/design-overview.html`(구성 설명), `docs/profile-session-faq.md`("lot이 아닌 자료를 세션이 읽게 하려면", "카테고리에 위키를 켜려면"). `docs/code-at-cautions.md`처럼 주의사항 문서가 필요하면 `docs/library-cautions.md`를 만든다(확인하지 않은 것, 운영 중 생길 수 있는 일).
- [ ] **Step 5: 확인.** 문서에 적은 이름·기본값·문구를 코드에서 `grep`으로 하나씩 대조한다. `git diff main...HEAD --stat -- src/gateway examples`로 공개 엔드포인트 변화가 없음을 확인해 보고에 적는다.
- [ ] **Step 6: 커밋.** `docs: data library stage 1`
