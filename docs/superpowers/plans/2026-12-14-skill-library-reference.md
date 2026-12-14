# 스킬 보관함 참조 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 프로파일에 배정한 스킬을 프로파일로 복사하지 않고 세션이 스킬 보관함에서 직접 읽게 하고(`--skill`, Pi 1.5 이상), 스킬 한도를 파일 2,000개·한 파일 20 MiB·합계 50 MiB로 올린다.

**Architecture:** 공용 함수(`src/shared/skill-library.ts`의 `readSkill`, `assignedSkills`, `withoutSkills`, `handSkills`)를 에이전트 서버의 세션 시작과 로그 구조화 서비스의 위키 세션이 함께 쓴다. 둘 다 배정된 이름의 사본을 실행 폴더로 복사하지 않고, 보관함의 폴더를 `--skill`과 읽기 폴더(컨테이너는 읽기 전용 마운트)로 넘긴다. Pi에는 `--no-skills`를 함께 넘겨 서버 계정의 홈에 있는 스킬이 실리지 않게 한다. 관문은 복사를 그만두고, 보관함에 넣는 스킬을 읽기 전용으로 만들며, 남은 사본을 스킬 저장 때 지운다.

**Tech Stack:** Node 22 이상(TypeScript 그대로 실행), Fastify, React 18 + Vite, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-14-skill-library-reference-design.md` (결정의 이유는 `docs/adr/0010-sessions-read-skills-from-the-skill-library.md`)

## Global Constraints

- 작업 폴더는 이 작업 트리(브랜치 `feat/skill-library-ref`)다. 기준 커밋은 main의 `47e6d2f`다.
- `--skill`과 사본 건너뛰기는 Pi 1.5 이상(`runtimeAtLeast15`)에만 적용한다. 그 아래 프로파일은 `agent/` 전체 복사, `--skill` 없음.
- 배정된 이름의 사본(`agent/skills/<이름>`)은 보관함의 스킬을 읽을 수 있든 없든 실행 폴더로 복사하지 않는다.
- 스킬 폴더는 읽기 폴더(`allowedRoots`)와 읽기 전용 마운트에만 넣는다. `fileWriteRoots`, `writeRoots`에는 넣지 않는다.
- 한도: 파일 2,000개, 한 파일 20 MiB(`20_971_520`), 합계 50 MiB(`52_428_800`), 경로 200자(그대로), 6단계 제한 없음. 스킬 올리기 본문 70 MiB(`73_400_320`). 확장 파일 10 MiB(`10_485_760`), 그 본문 15 MiB(`15_728_640`).
- 보관함에 넣는 스킬의 권한: 폴더 `0o555`, 파일 `0o444`, 스크립트 파일 `0o555`. 소유자만의 권한(`0o500`, `0o400`)을 쓰지 않는다(ACL 마스크).
- 스크립트 파일: 확장자가 `.sh`, `.bash`, `.py`, `.pl`, `.rb`, `.js`, `.mjs`, `.cjs`, `.ts`(대소문자 구분 없음)이거나 내용이 `#!`로 시작.
- 파일 이름 규칙과 올리기 요청 모양(`{files:[{path, content(base64)}]}`)은 바꾸지 않는다.
- 웹 화면(`web/`)과 앱 화면(`desktop/web/`)은 서로 코드를 가져다 쓰지 않는다. 같은 파일을 두 벌 똑같이 고친다(ADR 0006). 엔드포인트를 바꾸는 커밋에 두 화면과 시험을 함께 넣는다(`AGENTS.md`).
- Pi 1.5 이상의 세션은 늘 `--no-skills`를 받고, 스킬은 `--skill`로 넘긴 것만 싣는다: 실행 폴더의 `agent/skills`(손으로 넣은 것), 배정된 보관함 스킬, (Task 2의 결과에 따라) 프로파일의 `settings.json`이 정한 로컬 패키지의 스킬 뿌리. 자유 프로파일과 위키 세션도 같다. Pi 1.5 미만은 바꾸지 않는다(결정 14).
- 새 설정 값, 새 옵션을 만들지 않는다.
- 화면 문구, 오류 문구, 로그 문구는 설계 문서에 적힌 그대로 쓴다.
- 커밋 메시지는 저장소의 관례(`feat(gateway): …`, `docs: …`)를 따른다.

## Review Focus

1. **남은 사본이 있는데 보관함을 읽지 못할 때**: 세션은 그 스킬 없이 뜨고 로그가 한 줄 남는다. 사본으로 돌아가지 않는다. (Task 4)
2. **읽기 전용 스킬의 교체와 삭제**: 한 번 올린 스킬(폴더 `0o555`)을 다시 올리고, 지우고, 한 시간 넘은 `.old-` 폴더를 치우는 것이 Linux와 Windows에서 모두 된다. 지우다 실패해 폴더가 조용히 남지 않는다. (Task 10)
3. **배정을 뺄 때 남은 사본**: 사본을 지운 뒤에 `profile.json`을 쓴다. 지우지 못하면 `profile.json`이 그대로다. 뺀 스킬이 손으로 넣은 스킬처럼 되살아나지 않는다. (Task 9)
4. **손으로 넣은 스킬**: 배정되지 않은 이름의 `agent/skills/<x>`는 전처럼 복사되고 `/` 목록에 나오며, `--no-skills`를 넘긴 뒤에도 세션에 실린다. (Task 2, Task 4, Task 9)
5. **한도의 가장자리**: 20 MiB 파일 하나와 합계 50 MiB는 받고, 1바이트 넘으면 413이 아니라 400과 문구로 답한다. 깊이 7단계 이상의 경로를 받는다. 201자 경로는 400이다. (Task 8)
6. **앱의 기본 제공 패키지**: 자유 프로파일의 `settings.json`에 경로로 붙은 패키지(superpowers)의 스킬이 `--no-skills` 뒤에도 실린다. 서버 계정의 홈에 있는 스킬은 실리지 않는다. (Task 2, Task 4, Task 4B)
7. **Windows에서 쓰는 중인 스킬**: 스크립트가 스킬 폴더 안에서 도는 동안 그 스킬을 다시 올리면 500이 아니라 몇 초 뒤 409 `skill folder is in use; try again`이고, 보관함의 스킬은 그대로다. (Task 10)

---

### Task 1: 재는 스크립트와 "앞" 숫자

**Files:**
- Create: `tools/bench/skill-start.mjs`, `tools/bench/skill-upload-mem.mjs`
- Create: `docs/skill-library-cautions.md`("잰 값" 절만. 나머지는 Task 13)

**Interfaces:**
- Produces:
  - `node tools/bench/skill-start.mjs [--src <저장소 뿌리>] [--runs 5]`: JSON 한 줄 `{src, runs, ms: {none, ten, big}}`(각각 중앙값, 밀리초).
  - `node tools/bench/skill-upload-mem.mjs [--src <저장소 뿌리>] --mib <2|50>`: JSON 한 줄 `{src, mib, status, baseRssMiB, peakRssMiB}`.

- [ ] **Step 1: 준비.** `npm ci`, `npm --prefix desktop/web ci`, `npm run setup:pi`를 돌린다(이 작업 트리에는 `node_modules`가 없다). `npm test`와 `npm run typecheck`가 통과하는지 본다.

- [ ] **Step 2: `skill-start.mjs`를 쓴다.**
  - `--src`(기본은 이 저장소)의 `src/agent-server/session-start.ts`, `src/shared/profile.ts`, `src/shared/paths.ts`를 `import(pathToFileURL(...))`로 읽는다. 이 스크립트는 새 코드(`src/shared/skill-library.ts`)를 가져다 쓰지 않는다. `47e6d2f`에서도 돌아야 한다.
  - 임시 폴더에 프로파일 셋을 만든다. 모두 `{agent:"pi", runtimeVersion:"1.8.0", model:"internal/fake", skills:[…]}`.
    - `none`: 스킬 없음.
    - `ten`: 스킬 10개(각각 `SKILL.md`와 1 KiB 파일 4개).
    - `big`: 스킬 하나(`SKILL.md`와 10 MiB 파일 5개, 합계 50 MiB).
  - 스킬마다 **두 곳**에 같은 내용을 쓴다: `<nfs>/agent/skill-library/<이름>/`과 `<nfs>/agent/profiles/<프로파일>/agent/skills/<이름>/`(옛 관문이 남긴 모양).
  - `createSessionStart({nfsRoot, logRoot, localRunDir, extraPathRoots: [], cliPathFor: () => "x"})`의 `specFor(await loadProfile(p, 이름), meta)`를 `--runs`번 부르고(매번 새 세션 id와 세션 폴더) `performance.now()`로 잰다. 세션 준비는 `test/contract/extension-library-pi.test.ts`의 `setup`을 본뜬다.
  - 끝나면 임시 폴더를 지운다(읽기 전용 파일이 없으므로 `rm`으로 충분).

- [ ] **Step 3: `skill-upload-mem.mjs`를 쓴다.**
  - `--client <url> <key> <mib>`로 불리면 올리는 쪽이다: 합계가 정확히 `mib` MiB인 스킬(`SKILL.md`의 크기를 뺀 나머지를 파일로 채움. `--mib 2`이면 1 MiB 이하 파일들로, 그 밖에는 10 MiB 이하 파일들로)을 `PUT /v1/admin/skills/bench-skill`로 보내고 상태 코드를 출력한다.
  - 아니면 관문 쪽이다: `tools/bench/local-stack.mjs`처럼 `--src`의 `buildGateway`를 이 프로세스에 띄우고(에이전트 서버는 띄우지 않는다), `process.memoryUsage().rss`를 20ms마다 읽으며 자기 자신을 `--client`로 실행한다. 자식이 끝나면 기준값과 최댓값을 MiB로 낸다.

- [ ] **Step 4: 새 코드에서 한 번 돌려 스크립트가 도는지 본다.**

Run: `node tools/bench/skill-start.mjs --runs 3` 과 `node tools/bench/skill-upload-mem.mjs --mib 2`
Expected: JSON 한 줄씩. 둘째의 `status`는 200.

- [ ] **Step 5: `47e6d2f`에서 "앞" 숫자를 잰다.**

```bash
git worktree add ../skill-bench-base 47e6d2f
npm --prefix ../skill-bench-base ci
node tools/bench/skill-start.mjs --src ../skill-bench-base --runs 5
node tools/bench/skill-upload-mem.mjs --src ../skill-bench-base --mib 2    # SKILL.md를 포함한 합계가 2,097,152바이트 이하여야 한다(넘으면 400)
node tools/bench/skill-upload-mem.mjs --src ../skill-bench-base --mib 50   # 413이 나와야 한다: "앞"에서는 잴 수 없음
git worktree remove ../skill-bench-base
```

Expected: 첫 줄의 `ms.big`이 `ms.none`보다 뚜렷이 크다(50 MiB를 복사하므로). 셋째 줄의 `status`는 413.

- [ ] **Step 6: `docs/skill-library-cautions.md`를 만들고 "잰 값" 절에 표를 적는다.** 열은 경우(스킬 0개, 10개, 50 MiB 하나, 올리기 2 MiB, 올리기 50 MiB), 앞(`47e6d2f`), 뒤(빈칸. Task 12). 표 위에 조건을 적는다: 잰 날, 이 PC의 Windows 로컬 디스크(NFS 아님), Node 판, 실행 횟수, 50 MiB 올리기의 "앞"은 한도 때문에 잴 수 없음(413).

- [ ] **Step 7: Commit**

```bash
git add tools/bench/skill-start.mjs tools/bench/skill-upload-mem.mjs docs/skill-library-cautions.md
git commit -m "bench: skill start time and upload memory, with the numbers before the change"
```

---

### Task 2: 실제 Pi에서 `--skill`과 `--no-skills` 확인 (1.8.0과 1.5.0)

이 일이 실패하면 설계가 서지 않는다. 그래서 구현보다 먼저 한다.

**Files:**
- Create: `test/contract/skill-library-pi.test.ts`

**Interfaces:**
- Consumes: `piArgs(spec, extra)`의 `extra` 인자(지금도 있음). 이 시험은 `piArgs(spec, ["--no-skills", "--skill", dir, …])`로 인자를 만든다. Task 4 뒤에 `spec.skills`로 바꾼다.
- Pi를 띄울 때 환경에 `HOME`과 `USERPROFILE`을 임시 홈으로 덧씌운다(`{ ...piEnv(spec), HOME: home, USERPROFILE: home }`). 임시 홈에는 `.agents/skills/home-skill/SKILL.md`를 둔다.

- [ ] **Step 1: 시험을 쓴다.** `test/contract/extension-library-pi.test.ts`의 틀(`T = { skip: !process.env.PI_CLI, timeout: 60000 }`, 임시 폴더, `get_commands`로 명령 목록 읽기)을 본뜬다. 프로파일의 `runtimeVersion`은 `"1.5.0"`, `piContextFiles: false`, `piExtensions: false`, `piMcp: false`.

  | 시험 이름 | 차려 놓는 것 | 확인 |
  |---|---|---|
  | `실제 Pi: agentDir 밖의 --skill 폴더가 skill:<이름>으로 나온다` | 실행 폴더 밖 `lib/alpha/SKILL.md` | 명령 목록에 `skill:alpha`가 있고 설명이 보관함 것 |
  | `실제 Pi: 같은 이름이 agent/skills에도 있으면 그쪽을 쓴다(그래서 복사하지 않는다)` | 위에 더해 `agent/skills/alpha/SKILL.md`(설명이 다름) | 설명이 `agent/skills` 것 |
  | `실제 Pi: --skill 여러 개와 손으로 넣은 다른 이름이 함께 나온다` | `lib/alpha`, `lib/beta`, `agent/skills/local` | 셋 다 있음 |
  | `실제 Pi: 없는 폴더를 --skill로 받았을 때` | `--skill <없는 경로>`와 `lib/alpha` | Pi가 뜨는지, `skill:alpha`가 나오는지. **결과를 그대로 단정문으로 적는다**(뜬다면 뜬다고, 종료한다면 종료 코드를) |
  | `실제 Pi: 읽기 전용 스킬 폴더도 읽힌다` | `lib/alpha`를 파일 `0o444`, 폴더 `0o555`로 | `skill:alpha`가 있음. 끝에 권한을 되돌리고 지움 |
  | `실제 Pi: --no-skills가 없으면 홈의 스킬이 실린다(지금 동작)` | 임시 홈의 `home-skill`, `--no-skills` 없이 | `skill:home-skill`이 있음(1.8.0에서 확인된 사실) |
  | `실제 Pi: --no-skills면 홈, 작업 폴더, settings.json의 skills 배열에 둔 스킬이 실리지 않는다` | 임시 홈의 `home-skill`, 작업 폴더의 `.agents/skills/cwd-a`와 `.pi/skills/cwd-b`, `agent/settings.json`의 `skills: ["<밖의 폴더>"]`(스킬 `listed`), `--no-skills --skill lib/alpha` | `skill:alpha`만 있고 넷은 없음 |
  | `실제 Pi: --no-approve만으로 작업 폴더의 스킬이 실리지 않는다` | 작업 폴더의 `cwd-a`, `cwd-b`, `--no-skills` 없이 | 둘 다 없음. **결과를 그대로 적는다**(있다면 설계 문서의 표를 고침) |
  | `실제 Pi: --skill에 스킬 폴더들을 담은 폴더를 주면 그 아래를 찾는다` | `--no-skills --skill <agentDir>/skills`, 그 안에 `local-a`, `local-b` | 둘 다 있음. **결과를 그대로 적는다** |
  | `실제 Pi: settings.json의 로컬 패키지가 가져온 스킬과 --no-skills` | `agent/settings.json`의 `packages: ["<절대 경로>"]`, 그 패키지의 `skills/pkg-skill/SKILL.md`, `--no-skills` | `skill:pkg-skill`이 있는지. **결과를 그대로 적는다** |
  | `실제 Pi: 스킬을 부르면 기록에 보관함 경로가 남는다` | `lib/alpha`, 가짜 모델로 `/skill:alpha` 한 번(`test/contract/`의 다른 시험이 가짜 모델을 쓰는 방식) | 보낸 프롬프트의 `<skill location="…">`가 `lib/alpha/SKILL.md`의 경로. 어려우면 이 시험은 빼고 문서에 "추정"으로 남긴다 |

- [ ] **Step 2: 저장소의 기본 Pi(1.8.0)로 돌린다.**

Run: `node --import ./test/pi-cli-default.ts --test test/contract/skill-library-pi.test.ts`
Expected: 모두 PASS(건너뜀 없음). 앞의 셋과 "지금 동작" 시험은 이미 확인된 사실이므로 실패하면 시험이 틀린 것이다.

- [ ] **Step 3: Pi 1.5.0으로 돌린다.**

```bash
D=$(mktemp -d)
npm install --prefix "$D" --ignore-scripts --no-audit --no-fund @earendil-works/pi-coding-agent@1.5.0
PI_CLI="$D/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js" node --test test/contract/skill-library-pi.test.ts
```

Expected: 모두 PASS. `cli.js`의 위치가 1.5.0에서 다르면 그 패키지의 `package.json`의 `bin`에서 찾는다. 1.5.0이 레지스트리에 없으면 `npm view @earendil-works/pi-coding-agent versions --json`에서 가장 낮은 1.5.x를 쓰고 그 판을 커밋 메시지와 주의사항 문서에 적는다. 끝나면 `$D`를 지운다.

- [ ] **Step 4: 결과에 따라 갈린다.**
  - 1.5.0에서 앞의 세 시험과 `--no-skills` 시험이 통과: 계속한다.
  - 1.5.0이 `--no-skills`를 모른다: **멈추고 소유자에게 알린다**(결정 14를 어느 판부터 적용할지 다시 정해야 한다).
  - "폴더를 담은 폴더" 시험에서 아래를 찾지 않는다: 계속한다. Task 3의 `handSkills`가 폴더 하나 대신 그 아래의 `SKILL.md`가 든 폴더들을 돌려주게 한다(반환 타입을 `string[]`로).
  - "로컬 패키지" 시험에서 `skill:pkg-skill`이 **없다**: Task 4B를 한다. **있다**: Task 4B를 건너뛰고, 그 사실을 설계 문서의 "세션이 싣는 스킬의 범위" ③에 적는다.
  - `--no-approve`만으로는 작업 폴더의 스킬이 실린다: 계속한다(`--no-skills`가 끈다). 설계 문서의 표에서 "지금" 칸을 "실림"으로 고치고, 운영 안내서의 "바뀌는 동작"에 더한다.
  - 1.5.0에서 `--skill`을 모르거나, `agentDir` 밖의 폴더를 읽지 않거나, 여러 개를 받지 않는다: **여기서 멈추고 소유자에게 알린다.** 어느 판에서 무엇이 달랐는지와 Pi의 오류 출력을 붙인다. 판 기준을 새로 만들거나 복사로 되돌리는 것을 스스로 정하지 않는다(결정 1의 범위를 다시 정해야 한다).
  - "없는 폴더" 시험에서 Pi가 시작하지 못한다(어느 판이든): 계속한다. 설계 문서의 "오류와 가장자리"와 `docs/skill-library-cautions.md`에 "확인 직후 지워진 스킬은 그 세션의 시작을 실패시킨다"를 적는다(Task 13).

- [ ] **Step 5: Commit**

```bash
git add test/contract/skill-library-pi.test.ts
git commit -m "test(contract): Pi loads --skill folders outside the agent dir (1.8.0 and 1.5.0)"
```

커밋 메시지 본문에 1.5.0으로 돌린 날짜와 결과를 한 줄 적는다.

---

### Task 3: 공용 함수와 `Profile.skills`

**Files:**
- Create: `src/shared/skill-library.ts`
- Modify: `src/shared/profile.ts`(돌려주는 객체, 467~496행 근처)
- Test: `test/shared/skill-library.test.ts`(새 파일), `test/shared/profile.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // src/shared/profile.ts — Profile에 추가
  skills: string[]; // 스킬 보관함 이름. 없으면 []
  // src/shared/skill-library.ts
  export const skillNameOk: (n: unknown) => n is string; // ^[a-z0-9]+(-[a-z0-9]+)*$, 64자 이하
  export async function readSkill(lib: string, name: string): Promise<{ ok: true; path: string } | { ok: false; error: string }>;
  export const assignedSkills: (profile: Pick<Profile, "runtimeVersion" | "skills">) => string[]; // 1.5 미만이면 []
  export const withoutSkills: (agentDir: string, names: string[]) => (src: string) => boolean; // fs.cp의 filter
  export async function handSkills(agentDir: string): Promise<string | null>; // <agentDir>/skills가 진짜 폴더(lstat)이면 그 경로, 아니면 null
  ```
- `readSkill`의 오류 문구(설계 문서 "공용" 절 그대로): "스킬 이름이 규칙에 맞지 않습니다", "보관함에 없습니다", "보관함의 스킬이 폴더가 아닙니다(링크나 파일은 쓰지 않습니다)", "스킬 폴더를 읽지 못했습니다(<코드>)", "SKILL.md가 없습니다", "SKILL.md가 일반 파일이 아닙니다(링크는 쓰지 않습니다)", "SKILL.md를 읽지 못했습니다(<코드>)".

- [ ] **Step 1: 실패하는 시험을 쓴다.** `test/shared/extension-library.test.ts`의 틀(임시 폴더, 심볼릭 링크 권한이 없으면 건너뜀)을 본뜬다.

```ts
test("readSkill: 폴더와 SKILL.md가 있으면 그 폴더 경로", async () => {
  assert.deepEqual(await readSkill(lib, "good"), { ok: true, path: path.join(lib, "good") });
});
test("readSkill: 없음, 파일, 링크, SKILL.md 없음, SKILL.md가 폴더, 틀린 이름", async () => {
  assert.deepEqual(await readSkill(lib, "missing"), { ok: false, error: "보관함에 없습니다" });
  assert.deepEqual(await readSkill(lib, "a-file"), { ok: false, error: "보관함의 스킬이 폴더가 아닙니다(링크나 파일은 쓰지 않습니다)" });
  assert.deepEqual(await readSkill(lib, "a-link"), { ok: false, error: "보관함의 스킬이 폴더가 아닙니다(링크나 파일은 쓰지 않습니다)" }); // 정션으로 만든다
  assert.deepEqual(await readSkill(lib, "no-md"), { ok: false, error: "SKILL.md가 없습니다" });
  assert.deepEqual(await readSkill(lib, "md-dir"), { ok: false, error: "SKILL.md가 일반 파일이 아닙니다(링크는 쓰지 않습니다)" });
  assert.deepEqual(await readSkill(lib, "../x"), { ok: false, error: "스킬 이름이 규칙에 맞지 않습니다" });
});
test("assignedSkills: 1.5 이상만", () => {
  assert.deepEqual(assignedSkills({ runtimeVersion: "1.8.0", skills: ["a"] }), ["a"]);
  assert.deepEqual(assignedSkills({ runtimeVersion: "1.4.9", skills: ["a"] }), []);
});
test("withoutSkills: 배정된 이름의 폴더와 그 아래만 뺀다", () => {
  const f = withoutSkills(agentDir, ["a"]);
  assert.equal(f(path.join(agentDir, "skills", "a")), false);
  assert.equal(f(path.join(agentDir, "skills", "a", "x", "y.md")), false);
  assert.equal(f(path.join(agentDir, "skills", "ab")), true); // 이름이 앞부분만 같은 것은 복사
  assert.equal(f(path.join(agentDir, "skills", "local")), true);
  assert.equal(f(path.join(agentDir, "skills")), true);
  assert.equal(f(path.join(agentDir, "extensions", "a")), true);
  assert.equal(f(agentDir), true);
});
test("handSkills: 진짜 폴더일 때만 경로", async () => {
  assert.equal(await handSkills(withFolder), path.join(withFolder, "skills"));
  assert.equal(await handSkills(withoutFolder), null);
  assert.equal(await handSkills(skillsIsFile), null);
});
```

`test/shared/profile.test.ts`에 더한다: `skills: ["a", "b"]`인 `profile.json`을 읽으면 `profile.skills`가 `["a", "b"]`, 없으면 `[]`.

- [ ] **Step 2: 실패를 확인한다.**

Run: `node --test test/shared/skill-library.test.ts test/shared/profile.test.ts`
Expected: FAIL (모듈 없음, `skills`가 undefined)

- [ ] **Step 3: 구현한다.** `readSkill`은 `src/shared/extension-library.ts`의 `readExtension`과 같은 차례(`lstat`으로 폴더 확인, 그다음 안의 파일)로 쓴다. 폴더는 `opendir` 뒤 닫아서, `SKILL.md`는 `access(R_OK)`로 읽기를 확인한다. `withoutSkills`는 `path.relative(agentDir, src)`를 마디로 나눠 첫 마디가 `skills`이고 둘째 마디가 이름 목록에 있는지 본다(Windows에서 `cp`가 주는 경로 모양에 기대지 않는다). `profile.ts`는 돌려주는 객체에 `skills: (raw.skills ?? []) as string[]`을 더한다.

- [ ] **Step 4: 통과를 확인한다.**

Run: `node --test test/shared/skill-library.test.ts test/shared/profile.test.ts && npm run typecheck`
Expected: PASS. 타입 검사에서 `Profile`을 손으로 만드는 시험 도우미에 `skills`가 없다는 오류가 나면 그 도우미에 `skills: []`를 더한다.

- [ ] **Step 5: Commit**

```bash
git add src/shared/skill-library.ts src/shared/profile.ts test/shared
git commit -m "feat(shared): read a skill from the skill library; the parsed profile carries its skills"
```

---

### Task 4: 에이전트 서버가 보관함의 스킬을 넘긴다

**Files:**
- Modify: `src/agent-server/adapter.ts`(`StartSpec`), `src/agent-server/session-start.ts`(88행의 복사, 172~175행 뒤, 190행의 spec, 202행의 마운트), `src/agent-server/pi-adapter.ts`(`piArgs`)
- Test: `test/agent-server/session-start.test.ts`, `test/agent-server/pi-adapter.test.ts`, `test/contract/skill-library-pi.test.ts`

**Interfaces:**
- Consumes: Task 3의 `readSkill`, `assignedSkills`, `withoutSkills`, `Profile.skills`.
- Produces: `StartSpec.skills?: string[]`(`--skill`로 하나씩 넘어가는 절대 경로. 차례는 실행 폴더의 `agent/skills`(있으면), 배정된 보관함 스킬 폴더들. Pi 1.5 이상에서만 채움. `session-start.ts`와 `wiki.ts`만 채움). `piArgs`는 Pi 1.5 이상이면 `spec.skills`가 없어도 `--no-skills`를 넘긴다.
- 로그 문구: `profile <프로파일>: skill "<이름>" skipped: <readSkill의 error>`.

- [ ] **Step 1: 실패하는 시험을 쓴다.** `session-start.test.ts`의 확장 시험(387행 근처)과 같은 도우미를 쓴다. 보관함에 `s1`, `s2`(각각 `SKILL.md`)를 두고, 프로파일의 `agent/skills/`에 `s1`(남은 사본), `gone`(남은 사본), `local`(손으로 넣은 것)을 둔다. `profile.json`은 `runtimeVersion: "1.5.0"`, `skills: ["s1", "s2", "gone"]`.

```ts
test("skills: 배정된 스킬은 보관함 경로로, 사본은 복사하지 않고, 손으로 넣은 것은 복사", async () => {
  assert.deepEqual(spec.skills, [path.join(spec.agentDir, "skills"), path.join(p.skillLibrary, "s1"), path.join(p.skillLibrary, "s2")]);
  assert.deepEqual(logs.filter((l) => l.includes("skill")), ['profile p1: skill "gone" skipped: 보관함에 없습니다']);
  assert.equal(existsSync(path.join(spec.agentDir, "skills", "s1")), false);
  assert.equal(existsSync(path.join(spec.agentDir, "skills", "gone")), false); // Review Focus 1: 사본으로 돌아가지 않는다
  assert.equal(existsSync(path.join(spec.agentDir, "skills", "local", "SKILL.md")), true);
  for (const d of spec.skills!.slice(1)) { assert.ok(spec.allowedRoots.includes(d)); assert.ok(!spec.fileWriteRoots!.includes(d)); }
  assert.ok(!spec.allowedRoots.includes(p.skillLibrary)); // 보관함 전체는 열지 않는다
});
test("skills: Pi 1.5 미만은 전처럼 agent/ 전체를 복사하고 --skill이 없다", async () => {
  // runtimeVersion "1.4.0", skills ["s1"]
  assert.equal(spec.skills, undefined);
  assert.equal(existsSync(path.join(spec.agentDir, "skills", "s1", "SKILL.md")), true);
});
test("skills: 컨테이너 프로파일은 스킬 폴더를 하나씩 읽기 전용으로 마운트", async () => {
  for (const d of spec.skills!.filter((x) => x.startsWith(p.skillLibrary))) assert.deepEqual(spec.container!.mounts.find((m) => m.path === d), { path: d, readOnly: true });
  assert.equal(spec.container!.mounts.some((m) => m.path === p.skillLibrary), false);
});
test("skills: 자유 프로파일도 같은 spec.skills를 받는다", async () => { /* free: true → spec.skills가 같음 */ });
test("skills: 손으로 넣은 폴더가 없고 배정도 없으면 spec.skills가 없다", async () => { assert.equal(spec.skills, undefined); });
```

`pi-adapter.test.ts`에 더한다:

```ts
test("piArgs: spec.skills는 --skill로 하나씩, 확장의 -e 뒤에", () => {
  const a = piArgs({ ...spec, extensions: ["/e/x.ts"], skills: ["/lib/a", "/lib/b"] });
  assert.deepEqual(a.slice(-7), ["-e", "/e/x.ts", "--no-skills", "--skill", "/lib/a", "--skill", "/lib/b"]);
  assert.ok(!piArgs(spec).includes("--skill"));
});
test("piArgs: Pi 1.5 이상은 늘 --no-skills, 그 아래는 --no-skills도 --skill도 없다", () => {
  assert.ok(piArgs(spec).includes("--no-skills")); // spec.skills가 없어도
  assert.ok(piArgs({ ...spec, unconfined: true }).includes("--no-skills")); // 자유 프로파일
  const old = piArgs({ ...spec, profile: { ...spec.profile, runtimeVersion: "1.4.0" }, skills: ["/lib/a"] });
  assert.ok(!old.includes("--no-skills") && !old.includes("--skill"));
});
```

- [ ] **Step 2: 실패를 확인한다.**

Run: `node --test test/agent-server/session-start.test.ts test/agent-server/pi-adapter.test.ts`
Expected: 새 시험 FAIL

- [ ] **Step 3: 구현한다.**
  - `session-start.ts` 88행: `const skillNames = assignedSkills(profile);`을 그 앞에 두고 `cp(..., { recursive: true, force: true, filter: withoutSkills(profile.agentDir, skillNames) })`.
  - 확장을 읽는 반복문(172~175행) 다음에 같은 모양의 반복문으로 `skillDirs`를 모은다.
  - `allowedRoots.push(...skillDirs)`. Pi 1.5 이상이면 `const all = [...(hand ? [hand] : []), ...skillDirs]`(`hand = await handSkills(agentDir)`. 복사가 끝난 뒤에 부른다)를 만들어 `spec`에 `...(all.length ? { skills: all } : {})`.
  - 컨테이너: `extDirs` 마운트 다음 줄에 `mounts.push(...skillDirs.map((d) => ({ path: d, readOnly: true })))`.
  - `piArgs`: `...(spec.extensions ?? []).flatMap(...)` 다음에 `...(v15 ? ["--no-skills", ...(spec.skills ?? []).flatMap((s) => ["--skill", s])] : [])`.
  - `piArgs`의 결과를 통째로 단정하는 기존 시험(`pi-adapter.test.ts`, `test/contract/`)은 `--no-skills`가 더해진 만큼 고친다.
  - `StartSpec`을 손으로 만드는 곳을 찾는다: `grep -rn "allowedRoots:" src test tools extensions`. `session-start.ts`와 `wiki.ts` 말고 실제 Pi를 띄우면서 `agent/skills`의 스킬에 기대는 곳이 있으면(계약 시험의 `wiki-pi.test.ts`, `code-tool-pi.test.ts` 등) `skills: [path.join(agentDir, "skills")]`를 더한다. 없으면 없다고 커밋 메시지에 적는다.
  - `adapter.ts`의 `extensions` 줄 아래에 `skills?: string[]`과 한 줄 주석.

- [ ] **Step 4: 계약 시험을 새 길로 바꾼다.** `test/contract/skill-library-pi.test.ts`에서 `piArgs(spec, ["--skill", dir])`를, 보관함에 스킬을 두고 `createSessionStart(...).specFor`가 만든 spec의 `piArgs(spec)`로 바꾼다("없는 폴더" 시험만 `extra` 인자를 그대로 쓴다. "지금 동작"과 "`--no-approve`만으로" 시험은 `piArgs(spec)`에서 `--no-skills`를 걸러 낸 인자로 띄운다). 남은 사본이 프로파일에 있어도 보관함의 설명이 나오는 시험 하나를 더한다: `실제 Pi: 프로파일에 남은 사본이 있어도 보관함의 스킬이 쓰인다`. 결정 14의 끝에서 끝 시험도 하나 더한다: `실제 Pi: 세션은 배정된 스킬과 프로파일의 스킬만 싣는다`(임시 홈의 `home-skill`과 작업 폴더의 `cwd-a`는 없고, 손으로 넣은 `local`과 배정된 `s1`은 있음. 자유 프로파일(`free: true`, `allowFreeProfiles: true`)로 한 번 더).

- [ ] **Step 5: 통과를 확인한다.**

Run: `node --test test/agent-server/session-start.test.ts test/agent-server/pi-adapter.test.ts && npm run typecheck && npm run test:pi`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add src/agent-server test/agent-server test/contract/skill-library-pi.test.ts
git commit -m "feat(agent-server): sessions load only assigned and profile skills (--no-skills, --skill; Pi 1.5+)"
```

---

### Task 4B: 프로파일의 로컬 패키지가 가져온 스킬 (Task 2에서 `skill:pkg-skill`이 없었을 때만)

Task 2의 "로컬 패키지" 시험에서 스킬이 남았으면 이 일은 하지 않는다.

**Files:**
- Modify: `src/shared/skill-library.ts`, `src/gateway/skills.ts`(`packageSkills` 156~204행), `src/agent-server/session-start.ts`
- Test: `test/shared/skill-library.test.ts`, `test/gateway/commands.test.ts`(그대로 통과), `test/agent-server/session-start.test.ts`, `test/contract/skill-library-pi.test.ts`

**Interfaces:**
- Produces: `export async function packageSkillRoots(agentDir: string): Promise<{ package: string; roots: string[] }[]>`(`src/shared/skill-library.ts`). `packageSkills`의 앞부분(`settings.json` 읽기, 절대 경로의 로컬 패키지 고르기, `skills: []`와 `autoload: false` 건너뛰기, manifest의 `pi.skills`나 `skills/` 뿌리 고르기, 링크 없는 폴더 확인, 패키지 20개 한도)을 그대로 옮긴 것이다. `packageSkills`는 이 함수를 불러 뿌리를 훑는 뒷부분만 남긴다. 동작은 바뀌지 않는다.
- `spec.skills`의 끝에 패키지의 뿌리들이 붙는다(컨테이너 프로파일은 붙이지 않음. 지금도 패키지의 스킬이 없다). 경로 차단의 읽기 폴더에는 넣지 않는다(지금도 없다).

- [ ] **Step 1: 실패하는 시험을 쓴다.** `test/gateway/commands.test.ts` 32행의 시험이 차리는 패키지들로 `packageSkillRoots`가 같은 뿌리를 고르는지(문자열·객체·manifest·관례 폴더, 링크와 비로컬은 빠짐). `session-start.test.ts`: 프로파일의 `settings.json`에 로컬 패키지가 있으면 `spec.skills`의 끝에 그 뿌리가 있고, `isolation: "container"`이면 없다. 계약 시험: `specFor`가 만든 인자로 띄운 Pi에 `skill:pkg-skill`이 있다.
- [ ] **Step 2: 실패를 확인한다.** Run: `node --test test/shared/skill-library.test.ts test/agent-server/session-start.test.ts`
- [ ] **Step 3: 옮기고 잇는다.** 옮긴 뒤 `packageSkills`의 시험(`test/gateway/commands.test.ts`, `test/gateway/skills.test.ts`)이 고치지 않고 통과해야 한다. 위키 세션(`wiki.ts`)에는 붙이지 않는다(위키 실행은 확장과 패키지를 쓰지 않는 것이 기존 규칙).
- [ ] **Step 4: 통과를 확인한다.** Run: `npm test && npm run typecheck && npm run test:pi`
- [ ] **Step 5: 한계를 적어 둔다.** `npm:`·`git:` 패키지의 스킬은 `--no-skills` 뒤에 실리지 않는다. Task 13의 주의사항 문서 목록에 더한다.
- [ ] **Step 6: Commit** `git commit -m "feat(agent-server): skills of the profile's local packages are passed with --skill"`

---

### Task 5: 하위 에이전트의 자식 Pi에 `--no-skills`와 `--skill` 넘기기

**Files:**
- Modify: `extensions/subagent/gateway-args.ts`(`confinementArgs`), `extensions/subagent/README.md`("이 관문에서 바꾼 것")
- Test: `test/agent-server/subagent-args.test.ts`

**Interfaces:**
- Produces: `confinementArgs(parentArgv, env)`가 부모 인자에 `--no-skills`가 있으면 그것을, 그리고 `--skill <경로>` 쌍을 차례대로 끝에 더해 돌려준다(`--no-context-files`를 넘기는 것과 같은 방식). 이 파일은 아무것도 가져다 쓰지 않는다(그대로).

- [ ] **Step 1: 실패하는 시험을 쓴다.**

```ts
test("subagent: 자식 Pi는 부모의 --skill 경로를 그대로 받는다", () => {
  const a = confinementArgs(["--mode", "rpc", "--no-skills", "--skill", "/lib/a", "-e", "/g.ts", "--skill", "/lib/b"], { AGENT_ALLOWED_ROOTS: "/x", AGENT_GUARD_PATH: "/g.ts" });
  assert.deepEqual(a.slice(-5), ["--no-skills", "--skill", "/lib/a", "--skill", "/lib/b"]);
  assert.ok(!confinementArgs(["--mode", "rpc"], {}).includes("--no-skills")); // 부모가 받지 않았으면(Pi 1.5 미만) 자식도 받지 않는다
  assert.ok(!confinementArgs(["--skill"], {}).includes("--skill")); // 값이 없는 마지막 --skill은 버린다
});
```

- [ ] **Step 2: 실패를 확인한다.** Run: `node --test test/agent-server/subagent-args.test.ts` Expected: 새 시험 FAIL

- [ ] **Step 3: 구현한다.** `parentArgv`를 돌며 `--skill` 다음 값이 있으면 쌍을 모은다. README에 한 줄: 자식 Pi는 부모가 받은 `--no-skills`와 `--skill` 경로(손으로 넣은 스킬, 스킬 보관함의 배정된 스킬)를 그대로 받는다. 서버 계정의 홈에 있는 스킬은 자식에게도 실리지 않는다.

- [ ] **Step 4: 통과를 확인한다.** Run: `node --test test/agent-server/subagent-args.test.ts` Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add extensions/subagent test/agent-server/subagent-args.test.ts
git commit -m "feat(subagent): a child Pi gets the parent's --no-skills and --skill paths"
```

---

### Task 6: 로그 구조화 서비스의 위키 세션

**Files:**
- Modify: `src/log-structurer/wiki.ts`(256행의 복사, 260~264행의 spec)
- Test: `test/log-structurer/`에서 위키 세션의 spec을 보는 시험 파일(`service.test.ts`나 `wiki-category.test.ts` 가운데 `allowedRoots`를 단정하는 곳. 없으면 `adapter`를 가짜로 주고 받은 spec을 보는 시험을 `wiki-category.test.ts`에 더한다)

**Interfaces:**
- Consumes: Task 3의 세 함수, Task 4의 `StartSpec.skills`.
- 로그: `cfg.log({ profile: profileName, msg: 'skill "<이름>" skipped: <이유>' })`.

- [ ] **Step 1: 실패하는 시험을 쓴다.** 위키 프로파일(`runtimeVersion: "1.5.0"`, `skills: ["s1", "gone"]`), 보관함에 `s1`, 프로파일의 `agent/skills/`에 `s1` 사본과 `local`.

```ts
test("위키 세션: 배정된 스킬은 보관함에서 읽고 쓰기 폴더에는 없다", async () => {
  assert.deepEqual(spec.skills, [path.join(spec.agentDir, "skills"), path.join(p.skillLibrary, "s1")]);
  assert.ok(spec.allowedRoots.includes(path.join(p.skillLibrary, "s1")));
  assert.deepEqual(spec.writeRoots, [spec.cwd]);
  assert.equal(existsSync(path.join(spec.agentDir, "skills", "s1")), false);
  assert.equal(existsSync(path.join(spec.agentDir, "skills", "local")), true);
  assert.ok(logs.some((l) => l.msg === 'skill "gone" skipped: 보관함에 없습니다'));
});
```

- [ ] **Step 2: 실패를 확인한다.** Run: `node --test test/log-structurer/` Expected: 새 시험 FAIL

- [ ] **Step 3: 구현한다.** 256행의 `cp`에 `filter: withoutSkills(profile.agentDir, assignedSkills(profile))`. spec을 만들기 전에 이름마다 `readSkill`을 불러 경로를 모으고, `allowedRoots` 끝에 더하고, Task 4와 같은 차례(`handSkills(agentDir)`, 보관함 경로들)로 `skills`를 spec에 넣는다(Pi 1.5 이상일 때만). `piArgs`가 `--no-skills`를 넘기므로 위키 세션에도 홈의 스킬이 실리지 않는다. `run` 프로파일은 `...rest`로 `skills`를 이미 갖는다.

- [ ] **Step 4: 통과를 확인한다.** Run: `node --test test/log-structurer/ && npm run typecheck && npm run test:pi` Expected: PASS(`wiki-pi.test.ts` 포함)

- [ ] **Step 5: Commit**

```bash
git add src/log-structurer/wiki.ts test/log-structurer
git commit -m "feat(log-structurer): wiki sessions read assigned skills from the skill library"
```

---

### Task 7: 서버 경고 (에이전트 서버가 보관함을 읽지 못할 때)

**Files:**
- Modify: `src/agent-server/session-manager.ts`(`writeServer`, 169~180행), `src/gateway/route.ts`(`ServerInfo`), `src/gateway/admin.ts`(`GET /admin/servers`, 214~231행)
- Modify: `web/src/admin/server-warnings.ts`, `desktop/web/src/admin/server-warnings.ts`
- Test: `test/agent-server/session-manager.test.ts`, `test/gateway/http.test.ts`(497행의 `/v1/admin/servers` 시험), `test/web/server-warnings.test.ts`, `test/desktop-web/server-warnings.test.ts`

**Interfaces:**
- Produces:
  - 서버 파일(`servers/<id>.json`)의 `skillLibraryError?: string`: 보관함 폴더를 여는 데 실패한 오류 코드(`EACCES` 등). `ENOENT`와 성공이면 칸이 없다.
  - `GET /v1/admin/servers`의 살아 있는 서버 줄에 `skillLibraryError?: string`(`^[A-Z0-9_]{1,32}$`에 맞을 때만).
  - `ServerRow.skillLibraryError?: string`. 경고 문구: `` `${r.addr}: 스킬 보관함을 읽지 못합니다(${r.skillLibraryError}). 이 서버에서 시작하는 세션은 배정된 스킬 없이 뜹니다` ``
  - 에이전트 서버 로그(상태가 바뀔 때 한 번): `skill library is not readable by this server (<코드>): sessions start without their assigned skills`.

- [ ] **Step 1: 실패하는 시험을 쓴다.**

```ts
// test/web/server-warnings.test.ts 와 test/desktop-web/server-warnings.test.ts (같은 내용)
test("skill library unreadable on a live server", () => {
  assert.deepEqual(serverWarnings([{ addr: "a:1", active: 0, max: 10, ok: true, skillLibraryError: "EACCES" }]),
    ["a:1: 스킬 보관함을 읽지 못합니다(EACCES). 이 서버에서 시작하는 세션은 배정된 스킬 없이 뜹니다"]);
  assert.equal(serverWarnings([{ addr: "a:1", active: 0, max: null, ok: false, stale: true, updatedAt: "2026-12-14T00:00:00Z", skillLibraryError: "EACCES" }]).some((w) => w.includes("스킬 보관함")), false);
});
```

`test/gateway/http.test.ts`: 서버 파일에 `skillLibraryError: "EACCES"`를 적으면 그 줄에 그대로 나오고, `"<b>x</b>"`처럼 규칙에 안 맞는 값은 나오지 않는다.

`test/agent-server/session-manager.test.ts`: 보관함 폴더가 없으면 서버 파일에 칸이 없다. 보관함 자리에 **파일**을 두면(`opendir`이 `ENOTDIR`) 서버 파일에 `skillLibraryError: "ENOTDIR"`가 있고 로그가 한 번 남는다. 파일을 지우고 폴더를 만든 뒤 다음 쓰기에서 칸이 사라진다.

- [ ] **Step 2: 실패를 확인한다.**

Run: `node --test test/web/server-warnings.test.ts test/desktop-web/server-warnings.test.ts test/gateway/http.test.ts test/agent-server/session-manager.test.ts`
Expected: 새 시험 FAIL

- [ ] **Step 3: 구현한다.** `writeServer`에서 `writeJson` 앞에 `opendir(this.p.skillLibrary)` 뒤 닫기를 하고, 오류 코드(`ENOENT`는 없음으로)를 지난번 값과 비교해 바뀌었을 때만 로그를 남긴다. `admin.ts`는 `extra`에 한 항목을 더한다. `server-warnings.ts`는 반복문 안의 시계 줄 다음에 `if (!r.stale && r.skillLibraryError) out.push(...)`. 두 화면의 파일을 똑같이 고친다.

- [ ] **Step 4: 통과를 확인한다.** Run: 위 명령과 `npm run typecheck`, `diff web/src/admin/server-warnings.ts desktop/web/src/admin/server-warnings.ts`(차이 없음) Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/agent-server/session-manager.ts src/gateway/route.ts src/gateway/admin.ts web/src/admin/server-warnings.ts desktop/web/src/admin/server-warnings.ts test
git commit -m "feat: server warning when an agent server cannot read the skill library"
```

---

### Task 8: 스킬 한도 (2,000개, 20 MiB, 50 MiB, 깊이 제한 없음)

**Files:**
- Modify: `src/gateway/skills.ts`(13행의 상수, `checkSkillFiles` 59~88행, `readSkillDir` 218~229행, `PUT /admin/skills/:name`의 스키마와 `bodyLimit` 292~294행)
- Modify: `web/src/admin/skill-files.ts`, `desktop/web/src/admin/skill-files.ts`, `web/src/admin/Skills.tsx`, `desktop/web/src/admin/Skills.tsx`(크기 표시와 한도 안내 한 줄만. 응답 처리는 Task 9)
- Test: `test/gateway/skills.test.ts`(50행, 65행의 시험), `test/web/skill-files.test.ts`, `test/desktop-web/skill-files.test.ts`

**Interfaces:**
- Produces: `MAX_FILES = 2000`, `MAX_FILE = 20_971_520`, `MAX_TOTAL = 52_428_800`(서버와 두 화면에 같은 값). 서버 문구: `파일은 1~2000개여야 합니다`, `파일이 20MiB를 넘습니다: <경로>`, `합계가 50MiB를 넘습니다`. 화면 문구: `파일은 2000개까지입니다`, `파일이 20MiB를 넘습니다: <경로>`, `합계가 50MiB를 넘습니다`. `bodyLimit: 73_400_320`, `maxItems: MAX_FILES`.

- [ ] **Step 1: 실패하는 시험을 쓴다.** 크기 시험은 HTTP를 거치지 않고 `checkSkillFiles`를 바로 부른다(큰 본문을 여러 번 보내지 않게). base64 내용은 `"A".repeat(n)`으로 만든다(`n`은 4의 배수. 바이트 수는 `n / 4 * 3`).

```ts
const MiB = 1_048_576;
const b64 = (n: number) => "A".repeat(Math.floor(n / 3) * 4) + ["", "AA==", "AAA="][n % 3]; // n바이트짜리 올바른 base64
const md = { path: "SKILL.md", content: Buffer.from("---\nname: s\ndescription: d\n---\n").toString("base64") };
test("한도: 20MiB 파일은 받고 1바이트 넘으면 400", () => {
  assert.ok(checkSkillFiles("s", [md, { path: "a.bin", content: b64(20 * MiB) }]));
  assert.throws(() => checkSkillFiles("s", [md, { path: "a.bin", content: b64(20 * MiB + 1) }]), /파일이 20MiB를 넘습니다: a\.bin/);
});
test("한도: 합계 50MiB를 넘으면 400", () => {
  const f = (i: number) => ({ path: `f${i}.bin`, content: b64(18 * MiB) });
  assert.ok(checkSkillFiles("s", [md, f(1), f(2)]));
  assert.throws(() => checkSkillFiles("s", [md, f(1), f(2), f(3)]), /합계가 50MiB를 넘습니다/);
});
test("한도: 파일 2000개는 받고 2001개는 400", () => { /* 빈 파일 1999개 + SKILL.md, 그리고 하나 더 → /파일은 1~2000개여야 합니다/ */ });
test("경로: 깊이 제한이 없고 200자가 한도", () => {
  assert.ok(checkSkillFiles("s", [md, { path: "a/b/c/d/e/f/g/h/i/j.txt", content: "" }])); // 10단계
  assert.throws(() => checkSkillFiles("s", [md, { path: `${"a/".repeat(100)}b` /* 201자 */, content: "" }]), /경로가 올바르지 않습니다/);
});
```

  - 50행의 기존 시험에서 "깊이 7" 경우를 빼고 이름을 고친다. 65행의 기존 시험은 숫자를 새 한도로 바꾸고, 413은 `73_400_320`바이트를 넘는 본문 하나로 확인한다(이 시험 하나만 큰 본문을 보낸다).
  - `test/web/skill-files.test.ts`와 `test/desktop-web/skill-files.test.ts`(같은 내용): `toSkillPayload`가 7단계 경로를 받고, 201자 경로는 `쓸 수 없는 경로입니다: …`, 2001개는 `파일은 2000개까지입니다`, 20 MiB 넘는 파일은 `파일이 20MiB를 넘습니다: …`. 기존 "base64 왕복 (1MiB도 스택 오류 없이)"는 그대로 둔다.
  - 기본 스킬: `seedDefaultSkills`가 합계 50 MiB를 넘는 원본 폴더를 `default skill "<이름>" skipped: …` 경고와 함께 건너뛴다(희소 파일이 아니라 18 MiB 파일 셋).

- [ ] **Step 2: 실패를 확인한다.** Run: `node --test test/gateway/skills.test.ts test/web/skill-files.test.ts test/desktop-web/skill-files.test.ts` Expected: 새 시험 FAIL

- [ ] **Step 3: 구현한다.**
  - 상수를 바꾸고 68행(6단계 검사)을 지운다. 문구의 숫자는 상수에서 만든다(`${MAX_FILE / 1_048_576}MiB`).
  - `readSkillDir`: 읽기 전에 `lstat`의 크기를 `MAX_FILE`과 비교하고, 합계를 세어 `MAX_TOTAL`을 넘으면 `합계가 50MiB를 넘습니다`로 던진다(합계를 세는 값은 `acc`와 함께 넘긴다).
  - `bodyLimit`과 `maxItems`. 주석에 계산을 한 줄로 적는다(50 MiB는 base64로 69.9 MB, 경로와 JSON 0.5 MB).
  - `skill-files.ts`(두 벌): 상수, `segs.length > 6`을 `path.length > 200`으로, 문구.
  - `Skills.tsx`(두 벌): `kb`를 1 MiB부터 `MB`(소수 한 자리)로 보이게 고치고, 올리기 카드의 `<h3>` 아래에 `<p className="muted">파일 2,000개, 한 파일 20 MiB, 합계 50 MiB까지 올릴 수 있습니다. 스킬은 세션에서 읽기 전용입니다.</p>`.

- [ ] **Step 4: 통과를 확인한다.**

Run: `node --test test/gateway/skills.test.ts test/web/skill-files.test.ts test/desktop-web/skill-files.test.ts && npm run typecheck && for f in skill-files.ts Skills.tsx; do diff web/src/admin/$f desktop/web/src/admin/$f; done`
Expected: PASS, 차이 없음

- [ ] **Step 5: Commit**

```bash
git add src/gateway/skills.ts web/src/admin desktop/web/src/admin test
git commit -m "feat(gateway): skill limits of 2000 files, 20 MiB a file, 50 MiB in all; no depth limit"
```

---

### Task 9: 관문이 복사를 그만둔다 (배정, 다시 올리기, `/` 목록)

**Files:**
- Modify: `src/gateway/skills.ts`(`syncProfileSkills`·`undoSkills` 삭제 108~141행, `PUT /admin/skills/:name` 303~308행, `PUT /admin/profiles/:name/skills` 322~350행, 9행의 import), `src/gateway/commands.ts`(27~38행)
- Modify: `web/src/admin/Skills.tsx`, `web/src/admin/ProfileSkills.tsx`, `web/src/admin/gate.ts`와 `desktop/web/src/admin/`의 같은 세 파일
- Test: `test/gateway/skills.test.ts`(91, 114, 126, 158, 172행의 시험), `test/gateway/commands.test.ts`, `test/web/gate.test.ts`·`test/desktop-web/gate.test.ts`(동작은 그대로. 통과만 확인)

**Interfaces:**
- Produces:
  - `skills.ts`의 `async function rmTree(dir: string): Promise<void>`. `lstat`으로 보아 없으면 지나가고, 진짜 폴더가 아니면(링크, 파일) `rm(dir, { force: true })`만 한다(링크가 가리키는 곳은 건드리지 않음). 폴더이면 그 아래의 폴더들에 `0o755`를 준 뒤 `rm(dir, { recursive: true, force: true })`. `rm`의 오류는 던진다. Task 10이 보관함에도 쓴다.
  - `PUT /v1/admin/skills/<이름>`의 응답: `{ ok: true, created: boolean }`.
  - `PUT /v1/admin/profiles/<프로파일>/skills`: 요청·응답 모양 그대로. 순서는 설계 문서 "배정 저장"의 1~5.
  - `skills.ts`의 `async function dropSkillCopies(dir: string, names: string[]): Promise<void>`(`agent/skills/<이름>`을 `rmTree`로 지움. 이름은 `okName`으로 다시 검사).
  - `GET /v1/profiles/<프로파일>/commands`: 모양 그대로.

- [ ] **Step 1: 실패하는 시험을 쓴다.** 기존 시험을 다음으로 바꾼다.

```ts
test("프로파일 선택: 복사하지 않고 profile.json에 이름만 적는다", async () => {
  // s1을 배정
  assert.deepEqual(pj().skills, ["s1"]);
  assert.equal(existsSync(path.join(dir, "agent", "skills", "s1")), false);
});
test("프로파일 선택: 손으로 둔 같은 이름의 폴더가 있으면 새 배정은 409, 폴더는 그대로", async () => {
  // agent/skills/s1 을 손으로 만들고 s1을 배정 → 409 "agent/skills/s1 already exists and is not from the library"
});
test("프로파일 선택: 남은 사본은 저장할 때 지워지고(바뀐 것이 없어도), 손으로 둔 다른 폴더는 남는다", async () => {
  // profile.json skills ["s1","s2"], agent/skills 에 s1, s2(남은 사본), local(손으로 둔 것)
  // ["s1"]로 저장 → s1, s2 폴더 없음, local 있음, pj().skills 는 ["s1"]
  // ["s1"]로 한 번 더 저장(바뀐 것 없음) → 200
});
test("프로파일 선택: 남은 사본을 지우지 못하면 profile.json은 그대로다", async () => {
  // 지우기가 실패하는 모양을 만든다: POSIX는 agent/skills 를 0o555로(끝에 되돌림), Windows는 건너뜀(t.skip)
  // []로 저장 → 5xx, pj().skills 는 여전히 ["s1"]
});
test("프로파일 선택: 읽기 전용인 남은 사본(폴더 0o555)도 지워진다", async () => { /* 옛 관문으로 되돌렸다가 다시 올린 경우 */ });
test("프로파일 선택: 남은 사본 자리가 링크이면 링크만 지우고 가리키는 폴더는 그대로다", async (t) => {
  // agent/skills/s1 을 밖의 폴더로 가는 정션으로 만든다(prev에 s1) → 저장 뒤 링크 없음, 밖의 폴더와 그 안의 파일은 있음
});
test("서로 다른 선택 두 개를 동시에 저장하면 하나만 성공한다", async () => { /* 409 'profile skills changed meanwhile; save again' — 그대로 */ });
test("다시 올려도 프로파일은 건드리지 않고 응답은 {ok, created}", async () => {
  assert.deepEqual(r.json, { ok: true, created: false });
});
```

  - 158행의 "I1: 복사 도중 실패하면…"은 복사가 없으므로 지운다. 172행의 "I2"는 그대로 통과해야 한다(잘못된 이름은 파일시스템에 닿지 않는다).
  - `test/gateway/commands.test.ts`에 더한다:

```ts
test("명령 목록: 배정된 스킬은 보관함에서 읽고, 같은 이름의 남은 사본은 쓰지 않으며, 손으로 둔 스킬은 그대로 나온다", async () => {
  // 보관함 s1(description "from library"), 프로파일 agent/skills/s1(description "old copy")와 local, profile.json skills ["s1", "gone"]
  assert.deepEqual(skills, [{ name: "skill:local", description: "…", kind: "skill" }, { name: "skill:s1", description: "from library", kind: "skill" }]);
});
test("명령 목록: 배정된 스킬과 이름이 같은 패키지의 스킬은 한 번만 나온다", async () => { /* settings.json의 로컬 패키지에 s1 → skill:s1 은 하나이고 설명은 보관함 것 */ });
```

- [ ] **Step 2: 실패를 확인한다.** Run: `node --test test/gateway/skills.test.ts test/gateway/commands.test.ts` Expected: 새 시험 FAIL

- [ ] **Step 3: 관문을 구현한다.**
  - 올리기 경로: `profilesUsing`·`fanOut` 줄을 지우고 `return { ok: true, created: !had }`. 쓰지 않게 된 import(`cp`, `fanOut`)를 지운다. `fanOut`을 다른 곳이 쓰면 `profile-refs.ts`에 그대로 둔다.
  - 배정 경로: 설계 문서의 1~5 차례. 4번은 `dropSkillCopies(dir, prev)`이고 잠금 밖에서 한다(지금의 복사 자리). 되돌리기(`undoSkills`)는 필요 없다.
  - `commands.ts`: `validNames(pj.skills)`를 배정된 이름으로 쓴다. `agent/skills/`를 도는 반복문에서 그 이름은 건너뛰고, 배정된 이름마다 `join(p.skillLibrary, n, "SKILL.md")`를 같은 방식(`lstat`이 일반 파일, `parseSkillMd`가 `ok`이고 `name`이 `n`)으로 읽는다. 읽은 이름은 `own`에 넣는다(패키지의 같은 이름이 두 번 나오지 않게). 스킬 항목을 이름순으로 정렬해 프롬프트 다음에 넣는다.

- [ ] **Step 4: 두 화면을 고친다**(같은 내용을 두 벌).
  - `Skills.tsx`: `PutResult`를 `{ ok: true; created: boolean }`로. 올린 뒤: `setMsg(x.created ? `등록했습니다: ${r.name}` : `교체했습니다: ${r.name}. 배정한 프로파일에는 다음에 시작하는 세션부터 반영됩니다`)`. `failed` 분기를 지운다.
  - `ProfileSkills.tsx`: 파일 머리 주석("Library skills copied into…")을 "배정된 이름만 profile.json에 적는다"로. 안내 문단과 저장 문구를 설계 문서 "화면" 절의 문구로.
  - `gate.ts`: `saveLocked` 주석의 마지막 문장을 "Skills pass needDirty=false: saving unchanged removes copies an older gateway left in agent/skills."로.

- [ ] **Step 5: 통과를 확인한다.**

Run: `npm test && npm run typecheck && for f in Skills.tsx ProfileSkills.tsx gate.ts; do diff web/src/admin/$f desktop/web/src/admin/$f; done`
Expected: PASS, 차이 없음. `test/examples/*.test.ts`도 `npm test`에 들어 있다(예제는 고치지 않았으므로 그대로 통과해야 한다).

- [ ] **Step 6: Commit**

```bash
git add src/gateway/skills.ts src/gateway/commands.ts web/src/admin desktop/web/src/admin test
git commit -m "feat(gateway): assigned skills are no longer copied into the profile; leftover copies go on the next save"
```

---

### Task 10: 보관함의 스킬을 읽기 전용으로, 스크립트에 실행 권한

**Files:**
- Modify: `src/gateway/skills.ts`(`installSkill` 207~215행, `clean` 272~277행, `DELETE` 318행), `src/gateway/extension-library.ts`(69행의 `renameRetry`를 export)
- Test: `test/gateway/skills.test.ts`, 그리고 보관함에 스킬이 들어가는 임시 폴더를 지우는 모든 시험과 도구(Step 5)

이 일은 Task 9 뒤에 한다. 복사가 남아 있는 채로 스킬을 읽기 전용으로 만들면 옛 복사 코드가 Linux에서 사본을 지우지 못한다.

**Interfaces:**
- Consumes: Task 9의 `rmTree`, `extension-library.ts`의 `renameRetry(from, to)`(`EPERM`·`EBUSY`·`EACCES`면 0.25초 간격으로 20번).
- 쓰는 중이라 이름을 바꾸지 못하면(재시도 뒤에도 위의 세 오류) 409 `skill folder is in use; try again`. 올리기와 삭제 모두. **Windows에서만**(`process.platform === "win32"`) 409로 바꾸고, 다른 운영체제에서는 오류를 그대로 낸다(Linux의 `EACCES`는 권한 문제다).
- Produces(모두 `skills.ts` 안. `isScript`만 시험을 위해 export):
  ```ts
  export const isScript: (path: string, data: Buffer) => boolean;
  async function lockTree(root: string, files: { path: string; data: Buffer }[]): Promise<void>; // 파일 0o444(스크립트 0o555), 폴더 0o555(root 포함, 깊은 것부터)
  ```

- [ ] **Step 1: 실패하는 시험을 쓴다.**

```ts
const posix = process.platform !== "win32";
test("isScript: 확장자와 #!", () => {
  for (const n of ["a.sh", "A.PY", "x/y.mjs", "t.ts", "r.rb", "p.pl", "b.bash", "c.cjs", "j.js"]) assert.equal(isScript(n, Buffer.from("")), true, n);
  assert.equal(isScript("run", Buffer.from("#!/usr/bin/env python3\n")), true);
  for (const n of ["SKILL.md", "data.json", "a.sh.txt", "img.png"]) assert.equal(isScript(n, Buffer.from("x")), false, n);
});
test("올린 스킬은 읽기 전용이고 스크립트는 실행 권한이 있다", async () => {
  // SKILL.md, scripts/run.sh, data/a.json 을 올린 뒤
  await assert.rejects(writeFile(path.join(lib, "s", "SKILL.md"), "x"), /EACCES|EPERM/);
  if (posix) {
    assert.equal((await stat(path.join(lib, "s", "SKILL.md"))).mode & 0o777, 0o444);
    assert.equal((await stat(path.join(lib, "s", "scripts", "run.sh"))).mode & 0o777, 0o555);
    assert.equal((await stat(path.join(lib, "s", "scripts"))).mode & 0o777, 0o555);
    assert.equal((await stat(path.join(lib, "s"))).mode & 0o777, 0o555);
    await assert.rejects(writeFile(path.join(lib, "s", "new.txt"), "x"), /EACCES/); // Windows에서는 새 파일이 만들어진다(주의사항 문서)
  }
});
test("읽기 전용 스킬을 다시 올리면 교체되고 .incoming-·.old- 폴더가 남지 않는다", async () => {
  // 두 번 올린 뒤
  assert.deepEqual((await readdir(lib)).filter((e) => e.startsWith(".")), []);
  assert.equal(await readFile(path.join(lib, "s", "SKILL.md"), "utf8"), second);
});
test("읽기 전용 스킬을 지울 수 있다", async () => { /* DELETE → 204, 폴더 없음, .old- 폴더도 없음 */ });
test("쓰는 중인 스킬(Windows): 다시 올리기와 삭제는 409이고 스킬은 그대로다", { skip: posix }, async () => {
  // 스킬 폴더 안을 cwd로 하는 자식 프로세스(node -e "setTimeout(()=>{},30000)")를 띄워 둔다
  // PUT → 409 "skill folder is in use; try again", SKILL.md 는 옛 내용, .incoming- 폴더 없음
  // DELETE → 409, 폴더 있음. 자식을 끝낸 뒤 PUT → 200
  // 재시도 5초를 두 번 기다리므로 시험의 timeout을 30초로
});
test("한 시간 넘은 읽기 전용 .old- 폴더를 다음 올리기가 치운다", async () => {
  // 올린 스킬 폴더를 .old-<한 시간 전 밀리초>-x 로 이름을 바꿔 두고 다른 스킬을 올린다 → 그 폴더가 없다
});
test("기본 스킬도 읽기 전용으로 들어간다", async () => { /* seedDefaultSkills 뒤 SKILL.md에 쓰기 실패 */ });
```

  시험의 임시 폴더 정리는 `rm`만으로는 Linux에서 실패한다(Step 5).

- [ ] **Step 2: 실패를 확인한다.** Run: `node --test test/gateway/skills.test.ts` Expected: 새 시험 FAIL

- [ ] **Step 3: 구현한다.**
  - `installSkill`: 파일을 다 쓴 뒤 `lockTree(inc, files)`, 그다음 이름 바꾸기. 세 이름 바꾸기(옛 폴더 옮기기, 새 폴더 들이기, 되돌리기)를 `renameRetry`로 바꾼다. 실패 정리와 옛 폴더 지우기를 `rmTree`로 바꾼다. 옛 폴더를 지우지 못한 것은 지금처럼 삼키되(올리기는 성공) `clean`이 다음에 치운다.
  - 올리기 경로: `installSkill`이 `EPERM`·`EBUSY`·`EACCES`로 던지면 409 `skill folder is in use; try again`으로 바꾼다(기본 스킬 넣기는 지금처럼 경고 한 줄).
  - `clean`: `rm`을 `rmTree`로.
  - `DELETE`: 확장 보관함의 삭제(`extension-library.ts` 293행)처럼 먼저 `renameRetry(join(lib, name), join(lib, `.old-${Date.now()}-${randomUUID()}`))`, 그다음 `rmTree`(오류는 삼킴. `clean`이 다음에 치움). 이름 바꾸기가 위의 세 오류로 실패하면 409.

- [ ] **Step 4: 통과를 확인한다.** Run: `node --test test/gateway/skills.test.ts test/gateway/extension-library.test.ts && npm run typecheck` Expected: PASS.

- [ ] **Step 5: 읽기 전용 스킬이 든 임시 폴더를 지우는 곳을 모두 고친다.** 관문은 시작할 때마다 기본 스킬(`skills/code-review`)을 보관함에 넣으므로(`src/gateway/main.ts` 101행), `main.ts`를 띄우거나 스킬을 올리는 시험과 도구의 임시 폴더에는 읽기 전용 폴더가 생긴다. Linux에서는 `rm(…, { recursive: true })`가 그 폴더에서 실패한다.

Run: `grep -rln "seedDefaultSkills\|admin/skills\|gateway/main\|single-node" test tools desktop/lib | sort`

  나온 파일마다 임시 폴더를 지우는 곳을 본다. 보관함이 그 폴더 안에 있으면 지우기 전에 보관함의 폴더들에 쓰기 권한을 준다. 시험용 도우미 하나(`test/fixtures/rm-tree.ts`의 `rmTree(dir)`. `src/gateway/skills.ts`의 것과 같은 일)를 두고 그것으로 바꾼다. `tools/bench/skill-upload-mem.mjs`와 `tools/bench/local-stack.mjs`, `tools/single-node.mjs`가 임시 폴더를 지운다면 같은 처리를 한다. 데스크탑 앱이 사용자 데이터를 지우는 곳(`desktop/lib`)에서 보관함이 든 폴더를 지우면 그것도 본다(Windows에서는 지워지지만 Linux·macOS 판을 위해).

Run: `npm test`
Expected: PASS. **Linux에서도 한 번 돌린다**(CI나 WSL): 이 일의 시험과 위의 정리가 Linux에서만 드러난다. 돌리지 못했으면 Task 13에서 "확인하지 않은 것"에 남긴다.

- [ ] **Step 6: Commit**

```bash
git add src/gateway/skills.ts src/gateway/extension-library.ts test tools
git commit -m "feat(gateway): installed skills are read-only and script files are executable"
```

---

### Task 11: 확장 보관함의 파일 올리기 한도 10 MiB

**Files:**
- Modify: `src/gateway/extension-library.ts`(19행 `MAX_FILE`, 242행 `bodyLimit`, 250행 문구), `web/src/admin/extension-form.ts`, `desktop/web/src/admin/extension-form.ts`(4행, 28행)
- Test: `test/gateway/extension-library.test.ts`, `test/web/extension-form.test.ts`, `test/desktop-web/extension-form.test.ts`

**Interfaces:**
- Produces: `MAX_FILE = 10_485_760`(서버와 두 화면), `bodyLimit: 15_728_640`, 문구 `파일이 10MiB를 넘습니다`. npm 설치의 200 MiB는 건드리지 않는다.

- [ ] **Step 1: 시험을 고친다.** 기존 "1 MiB 파일과 413" 시험의 숫자를 바꾼다: 10 MiB 파일은 200, 10 MiB + 1바이트는 400 `파일이 10MiB를 넘습니다`, 15 MiB를 넘는 본문은 413. 화면 시험: 크기 `10_485_761`인 파일은 `파일이 10MiB를 넘습니다`, `10_485_760`은 통과.

- [ ] **Step 2: 실패를 확인한다.** Run: `node --test test/gateway/extension-library.test.ts test/web/extension-form.test.ts test/desktop-web/extension-form.test.ts` Expected: 고친 시험 FAIL

- [ ] **Step 3: 구현한다.** 상수 둘과 문구, `bodyLimit` 옆 주석(10 MiB는 base64로 13.98 MB).

- [ ] **Step 4: 통과를 확인한다.** Run: 위 명령과 `npm run typecheck`, `diff web/src/admin/extension-form.ts desktop/web/src/admin/extension-form.ts` Expected: PASS, 차이 없음

- [ ] **Step 5: Commit**

```bash
git add src/gateway/extension-library.ts web/src/admin/extension-form.ts desktop/web/src/admin/extension-form.ts test
git commit -m "feat(gateway): extension file upload limit is 10 MiB"
```

---

### Task 12: "뒤" 숫자

**Files:**
- Modify: `docs/skill-library-cautions.md`("잰 값" 표의 뒤 칸)

- [ ] **Step 1: 잰다.**

```bash
node tools/bench/skill-start.mjs --runs 5
node tools/bench/skill-upload-mem.mjs --mib 2
node tools/bench/skill-upload-mem.mjs --mib 50
```

Expected: `ms.big`이 `ms.none`과 비슷하다(50 MiB를 복사하지 않으므로). 그렇지 않으면 사본이 복사되고 있는 것이니 Task 4를 다시 본다. 50 MiB 올리기의 `status`는 200.

- [ ] **Step 2: 표의 뒤 칸을 채운다.** 50 MiB 올리기의 최대 메모리가 기준값보다 얼마나 큰지 한 문장으로 적는다. 관문의 메모리 한도(컨테이너, systemd)를 이 값보다 크게 두라는 안내를 붙인다.

- [ ] **Step 3: Commit**

```bash
git add docs/skill-library-cautions.md
git commit -m "docs: skill start time and upload memory after the change"
```

---

### Task 13: 주의사항 문서와 운영 안내서

**Files:**
- Modify: `docs/skill-library-cautions.md`, `docs/runbook.md`, `docs/ops-manual.html`

기준은 코드다. 문서에 적는 이름, 기본값, 오류 문구, 화면 문구는 최종 코드에서 찾아 대조한다.

- [ ] **Step 1: `docs/skill-library-cautions.md`를 채운다.** `docs/extension-library-cautions.md`의 틀(굵은 한 줄, *무슨 일*, *어떻게*)을 따른다. 절:
  - **읽기 전용의 한계**: 한 계정 설치(단일 노드 실행, 앱)에서는 실수로 쓰는 것만 막는다. 일부러 `chmod`하면 쓴다. Windows에서는 폴더에 새 파일을 만들 수 있다. 이 변경 전에 올린 스킬은 다시 올려야 읽기 전용이 된다. 컨테이너가 아닌 세션의 셸과 자유 프로파일은 파일 권한만이 막는다.
  - **스킬이 자기 폴더에 쓰면 실패한다**: 캐시, `__pycache__`, 결과 파일. 워크스페이스에 쓰게 고친다.
  - **쓰는 중에 바뀌는 스킬**(결정 10): 다시 올리면 도는 세션이 다음에 읽을 때 새 내용을 본다. 배정을 빼고 지우면 파일 없음을 만난다. 교체 중 잠깐 시작한 세션은 그 스킬 없이 뜬다. Task 2의 "없는 폴더" 결과를 여기에 적는다.
  - **섞인 판과 되돌리기**: 설계 문서 "기존 프로파일의 옮겨 가기"의 표 셋. 되돌리기 전 `chmod -R u+w`.
  - **남은 사본**: 스킬 저장 전까지 프로파일에 남는다. 배정된 이름과 같은 폴더를 손으로 넣으면 쓰이지 않고 다음 저장 때 지워진다.
  - **하위 에이전트**: 프로파일에 복사해 둔 옛 `extensions/subagent`는 자식에게 배정된 스킬을 넘기지 않는다. 다시 넣는다.
  - **큰 스킬 올리기**: 요청 하나, 관문 메모리(잰 값), 앞단 프록시의 본문 상한과 시간 제한.
  - **채팅 기록에 보관함 경로가 남는다**: `<skill location="<NFS>/agent/skill-library/<이름>/SKILL.md">`.
  - **홈의 스킬이 더는 실리지 않는다**(결정 14): 서버 계정의 `~/.agents/skills`와 프로파일 `settings.json`의 `skills` 배열에 둔 스킬은 Pi 1.5 이상 세션에 실리지 않는다. 쓰던 곳은 보관함에 올려 배정하거나 프로파일의 `agent/skills/`에 넣는다. Pi 1.5 미만 프로파일에는 홈의 스킬이 계속 실린다. Task 4B를 했으면 `npm:`·`git:` 패키지의 스킬이 실리지 않는다는 것도 적는다.
  - **Windows에서 쓰는 중인 스킬**: 스킬의 스크립트가 도는 동안(작업 폴더가 스킬 폴더 안) 또는 파일이 열려 있는 동안 다시 올리기와 삭제가 409 `skill folder is in use; try again`으로 끝난다. 그 세션의 일이 끝난 뒤 다시 한다.
  - **스킬 화면과 저장의 비용**: 목록과 스킬 저장은 스킬의 모든 파일을 조회한다. 파일 2,000개짜리 스킬이 많으면 공유 저장소에서 느려진다.
  - **잰 값**(Task 1, 12), **확인하지 않은 것**(설계 문서의 목록에서 구현 중에 확인한 것을 빼고, 새로 생긴 것을 더한다), **확인 기록**(Pi 1.5.0 계약 시험의 날짜와 결과, Linux에서 Task 10 시험을 돌렸는지).

- [ ] **Step 2: `docs/runbook.md`를 고친다.** 줄 번호는 `47e6d2f` 기준이다.

  | 곳 | 고칠 것 |
  |---|---|
  | 1장 7단계(258, 262행) | `skill-library`를 "관문만 쓰는 폴더"에서 빼고(여섯 개가 다섯 개), "스킬은 프로파일로 복사되므로…" 문장을 지운다 |
  | 1장 14단계(확장 보관함의 ACL) | 같은 명령을 `skill-library`에도 준다: `gw` 쓰기, `agent`와 구조화 계정 읽기, 기본 ACL. 구조화 계정이 `agent`와 다르면 그 계정도 적는다 |
  | 폴더 표(382행) | `skill-library/`의 읽는 쪽을 "관문, 에이전트 서버, 로그 구조화 서비스(읽기)"로 |
  | 3장 "참고: 스킬 보관함"(755~773행) | 복사하지 않고 세션이 직접 읽는다, 한도(761행), 본문 70 MiB와 응답 `{ok, created}`(773행), 읽기 전용과 스크립트 실행 권한의 규칙, 남은 사본과 스킬 저장(772행의 "새로 복사한 스킬을 되돌리고"를 지움), 채팅 기록의 경로(766행), 건너뛰기 로그 문구, 주의사항 문서로 가는 줄 |
  | 3장 "참고: 확장 보관함"(781, 786, 809행) | "스킬과 달리 복사하지 않습니다"를 "스킬과 같은 방식입니다"로, 1 MiB를 10 MiB로, 본문 2 MiB를 15 MiB로 |
  | 앞단 프록시(1872행 근처) | 스킬 올리기는 본문이 70 MiB까지다. nginx라면 `client_max_body_size 71m;`와 `proxy_read_timeout` |
  | 관리 화면 안내(1787, 1810행) | **스킬** 화면의 한도 안내와 문구, **스킬 저장**이 하는 일(남은 사본을 지움), **현황**의 서버 경고에 새 줄 |
  | 서버 경고를 설명하는 곳(`serverWarnings`의 문구가 적힌 표) | `<주소>: 스킬 보관함을 읽지 못합니다(<코드>)…`와 조치(14단계의 ACL) |
  | `GET /v1/admin/servers`를 설명하는 곳 | `skillLibraryError` |
  | 3장 스킬 보관함의 오류 | 올리기와 삭제의 409 `skill folder is in use; try again`(Windows에서 쓰는 중), 삭제가 먼저 `.old-`로 이름을 바꾼다는 것 |
  | 바뀌는 동작 | 3장 스킬 보관함 절에 한 문단: Pi 1.5 이상 세션은 배정된 스킬과 프로파일 폴더의 스킬만 싣는다. 서버 계정의 홈(`~/.agents/skills`)과 `settings.json`의 `skills` 배열에 둔 스킬은 실리지 않으므로 옮긴다. 올리기 전에 서버 계정의 홈에 스킬이 있는지 본다(`ls ~/.agents/skills`) |
  | 올리기(배포) 절차 | **새 절 "스킬 보관함 참조로 올리는 순서"**: ① 보관함에 `agent`와 구조화 계정의 읽기 ACL ② 에이전트 서버와 로그 구조화 서비스를 새 코드로 ③ **현황**에 스킬 보관함 경고가 없는지(관문이 아직 옛 코드면 에이전트 서버 로그) ④ 관문. 반대 순서에서 일어나는 일과 되돌리기 전 `chmod -R u+w` |
  | 복구 절차(3097행), 백업 표(3131행) | 권한 다시 적용에서 `skill-library`를 확장 보관함 쪽으로 옮김 |
  | 위키 에이전트의 범위(3964행) | "스킬 사본"을 "손으로 넣은 스킬 사본과 배정된 스킬의 보관함 폴더"로 |
  | 잰 값 | 3장 스킬 보관함 절에 표를 옮기지 말고 주의사항 문서를 가리키는 한 줄 |

- [ ] **Step 3: `docs/ops-manual.html`을 고친다.** `스킬`로 찾아 나오는 곳(21곳)을 하나씩 보고 운영 안내서와 같은 내용으로 맞춘다: 권한 단계, 폴더 표, 한도, 6.3절의 프록시 본문 상한, 서버 경고, 올리는 순서.

- [ ] **Step 4: 대조한다.** 문서의 숫자와 문구를 코드에서 찾는다.

Run: `grep -n "2 MiB\|2MiB\|1 MiB까지\|50개, 합계\|6단계\|rewritten\|프로파일로 복사\|사본도 다시" docs/runbook.md docs/ops-manual.html`
Expected: 스킬 보관함과 확장 파일 올리기에 관한 옛 문장이 남아 있지 않다(다른 기능의 1 MiB는 그대로).

- [ ] **Step 5: Commit**

```bash
git add docs/skill-library-cautions.md docs/runbook.md docs/ops-manual.html
git commit -m "docs: skill library reference in the runbook and ops manual; cautions"
```

---

### Task 14: 나머지 문서

**Files:**
- Modify: `docs/guide-skills.md`, `docs/guide-extensions.md`, `docs/design-overview.html`, `docs/extension-library-cautions.md`, `docs/desktop-app-cautions.md`, `docs/free-profile-cautions.md`, `docs/profile-session-faq.md`, `desktop/web/docs/parity.md`, `docs/superpowers/specs/2026-12-06-extension-library-design.md`, `docs/superpowers/specs/2026-11-18-admin-pi15-design.md`, `docs/adr/0010-sessions-read-skills-from-the-skill-library.md`, `docs/superpowers/specs/2026-12-14-skill-library-reference-design.md`

- [ ] **Step 1: `docs/guide-skills.md`.** 2장(올리기: 한도, 읽기 전용), 3장(붙이기: 복사가 아니라 배정, 다음 세션부터), 5장(안 될 때: 에이전트 서버 로그의 `skill "<이름>" skipped`, **현황**의 경고), 6장(스크립트: 실행 권한이 자동으로 붙는 규칙, 스킬 폴더에 쓰지 못함, 결과는 워크스페이스에), 7장(알아 둘 것: 다시 올리면 도는 세션에도 보임), 8장(기본 스킬도 읽기 전용).
- [ ] **Step 2: `docs/guide-extensions.md`, `docs/extension-library-cautions.md`, `2026-12-06-extension-library-design.md`.** 파일 올리기 1 MiB를 10 MiB로, 본문 2 MiB를 15 MiB로, 문구 `파일이 10MiB를 넘습니다`. 확장 설계 문서의 "접근 방식" 1번("스킬과 같은 방식")에 스킬도 2026-12-14부터 참조라는 한 줄. 주의사항의 "스킬이 필요하면 스킬 보관함에 따로 올려…"는 그대로 맞다.
- [ ] **Step 3: `docs/design-overview.html`, `docs/profile-session-faq.md`, `desktop/web/docs/parity.md`.** 스킬이 프로파일로 복사된다고 적은 곳을 고친다. `profile-session-faq.md` 28행의 "프로파일 원본을 복사해 옵니다"에 "배정된 스킬은 복사하지 않고 보관함에서 읽습니다"를 더한다. `parity.md`의 스킬 절에 바뀐 문구와 "앱 창에서 확인하지 못함"을 적는다.
- [ ] **Step 4: `2026-11-18-admin-pi15-design.md`.** D-6 줄과 27행의 "프로파일 폴더에 복사" 문장 옆에 "스킬은 2026-12-14부터 복사하지 않는다. `2026-12-14-skill-library-reference-design.md`" 한 줄.
- [ ] **Step 5: ADR 0010.** Consequences에 한 줄: Windows에서는 폴더를 읽기 전용으로 만들 수 없어 있는 파일을 고치는 것만 막는다. 결정 14의 줄(세션은 배정된 스킬과 프로파일 폴더의 스킬만 싣는다)은 이미 들어 있다(`fb0014e`). 구현이 그 줄과 달라졌으면(Task 4B, 판 기준) 고친다. `docs/desktop-app-cautions.md`와 `docs/free-profile-cautions.md`에는 같은 내용을 그 문서의 틀로 한 항목씩 더한다(앱: PC의 홈에 둔 스킬이 앱의 세션에 실리지 않음, 기본 제공 패키지의 스킬은 그대로). Task 2에서 "없는 폴더"가 세션 시작을 실패시켰다면 그것도 한 줄.
- [ ] **Step 6: 이 작업의 설계 문서.** 상태를 "승인됨, 구현됨"으로 바꾸고, 구현하면서 달라진 곳을 코드에 맞춘다. "확인하지 못한 것"에서 확인한 것을 빼고 결과를 적는다.
- [ ] **Step 7: 고치지 않은 문서를 보고에 적는다.** `single-node.env.example`(스킬 관련 설정 값 없음), `examples/*/README.md`(바뀐 엔드포인트를 다루지 않음. `grep -rn "admin/skills\|admin/servers\|/commands" examples`가 비어 있음을 확인).
- [ ] **Step 8: Commit**

```bash
git add docs desktop/web/docs/parity.md
git commit -m "docs: guides, overview and specs follow the skill library reference"
```

---

### Task 15: 끝 확인

- [ ] **Step 1: 전체 시험.**

Run: `npm test && npm run typecheck && npm run test:pi`
Expected: 모두 PASS. `test/desktop-web/*.test.ts`가 건너뛰어지지 않았는지 본다(`npm --prefix desktop/web ci`가 되어 있어야 돈다).

- [ ] **Step 2: 두 화면이 같은지.**

Run: `for f in Skills.tsx ProfileSkills.tsx skill-files.ts gate.ts extension-form.ts server-warnings.ts; do diff web/src/admin/$f desktop/web/src/admin/$f; done`
Expected: 출력 없음

- [ ] **Step 3: 화면 빌드.** Run: `npm --prefix web run build`와 `npm --prefix desktop/web run build`(스크립트 이름은 각 `package.json`에서 확인) Expected: 오류 없음

- [ ] **Step 4: 손으로 한 번 본다**(`node tools/single-node.mjs`, 저장소의 기본 Pi). 스킬을 올리고, 프로파일에 배정하고, 채팅에서 `/skill:<이름>`이 목록에 나오고 불리는지, 홈의 `~/.agents/skills`에 둔 스킬이 불리지 않는지, 프로파일의 `agent/skills/`에 폴더가 생기지 않는지, 보관함의 `SKILL.md`를 편집기로 고치려 하면 거절되는지 본다. 본 것과 보지 못한 것을 `docs/skill-library-cautions.md`의 "확인 기록"에 적는다.

- [ ] **Step 5: 남은 옛 이름 찾기.**

Run: `grep -rn "syncProfileSkills\|undoSkills\|rewritten" src web/src desktop/web/src test | grep -v "profile-refs\|extension\|model"`
Expected: 스킬에 관한 것이 남아 있지 않다(`fanOut`의 `rewritten`을 쓰는 다른 기능은 그대로).

- [ ] **Step 6: Commit**(확인 기록을 고쳤으면)

```bash
git add docs/skill-library-cautions.md
git commit -m "docs: what was checked by hand for the skill library reference"
```
