# 1단계: 에이전트 서버와 인증키 기반 API 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 인증키로 프로파일과 세션을 골라 Pi 에이전트와 대화하고 세션을 복사할 수 있는 REST API를, 여러 서버로 늘릴 수 있는 형태로 만든다.

**Architecture:** 서비스는 둘이다. 관문(gateway)은 인증키를 검사하고 요청을 세션 담당 에이전트 서버로 넘긴다. 에이전트 서버(agent-server)는 세션마다 `pi --mode rpc` 프로세스를 띄우고, NFS의 임대 파일로 세션 담당을 정한다. 모든 상태는 NFS 파일이고 두 서비스는 상태를 갖지 않는다.

**Tech Stack:** Node.js 22.19 이상, TypeScript(빌드 없이 Node의 타입 제거 기능으로 `.ts` 직접 실행), Fastify(HTTP), ajv(응답 형식 검사), `node:test`. 그 외 의존성 없음.

**Spec:** `docs/superpowers/specs/2026-11-17-agent-server-design.md`

**이 계획의 범위:** 설계 문서 14장의 첫 단계. SAML과 웹 채팅(2단계), MCP 접점(3단계), 컨테이너 격리(4단계), 로그 구조화(5단계), 메신저(6단계)는 각각 별도 계획으로 쓴다.

## Global Constraints

- Node.js `>=22.19.0`. TypeScript는 지울 수 있는 문법만 쓴다(`enum`, 생성자 매개변수 속성 금지). 가져오기 경로에 `.ts` 확장자를 쓴다
- 런타임 의존성은 `fastify`와 `ajv` 둘. 개발 의존성은 `typescript`, `@types/node`. `ajv`는 Fastify가 내부에서 쓰지만 직접 가져다 쓰려면 명시적으로 설치해야 한다
- Pi 내부 코드를 가져다 쓰지 않는다. Pi와는 `pi --mode rpc`의 표준입출력 JSON 줄로만 통신한다
- Pi 프로세스 기동 인자와 환경변수는 설계 문서 6장 그대로: `--mode rpc --session-dir <dir> --session-id <id> --tools <목록> --model <모델> --no-approve`, 환경변수 `PI_CODING_AGENT_DIR`, `PI_OFFLINE=1`, `PI_SKIP_VERSION_CHECK=1`, `PI_TELEMETRY=0`. 서버 자신의 환경변수는 `PATH` 외에 물려주지 않는다
- 표준출력은 LF로만 줄을 나눈다. `node:readline`을 쓰지 않는다(U+2028에서 줄이 깨진다)
- 한 요청의 끝은 `agent_settled` 이벤트다. `agent_end`로 판단하지 않는다
- 임대: 10초마다 갱신, 30초 만료. 갱신 실패 시 만료 전에 프로세스를 내린다
- 쉬는 세션 종료 기본 600초. 서버당 활성 프로세스 상한 기본 50
- 프로파일 기본 도구는 `read,grep,find,ls`. `bash`, `write`, `edit`가 있으면 `isolation: "container"` 또는 `allowShellWithoutContainer: true`가 있어야 한다. 1단계는 컨테이너를 지원하지 않으므로 `isolation: "container"` 프로파일은 "아직 지원하지 않음" 오류로 거부한다
- `auth/` 폴더는 관문만 읽는다. 에이전트 서버 코드는 그 경로를 참조하지 않는다
- 이름 규칙: 프로파일 이름과 lot ID는 `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}# 1단계: 에이전트 서버와 인증키 기반 API 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 인증키로 프로파일과 세션을 골라 Pi 에이전트와 대화하고 세션을 복사할 수 있는 REST API를, 여러 서버로 늘릴 수 있는 형태로 만든다.

**Architecture:** 서비스는 둘이다. 관문(gateway)은 인증키를 검사하고 요청을 세션 담당 에이전트 서버로 넘긴다. 에이전트 서버(agent-server)는 세션마다 `pi --mode rpc` 프로세스를 띄우고, NFS의 임대 파일로 세션 담당을 정한다. 모든 상태는 NFS 파일이고 두 서비스는 상태를 갖지 않는다.

**Tech Stack:** Node.js 22.19 이상, TypeScript(빌드 없이 Node의 타입 제거 기능으로 `.ts` 직접 실행), Fastify(HTTP), ajv(응답 형식 검사), `node:test`. 그 외 의존성 없음.

**Spec:** `docs/superpowers/specs/2026-11-17-agent-server-design.md`

**이 계획의 범위:** 설계 문서 14장의 첫 단계. SAML과 웹 채팅(2단계), MCP 접점(3단계), 컨테이너 격리(4단계), 로그 구조화(5단계), 메신저(6단계)는 각각 별도 계획으로 쓴다.

## Global Constraints

- Node.js `>=22.19.0`. TypeScript는 지울 수 있는 문법만 쓴다(`enum`, 생성자 매개변수 속성 금지). 가져오기 경로에 `.ts` 확장자를 쓴다
- 런타임 의존성은 `fastify`와 `ajv` 둘. 개발 의존성은 `typescript`, `@types/node`. `ajv`는 Fastify가 내부에서 쓰지만 직접 가져다 쓰려면 명시적으로 설치해야 한다
- Pi 내부 코드를 가져다 쓰지 않는다. Pi와는 `pi --mode rpc`의 표준입출력 JSON 줄로만 통신한다
- Pi 프로세스 기동 인자와 환경변수는 설계 문서 6장 그대로: `--mode rpc --session-dir <dir> --session-id <id> --tools <목록> --model <모델> --no-approve`, 환경변수 `PI_CODING_AGENT_DIR`, `PI_OFFLINE=1`, `PI_SKIP_VERSION_CHECK=1`, `PI_TELEMETRY=0`. 서버 자신의 환경변수는 `PATH` 외에 물려주지 않는다
- 표준출력은 LF로만 줄을 나눈다. `node:readline`을 쓰지 않는다(U+2028에서 줄이 깨진다)
- 한 요청의 끝은 `agent_settled` 이벤트다. `agent_end`로 판단하지 않는다
- 임대: 10초마다 갱신, 30초 만료. 갱신 실패 시 만료 전에 프로세스를 내린다
- 쉬는 세션 종료 기본 600초. 서버당 활성 프로세스 상한 기본 50
- 프로파일 기본 도구는 `read,grep,find,ls`. `bash`, `write`, `edit`가 있으면 `isolation: "container"` 또는 `allowShellWithoutContainer: true`가 있어야 한다. 1단계는 컨테이너를 지원하지 않으므로 `isolation: "container"` 프로파일은 "아직 지원하지 않음" 오류로 거부한다
- `auth/` 폴더는 관문만 읽는다. 에이전트 서버 코드는 그 경로를 참조하지 않는다
, 세션 ID는 같은 문자 규칙에 최대 96자(`lot-` + lot ID가 들어가야 함). `..`을 포함하면 거부한다. 실제 lot ID 형식이 이 규칙에 안 맞으면 규칙을 그에 맞춰 고친다(사용자 확인 대기)
- **실제 Pi로 확인된 동작 (`tools/bench/spike-resume-and-failure.mjs`)**: 같은 인자로 다시 띄우면 이력이 그대로 이어지고 파일은 하나로 유지된다. 실행 중 강제 종료 후에도 다시 뜬다(답 없는 사용자 메시지 하나가 이력에 남는다). 모르는 `--session-id`로 띄우면 빈 새 세션이 된다. `--fork <파일> --session-id <새 ID>`는 그 ID의 복사본 파일을 만들고, 메시지를 보내지 않아도 파일이 생긴다. 메시지가 없는 새 세션은 파일이 없다. 모델 서버가 500을 내면 Pi가 자동 재시도 후 `agent_settled`를 보내고 `get_last_assistant_text`는 빈 값을 준다
- JSON 파일 쓰기는 항상 임시 파일에 쓴 뒤 이름 바꾸기로 한다
- 설계와 다른 점 하나: 설계 문서는 Pi의 `RpcClient` 사용을 제안했으나, 그것은 실행 명령을 바꿀 수 없어 4단계의 컨테이너 실행에 쓸 수 없다. 직접 만든 얇은 JSON 줄 통신부(`JsonlProcess`)를 쓴다

## Review Focus

1. **요청 처리 중 에이전트 프로세스가 죽음** → 그 요청은 오류로 끝나고, 같은 세션의 다음 요청은 세션 파일에서 다시 떠서 정상 처리된다 (Task 7)
2. **두 서버가 같은 세션의 첫 요청을 동시에 받음** → 한 서버만 프로세스를 띄우고, 다른 서버는 담당 서버 주소와 함께 409를 돌려주며 관문이 그 주소로 다시 보낸다 (Task 8, 11)
3. **URL의 프로파일·세션·lot 이름에 `../`나 금지 문자** → 파일 경로를 만들기 전에 400으로 거부한다 (Task 1, 9, 11)
4. **호출자가 실시간 응답을 받다가 연결을 끊음** → 실행은 끝까지 진행되어 세션에 기록되고, 대기 중인 다음 요청이 막히지 않는다 (Task 7, 11)
5. **모델 서버가 응답하지 않음** → `timeoutSec`(기본 600)에 중단하고 오류를 돌려주며, 대기열의 다음 요청이 처리된다 (Task 7)

---

## File Structure

```
package.json, tsconfig.json, .gitignore
src/shared/names.ts            이름 검사
src/shared/paths.ts            NFS 경로 계산
src/shared/json-file.ts        JSON 원자적 읽기·쓰기
src/shared/lease.ts            임대 획득·갱신·해제·인수
src/shared/profile.ts          profile.json 읽기와 검사
src/shared/types.ts            SessionMeta, AgentEvent 등 공통 타입
src/agent-server/jsonl-process.ts   자식 프로세스 + JSON 줄 통신
src/agent-server/adapter.ts         에이전트 연결부 인터페이스
src/agent-server/pi-adapter.ts      Pi 구현
src/agent-server/path-guard.ts      Pi extension: 허용 경로 밖 차단
src/agent-server/session-runner.ts  세션 하나: 프로세스 생애, 대기열, 쉬면 종료
src/agent-server/session-manager.ts 세션 목록·생성·복사·삭제, 임대, 상한
src/agent-server/http.ts            내부 HTTP API
src/agent-server/main.ts
src/gateway/keys.ts            인증키 저장소
src/gateway/route.ts           담당 서버 찾기
src/gateway/http.ts            공개 REST API
src/gateway/main.ts
test/fixtures/fake-pi.mjs      RPC 일부를 흉내 내는 가짜 에이전트
test/fixtures/fake-model.mjs   가짜 OpenAI 호환 서버
test/**/*.test.ts
docs/runbook.md                설치와 실행 방법
```

공통 타입 (`src/shared/types.ts`, Task 1에서 만든다):

```ts
export type SessionKind = "base" | "copy" | "plain";
export type SessionMeta = {
  id: string; profile: string; kind: SessionKind; owner: string;
  lot?: string; source?: string; name?: string;
  createdAt: string; lastUsedAt: string;
};
export type AgentEvent =
  | { type: "text"; delta: string }
  | { type: "tool_start"; name: string }
  | { type: "tool_end"; name: string; ok: boolean }
  | { type: "done"; text: string }
  | { type: "error"; message: string };
export type Caller = { subject: string; profiles: string[]; admin: boolean; canWriteBaseSession: boolean };
```

환경변수 (두 서비스 공통): `NFS_ROOT`(필수), `LOG_ROOT`(필수, 원본 로그 경로), `PORT`, `INTERNAL_TOKEN`(필수, 관문과 에이전트 서버가 공유). 에이전트 서버 전용: `ADVERTISE_ADDR`(다른 서버가 접속할 `host:port`), `MAX_ACTIVE`(기본 50), `LOCAL_RUN_DIR`(기본 OS 임시 폴더).

---

### Task 1: 프로젝트 뼈대, 이름 검사, 경로, JSON 파일

**Files:**
- Create: `package.json`, `tsconfig.json`, `.gitignore`, `src/shared/types.ts`, `src/shared/names.ts`, `src/shared/paths.ts`, `src/shared/json-file.ts`
- Test: `test/shared/names.test.ts`, `test/shared/json-file.test.ts`

**Interfaces:**
- Produces:
  - `assertName(kind: string, value: string): void` — 규칙에 안 맞으면 `BadNameError`(속성 `statusCode = 400`)
  - `paths(nfsRoot: string, logRoot: string)` → `{ runtime(agent, version), profileDir(profile), profilesRoot, sessionDir(profile, id), sessionsRoot(profile), serversDir, authDir, lotOut(lot), lotLogs(lot) }`. 배치는 설계 문서 5장 그대로 (`<nfs>/agent/...`, `lotLogs`는 `<logRoot>/<lot>`)
  - `readJson<T>(file: string): Promise<T | null>` — 파일이 없으면 `null`, 내용이 깨졌으면 예외
  - `writeJson(file: string, value: unknown): Promise<void>` — 같은 폴더의 임시 파일에 쓰고 이름 바꾸기

- [ ] **Step 1: `git init`, `package.json`(`"type": "module"`, `engines.node: ">=22.19.0"`, 스크립트 `test: "node --test"`, `typecheck: "tsc --noEmit"`), `tsconfig.json`(`noEmit`, `strict`, `allowImportingTsExtensions`, `erasableSyntaxOnly`, `module: "nodenext"`), `.gitignore`(`node_modules`) 작성 후 `npm install fastify ajv && npm install -D typescript @types/node`**

- [ ] **Step 2: 실패하는 시험 작성**

```ts
// test/shared/names.test.ts
test("허용 이름", () => { for (const v of ["lot-1", "A.b_c", "x"]) assertName("lot", v); assertName("session", "lot-" + "a".repeat(64)); });
test("금지 이름", () => {
  for (const v of ["", "..", "a/..", "../x", "a/b", "a\\b", ".hidden", "a".repeat(65), "한글"])
    assert.throws(() => assertName("lot", v), (e: any) => e.statusCode === 400);
});
// test/shared/json-file.test.ts
test("없는 파일은 null", async () => assert.equal(await readJson(join(dir, "none.json")), null));
test("쓰고 읽기", async () => { await writeJson(f, { a: 1 }); assert.deepEqual(await readJson(f), { a: 1 }); });
test("깨진 파일은 예외", async () => { await writeFile(f, "{"); await assert.rejects(readJson(f)); });
test("쓰기 후 임시 파일이 남지 않음", async () => { await writeJson(f, {}); assert.deepEqual(await readdir(dir), ["x.json"]); });
```

- [ ] **Step 3: `npm test` 실행, 모듈 없음으로 실패 확인**
- [ ] **Step 4: 네 파일 구현**
- [ ] **Step 5: `npm test && npm run typecheck` 통과 확인**
- [ ] **Step 6: 커밋** `git add -A && git commit -m "chore: scaffold, names, paths, json-file"`

---

### Task 2: 임대

**Files:**
- Create: `src/shared/lease.ts`
- Test: `test/shared/lease.test.ts`

**Interfaces:**
- Consumes: `readJson`, `writeJson`
- Produces:
  - `type Lease = { owner: string; addr: string; expiresAt: number }`
  - `acquireLease(file: string, owner: string, addr: string, ttlMs = 30_000, now = Date.now): Promise<boolean>`
  - `renewLease(file, owner, ttlMs = 30_000, now = Date.now): Promise<boolean>` — 파일의 `owner`가 다르거나 이미 만료됐으면 `false`(만료된 임대를 되살리지 않는다)
  - `releaseLease(file, owner): Promise<void>` — 자기 것일 때만 삭제
  - `readLease(file, now = Date.now): Promise<Lease | null>` — 만료된 것은 `null`

- [ ] **Step 1: 실패하는 시험 작성**

```ts
test("빈 자리는 획득", async () => assert.equal(await acquireLease(f, "A", "a:1"), true));
test("남이 잡고 있으면 실패", async () => { await acquireLease(f, "A", "a:1"); assert.equal(await acquireLease(f, "B", "b:1"), false); });
test("자기 것은 다시 획득", async () => { await acquireLease(f, "A", "a:1"); assert.equal(await acquireLease(f, "A", "a:1"), true); });
test("만료되면 인수", async () => {
  await acquireLease(f, "A", "a:1", 30_000, () => 0);
  assert.equal(await acquireLease(f, "B", "b:1", 30_000, () => 30_001), true);
  assert.equal((await readLease(f, () => 30_002))?.owner, "B");
});
test("동시 인수는 하나만 성공", async () => {
  await acquireLease(f, "A", "a:1", 30_000, () => 0);
  const r = await Promise.all(["B", "C", "D", "E"].map((o) => acquireLease(f, o, "x:1", 30_000, () => 40_000)));
  assert.equal(r.filter(Boolean).length, 1);
});
test("인수당한 뒤 갱신은 실패", async () => { /* A 획득 → 만료 → B 인수 → renewLease(f,"A") === false */ });
test("만료된 자기 임대의 갱신은 실패", async () => { /* A 획득(now 0) → renewLease(f,"A",30_000,() => 30_001) === false */ });
test("남의 임대는 해제하지 않음", async () => { /* A 획득 → releaseLease(f,"B") → readLease(f)?.owner === "A" */ });
```

- [ ] **Step 2: 실패 확인**
- [ ] **Step 3: 구현.** 획득은 `open(file, "wx")`. 이미 있고 만료됐으면 `rename(file, file + ".stale." + owner)`을 시도한다. 여러 서버가 동시에 시도해도 원본 이름 바꾸기는 하나만 성공한다(나머지는 `ENOENT`). 성공한 쪽만 `wx`로 새로 만들고 stale 파일을 지운다
- [ ] **Step 4: 통과 확인**
- [ ] **Step 5: 커밋** `feat: nfs lease`

---

### Task 3: 프로파일 읽기와 검사

**Files:**
- Create: `src/shared/profile.ts`
- Test: `test/shared/profile.test.ts`

**Interfaces:**
- Produces:
  - `type Profile = { name: string; agent: "pi"; runtimeVersion: string; model: string; tools: string[]; isolation: "account" | "container"; allowShellWithoutContainer: boolean; attachLotSummary: boolean; idleTimeoutSec: number; responseSchema?: object; agentDir: string }`
  - `loadProfile(p: ReturnType<typeof paths>, name: string): Promise<Profile>` — 없으면 `ProfileError`(`statusCode 404`), 검사 실패면 `ProfileError`(`statusCode 422`, 메시지에 이유)
  - `listProfiles(p): Promise<string[]>`
- 기본값: `tools: ["read","grep","find","ls"]`, `isolation: "account"`, `allowShellWithoutContainer: false`, `attachLotSummary: true`, `idleTimeoutSec: 600`. `agentDir`는 `<profileDir>/agent`

- [ ] **Step 1: 실패하는 시험 작성**

```ts
test("기본값 채움", async () => {
  await put("p1", { agent: "pi", runtimeVersion: "1.5.2", model: "internal/m" });
  const p = await loadProfile(P, "p1");
  assert.deepEqual(p.tools, ["read", "grep", "find", "ls"]);
  assert.equal(p.idleTimeoutSec, 600); assert.equal(p.attachLotSummary, true);
});
test("model 없으면 422", ...);
test("agent가 pi가 아니면 422", ...);
test("bash가 있는데 격리 없으면 422", async () => { await put("p2", { ...ok, tools: ["read", "bash"] }); await assert.rejects(loadProfile(P, "p2"), (e: any) => e.statusCode === 422); });
test("write, edit도 같은 규칙", ...);
test("allowShellWithoutContainer면 허용", async () => { await put("p3", { ...ok, tools: ["bash"], allowShellWithoutContainer: true }); await loadProfile(P, "p3"); });
test("isolation container는 1단계에서 422 '아직 지원하지 않음'", ...);
test("없는 프로파일은 404", ...);
test("이름에 ..이면 400", ...);
```

- [ ] **Step 2: 실패 확인**
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인**
- [ ] **Step 5: 커밋** `feat: profile loading and validation`

---

### Task 4: JSON 줄 통신 프로세스

**Files:**
- Create: `src/agent-server/jsonl-process.ts`
- Test: `test/agent-server/jsonl-process.test.ts` (자식으로 `node -e` 한 줄 스크립트를 쓴다)

**Interfaces:**
- Produces:

```ts
export class JsonlProcess {
  constructor(command: string, args: string[], opts: { cwd: string; env: Record<string, string> });
  request(cmd: Record<string, unknown>, timeoutMs?: number): Promise<any>; // id를 붙여 보내고 같은 id의 응답 줄을 돌려준다. 기본 30초
  onEvent(cb: (msg: any) => void): () => void;   // id 없는 줄. 반환값은 구독 해제
  onExit(cb: (code: number | null, stderrTail: string) => void): void;
  stop(graceMs?: number): Promise<void>;         // 표준입력을 닫고 기본 5초 뒤에도 살아 있으면 강제 종료
  readonly pid: number;
}
```

- [ ] **Step 1: 실패하는 시험 작성**

```ts
test("요청과 응답을 id로 맞춤", ...);            // 자식이 응답 순서를 뒤집어 보내도 각 요청이 자기 응답을 받는다
test("U+2028이 든 줄을 한 줄로 처리", ...);      // 자식이 {"type":"e","t":"a b"} 를 보내면 onEvent에 t === "a b"
test("여러 조각으로 나뉜 줄을 이어 붙임", ...);
test("CRLF의 CR 제거", ...);
test("JSON이 아닌 줄은 무시", ...);
test("응답 없으면 시간 초과로 거부", ...);        // request(cmd, 100) rejects
test("프로세스가 죽으면 대기 중 요청이 모두 거부되고 onExit 호출", ...);
test("stop은 표준입력을 닫아 정상 종료시킴", ...);
```

- [ ] **Step 2: 실패 확인**
- [ ] **Step 3: 구현.** 표준출력 버퍼에서 `\n` 위치만 찾아 자른다. 표준오류는 마지막 4KB만 보관한다
- [ ] **Step 4: 통과 확인**
- [ ] **Step 5: 커밋** `feat: jsonl child process`

---

### Task 5: 에이전트 연결부와 Pi 구현

**Files:**
- Create: `src/agent-server/adapter.ts`, `src/agent-server/pi-adapter.ts`, `test/fixtures/fake-pi.mjs`
- Test: `test/agent-server/pi-adapter.test.ts`

**Interfaces:**
- Consumes: `JsonlProcess`, `Profile`, `AgentEvent`
- Produces:

```ts
// adapter.ts
export type StartSpec = { profile: Profile; cliPath: string; agentDir: string; sessionDir: string; sessionId: string; cwd: string; allowedRoots: string[]; guardPath: string };
export interface AgentHandle {
  send(message: string, onEvent: (e: AgentEvent) => void): Promise<string>; // 최종 답 글. 실패하면 예외
  abort(): Promise<void>;
  history(): Promise<unknown[]>;
  stop(): Promise<void>;
  onExit(cb: () => void): void;
}
export interface AgentAdapter {
  start(spec: StartSpec): Promise<AgentHandle>;
  fork(spec: StartSpec & { sourceFile: string }): Promise<void>; // sessionDir에 복사본 세션 파일을 만들고 끝낸다
}
// pi-adapter.ts
export const piAdapter: AgentAdapter;
export function piArgs(spec: StartSpec, extra?: string[]): string[];
export function piEnv(spec: StartSpec): Record<string, string>;
```

- Pi 이벤트 → `AgentEvent` 대응: `message_update`의 `assistantMessageEvent.type === "text_delta"` → `text`, `tool_execution_start` → `tool_start`, `tool_execution_end` → `tool_end`, `agent_settled` → `done`(답은 `get_last_assistant_text` 명령으로 받는다)
- `send`는 `prompt` 응답이 `success: false`면 그 `error`로 예외, `data.disposition === "handled"`면 `agent_settled`를 기다리지 않고 빈 답으로 끝낸다
- `fork`는 `piArgs(spec, ["--fork", sourceFile])`로 띄워 `get_state`가 성공하면 `stop()` 한다. `--session-id`에는 복사본의 새 ID(`spec.sessionId`)를 넣는다. 넣지 않으면 Pi가 자기 ID를 붙여, 나중에 우리 ID로 열 때 빈 세션이 된다
- `send`의 성공 판정: 이번 실행에서 받은 마지막 assistant `message_end`의 `stopReason`이 `"error"`이거나 답 글이 비어 있으면 `ModelError`(`statusCode 502`)로 실패시킨다. 이전 요청의 답을 새 답으로 돌려주는 일이 없어야 한다
- `abort()`는 `abort` 명령을 보내고 `agent_settled`를 최대 10초 기다린다. 오지 않으면 프로세스를 강제 종료한다. 정리되기 전에 다음 메시지를 보내면 Pi가 그 메시지를 버린다
- `piEnv`: 설계 문서의 네 변수, `PATH`, `AGENT_ALLOWED_ROOTS`(허용 경로를 `path.delimiter`로 이은 것). Windows에서는 `SystemRoot`, `USERPROFILE`, `TEMP`도 넘긴다
- `piArgs`: Global Constraints의 인자에 `-e <guardPath>` 추가
- `fake-pi.mjs`: `get_state`, `prompt`, `abort`, `get_messages`, `get_last_assistant_text`에 응답한다. `prompt`를 받으면 `text_delta` 두 번과 `agent_settled`를 보내고 `--session-dir`에 `<시각>_<id>.jsonl`로 한 줄씩 덧붙인다. `--fork <file>`이면 그 파일을 새 ID로 `--session-dir`에 복사한다. 메시지가 `"__crash__"`면 `exit(1)`, `"__hang__"`이면 응답하지 않는다. `agent_end`를 `agent_settled`보다 먼저 보낸다(잘못 판단하면 시험이 깨지도록)

- [ ] **Step 1: 실패하는 시험 작성**

```ts
test("piArgs", () => assert.deepEqual(piArgs(spec), ["--mode", "rpc", "--session-dir", spec.sessionDir, "--session-id", "s1",
  "--tools", "read,grep,find,ls", "--model", "internal/m", "--no-approve", "-e", spec.guardPath]));
test("piEnv는 서버 환경변수를 물려주지 않음", () => { process.env.SECRET_X = "1"; assert.equal("SECRET_X" in piEnv(spec), false); assert.equal(piEnv(spec).PI_OFFLINE, "1"); });
test("send는 글 조각을 흘리고 최종 답을 돌려줌", async () => {
  const h = await piAdapter.start(fakeSpec); const ev: AgentEvent[] = [];
  const text = await h.send("hi", (e) => ev.push(e));
  assert.equal(ev.filter((e) => e.type === "text").length, 2); assert.equal(ev.at(-1)?.type, "done"); assert.ok(text.length > 0);
});
test("연속 send 두 번이 모두 처리됨", ...);     // history() 길이 4
test("prompt 거부는 예외", ...);
test("fork는 복사본 폴더에 새 파일을 만들고 원본을 바꾸지 않음", ...); // 원본 해시 동일, 복사본 폴더에 파일 1개
test("abort 후 settled가 안 오면 프로세스를 종료", ...);
// 아래는 환경변수 PI_CLI가 있을 때만 실제 Pi와 test/fixtures/fake-model.mjs로 돈다
test("실제 Pi: 대화 두 번 후 이력 4건, 모델에 전달된 도구가 profile.tools와 같음", ...);
test("실제 Pi: 멈췄다 같은 인자로 다시 띄우면 이력이 그대로이고 파일은 1개", ...);
test("실제 Pi: 실행 중 강제 종료 후 다시 띄워 대화 가능", ...);
test("실제 Pi: fork한 복사본을 같은 ID로 다시 열면 원본 이력이 들어 있음", ...);   // 빈 세션이면 실패
test("실제 Pi: 모델 서버가 500이면 send가 ModelError, 이전 답을 돌려주지 않음", ...);
test("실제 Pi: 세션 파일이 <세션 폴더>/<시각>_<id>.jsonl 로 생김", ...);
```

- [ ] **Step 2: 실패 확인**
- [ ] **Step 3: `fake-pi.mjs`, `test/fixtures/fake-model.mjs`(Task 12의 설명대로, `tools/bench/spike-fork-and-model.mjs`에서 옮긴다. `setMode("ok" | "fail" | "hang")` 포함), 두 파일 구현**
- [ ] **Step 4: `npm test`와 `PI_CLI=<경로> npm test` 둘 다 통과 확인.** 실제 Pi 시험이 실패하면 계획의 가정이 틀린 것이므로 연결부를 고치고, 고칠 수 없으면 멈추고 보고한다
- [ ] **Step 5: 커밋** `feat: agent adapter and pi implementation`

---

### Task 6: 경로 차단 extension

**Files:**
- Create: `src/agent-server/path-guard.ts`
- Test: `test/agent-server/path-guard.test.ts`

**Interfaces:**
- Produces:
  - `isAllowed(target: string, cwd: string, roots: string[]): boolean` — 순수 함수
  - `export default function (pi: any): void` — `pi.on("tool_call", ...)`에서 `event.input.path`가 있는 호출을 검사하고(Pi 1.5.2의 `read`, `grep`, `find`, `ls`는 경로 인자가 `path` 하나뿐임을 확인), `grep`의 `glob`과 `find`의 `pattern`이 절대 경로이거나 `..`을 포함하면 차단한다. 허용 밖이면 `{ block: true, reason: "path outside allowed roots" }`를 돌려준다. `roots`는 `process.env.AGENT_ALLOWED_ROOTS`에서 읽는다
- 이 파일은 Pi 프로세스 안에서 실행되므로 `node:` 내장 모듈만 가져온다
- `isAllowed`는 `target`을 `cwd` 기준 절대 경로로 바꾸고 `fs.realpathSync`로 심볼릭 링크를 푼 뒤(없는 경로는 가장 가까운 존재하는 부모로 푼다) 어느 한 root의 하위인지 본다
- 한계(주석으로 남김): `bash` 도구는 막지 못한다. 그래서 Task 3의 규칙이 있다

- [ ] **Step 1: 실패하는 시험 작성**

```ts
test("root 안은 허용", () => assert.equal(isAllowed(join(root, "a/b.log"), root, [root]), true));
test("상대 경로는 cwd 기준", () => assert.equal(isAllowed("a.log", root, [root]), true));
test("..로 빠져나가면 차단", () => assert.equal(isAllowed("../other/x", root, [root]), false));
test("이름이 root로 시작하는 형제 폴더는 차단", () => assert.equal(isAllowed(root + "-evil/x", root, [root]), false));
test("root 밖을 가리키는 심볼릭 링크는 차단", ...);   // 링크를 만들 수 없는 환경이면 skip
test("tool_call: path 없는 도구는 통과", ...);        // 가짜 pi 객체로 처리기 호출, 반환값 undefined
test("tool_call: 허용 밖 read는 block", ...);
test("tool_call: grep의 glob에 ..이 있으면 block", ...);
// PI_CLI가 있을 때만
test("실제 Pi: read, grep, find, ls 각각 허용 밖 경로는 차단되고 그 결과가 모델에 전달됨", ...); // fake-model이 도구 호출을 시키고 다음 요청 본문에서 "path outside allowed roots" 확인
test("실제 Pi: 허용 안 read는 성공", ...);
```

- [ ] **Step 2: 실패 확인**
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인**
- [ ] **Step 5: 커밋** `feat: path guard extension`

---

### Task 7: 세션 실행기

**Files:**
- Create: `src/agent-server/session-runner.ts`
- Test: `test/agent-server/session-runner.test.ts` (가짜 `AgentAdapter` 사용)

**Interfaces:**
- Consumes: `AgentAdapter`, `AgentHandle`, `StartSpec`, `Profile`, `AgentEvent`
- Produces:

```ts
export type SendOptions = { timeoutSec?: number; onEvent?: (e: AgentEvent) => void; summaryFile?: string };
export type SendResult = { text: string; structured?: unknown };
export class SessionRunner {
  constructor(adapter: AgentAdapter, makeSpec: () => Promise<StartSpec>, hooks: { onIdle: () => void; onActive?: () => void });
  send(message: string, opts?: SendOptions): Promise<SendResult>;  // 도착 순서대로 하나씩
  abort(): Promise<void>;
  history(): Promise<unknown[]>;
  runBetweenTurns<T>(fn: () => Promise<T>): Promise<T>;            // 대기열에 끼워 요청 사이에 실행 (복사용)
  stop(): Promise<void>;
  readonly active: boolean;                                        // 프로세스가 떠 있는지
}
```

- 프로세스는 첫 `send` 때 띄운다. 마지막 요청이 끝나고 `profile.idleTimeoutSec` 동안 요청이 없으면 내리고 `onIdle`을 부른다
- `summaryFile`이 있고 그 파일이 있으면 메시지 앞에 `[lot 현황 요약]\n<내용>\n\n[요청]\n`을 붙인다. 파일이 없으면 메시지만 보낸다(로그 구조화는 5단계)
- `profile.responseSchema`가 있으면: 답에서 JSON을 꺼내(전체가 JSON이거나 ```` ```json ```` 블록) 검사한다. 실패하면 같은 세션에 `"응답이 정해진 형식에 맞지 않습니다. 다음 JSON Schema에 맞는 JSON만 다시 답하세요: <schema>"`를 한 번 보낸다. 또 실패하면 `ResponseFormatError`(`statusCode 502`, 속성 `raw`에 원문). 검사는 `ajv`를 쓴다
- 시간 초과(`timeoutSec`, 기본 600): `abort()`가 끝난 뒤(정리 완료 또는 프로세스 종료) `TimeoutError`(`statusCode 504`)를 내고 대기열을 푼다. 시간은 그 요청이 실행을 시작한 때부터 재며 대기열에서 기다린 시간은 포함하지 않는다
- 프로세스 종료(`onExit`): 진행 중 요청은 `AgentCrashedError`(`statusCode 502`), 다음 요청 때 다시 띄운다
- `onEvent`가 예외를 던져도(호출자 연결 끊김) 실행은 계속한다

- [ ] **Step 1: 실패하는 시험 작성**

```ts
test("동시에 보낸 세 요청이 순서대로 하나씩 처리됨", ...);   // 가짜 adapter가 동시에 실행 중인 수의 최댓값을 기록 → 1, 처리 순서 = 도착 순서
test("쉬면 프로세스를 내리고 onIdle 호출", ...);              // idleTimeoutSec을 0.05로
test("내려간 뒤 다음 요청에 다시 뜸", ...);                   // start 호출 2회
test("요약 파일이 있으면 앞에 붙임", ...);                    // 가짜 adapter가 받은 message가 "[lot 현황 요약]\nS\n\n[요청]\nhi"
test("요약 파일이 없으면 메시지만", ...);
test("형식이 맞으면 structured 반환", ...);
test("형식이 틀리면 한 번 다시 시키고, 맞으면 성공", ...);    // send 2회
test("두 번 틀리면 502와 raw", ...);
test("시간 초과면 abort 후 504, 다음 요청은 처리됨", ...);    // Review Focus 5
test("프로세스가 죽으면 502, 다음 요청은 다시 떠서 성공", ...); // Review Focus 1
test("onEvent가 던져도 요청이 끝까지 처리됨", ...);           // Review Focus 4
test("runBetweenTurns는 진행 중 요청이 끝난 뒤 실행됨", ...);
```

- [ ] **Step 2: 실패 확인**
- [ ] **Step 3: 구현.** 대기열은 약속(Promise) 사슬 하나로 만든다
- [ ] **Step 4: 통과 확인**
- [ ] **Step 5: 커밋** `feat: session runner with queue, idle stop, schema check`

---

### Task 8: 세션 관리자

**Files:**
- Create: `src/agent-server/session-manager.ts`
- Test: `test/agent-server/session-manager.test.ts` (임시 폴더를 NFS로, `fake-pi.mjs`를 에이전트로)

**Interfaces:**
- Consumes: `paths`, `loadProfile`, `acquireLease`/`renewLease`/`releaseLease`/`readLease`, `SessionRunner`, `piAdapter`, `readJson`/`writeJson`, `assertName`
- Produces:

```ts
export type ManagerConfig = { nfsRoot: string; logRoot: string; serverId: string; addr: string; maxActive: number; localRunDir: string;
  adapters: Record<string, AgentAdapter>; cliPathFor?: (profile: Profile) => string; leaseTtlMs?: number; renewMs?: number };
export class SessionManager {
  constructor(cfg: ManagerConfig);
  start(): Promise<void>;   // servers/<id>.json 기록 시작, 임대 갱신 시작
  stop(): Promise<void>;    // 모든 프로세스 종료, 임대 해제, servers 파일 삭제
  create(input: { profile: string; id?: string; kind: SessionKind; owner: string; lot?: string; name?: string }): Promise<SessionMeta>;
  list(profile: string): Promise<SessionMeta[]>;
  get(profile: string, id: string): Promise<SessionMeta>;       // 없으면 NotFoundError(404)
  send(profile: string, id: string, message: string, opts?: SendOptions): Promise<SendResult>;
  history(profile: string, id: string): Promise<unknown[]>;
  abort(profile: string, id: string): Promise<void>;
  copy(profile: string, id: string, owner: string, name?: string): Promise<SessionMeta>;
  remove(profile: string, id: string): Promise<void>;
  readonly activeCount: number;
}
export class NotOwnerError extends Error { statusCode = 409; ownerAddr: string }
export class BusyError extends Error { statusCode = 503 }   // 상한 초과
```

- 세션 ID: `kind === "base"`면 `lot-<lot>`(이미 있으면 그 meta를 돌려준다. 만들기는 멱등), 아니면 `crypto.randomUUID()`
- `send`/`history`/`abort`/`copy`는 먼저 임대를 잡는다. 남이 잡고 있으면 `NotOwnerError(ownerAddr)`. 잡았는데 `activeCount >= maxActive`면 임대를 놓고 `BusyError`
- 프로세스 기동 직전: `profile.agentDir`를 `<localRunDir>/<profile>/<id>/agent`로 복사하고 그 경로를 `agentDir`로 쓴다. 세션이 내려가면 그 폴더를 지운다
- `cwd`: lot이 있으면 `lotOut(lot)`(없으면 만든다), 없으면 세션 폴더. `allowedRoots`: `cwd`, 세션 폴더, 로컬 `agent/skills`, lot이 있으면 `lotLogs(lot)`
- `summaryFile`: lot이 있고 `profile.attachLotSummary`면 `<lotOut>/summary.md`
- `cliPath` 기본: `<runtime(agent, runtimeVersion)>/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js`
- 갱신 주기마다 보유 임대를 모두 갱신한다. 갱신이 `false`거나 예외면 그 세션의 runner를 즉시 `stop()` 한다. 갱신 호출이 멈춰서 돌아오지 않는 경우(NFS 정지)에 대비해, 세션마다 마지막 갱신 성공 시각을 두고 `ttl - 5초`가 지나도록 성공이 없으면 별도 타이머가 runner를 멈춘다
- `copy`: `runner.runBetweenTurns` 안에서 원본 세션 폴더의 `.jsonl` 파일을 찾아 `adapter.fork`를 부른다(복사본 ID는 `crypto.randomUUID()`). 원본에 메시지가 없어 파일이 없으면 fork 없이 빈 세션을 만든다. 새 meta는 `kind: "copy"`, `source: <원본 id>`, `owner`, 원본의 `lot`
- `remove`: 임대를 잡고 runner를 멈춘 뒤 세션 폴더를 지운다
- `servers/<serverId>.json`: `{ addr, active, updatedAt }`를 갱신 주기마다 쓴다
- `lastUsedAt`은 `send`가 끝날 때 갱신한다

- [ ] **Step 1: 실패하는 시험 작성**

```ts
test("세션 생성 후 목록에 보임", ...);
test("기준 세션 ID는 lot-<lot>이고 두 번 만들면 같은 것", ...);
test("send가 답을 돌려주고 lastUsedAt이 갱신됨", ...);
test("프로파일 agent 폴더를 로컬로 복사해 쓰고 NFS 원본에는 쓰지 않음", ...); // 실행 후 NFS profile/agent 폴더의 파일 목록 불변
test("남이 임대를 잡은 세션은 NotOwnerError와 그 주소", ...);                 // Review Focus 2
test("두 관리자가 같은 세션에 동시에 send하면 하나만 프로세스를 띄움", ...);   // Review Focus 2: 한쪽 성공, 한쪽 NotOwnerError
test("상한을 넘으면 BusyError이고 임대를 남기지 않음", ...);                   // maxActive: 1
test("임대 갱신에 실패하면 프로세스를 내림", ...);                             // 임대 파일을 다른 owner로 바꿔 쓰고 renewMs 뒤 activeCount === 0
test("copy는 kind copy, source, owner가 맞고 원본 파일 해시가 그대로", ...);
test("복사본에서 대화해도 원본 history 길이가 그대로", ...);
test("메시지가 없는 세션을 복사하면 빈 복사본이 생김", ...);
test("복사본이 쉬어서 내려간 뒤 다시 보내도 원본 이력이 들어 있음", ...);
test("갱신이 멈춰 돌아오지 않으면 만료 전에 프로세스를 내림", ...);   // renew를 끝나지 않는 약속으로 바꿔 끼움
test("remove 후 get은 404", ...);
test("이름에 ..이 있으면 400", ...);                                           // Review Focus 3
test("stop은 임대와 servers 파일을 지움", ...);
```

- [ ] **Step 2: 실패 확인**
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인**
- [ ] **Step 5: 커밋** `feat: session manager with leases, cap, copy`

---

### Task 9: 에이전트 서버 내부 HTTP

**Files:**
- Create: `src/agent-server/http.ts`, `src/agent-server/main.ts`
- Test: `test/agent-server/http.test.ts` (Fastify `inject` 사용)

**Interfaces:**
- Consumes: `SessionManager`
- Produces: `buildAgentServer(manager: SessionManager, internalToken: string): FastifyInstance`
- 모든 경로는 `x-internal-token` 헤더가 `internalToken`과 같아야 한다(`crypto.timingSafeEqual`). 다르면 401
- 경로 (호출자 정보는 관문이 `x-caller-subject` 헤더로 넘긴다):

| 요청 | 동작 |
|---|---|
| `GET /internal/health` | `{ active, max }` |
| `GET /internal/sessions/:profile` | `manager.list` |
| `POST /internal/sessions/:profile` 본문 `{ id?, kind, lot?, name? }` | `manager.create` |
| `GET /internal/sessions/:profile/:id` | `manager.get` |
| `POST /internal/sessions/:profile/:id/messages` 본문 `{ message, timeoutSec? }` | 항상 SSE |
| `GET /internal/sessions/:profile/:id/messages` | `{ messages }` |
| `POST /internal/sessions/:profile/:id/abort` | 204 |
| `POST /internal/sessions/:profile/:id/copy` 본문 `{ name? }` | `SessionMeta` |
| `DELETE /internal/sessions/:profile/:id` | 204 |

- 내부 구간은 항상 SSE로 흘리고 15초마다 `: ping` 줄을 보낸다. Node `fetch`는 응답이 300초간 없으면 끊으므로, 대기열과 긴 실행(기본 600초)을 한 번의 JSON 응답으로 기다릴 수 없다. 호출자가 `stream`을 원하지 않으면 관문이 SSE를 모아 JSON으로 돌려준다
- SSE 형식: `AgentEvent`마다 `data: <JSON>\n\n`. 오류는 `{ type: "error", message }`를 보낸 뒤 닫는다. 형식 검사 결과는 마지막에 `{ type: "done", text, structured? }`로 보낸다
- 오류 응답: 예외의 `statusCode`를 쓰고 본문은 `{ error: <message> }`. `NotOwnerError`는 `{ error, ownerAddr }`. `statusCode`가 없는 예외는 500이고 메시지를 밖으로 내보내지 않는다
- 메시지 본문 상한 1MB(Fastify `bodyLimit`)
- `main.ts`: 환경변수를 읽어 `SessionManager`를 만들고 `start()` 후 듣는다. `SIGTERM`/`SIGINT`에 `manager.stop()` 후 종료. `adapters: { pi: piAdapter }`

- [ ] **Step 1: 실패하는 시험 작성**

```ts
test("토큰 없으면 401", ...);
test("세션 생성, 메시지 전송, 이력 조회", ...);
test("메시지 응답은 text 이벤트들 뒤에 done이 오는 SSE", ...);   // 응답 본문을 data: 줄로 파싱
test("오래 걸리는 요청에 ping 줄이 섞여 옴", ...);              // ping 주기를 주입 가능하게 하고 50ms로
test("NotOwnerError는 409와 ownerAddr", ...);
test("없는 세션은 404", ...);
test("이름에 %2e%2e 가 있으면 400", ...);                    // Review Focus 3
test("1MB 넘는 본문은 413", ...);
test("알 수 없는 예외는 500이고 메시지를 숨김", ...);
```

- [ ] **Step 2: 실패 확인**
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인**
- [ ] **Step 5: 커밋** `feat: agent-server internal http`

---

### Task 10: 인증키 저장소

**Files:**
- Create: `src/gateway/keys.ts`
- Test: `test/gateway/keys.test.ts`

**Interfaces:**
- Consumes: `readJson`, `writeJson`, `Caller`
- Produces:

```ts
export type KeyRecord = { id: string; hash: string; subject: string; profiles: string[]; admin: boolean; canWriteBaseSession: boolean; expiresAt?: string; createdAt: string };
export class KeyStore {
  constructor(file: string);   // <authDir>/keys.json
  issue(input: { subject: string; profiles: string[]; admin?: boolean; canWriteBaseSession?: boolean; expiresAt?: string }): Promise<{ id: string; key: string }>;
  verify(key: string, now?: Date): Promise<Caller | null>;
  list(): Promise<Omit<KeyRecord, "hash">[]>;
  revoke(id: string): Promise<boolean>;
}
```

- 키 형식: `ak_<id 8자>_<무작위 32바이트 base64url>`. 저장은 `sha256(key)`의 16진수. 키가 256비트 무작위이므로 느린 해시는 쓰지 않는다
- `verify`: `id`로 레코드를 찾고 해시를 `timingSafeEqual`로 비교한다. 만료됐으면 `null`
- `keys.json`이 깨져 있으면 `verify`는 예외를 던진다(관문은 503으로 답하고, 인증 없이 통과시키지 않는다)
- 파일은 매 `verify`마다 읽지 않는다. 수정 시각이 바뀌었을 때만 다시 읽는다(다른 관문이 발급한 키를 반영)

- [ ] **Step 1: 실패하는 시험 작성**

```ts
test("발급한 키는 검증됨", async () => { const { key } = await s.issue({ subject: "sysA", profiles: ["p1"] }); assert.deepEqual(await s.verify(key), { subject: "sysA", profiles: ["p1"], admin: false, canWriteBaseSession: false }); });
test("파일에 키 원문이 없음", async () => { const { key } = await s.issue(...); assert.equal((await readFile(f, "utf8")).includes(key), false); });
test("틀린 키는 null", ...);
test("형식이 다른 문자열은 null", ...);
test("만료된 키는 null", ...);
test("폐기한 키는 null", ...);
test("다른 KeyStore가 발급한 키도 검증됨", ...);     // 같은 파일을 보는 두 인스턴스
test("깨진 파일이면 verify가 예외", ...);
test("list에 hash가 없음", ...);
```

- [ ] **Step 2: 실패 확인**
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인**
- [ ] **Step 5: 커밋** `feat: api key store`

---

### Task 11: 관문 공개 API

**Files:**
- Create: `src/gateway/route.ts`, `src/gateway/http.ts`, `src/gateway/main.ts`
- Test: `test/gateway/http.test.ts` (실제 에이전트 서버 두 개를 임시 포트로 띄우고 `fake-pi.mjs` 사용)

**Interfaces:**
- Consumes: `KeyStore`, `paths`, `readLease`, `listProfiles`/`loadProfile`, `readJson`, `assertName`, `SessionMeta`, `Caller`
- Produces:
  - `pickServer(p, profile: string, id: string | null, exclude?: string[]): Promise<string | null>` — 세션 임대가 있으면 그 `addr`. 없으면 `servers/*.json` 중 `updatedAt`이 30초 이내이고 `active`가 가장 작은 서버의 `addr`. 없으면 `null`
  - `buildGateway(cfg: { nfsRoot: string; logRoot: string; internalToken: string; keys: KeyStore }): FastifyInstance`
- 인증: `Authorization: Bearer <키>` → `keys.verify`. 실패 401. `keys.verify` 예외는 503
- 공개 경로 (모두 `/v1` 아래):

| 요청 | 권한 | 동작 |
|---|---|---|
| `GET /profiles` | 인증 | 호출자의 `profiles` 중 실제로 있는 것: `[{ name, agent, model }]` |
| `GET /sessions?profile=&lot=` | 프로파일 권한 | `kind`가 `copy`/`plain`이면 `owner === subject`인 것만, `base`는 모두. 관리자는 전부 |
| `POST /sessions` 본문 `{ profile, lot?, base?, name? }` | 프로파일 권한. `base: true`는 `canWriteBaseSession` 필요하고 `lot` 필수 | 세션 생성 |
| `POST /sessions/:profile/:id/copy` | 프로파일 권한. 원본을 볼 수 있어야 함 | 복사 |
| `POST /sessions/:profile/:id/messages` 본문 `{ message, stream?, timeoutSec? }` | `base`는 `canWriteBaseSession`, 그 외는 소유자 | 전송. `stream`이면 SSE를 그대로 흘리고(ping 포함), 아니면 SSE를 끝까지 읽어 `{ text, structured? }` JSON으로, 오류 이벤트는 해당 상태 코드로 돌려준다 |
| `GET /sessions/:profile/:id/messages` | 볼 수 있는 세션 | 이력 |
| `POST /sessions/:profile/:id/abort` | 전송과 같음 | 중단 |
| `DELETE /sessions/:profile/:id` | 소유자 또는 관리자. `base`는 관리자만 | 삭제 |
| `POST /admin/keys`, `GET /admin/keys`, `DELETE /admin/keys/:id` | 관리자 | 키 발급·목록·폐기 |

- "볼 수 있는 세션": `base`이고 프로파일 권한이 있거나, `owner === subject`이거나, 관리자
- 권한 판단에 필요한 `SessionMeta`는 관문이 NFS의 `meta.json`을 직접 읽는다
- 전달: `pickServer`로 고른 서버에 `x-internal-token`, `x-caller-subject`를 붙여 `fetch`. 응답이 409이고 `ownerAddr`이 있으면 그 주소로 한 번 다시 보낸다. 503(상한)이거나 연결 실패면 그 서버를 `exclude`에 넣고 다른 서버로 최대 2번 더 시도한다. 모두 실패하면 503
- 호출자가 SSE 연결을 끊어도 에이전트 서버로의 요청은 취소하지 않고 끝까지 읽어 버린다(실행이 끝까지 기록되도록)
- 모든 요청을 한 줄로 기록: 시각, `subject`, 방법, 경로, 상태 코드, 걸린 시간. 메시지 본문은 기록하지 않는다
- `main.ts`: 환경변수로 듣는다. 부가 명령 `node src/gateway/main.ts issue-key --subject <이름> --profiles a,b [--admin] [--base]`는 키를 발급해 표준출력에 한 번 보여주고 끝낸다(최초 관리자 키 발급용)

- [ ] **Step 1: 실패하는 시험 작성**

```ts
test("키 없으면 401, 틀린 키도 401", ...);
test("keys.json이 깨지면 503", ...);
test("권한 없는 프로파일의 세션 생성은 403", ...);
test("프로파일 목록은 권한 있는 것만", ...);
test("세션 생성 → 메시지 → 이력", ...);
test("stream 요청은 SSE로 text와 done을 받음", ...);
test("stream이 아니면 JSON으로 text를 받고, 에이전트 오류는 502로 받음", ...);
test("base 생성은 canWriteBaseSession 없으면 403", ...);
test("base에 메시지 전송은 canWriteBaseSession 없으면 403, 복사와 이력 조회는 됨", ...);
test("남의 복사본은 목록에 없고 조회는 403", ...);
test("복사본은 만든 사람 소유이고 원본 이력을 담고 있음", ...);
test("세션을 잡은 서버가 아닌 쪽으로 가도 409를 따라가 성공", ...);     // Review Focus 2
test("상한이 찬 서버를 건너뛰고 다른 서버로 감", ...);
test("살아 있는 서버가 없으면 503", ...);
test("경로에 ..이 있으면 400", ...);                                      // Review Focus 3
test("SSE 도중 호출자가 끊어도 이력에 답이 남고 다음 요청이 처리됨", ...); // Review Focus 4
test("관리자가 아닌 키로 /admin/keys는 403", ...);
test("관리자가 발급한 키로 바로 호출 가능, 폐기 후 401", ...);
```

- [ ] **Step 2: 실패 확인**
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인**
- [ ] **Step 5: 커밋** `feat: gateway public api with key auth and routing`

---

### Task 12: 실제 Pi 계약 시험, 부하 시험, 실행 안내서

**Files:**
- Create: `test/fixtures/fake-model.mjs`, `test/contract/pi-contract.test.ts`, `tools/bench/load.mjs`, `docs/runbook.md`
- Modify: `tools/bench/bench-rpc.mjs` (메모리 조회를 Linux에서는 `/proc/<pid>/status`의 `VmRSS`로)

**Interfaces:**
- Consumes: `piAdapter`, `SessionManager`, 공개 API
- `fake-model.mjs`: `tools/bench/spike-fork-and-model.mjs`의 가짜 서버 부분을 `startFakeModel(): Promise<{ port, calls(), lastBody(), close() }>`로 옮긴다. 메시지에 `"__tool__"`이 있으면 `read` 도구 호출을 한 번 돌려주고 그다음 호출에는 글로 답한다
- 계약 시험은 환경변수 `PI_CLI`(Pi `cli.js` 경로)가 있을 때만 돌고, 없으면 건너뛴다. Pi 새 버전을 올리기 전에 이 시험을 그 버전의 `PI_CLI`로 돌린다(설계 문서 11장의 업데이트 절차 2번)

- 연결부와 경로 차단의 실제 Pi 시험은 Task 5와 6에 있다. 여기서는 서비스 전체를 실제 Pi로 한 번 관통한다

- [ ] **Step 1: 계약 시험 작성**

```ts
test("실제 Pi: 대화 두 번, 이력 4건", ...);
test("실제 Pi: 모델에 전달된 도구가 profile.tools와 같음", ...);          // lastBody().tools 이름 집합 === read,grep,find,ls
test("실제 Pi: 허용 경로 밖 read는 차단되고 그 결과가 모델에 전달됨", ...); // __tool__ 로 root 밖 경로를 읽게 함 → 다음 모델 요청 본문에 "path outside allowed roots"
test("실제 Pi: 허용 경로 안 read는 성공", ...);
test("실제 Pi: fork 복사본은 이력을 담고 원본은 불변", ...);
test("실제 Pi: 프로파일 agent 원본 폴더에 파일이 생기지 않음", ...);
test("실제 Pi: 세션 파일이 <세션 폴더>/<시각>_<id>.jsonl 로 생김", ...);
```

- [ ] **Step 2: `PI_CLI=<경로> npm test` 실행, 통과 확인.** 실패하는 항목은 Pi의 실제 동작과 계획의 가정이 다른 곳이다. 연결부(`pi-adapter.ts`, `path-guard.ts`)를 고치고, 고칠 수 없으면 멈추고 보고한다
- [ ] **Step 3: `tools/bench/load.mjs` 작성.** 인자 `--url --key --profile --sessions 50 --turns 5`. 세션 N개를 만들어 동시에 대화하고, 응답 시간의 중앙값·최댓값과 실패 수를 출력한다. 에이전트 서버 `GET /internal/health`의 `active` 최댓값도 출력한다
- [ ] **Step 4: 로컬에서 가짜 모델로 `--sessions 50` 실행, 실패 0 확인**
- [ ] **Step 5: `docs/runbook.md` 작성.** 내용: NFS 폴더 만들기, `runtime/pi/1.5.2`에 npm 설치, 프로파일 폴더 예시(`profile.json`, `agent/models.json`, `agent/SYSTEM.md`), 두 서비스의 환경변수와 실행 명령, 최초 관리자 키 발급, `curl` 예시 네 개(세션 생성, 메시지, 복사, 이력), 서버 추가 방법, 에이전트 서버는 `auth/`를 연결하지 않고 권한 낮은 전용 계정으로 실행할 것, Pi 업데이트 절차, 운영 서버에서 `bench-rpc.mjs`와 `load.mjs`로 재측정할 것
- [ ] **Step 6: `npm test && npm run typecheck` 통과 확인**
- [ ] **Step 7: 커밋** `test: real-pi contract tests, load script, runbook`

---

## 이 계획이 다루지 않는 설계 항목

| 설계 항목 | 다룰 단계 |
|---|---|
| SAML 로그인, `users.json`, 웹 채팅, 관리자 화면, `/admin/users`, `/admin/profiles` | 2단계 |
| MCP 접점 `/mcp` | 3단계 |
| `isolation: "container"` | 4단계 |
| 색인과 현황 요약 생성 | 5단계 (1단계는 `summary.md`가 있으면 붙이기만 한다) |
| 사내 메신저 | 6단계 |
| 운영 서버(Linux, NFS)에서의 임대 원자성과 성능 실측 | 1단계 배포 직후, `docs/runbook.md`의 절차로 |
