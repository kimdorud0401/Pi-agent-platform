# 세션 추가 경로 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 관리자가 정한 상한 안에서 프로필 또는 세션에 추가 경로를 붙여, 그 경로의 읽기/쓰기와 명령 실행을 허용한다.

**Architecture:** 경로 검사는 한 모듈(`src/shared/extra-paths.ts`)에 두고 에이전트 서버가 세션을 띄울 때마다 부른다. 통과한 경로는 기존 허용 목록(환경 변수)과 컨테이너 마운트에 더해진다. 비컨테이너 세션은 경로 차단 확장이 셸 명령 문자열도 검사한다.

**Tech Stack:** Node 22 + TypeScript(직접 실행), Fastify, `node:test`, React(web).

**Spec:** `docs/superpowers/specs/2026-11-20-session-extra-paths-design.md`

## Global Constraints

- `src/agent-server/path-guard.ts`는 Pi가 직접 싣는 확장이라 `node:` 내장 모듈만 import한다. 공용 모듈을 가져다 쓸 수 없다.
- `validateProfile`은 모양만 검사한다. 상한·금지 구역·실제 폴더 검사는 `specFor`가 세션을 띄울 때마다 한다.
- 환경 변수 `EXTRA_PATH_ROOTS`가 없으면 기능이 꺼져 있다: 추가 경로가 붙은 프로필·세션은 422.
- 금지 구역은 NFS 루트의 `agent/` 폴더 전체, `LOG_ROOT`, `LOCAL_RUN_DIR`. 겹침은 "안에 있음" 또는 "감쌈" 모두다.
- 경로 항목은 `{ path: string; write?: boolean }`, 프로필·세션 각각 최대 8개, 경로 길이 최대 1024.
- 허용 목록과 마운트에는 심볼릭 링크를 푼 실제 경로를 쓴다.
- 응답과 로그에 접속 키, 사용자 이름, 서버 내부 경로를 새로 내보내지 않는다. 예외는 이 기능이 다루는 추가 경로 자체다.
- 문서에 비밀 값, 기기 이름, 사용자 이름, 로컬 경로를 적지 않는다.
- 시험은 `node --test`로 돌리고 win32에서 통과해야 한다. POSIX 전용 경우는 `process.platform`으로 건너뛴다.
- 주석은 영어 한 줄, 화면 문구와 문서는 한국어.

## Review Focus

1. 심볼릭 링크로 상한을 빠져나가는 경로: 상한 안의 링크가 금지 구역을 가리키면 거절해야 한다. (Task 1)
2. 상한이 금지 구역을 감싸는 경우(예: 상한이 NFS 루트): 기동 실패해야 한다. (Task 1)
3. 추가 경로가 이미 마운트된 폴더와 같을 때: 컨테이너 인자에 같은 마운트가 두 번 나오면 안 된다. (Task 3)
4. 다른 서버가 세션을 이어받을 때 상한이 달라졌거나 폴더가 없어진 경우: 세션 시작이 422로 끝나고 다른 세션에 영향이 없어야 한다. (Task 3)
5. 셸 검사가 평범한 명령(`ls -la`, `2>/dev/null`, `/usr/bin/env node x.js`)을 막지 않아야 한다. (Task 2)

## 모델 배정

| 작업 | 구현 | 검토 | 이유 |
|---|---|---|---|
| Task 1 경로 검사 모듈, 프로필 필드, 서버 변수 | Sonnet 5.5 | Opus 5.5 | 보안 경계. 심볼릭 링크와 겹침 판정 |
| Task 2 셸 명령 검사 | Sonnet 5.5 | Opus 5.5 | 보안 경계. 통과/거절 표가 길다 |
| Task 3 세션 관리자와 에이전트 서버 경로 | Sonnet 5.5 | Opus 5.5 | 여러 파일이 맞물리고 마운트·이어받기가 걸린다 |
| Task 4 관문 전달과 감사 기록 | Haiku 5.5 | Sonnet 5.5 | 값을 그대로 넘기는 배선 |
| Task 5 화면 | Sonnet 5.5 | Sonnet 5.5 | 입력란 둘과 경고 문구 |
| Task 6 문서 | Haiku 5.5 | Sonnet 5.5 | 정해진 내용을 옮겨 적는다 |
| 전체 가지 검토 | | Opus 5.5 | 병합 전 한 번 |
| 조율, 판정, 브라우저 확인(Aside) | Fable 5.2 | | 계획 관리와 최종 확인 |

Task 1 → 2 → 3 → 4 → 5 → 6 순서로 한 번에 하나씩 한다. Task 2는 Task 1과 파일이 겹치지 않지만 Task 3이 둘 다에 기대므로 순서를 지킨다.

---

### Task 1: 경로 검사 모듈, 프로필 필드, 서버 변수

**Files:**
- Create: `src/shared/extra-paths.ts`, `test/shared/extra-paths.test.ts`
- Modify: `src/shared/profile.ts`(Profile 타입, `validateProfile`), `src/shared/types.ts`(SessionMeta), `src/agent-server/session-manager.ts`(ManagerConfig만), `src/agent-server/main.ts`
- Test: `test/shared/profile.test.ts`(있으면 거기에, 없으면 위 새 시험 파일에)

**Interfaces:**
- Produces:
  ```ts
  export type ExtraPath = { path: string; write?: boolean };
  export const MAX_EXTRA_PATHS = 8;
  // Shape only: array, <= 8, absolute path, <= 1024 chars, no NUL, no path.delimiter, write is boolean if present. Returns an error text or null.
  export function extraPathsShape(v: unknown): string | null;
  // Same path (after path.resolve, case-folded on win32) appears once; write wins.
  export function mergeExtraPaths(a: ExtraPath[], b: ExtraPath[]): ExtraPath[];
  // Splits on path.delimiter. Throws Error if an entry is relative or overlaps a forbidden path (inside or containing, real paths).
  export function parseExtraRoots(raw: string | undefined, forbidden: string[]): string[];
  // Returns items with real paths. Throws Object.assign(new Error(text), { statusCode: 422 }) when roots is empty,
  // or an item is not an existing directory, not inside a root, or overlaps a forbidden path.
  export function resolveExtraPaths(items: ExtraPath[], roots: string[], forbidden: string[]): Promise<ExtraPath[]>;
  ```
- `Profile`에 `extraPaths: ExtraPath[]`(기본 `[]`), `allowSessionPaths: boolean`(기본 `false`).
- `SessionMeta`에 `extraPaths?: ExtraPath[]`.
- `ManagerConfig`에 `extraPathRoots: string[]`. 기존 시험의 설정 생성 함수에는 `[]`를 넣는다.

- [ ] **Step 1: 실패하는 시험을 쓴다** (`test/shared/extra-paths.test.ts`, 임시 폴더에 `roots/a`, `roots/a/sub`, `forbidden/x`를 만든다)

  ```ts
  test("extraPathsShape", () => {
    assert.equal(extraPathsShape([{ path: abs("a") }, { path: abs("b"), write: true }]), null);
    for (const bad of [{}, [{ path: "rel/x" }], [{ path: abs("a"), write: "yes" }], [{ path: abs("a") + path.delimiter + "x" }],
      [{ path: abs("a") + "\0" }], [{ path: abs("x".repeat(1100)) }], Array(9).fill({ path: abs("a") }), [{ path: abs("a"), extra: 1 }]])
      assert.equal(typeof extraPathsShape(bad), "string");
  });
  test("mergeExtraPaths: 같은 경로는 한 번, 쓰기가 이김", () => {
    assert.deepEqual(mergeExtraPaths([{ path: abs("a") }], [{ path: abs("a"), write: true }, { path: abs("b") }]), [{ path: abs("a"), write: true }, { path: abs("b") }]);
  });
  test("parseExtraRoots", () => {
    assert.deepEqual(parseExtraRoots(undefined, [forbidden]), []);
    assert.deepEqual(parseExtraRoots(roots, [forbidden]), [roots]);
    assert.throws(() => parseExtraRoots("rel", [forbidden]));
    assert.throws(() => parseExtraRoots(path.join(forbidden, "x"), [forbidden])); // inside
    assert.throws(() => parseExtraRoots(tmp, [forbidden])); // contains
  });
  test("resolveExtraPaths", async () => {
    assert.deepEqual(await resolveExtraPaths([{ path: path.join(roots, "a", "sub"), write: true }], [roots], [forbidden]), [{ path: real(path.join(roots, "a", "sub")), write: true }]);
    const is422 = (e: any) => e.statusCode === 422;
    await assert.rejects(resolveExtraPaths([{ path: path.join(roots, "a") }], [], [forbidden]), is422); // feature off
    await assert.rejects(resolveExtraPaths([{ path: path.join(roots, "missing") }], [roots], [forbidden]), is422);
    await assert.rejects(resolveExtraPaths([{ path: path.join(roots, "a", "file.txt") }], [roots], [forbidden]), is422); // a file
    await assert.rejects(resolveExtraPaths([{ path: tmp }], [roots], [forbidden]), is422); // outside the roots
    await assert.rejects(resolveExtraPaths([{ path: path.join(roots, "a", "..", "..", "forbidden") }], [roots], [forbidden]), is422);
    await assert.rejects(resolveExtraPaths([{ path: path.join(roots, "link") }], [roots], [forbidden]), is422); // link into forbidden: symlinkSync(target, link, "junction") so it also runs on win32, never skipped
  });
  ```
  프로필 시험: `extraPaths`·`allowSessionPaths`를 생략하면 `[]`·`false`, 모양이 틀리면 `ProfileError` 422, 옳으면 그대로 실린다.

- [ ] **Step 2:** `node --test test/shared/extra-paths.test.ts` → 모듈 없음으로 실패하는지 확인.
- [ ] **Step 3: `src/shared/extra-paths.ts`를 쓴다.** 실제 경로는 `fs.realpath`로 풀고, 안에 있는지는 `path.relative` 결과가 `""`이거나 `..`로 시작하지 않고 절대 경로가 아닌지로 본다(`path-guard.ts`의 `isAllowed`와 같은 판정). win32에서는 소문자로 접어 비교한다.
- [ ] **Step 4: `validateProfile`에 두 필드를 넣는다.** `extraPathsShape`가 문자열을 주면 `fail(\`profile "${name}": extraPaths ${text}\`)`. `allowSessionPaths`는 boolean 검사.
- [ ] **Step 5: `main.ts`에서 변수를 읽는다.** `parseExtraRoots(env.EXTRA_PATH_ROOTS, [path.join(nfsRoot, "agent"), logRoot, localRunDir])` 결과를 `extraPathRoots`로 관리자 설정에 넘긴다. 던지면 다른 변수 오류와 같은 방식으로 기동 실패.
- [ ] **Step 6:** `node --test test/shared` 와 `npx tsc --noEmit` 통과 확인.
- [ ] **Step 7: Commit** `feat: extra path validation, profile fields, EXTRA_PATH_ROOTS`

### Task 2: 셸 명령 검사

**Files:**
- Modify: `src/agent-server/path-guard.ts`, `src/agent-server/pi-adapter.ts`(`piEnv`)
- Test: `test/agent-server/path-guard.test.ts`, `test/agent-server/pi-adapter.test.ts`

**Interfaces:**
- Produces: `export function shellPathProblem(command: string, cwd: string, roots: string[], platform?: string): string | null` — 막을 조각을 돌려주거나 null. 확장의 `tool_call` 처리기는 `process.env.AGENT_SHELL_CHECK === "1"`이고 도구 이름이 `mcp__`로 시작하지 않고 `input.command`가 문자열일 때 이 함수를 부르고, 조각이 나오면 `{ block: true, reason: \`path outside allowed roots: ${조각}\` }`.
- `piEnv(spec)`는 `spec.container`가 없을 때만 `AGENT_SHELL_CHECK: "1"`을 넣는다.

규칙(스펙의 "셸 명령 검사"): 공백과 `; | & < > ( ) = " '` 백틱으로 쪼갠다. 조각이 `~`로 시작하면 막는다. `/`로 시작하거나(win32는 `X:\`, `X:/`, UNC, `/c/...`도) `..` 구간을 가지면 `cwd` 기준으로 풀어 `isAllowed(…, roots)`여야 한다. 예외로 통과: `/dev/null`, `/dev/stdout`, `/dev/stderr`, `/usr` `/bin` `/sbin` `/lib` `/lib64` 아래(win32가 아닐 때만). 예외는 **경로를 푼 뒤**(`path.resolve`) 비교한다: `/usr/../etc/passwd`는 `/etc/passwd`이므로 예외가 아니다.

닫힌 쪽으로 실패한다: 변수가 `"1"`일 때 도구 이름이 `bash` 또는 `powershell`인데 `input.command`가 문자열이 아니면 막는다(입력 필드 이름이 다르면 검사가 조용히 꺼지는 것을 막는다).

- [ ] **Step 0: 셸 도구의 입력 필드 이름을 확인한다.** 프로젝트의 `single-node.env`에서 NFS 루트를 찾아 `agent/runtime/` 아래 Pi 묶음(`dist/bundle/cli.js`)에서 bash 도구 정의를 grep한다. `command`가 아니면 멈추고 보고한다. 묶음을 찾지 못하면 그 사실을 보고서에 적고 `command`로 진행한다.
- [ ] **Step 1: 실패하는 시험을 쓴다.** `cwd`와 허용 목록은 임시 폴더 `W`(작업 폴더)와 `X`(추가 경로), 허용 밖은 `O`.

  | 명령 | POSIX | win32 |
  |---|---|---|
  | `ls -la` | 통과 | 통과 |
  | `cat notes.txt \| grep x > out.txt` | 통과 | 통과 |
  | `cat ./sub/a.txt` | 통과 | 통과 |
  | `cat ${X}/a.txt` | 통과 | 통과 |
  | `cp a.txt "${X}/b.txt"` | 통과 | 통과 |
  | `tool --out=${X}/r.json` | 통과 | 통과 |
  | `cmd 2>/dev/null` | 통과 | 건너뜀 |
  | `/usr/bin/env node x.js` | 통과 | 건너뜀 |
  | `curl https://example.com/a/b` | 통과 | 통과 |
  | `cat ${O}/secret` | 거절 | 거절 |
  | `cat ../../${O의 상대 경로}` | 거절 | 거절 |
  | `cd .. && ls` (`W`의 부모는 허용 밖) | 거절 | 거절 |
  | `cat ~/.ssh/id_rsa` | 거절 | 거절 |
  | `echo x > "${O}/f"` | 거절 | 거절 |
  | `cat /etc/passwd` | 거절 | 건너뜀 |
  | `ls /tmp` | 거절 | 건너뜀 |
  | `cat /usr/../etc/passwd` | 거절 | 건너뜀 |
  | `cat /dev/null/../../etc/x` | 거절 | 건너뜀 |
  | `type C:\Windows\win.ini` | 건너뜀 | 거절 |
  | `cat /c/Windows/win.ini` | 건너뜀 | 거절 |
  | `dir \\host\share` | 건너뜀 | 거절 |

  처리기 시험 셋: 변수가 `"1"`일 때 `{ toolName: "bash", input: { command: \`cat ${O}/s\` } }`는 막히고 사유에 조각이 들어 있다. 변수가 없으면 같은 호출이 `undefined`. `{ toolName: "powershell", input: { command: … } }`도 변수가 `"1"`이면 막힌다. 변수가 `"1"`일 때 `{ toolName: "bash", input: { cmd: "ls" } }`(문자열 `command` 없음)는 막힌다.
  `piEnv` 시험: `container` 없는 spec은 `AGENT_SHELL_CHECK === "1"`, 있는 spec은 키가 없다.

- [ ] **Step 2:** `node --test test/agent-server/path-guard.test.ts` → 새 시험 실패 확인.
- [ ] **Step 3: `shellPathProblem`과 처리기 분기를 쓴다.** 분기는 MCP 통과 줄 다음, 파일 도구 검사 앞에 둔다. 기존 `AGENT_WRITE_ROOTS` 분기(위키 실행)는 건드리지 않는다.
- [ ] **Step 4: `piEnv`에 변수를 넣는다.**
- [ ] **Step 5:** `node --test test/agent-server` 통과 확인. 기존 시험 가운데 비컨테이너 bash에 허용 밖 절대 경로를 쓰던 것이 깨지면, 시험이 뜻한 바를 보고 경로를 허용 안으로 옮긴다(검사를 끄지 않는다).
- [ ] **Step 6: Commit** `feat: shell command path check for non-container sessions`

### Task 3: 세션 관리자와 에이전트 서버 경로

**Files:**
- Modify: `src/agent-server/session-manager.ts`(`create`, `specFor`), `src/agent-server/http.ts`(`createBody`, 새 경로)
- Test: `test/agent-server/session-manager.test.ts`, `test/agent-server/container-session.test.ts`, `test/agent-server/http.test.ts`(있으면)

**Interfaces:**
- Consumes: Task 1의 `extraPathsShape`, `mergeExtraPaths`, `resolveExtraPaths`, `Profile.extraPaths`, `Profile.allowSessionPaths`, `ManagerConfig.extraPathRoots`. Task 2의 `AGENT_SHELL_CHECK`(여기서는 바꾸지 않는다).
- Produces:
  - `manager.create(input: { …기존, extraPaths?: ExtraPath[] })`: 프로필의 `allowSessionPaths`가 false면 400 `"this profile does not take session paths"`. 그렇지 않으면 `resolveExtraPaths`로 검사하고(실패 422), **입력한 경로 그대로**(푼 경로가 아니라) `meta.extraPaths`에 저장한다. 빈 배열이면 필드를 넣지 않는다.
  - `manager.extraPathInfo(profile: string): Promise<{ roots: string[]; sessionPaths: boolean; container: boolean }>` — `roots`가 비면 `sessionPaths`는 false.
  - `POST /internal/sessions/:profile` 본문에 `extraPaths`(배열, 최대 8, 항목은 `{ path: string(1..1024), write?: boolean }`, 추가 속성 금지).
  - `GET /internal/extra-paths/:profile` → `extraPathInfo` 결과.

- [ ] **Step 1: 실패하는 시험을 쓴다.**
  - `create`: 허용 안 된 프로필 → 400. 상한 밖 경로 → 422. 통과하면 `meta.json`에 `extraPaths`가 남는다.
  - `specFor`(가짜 어댑터가 받은 spec을 본다): 프로필 경로 `{A}`와 세션 경로 `{A, write}` `{B}`가 있으면 `allowedRoots`에 A·B의 실제 경로가 들어 있고 `fileWriteRoots`는 `[base, A]`.
  - 상한이 빈 관리자에서 추가 경로가 있는 프로필로 `send` → 422, 같은 관리자의 다른 프로필 세션은 정상 응답.
  - 이어받기: `m1`에서 세션 경로를 붙여 만들고 한 번 보낸 뒤 `m1.drain`, `m2.send`의 spec에도 같은 경로가 있다. `m2`의 상한이 비어 있으면 422.
  - 컨테이너: 마운트에 A가 `readOnly: true`, 쓰기 항목은 `readOnly: false`. 추가 경로가 이미 마운트된 경로와 같으면 한 번만 나온다(`containerArgs` 결과에서 `-v` 값이 중복되지 않음).
  - 지시 한 줄: 실행 폴더의 `SYSTEM.md`가 있는 프로필은 그 파일 끝에, Pi 1.5 프로필은 `APPEND_SYSTEM.md`에 경로 줄이 붙는다. NFS의 프로필 폴더 원본은 바뀌지 않는다.
  - `extraPathInfo`: 상한 있음 + `allowSessionPaths` → `sessionPaths: true`. 상한 없음 → `roots: []`, `sessionPaths: false`.
- [ ] **Step 2:** `node --test test/agent-server` → 새 시험 실패 확인.
- [ ] **Step 3: `create`와 `extraPathInfo`를 쓴다.** 금지 구역은 `[path.join(cfg.nfsRoot, "agent"), cfg.logRoot, cfg.localRunDir]`.
- [ ] **Step 4: `specFor`를 고친다.** `mergeExtraPaths(profile.extraPaths, meta.extraPaths ?? [])`를 `resolveExtraPaths`에 넘긴다(목록이 비면 부르지 않는다). 결과를 `allowedRoots`에, 쓰기 항목을 `fileWriteRoots`에 더한다. 컨테이너면 `mounts`에 더하되 같은 `path`가 이미 있으면 건너뛴다(이미 쓰기 마운트면 그대로, 읽기 전용인데 새 항목이 쓰기면 `readOnly`를 false로). 그다음 지시 줄을 실행 폴더의 지시 파일에 덧붙인다. 줄 형식:
  ```
  \n\n[추가 경로]\n- <실제 경로> (읽기 전용 | 읽기와 쓰기)\n쓰기는 세션 폴더와 위의 쓰기 경로 안에서만 한다.\n
  ```
- [ ] **Step 5: `http.ts`에 본문 속성과 새 경로를 넣는다.** 이름 검사는 기존 `names(req.params)`를 쓴다.
- [ ] **Step 6:** `node --test test/agent-server` 와 `npx tsc --noEmit` 통과 확인.
- [ ] **Step 7: Commit** `feat: extra paths on sessions (allowed roots, mounts, prompt line)`

### Task 4: 관문 전달과 감사 기록

**Files:**
- Modify: `src/gateway/ops.ts`(`schemas.create`, `Ops.createSession`, 새 `extraPaths` 연산), `src/gateway/http.ts`(경로 둘)
- Test: `test/gateway/ops.test.ts` 또는 세션 생성을 다루는 기존 시험 파일

**Interfaces:**
- Consumes: Task 3의 `POST /internal/sessions/:profile` 본문 `extraPaths`, `GET /internal/extra-paths/:profile`.
- Produces:
  - `POST /v1/sessions` 본문에 `extraPaths`(Task 3과 같은 스키마). 그대로 에이전트 서버에 넘긴다.
  - `GET /v1/extra-paths?profile=<이름>` → 에이전트 서버 응답 그대로. `profileOk`로 프로필 권한을 본다. 살아 있는 서버가 없으면 기존 연산과 같은 503.
  - 감사 기록: 세션 생성이 2xx이고 돌려받은 세션 정보의 `extraPaths`에 `write: true`가 있으면 감사 항목에 `extraWrite: string[]`(그 경로들)을 더한다. 실패한 생성에는 넣지 않는다.

- [ ] **Step 1: 실패하는 시험을 쓴다.** 가짜 에이전트 서버로: 본문의 `extraPaths`가 그대로 전달된다. 추가 속성이 든 항목은 400. 응답에 쓰기 경로가 있으면 감사 항목에 `extraWrite`가 있고, 읽기 전용뿐이면 없다. 권한 없는 프로필로 `GET /v1/extra-paths`는 403.
- [ ] **Step 2:** 해당 시험 파일 실행 → 실패 확인.
- [ ] **Step 3: 스키마, `createSession`, 새 연산과 경로를 쓴다.** `createSession`은 `dispatch` 결과를 본 뒤 `ctx.audit`을 한 번 더 부른다. `ctx.audit`은 항목을 **통째로 바꾸므로** `{ profile, lot?, extraWrite }` 전체를 다시 넘긴다. 시험은 `extraWrite`와 함께 `profile`이 남아 있는지도 본다.
- [ ] **Step 4:** `node --test test/gateway` 통과 확인.
- [ ] **Step 5: Commit** `feat: gateway passes session extra paths and audits write paths`

### Task 5: 화면

**Files:**
- Modify: `web/src/Sessions.tsx`, `web/src/admin/Profiles.tsx`
- Create: `web/src/extra-paths.ts`(순수 함수), `test/web/extra-paths.test.ts`

**Interfaces:**
- Consumes: `GET /v1/extra-paths?profile=`, `POST /v1/sessions`의 `extraPaths`, 프로필 저장의 `profileJson.extraPaths`·`allowSessionPaths`.
- Produces:
  ```ts
  export type ExtraPath = { path: string; write?: boolean };
  // root + "/" + sub with duplicate separators removed; sub may be empty. Returns null if sub has a ".." segment or is absolute.
  export function joinUnder(root: string, sub: string): string | null;
  // The warning text for a non-container profile, or "" when no warning applies.
  export function softIsolationWarning(container: boolean, paths: ExtraPath[], allowSessionPaths: boolean): string;
  ```
  경고 문구(고정): `이 프로필은 컨테이너가 아니어서 명령 실행이 격리되지 않습니다. 서버 계정이 닿는 곳은 어디든 고칠 수 있습니다. 명령에 적힌 경로만 검사합니다.`

- [ ] **Step 1: 실패하는 시험을 쓴다.**
  ```ts
  assert.equal(joinUnder("/data/work", "eq1/conf"), "/data/work/eq1/conf");
  assert.equal(joinUnder("/data/work/", "/eq1"), null);
  assert.equal(joinUnder("/data/work", "../x"), null);
  assert.equal(joinUnder("/data/work", ""), "/data/work");
  assert.equal(softIsolationWarning(true, [{ path: "/a", write: true }], true), "");
  assert.equal(softIsolationWarning(false, [{ path: "/a" }], false), "");
  assert.match(softIsolationWarning(false, [{ path: "/a", write: true }], false), /격리되지 않습니다/);
  assert.match(softIsolationWarning(false, [], true), /격리되지 않습니다/);
  ```
- [ ] **Step 2:** `node --test test/web/extra-paths.test.ts` → 실패 확인.
- [ ] **Step 3: `web/src/extra-paths.ts`를 쓴다.**
- [ ] **Step 4: `Sessions.tsx`.** 프로필이 바뀔 때 `GET /v1/extra-paths`를 부른다. `sessionPaths`가 true일 때만 새 세션 줄 아래에 상한 선택(`select`), 하위 경로 입력, 쓰기 체크, 추가 버튼, 추가한 경로 목록(지우기 버튼)을 보인다. 만들 때 `extraPaths`로 보낸다. `container`가 false이고 경고 조건이면 경고 문구를 보인다. 요청이 실패하면 입력란을 숨기고 세션 만들기는 그대로 된다.
- [ ] **Step 5: `Profiles.tsx`.** 도구 설정 칸에 추가 경로 목록(경로 입력, 쓰기 체크, 추가·지우기)과 "세션에서 경로 추가 허용" 체크를 넣고 `profileJson`에 함께 저장한다. 경고 조건이면 저장 버튼 위에 경고 문구. 상한 목록이 비어 있으면 "서버에 `EXTRA_PATH_ROOTS`가 설정되지 않아 지금은 적용되지 않습니다"를 보인다.
- [ ] **Step 6:** `node --test test/web` 와 web 빌드(`npm run build`, `web` 폴더) 통과 확인.
- [ ] **Step 7: Commit** `feat: extra path inputs on the session and profile screens`

### Task 6: 문서

**Files:**
- Modify: `docs/runbook.md`, `docs/ops-manual.html`, `docs/design-overview.html`, `docs/risk-review-availability.md`

- [ ] **Step 1: `runbook.md`.** 에이전트 서버 변수 표에 `EXTRA_PATH_ROOTS`(없으면 꺼짐, 금지 구역과 겹치면 기동 실패, 모든 서버가 같은 값). 프로필 필드 설명에 `extraPaths`, `allowSessionPaths`. 새 절 "추가 경로": 금지 구역(lot 출력과 원본 로그는 못 연다), 컨테이너는 마운트로 격리, 비컨테이너는 명령 문자열 검사뿐이라는 것과 못 막는 경우(변수, 명령 치환, 스크립트 안의 경로), 잘못 막는 경우(`sed -e /x/d` 같은 `/` 조각), 같은 경로를 두 세션이 고치면 나중 쓴 쪽이 이긴다는 것, 감사 기록의 `extraWrite`.
- [ ] **Step 2: `ops-manual.html`.** 변수 표와 프로필 설명에 같은 내용을 짧게.
- [ ] **Step 3: `design-overview.html`.** 세션 격리를 설명하는 곳에 추가 경로 한 문단.
- [ ] **Step 4: `risk-review-availability.md`.** 0절 추후 보완 표에 "추가 경로 동시 수정 잠금 없음" 한 줄.
- [ ] **Step 5:** 문서에 로컬 경로, 기기 이름, 사용자 이름이 없는지 `git diff`로 확인.
- [ ] **Step 6: Commit** `docs: extra paths`

---

## 마무리

1. 전체 시험(`node --test`), `npx tsc --noEmit`, web 빌드.
2. Opus 5.5 전체 가지 검토, 지적 반영 한 차례.
3. Aside로 화면 확인: 프로필 설정의 추가 경로 입력과 경고, 새 세션의 경로 입력, 쓰기 경로가 붙은 세션에서 그 경로 안의 파일 수정이 되고 밖은 막히는지.
4. `main`에 병합하고 푸시.

## 확인하지 못하고 남는 것

- 셸 도구의 입력 필드 이름(`command`)은 기존 시험에서 가져왔다. 실제 Pi 런타임 묶음으로는 확인하지 못했다.
- 컨테이너 마운트는 인자 목록만 시험한다. 실제 Docker에서 쓰기 마운트가 동작하는지는 Linux 환경이 있어야 본다.
