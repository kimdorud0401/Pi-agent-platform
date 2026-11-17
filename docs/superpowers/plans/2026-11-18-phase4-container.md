# 4단계: 컨테이너 격리 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `isolation: "container"` 프로파일의 세션을 docker/podman 컨테이너 안에서 돌려, 셸·쓰기 도구를 가진 에이전트가 자기 세션의 `pi/` 폴더 밖을 바꾸거나 다른 세션·`auth/`·서버 환경변수를 읽지 못하게 한다.

**Architecture:** Pi 실행 명령만 갈린다. `SessionManager.specFor`가 `StartSpec.container`(서버 설정 + 연결할 폴더 목록)를 채우면 `pi-adapter`가 `node cli.js …` 대신 `<runtime> run -i --rm … <image> node cli.js …`를 같은 `JsonlProcess`로 띄운다. 명령 조립·정리는 새 파일 `src/agent-server/container.ts`의 순수 함수와 작은 실행 함수 둘에 모은다. 새 세션의 Pi 파일은 격리 방식과 관계없이 `<세션 폴더>/pi/`로 옮겨, 컨테이너에는 그 폴더만 쓰기 가능하게 연결한다. 관문은 임대·409가 알려준 주소가 `servers/`에 살아 있는 서버일 때만 그리로 보낸다.

**Tech Stack:** TypeScript (Node ≥22.19, 실행 시 타입 제거, import는 `.ts` 확장자), Fastify 5, `node --test`. 새 의존성 없음. 개발·기본 시험은 Windows, 실제 런타임 시험은 WSL의 podman.

**Spec:** `docs/superpowers/specs/2026-11-18-phase4-container-design.md` (상위: `2026-11-17-agent-server-design.md` 5~7장)

## Global Constraints

- 기존 시험은 **단언을 고치지 않고** 계속 통과. 예외는 두 곳뿐: (1) `test/shared/profile.test.ts`의 "container는 아직 지원하지 않음" 시험(설계 6장이 뒤집음), (2) `test/agent-server/session-manager.test.ts` 219·231·377·414행의 `*.jsonl` **찾는 위치**(`p.sessionDir(...)` → 그 아래 `pi`). 확인하는 내용은 그대로 둔다
- account 프로파일의 실행 명령·환경·작업 폴더·허용 경로는 `--session-dir` 값 말고는 바뀌지 않는다
- 새 의존성 없음. `fake-pi.mjs`는 고치지 않는다
- 컨테이너에 넘어가는 환경변수는 `-e`로 적은 것뿐: `HOME=/tmp`와 `piEnv` 결과에서 `PATH`를 뺀 것. 런타임 클라이언트 프로세스(`docker`/`podman` 자체)는 서버 환경을 물려받는다(rootless podman의 `XDG_RUNTIME_DIR` 등)
- 연결은 모두 호스트와 같은 절대 경로. 세션 폴더 자체, `meta.json`, 임대 파일, `auth/`, `servers/`, 다른 세션은 연결하지 않는다
- 오류 문구(정확히): 422 `container runtime not configured`, 422 `session predates container isolation; copy it first`
- 컨테이너 이름 `agent-<sha256(서버ID) 16진 앞 8자>-<프로파일>-<sha256(세션ID) 16진 앞 8자>`, 이름표 `agent-server=<서버ID 해시8>`
- 프로파일별 이미지·네트워크 설정을 만들지 않는다. 설정은 에이전트 서버 환경변수 7개뿐(설계 3장 표)
- 실제 런타임 시험은 `CONTAINER_TEST_RUNTIME`·`CONTAINER_TEST_IMAGE`·`PI_CLI`가 모두 있고 Windows가 아닐 때만 돌고, 아니면 skip
- 커밋 메시지 끝에 지정된 두 줄(Co-Authored-By, Claude-Session)

## 설계 문서에서 풀어 정한 것

1. **`pi/` 배치와 기존 시험**: 설계 3장("새 세션은 격리 방식과 관계없이 `pi/`")이 8장("기존 시험 모두 통과")보다 구체적이므로 3장을 따른다. 위 4행의 위치만 고친다
2. **컨테이너 세션의 작업 폴더**: 세션 폴더는 연결되지 않으므로 lot이 없는 컨테이너 세션의 `cwd`와 허용 경로는 `<세션 폴더>/pi`다. account 세션은 지금처럼 세션 폴더
3. **`filesDir`**: `meta.filesDir === "pi"`일 때만 새 구조로 본다. 저장된 문자열을 경로에 그대로 붙이지 않는다
4. **설정 전달**: `ManagerConfig.container` → `specFor`가 `StartSpec.container`에 복사. `piAdapter` 상수와 그 시험은 그대로. 두 422는 `specFor`에서 던진다(기동과 복사 모두 지남)
5. **`containerArgs` 서명**: 설계의 `containerArgs(spec, cfg)`에 `env`, `command` 인자를 더한다(`pi-adapter` ↔ `container` 순환 import를 피하려고)
6. **Pi 런타임 폴더**: `cliPath`에 `node_modules`가 있으면 첫 `node_modules` 앞까지, 없으면 `cliPath`의 폴더. 운영 경로에서는 정확히 `runtime/<agent>/<version>`이 된다
7. **`CONTAINER_USER` 기본값**: `process.getuid()`가 없는 플랫폼(Windows)에서 값이 없으면 빠진 설정으로 센다
8. **lot 원본 로그 폴더가 없으면** 그 연결을 뺀다(podman은 없는 원본 경로에서 실패한다)
9. **같은 이름 충돌**: 기동 직전에 같은 이름을 `rm -f` 한다. 이름은 이 서버·이 세션 전용이고 이 서버가 임대를 쥔 채 프로세스가 없을 때만 기동하므로 안전하다
10. **강제 정지 순서**: 클라이언트에 SIGKILL → 종료 확인 → `rm -f` → 그 뒤에 `stop()`이 끝난다. `rm -f`는 20초 한도
11. **기동 시 정리 실패**(런타임 실행 불가 등)는 서버 기동 실패다. 컨테이너 설정이 빠진 서버는 정리를 건너뛰고 뜬다
12. **관문**: 임대 주소뿐 아니라 409의 `ownerAddr`도 같은 확인을 한다(임대 파일에서 온 값이다). 살아 있는 서버가 아니면 503 `session owner unavailable, retry later`
13. **복사 원본이 옛 구조**면 원본 세션 폴더가 읽기 전용으로 연결된다(복사 컨테이너는 대화를 돌리지 않고 끝난다)

## Review Focus

1. 런타임 클라이언트만 죽고 컨테이너가 남았거나 만들다 만 컨테이너가 있음 → 같은 세션의 다음 기동이 이름 충돌 없이 뜬다 (Task 3)
2. `CONTAINER_EXTRA_ARGS`·`CONTAINER_RUNTIME`의 JSON 오류, 숫자가 아닌 `CONTAINER_PIDS`, 실행되지 않는 런타임 → 조용히 무시하지 않고 기동 시 이유를 대고 실패 (Task 2·3)
3. 런타임이 응답하지 않아 `rm -f`가 멈춤 → `stop()`이 한도 안에 끝나 임대 반납·다른 세션이 막히지 않는다 (Task 2)
4. account였던 프로파일을 container로 바꾼 뒤의 기존 세션 → 422 안내, 복사본은 뜨고 대화가 이어진다 (Task 3)
5. lot 원본 로그 폴더가 아직 없는 lot의 컨테이너 세션 → 기동 성공 (Task 3)

---

### Task 1: Pi 파일을 `pi/` 아래로 — **작음 (Haiku)**

**Files:**
- Modify: `src/shared/types.ts`, `src/agent-server/session-manager.ts`(`create`, `specFor`, `doCopy`), `test/agent-server/session-manager.test.ts`

**Interfaces:**
- Produces: `SessionMeta`에 `filesDir?: "pi"`. `create()`와 `doCopy()`가 만드는 meta는 항상 `filesDir: "pi"`이고 `<세션 폴더>/pi`를 미리 만든다. `StartSpec.sessionDir`(Pi의 `--session-dir`)은 `meta.filesDir === "pi" ? <세션 폴더>/pi : <세션 폴더>`. `cwd`·`allowedRoots`는 그대로
- `doCopy`: 원본 `*.jsonl`은 원본 meta의 `filesDir`에 따라 `<원본>/pi` 또는 `<원본>`에서 찾는다

- [ ] **Step 1: 실패하는 시험 작성**(같은 파일에 추가)
  - `"새 세션의 Pi 파일은 pi/ 아래에 생기고 meta에 filesDir가 적힘"`: `create(plain())` → `filesDir === "pi"`; `send` 뒤 `<세션 폴더>/pi`에 `*.jsonl` 1개, 세션 폴더 바로 아래에는 `*.jsonl` 없음
  - `"filesDir 없는 기존 세션은 그대로 동작하고, 복사본은 새 구조"`: `meta.json`(`filesDir` 없음)과 `<세션 폴더>/1_<id>.jsonl`(`{"role":"user","content":"old"}` 한 줄)을 직접 써 넣고 `history` → `"old"` 포함; `send` 뒤 `*.jsonl`이 여전히 세션 폴더 바로 아래 1개이고 `pi/`는 없음; `copy` → 복사본 meta `filesDir === "pi"`, 복사본 `history`에 `"old"`, 파일은 복사본의 `pi/` 아래
- [ ] **Step 2:** `node --test test/agent-server/session-manager.test.ts` → 새 시험 실패 확인
- [ ] **Step 3: 구현** 후 219·231·377·414행의 찾는 폴더를 `path.join(p.sessionDir(...), "pi")`로 바꾼다(그 밖의 줄은 건드리지 않는다)
- [ ] **Step 4:** `npm test`, `npm run typecheck`
- [ ] **Step 5: 커밋** `feat(agent-server): keep Pi session files under pi/`

### Task 2: 컨테이너 명령 조립, 설정 읽기, 가짜 런타임, 강제 정지 훅 — **중간 (Sonnet)**

**Files:**
- Create: `src/agent-server/container.ts`, `test/fixtures/fake-runtime.mjs`, `test/agent-server/container.test.ts`
- Modify: `src/agent-server/adapter.ts`(`StartSpec`), `src/agent-server/jsonl-process.ts`, `test/agent-server/jsonl-process.test.ts`(추가만)

**Interfaces:**
- Produces (`src/agent-server/container.ts`):
```ts
export type Mount = { path: string; readOnly: boolean };
export type ContainerConfig = {
  runtime: string[];            // 명령 + 앞 인자
  image: string; network: string; user: string; memory: string; pids: number; extraArgs: string[];
  serverTag: string;            // hash8(서버ID)
};
export type ContainerSetup = ContainerConfig | { missing: string[] };
export const hash8: (s: string) => string;                                  // sha256 16진 앞 8자
export function parseContainerEnv(env: NodeJS.ProcessEnv, serverId: string): ContainerSetup; // 형식 오류는 Error를 던짐
export function containerName(cfg: ContainerConfig, profile: string, sessionId: string): string;
export function containerArgs(spec: StartSpec, cfg: ContainerConfig, env: Record<string, string>, command: string[]): string[];
export function removeContainer(cfg: ContainerConfig, name: string, timeoutMs?: number): Promise<void>; // 기본 20_000, 절대 reject하지 않음
export function cleanupContainers(cfg: ContainerConfig): Promise<number>;   // 지운 수. ps 실패는 reject
```
- `adapter.ts`: `StartSpec`에 `container?: { config: ContainerConfig; mounts: Mount[] }`(type import)
- `containerArgs` 결과(런타임 명령 뒤에 붙는 전부, 이 순서 그대로):
  `run -i --rm --name <이름> --label agent-server=<serverTag> --init --user <user> --network <network> --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges --memory <memory> --pids-limit <pids>` → `spec.container.mounts` 순서대로 `-v <path>:<path>` 또는 `-v <path>:<path>:ro` → `extraArgs` → `-w <spec.cwd> -e HOME=/tmp` → `env`의 각 항목 `-e K=V`(`PATH` 제외, 넣은 순서) → `<image>` → `command`
- `parseContainerEnv`: `CONTAINER_RUNTIME`·`CONTAINER_IMAGE`·`CONTAINER_NETWORK` 중 비어 있는 이름을 `missing`에. `CONTAINER_USER` 기본 `<getuid>:<getgid>`, `getuid`가 없고 값도 없으면 `missing`에 추가. `missing`이 있으면 `{ missing }`. 형식 검사는 `missing`과 관계없이 항상 하고 틀리면 변수 이름이 든 Error: `CONTAINER_RUNTIME`이 `[`로 시작하면 비어 있지 않은 문자열만 든 비어 있지 않은 JSON 배열, 아니면 `[값]`; `CONTAINER_USER` `/^\d+:\d+$/`; `CONTAINER_MEMORY` 기본 `1g`, `/^\d+[bkmg]?$/i`; `CONTAINER_PIDS` 기본 256, 1 이상 정수; `CONTAINER_EXTRA_ARGS` 기본 `[]`, 문자열만 든 JSON 배열
- `removeContainer`: `<runtime> rm -f <name>`을 stdio 없이 실행, 종료 코드 무시, `timeoutMs`가 지나면 그 프로세스를 죽이고 끝낸다. 런타임 프로세스의 환경은 `process.env`
- `cleanupContainers`: `<runtime> ps -aq --filter label=agent-server=<serverTag>`의 stdout 줄들을 `rm -f <줄들…>` 한 번으로 지운다. `ps`가 실행되지 않거나 0이 아닌 코드로 끝나면 `container runtime check failed: <stderr 끝 또는 오류 메시지>`로 reject
- `JsonlProcess` 생성자 `opts`에 `afterKill?: () => Promise<void>`: `stop()`의 유예가 지나 SIGKILL을 보낸 경우에만, 프로세스 종료를 확인한 뒤 한 번 부르고 끝나기를 기다린 다음 `stop()`이 끝난다(훅의 예외는 삼킨다). 동시에 부른 `stop()`도 모두 그 뒤에 끝난다. 유예 안에 스스로 끝나면 부르지 않는다
- `test/fixtures/fake-runtime.mjs`(Windows에서 동작, node 내장만): `node fake-runtime.mjs <상태 폴더> <런타임 인자…>`
  - 호출마다 `<상태 폴더>/calls.jsonl`에 런타임 인자 배열을 JSON 한 줄로 덧붙인다
  - `run`: 첫 `test-image` 인자를 이미지로 본다. 그 앞에서 `--name`, `--label`, `-w`, `-e K=V`만 읽는다. 이미지 뒤가 안쪽 명령이며 첫 단어가 `node`면 `process.execPath`로 바꿔 `cwd: -w 값`, `env: -e 쌍만`(자기 환경을 물려주지 않음), `stdio: "inherit"`으로 실행. `<상태 폴더>/<이름>.json`에 `{ pid, label }`을 쓰고, 안쪽이 끝나면 그 파일을 지우고 같은 코드로 끝난다
  - `rm -f <이름…>`: 상태 파일이 있으면 그 pid를 죽이고 파일을 지운다. 항상 0
  - `ps -aq --filter label=<값>`: 상태 파일 중 `label`이 `<값>`인 이름을 한 줄씩 출력

- [ ] **Step 1: 실패하는 시험 작성** — `test/agent-server/container.test.ts`. `cfg`는 손으로 만든 `ContainerConfig`(`runtime: ["docker"]`, `image: "img"`, `network: "agent-net"`, `user: "1000:1000"`, `memory: "1g"`, `pids: 256`, `extraArgs: []`, `serverTag: hash8("srv")`), `spec`은 `pi-adapter.test.ts`의 `mkSpec` 모양에 `container: { config: cfg, mounts }`
  - `"containerArgs: 전체 형태"`: mounts `[{path:"/rt",readOnly:true},{path:"/s/pi",readOnly:false}]`, env `{ A: "1", PATH: "/bin", B: "x y" }`, command `["node","/rt/cli.js","--mode","rpc"]`, `spec.cwd = "/s/pi"`, `extraArgs: ["--userns=keep-id"]` → 위 순서의 배열과 `deepEqual`(`-v /rt:/rt:ro`, `-v /s/pi:/s/pi`, `--userns=keep-id`, `-w /s/pi`, `-e HOME=/tmp`, `-e A=1`, `-e "B=x y"`, `img`, command). `PATH=`로 시작하는 인자 없음
  - `"containerArgs: 서버 환경변수는 들어가지 않음"`: `process.env.SECRET_X = "leak-me"` 뒤 `containerArgs(spec, cfg, piEnv(spec), [...])`를 이은 문자열에 `leak-me` 없음
  - `"이름과 이름표"`: `containerName(cfg, "p1", "abc")` === `` `agent-${hash8("srv")}-p1-${hash8("abc")}` ``, `hash8("srv")`는 `/^[0-9a-f]{8}$/`; 다른 서버ID면 이름·이름표가 다름
  - `"parseContainerEnv"`: 빈 env → `missing`에 `CONTAINER_RUNTIME`, `CONTAINER_IMAGE`, `CONTAINER_NETWORK` 포함; 셋 + `CONTAINER_USER: "5:6"` → `runtime: ["podman"]`, `memory: "1g"`, `pids: 256`, `extraArgs: []`, `serverTag: hash8(serverId)`; `CONTAINER_RUNTIME: '["node","/a b/f.mjs"]'` → 그 배열; 각각 던짐(메시지에 변수 이름): `CONTAINER_RUNTIME: "[1]"`·`"[]"`·`"[oops"`, `CONTAINER_EXTRA_ARGS: "--x"`·`"[1]"`, `CONTAINER_PIDS: "many"`·`"0"`, `CONTAINER_USER: "root"`, `CONTAINER_MEMORY: "lots"`
  - `"가짜 런타임으로 정리"`(`runtime: [process.execPath, FAKE_RUNTIME, 상태폴더]`, `image: "test-image"`): 가짜 런타임으로 `run --name a --label agent-server=<tag> test-image node -e "setInterval(()=>{},1000)"`와 다른 이름표의 `b`를 띄운 뒤 `cleanupContainers(cfg)` → 1, `a`의 pid는 죽고 `b`는 살아 있음, `calls.jsonl`에 `["ps","-aq","--filter","label=agent-server=<tag>"]`와 `["rm","-f","a"]`; `removeContainer(cfg, "없는이름")`은 resolve
  - `"런타임이 실행되지 않으면 cleanupContainers는 reject, removeContainer는 한도 안에 끝남"`: `runtime: ["no-such-runtime-xyz"]` → `cleanupContainers` reject `/container runtime check failed/`; `runtime: [process.execPath, "-e", "setInterval(()=>{},1000)"]`로 `removeContainer(cfg, "x", 300)` → 2초 안에 resolve
  - `jsonl-process.test.ts`에 추가 `"강제 종료 뒤에만 afterKill을 부르고 stop은 그 뒤에 끝남"`: 표준입력이 닫혀도 끝나지 않는 자식 + `afterKill`(100 ms 뒤 기록) → `Promise.all([p.stop(200), p.stop(200)])` 뒤 기록 1건; 정상 종료하는 자식의 `stop()`은 기록 0건
- [ ] **Step 2:** `node --test test/agent-server/container.test.ts test/agent-server/jsonl-process.test.ts` → 실패 확인
- [ ] **Step 3: 구현**
- [ ] **Step 4:** `npm test`, `npm run typecheck`
- [ ] **Step 5: 커밋** `feat(agent-server): container command builder, config parsing, kill hook`

### Task 3: 컨테이너로 세션 기동·복사·정지, 프로파일 검사 — **큼 (Sonnet, 검토 Opus)**

**Files:**
- Create: `test/agent-server/container-session.test.ts`
- Modify: `src/agent-server/pi-adapter.ts`(`spawnPi`), `src/agent-server/session-manager.ts`(`ManagerConfig`, `start`, `makeSpec`, `specFor`, `doCopy`), `src/agent-server/main.ts`, `src/shared/profile.ts`, `test/shared/profile.test.ts`

**Interfaces:**
- Consumes: Task 1의 `filesDir`, Task 2의 `container.ts` 전부와 `afterKill`
- `profile.ts`: "not supported yet" 거부를 없앤다. `isolation === "container"`면 기본 네 개 밖의 도구도 `allowShellWithoutContainer` 없이 허용(도구 이름 형식 검사는 그대로). 반환값의 `isolation`은 실제 값(지금은 `"account"` 고정)
- `ManagerConfig.container?: ContainerSetup`. `start()`: `LOCAL_RUN_DIR`를 비우기 전에, 설정이 온전하면 `cleanupContainers`(reject하면 `start()`도 reject)
- `makeSpec`: "shell tools and no container" 경고는 `isolation === "account"`일 때만
- `specFor`, `isolation === "container"`일 때(agent 폴더 복사보다 먼저 검사):
  1. `container`가 없거나 `missing`이 있으면 `cfg.log?.("container profile <프로파일>: missing <이름들 쉼표로>")`(설정 자체가 없으면 세 필수 이름) 후 422 `container runtime not configured`
  2. `meta.filesDir !== "pi"`면 422 `session predates container isolation; copy it first`
  3. `files = <세션 폴더>/pi`. `cwd = lot ? lotOut : files`. `allowedRoots = [cwd, files, <agentDir>/skills, (lot이면) lotLogs]`
  4. `container = { config, mounts }`, mounts 순서: Pi 런타임 폴더(ro, "풀어 정한 것" 6) → `guardPath`(ro) → `agentDir`(rw) → `files`(rw) → lot이면 `lotOut`(ro), `lotLogs`(ro, 폴더가 있을 때만)
- `doCopy`: 컨테이너 spec이면 `mounts`에 원본의 Pi 파일 폴더(ro)를 더한 뒤 `fork`
- `pi-adapter.ts` `spawnPi`(async가 됨): `spec.container`가 있으면 `name = containerName(config, spec.profile.name, spec.sessionId)` → `await removeContainer(config, name)` → `new JsonlProcess(config.runtime[0], [...config.runtime.slice(1), ...containerArgs(spec, config, piEnv(spec), ["node", spec.cliPath, ...piArgs(spec, extra)])], { cwd: process.cwd(), env: <process.env의 문자열 값>, afterKill: () => removeContainer(config, name) })`. 없으면 지금 그대로
- `main.ts`: `parseContainerEnv(env, env.ADVERTISE_ADDR!)`를 `fail`로 감싸 부르고 `container`로 넘긴다. `missing`이 있으면 기동 후 `app.log.info`로 `container profiles disabled: missing <이름들>` 한 줄

- [ ] **Step 1: 프로파일 시험 고치기** — `"isolation container는 1단계에서 422…"` 시험을 `"isolation container는 allowShellWithoutContainer 없이 셸 도구 허용"`으로 바꾼다: `p4`(`container`, `tools: ["bash"]`) 로드 성공, `isolation === "container"`, `tools` `["bash"]`; `p4b`(`container`, `["read"]`, `allowShellWithoutContainer: true`) 로드 성공; `{ ...ok, isolation: "container", tools: ["Bad Tool"] }`는 422; isolation을 안 적은 기존 프로파일은 `isolation === "account"`. account + bash 거부 시험(61~65행)은 그대로 둔다
- [ ] **Step 2: 실패하는 시험 작성** — `test/agent-server/container-session.test.ts`. `session-manager.test.ts`의 `setup`을 본뜬 도우미: 프로파일 `p1` = `{ agent:"pi", runtimeVersion:"1.5.2", model:"internal/fake", isolation:"container", tools:["read","bash"] }`, `adapters: { pi: piAdapter }`, `cliPathFor: () => FAKE_PI`, `container: { runtime: [process.execPath, FAKE_RUNTIME, 상태폴더], image: "test-image", network: "agent-net", user: "1000:1000", memory: "1g", pids: 256, extraArgs: [], serverTag: hash8(serverId) }`, `calls()`는 `calls.jsonl`을 읽은 배열, `runs()`는 그중 `run`으로 시작하는 것, `mount(c, p)`는 `-v` 값 중 `p:p` 또는 `p:p:ro`
  - `"기동과 메시지"`: `send "hi"` → `"echo: hi"`; `runs()` 1건이고 `--network agent-net`, `--name <containerName>`, `-w <세션>/pi`, `<세션>/pi`는 `:ro` 없이·`path-guard.ts`와 `FAKE_PI`의 폴더는 `:ro`로 연결, **세션 폴더 자체와 `auth`·`servers` 폴더를 가리키는 `-v`는 없음**, `PATH=` 인자 없음; `*.jsonl`이 `<세션>/pi`에 생김; `run` 바로 앞 호출이 `["rm","-f",<이름>]`(Review Focus 1)
  - `"서버 환경변수가 명령에 없음"`: `process.env.SECRET_Y = "leak-y"` 뒤 기동 → `JSON.stringify(calls())`에 `leak-y` 없음
  - `"복사"`: 기준 세션(lot `L1`)에 `send` 후 `copy` → 두 번째 `run`에 `--fork`와 `-v <원본>/pi:<원본>/pi:ro`; 복사본 `history`에 원본 메시지; 복사본에 `send` 뒤 원본 `*.jsonl` 해시 그대로
  - `"lot 세션은 산출물 폴더가 읽기 전용 작업 폴더, 로그 폴더는 있을 때만"`: lot `L1`(로그 폴더 없음) → `-w <lotOut>`, `-v <lotOut>:<lotOut>:ro`, `lotLogs` 연결 없음, 기동 성공; `lotLogs("L2")`를 만든 lot `L2` → `:ro`로 연결됨 (Review Focus 5)
  - `"중단"`: `send "__hang__"` 중 `abort` → send가 오류(`statusCode 502`)로 끝나고 다음 `send "next"`는 `"echo: next"`
  - `"임대를 잃으면 rm -f로 내림"`: `send` 뒤 `takeOver`(기존 시험의 도우미를 복사) → `activeCount === 0`이 되고 `calls()`의 `run` **뒤에** `["rm","-f",<이름>]`이 있으며 상태 파일의 pid가 죽어 있음
  - `"기동 시 남은 컨테이너 정리"`: Task 2 시험처럼 자기 이름표 `a`와 남의 이름표 `b`를 띄워 두고 `m.start()` → `a`만 죽음, `ps` 호출 기록 있음
  - `"런타임이 실행되지 않으면 start()가 실패"`: `runtime: ["no-such-runtime-xyz"]` → `start()` reject `/container runtime check failed/` (Review Focus 2)
  - `"설정이 없으면 422"`: `container` 없이, 그리고 `container: { missing: ["CONTAINER_IMAGE"] }`로 각각 `send` → `statusCode 422`, message `container runtime not configured`; 로그에 빠진 이름; `run` 호출 0건; 임대가 남지 않음(`readLease` null); `copy`도 422
  - `"옛 구조 세션은 422, 복사본은 동작"`: Task 1 시험처럼 `filesDir` 없는 세션을 직접 써 넣고 `send`·`history` → 422 `session predates container isolation; copy it first`; `copy` → 성공, 복사본 `history`에 `"old"`, 복사본 `send` 성공 (Review Focus 4)
  - `"account 프로파일은 런타임을 부르지 않음"`: 같은 `container` 설정에 isolation 없는 프로파일 `p2` → `send` 성공, `runs()` 0건, `*.jsonl`은 `<세션>/pi`
  - `"container 프로파일은 allowShell 경고를 내지 않음"`: `allowShellWithoutContainer: true`를 더한 container 프로파일로 `send` → `log` 0건
- [ ] **Step 3:** `node --test test/agent-server/container-session.test.ts test/shared/profile.test.ts` → 실패 확인
- [ ] **Step 4: 구현**
- [ ] **Step 5:** `npm test`, `npm run typecheck`. 회귀로 특히 본다: `test/agent-server/session-manager.test.ts` 전체(`M8:`, `I4:` 포함), `test/agent-server/pi-adapter.test.ts`, `test/contract/*`(`PI_CLI` 설정)
- [ ] **Step 6: 커밋** `feat(agent-server): run container-isolated profiles through docker/podman`

### Task 4: 관문의 전달 대상 확인 — **작음 (Haiku)**

**Files:**
- Modify: `src/gateway/route.ts`, `src/gateway/ops.ts`(`dispatch`의 409 분기), `test/gateway/http.test.ts`(추가만)

**Interfaces:**
- `route.ts`: `export async function liveServers(p): Promise<{ addr: string; active: number }[]>`(지금 `pickServer` 안의 읽기 + `FRESH_MS` 거르기, `serversDir`가 없으면 `[]`). `pickServer`는 임대 주소가 `liveServers`에 있을 때만(그리고 `exclude`에 없을 때만) 그 주소를 돌려주고, 아니면 지금의 "가장 한가한 서버" 경로
- `ops.ts` `dispatch`: 409의 `ownerAddr`가 `liveServers(p)`에 없으면 그 주소로 보내지 않고 `fail(503, OWNER_DOWN)`

- [ ] **Step 1: 실패하는 시험 작성**
  - `"pickServer: 임대 주소가 servers/에 없거나 오래됐으면 따르지 않음"`: `servers/`에 `h:2`(신선), `h:9`(60초 전), `h:3`(신선, active가 더 작음)을 쓰고 세션 셋의 폴더에 각각 `acquireLease(lease.json, "x", addr, 60_000)` — addr `"evil:1"` → `"h:3"`; addr `"h:9"` → `"h:3"`; addr `"h:2"` → `"h:2"`
  - `"임대와 409가 가리키는 주소가 등록된 서버가 아니면 그 주소로 보내지 않음"`: `mkEnv({ maxActive: [5] })`, 세션 생성, `B = await fakeAgent("409")`(announce하지 않음), `acquireLease(<세션>/lease.json, "evil", B.addr, 60_000)` 뒤 `POST …/messages` → 503 `{ error: "session owner unavailable, retry later" }`, `B.hits`가 늘지 않음
- [ ] **Step 2:** `node --test test/gateway/http.test.ts` → 새 시험 실패 확인
- [ ] **Step 3: 구현**
- [ ] **Step 4:** `npm test`, `npm run typecheck`
- [ ] **Step 5: 커밋** `fix(gateway): forward only to addresses registered in servers/`

### Task 5: 실제 런타임 계약 시험, 운영 안내서 — **중간 (Sonnet)**

**Files:**
- Create: `test/contract/container-pi.test.ts`
- Modify: `docs/runbook.md`

- [ ] **Step 1: 계약 시험** — skip 조건: `!process.env.CONTAINER_TEST_RUNTIME || !process.env.CONTAINER_TEST_IMAGE || !process.env.PI_CLI || process.platform === "win32"`. 설정은 `parseContainerEnv({ CONTAINER_RUNTIME: CONTAINER_TEST_RUNTIME, CONTAINER_IMAGE: CONTAINER_TEST_IMAGE, CONTAINER_NETWORK: process.env.CONTAINER_TEST_NETWORK ?? "host", CONTAINER_EXTRA_ARGS: process.env.CONTAINER_TEST_EXTRA_ARGS }, "srv")`로 만든다(가짜 모델이 호스트 127.0.0.1에 있어 기본이 `host`). 임시 폴더는 `process.env.CONTAINER_TEST_TMP ?? os.tmpdir()` 아래. `SessionManager` 직접 사용, `cliPathFor: () => process.env.PI_CLI!`, 프로파일은 `isolation: "container"`, `tools: ["read","bash"]`, `models.json`은 `service-pi.test.ts`와 같은 형태. 도우미 `sh(id, command)`: `model.queueToolCall("bash", { command })` → `send` → `path-guard-pi.test.ts`처럼 모델이 받은 tool 메시지 내용을 문자열로 반환
  - `pi/` 쓰기: `echo ok > <세션>/pi/w.txt; cat <세션>/pi/w.txt` → `ok` 포함, 호스트에 파일이 있고 소유 uid가 `process.getuid()`
  - `echo x >> <세션>/meta.json; touch <세션>/lease.json.99; echo rc=$?` → `rc=0` 아님, 호스트의 `meta.json` 해시 그대로, `lease.json.99` 없음
  - lot 세션: `touch <lotOut>/x; echo rc=$?` → `rc=0` 아님, 호스트에 없음
  - 다른 세션(안에 `marker-other.txt`)과 `auth/keys.json`을 만들어 두고 `ls -R <sessions 루트> <authDir> 2>&1; echo done` → 출력에 `marker-other.txt`, `keys.json` 없음
  - `process.env.CONTAINER_SECRET_PROBE = "s3cr3t-probe"` 뒤 `env` → `s3cr3t-probe` 없음, `PI_OFFLINE=1` 있음
  - 임대 상실: `takeOver` 뒤 10초 안에 `<runtime> ps -q --filter name=<containerName>` 출력이 빔
  - 네트워크 `none`인 두 번째 관리자: `send`가 60초 안에 오류로 끝남(매달리지 않음)
  - `stop()` 뒤 `<runtime> ps -aq --filter label=agent-server=<tag>` 출력이 빔
- [ ] **Step 2:** Windows에서 `npm test` → 이 파일은 skip, 나머지 통과. `npm run typecheck`
- [ ] **Step 3: WSL(podman)에서 실행하고 결과를 ledger에 적는다**(이 계획은 아래를 확인하지 못한 채 썼다. 다르면 코드를 고치고 "풀어 정한 것"에 덧붙인다):
  - `CONTAINER_TEST_RUNTIME=podman CONTAINER_TEST_IMAGE=<Node 22 이미지> PI_CLI=… node --test test/contract/container-pi.test.ts`
  - rootless podman에서 `CONTAINER_TEST_EXTRA_ARGS='["--userns=keep-id"]'` 없이는 `pi/` 쓰기·소유자 단언이 어떻게 되는지
  - `--tmpfs /tmp`와 `/tmp` 아래 폴더의 `-v` 연결이 함께 동작하는지(안 되면 `CONTAINER_TEST_TMP`를 `/tmp` 밖으로, 안내서에 `LOCAL_RUN_DIR`를 `/tmp` 밖에 두라고 적는다)
  - 없는 이름의 `rm -f` 종료 코드, `run --rm`이 컨테이너가 지워진 뒤에 돌아오는지, 컨테이너 생성 시간
- [ ] **Step 4: 운영 안내서** — `docs/runbook.md` 끝에 `## 13. 컨테이너 격리 (4단계)`. 4장의 에이전트 서버 표 아래에는 "컨테이너 설정은 13장" 한 줄만 더한다
  - 언제 쓰나: 셸·쓰기·수정 도구를 켜는 프로파일은 `"isolation": "container"`. `allowShellWithoutContainer`는 필요 없다. 프로파일에는 이미지·네트워크를 적지 않는다
  - 환경변수 표(설계 3장의 7개, 기본값 포함)와 `CONTAINER_RUNTIME`의 JSON 배열 형식. 형식이 틀리면 기동 실패, 필수 셋 중 하나라도 없으면 컨테이너 프로파일 세션이 422 `container runtime not configured`
  - **모든 에이전트 서버에 같은 컨테이너 설정**(422는 다른 서버로 재시도되지 않는다)
  - 이미지 요건: Node 22.19 이상의 `node`가 PATH에, 셸 도구용 `bash`와 필요한 명령들. Pi는 넣지 않는다(NFS 런타임 폴더를 읽기 전용으로 연결하므로 8장의 Pi 업데이트 절차가 그대로)
  - 연결되는 폴더와 권한(설계 3장 명령 형태를 표로), 연결되지 않는 것(`meta.json`, 임대 파일, 다른 세션, `auth/`, `servers/`). NFS 경로와 `LOCAL_RUN_DIR`가 런타임에서 보이는 호스트 경로여야 한다
  - 네트워크: 서버는 `--network <CONTAINER_NETWORK>`만 붙인다. 나가는 길 제한 예시 둘 — (1) `docker network create --internal agent-net` + 그 네트워크와 바깥 양쪽에 붙은 프록시 컨테이너가 모델 서버·MCP 주소만 통과, (2) 호스트 방화벽 `DOCKER-USER` 체인에 "agent-net 대역 → 모델 서버·MCP만 ACCEPT, 나머지 DROP" 규칙(명령 예시 포함). 모델 서버 주소(`models.json`의 `baseUrl`)는 컨테이너 안에서 닿는 주소여야 한다
  - rootless podman: `CONTAINER_EXTRA_ARGS='["--userns=keep-id"]'`, `CONTAINER_USER`는 서버 계정의 uid:gid. NFS에 쓰인 세션 파일의 소유자가 서버 계정과 같아야 한다
  - SELinux: NFS에는 `:z` 재표시가 되지 않는 경우가 많다. `CONTAINER_EXTRA_ARGS='["--security-opt","label=disable"]'` 또는 사내 정책에 맞는 표시
  - 정지와 정리: 임대 상실·중단 무시 때 `rm -f`, 서버 기동 때 자기 이름표(`agent-server=<서버ID 해시>`) 컨테이너 정리. 수동 확인 명령 `<runtime> ps -a --filter label=agent-server`
  - 기존 세션: 4단계 이전에 만든 세션은 컨테이너 프로파일에서 422 `session predates container isolation; copy it first` → 복사해서 쓴다
  - **접속 키 노출**: 컨테이너 안 에이전트는 자기 프로파일의 `models.json` 키를 셸로 읽을 수 있다. 프로파일마다 다른 키를 써서 피해 범위를 그 프로파일로 줄인다
  - 자원: `CONTAINER_MEMORY`·`CONTAINER_PIDS`. 9장 측정 항목에 "컨테이너 생성 시간, 세션당 추가 메모리"를 더한다
  - 아직 확인 못 한 것: 설계 10장의 네 항목 중 Step 3에서 확인되지 않은 것
- [ ] **Step 5:** `npm test`(PI_CLI 설정), `npm run typecheck`
- [ ] **Step 6: 커밋** `test(contract): container isolation against a real runtime; docs: phase 4 runbook`
