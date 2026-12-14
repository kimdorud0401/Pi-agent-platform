# 스킬 보관함 참조 설계

날짜: 2026-12-14. 상태: 승인됨, 구현 전. 결정의 이유는 `docs/adr/0010-sessions-read-skills-from-the-skill-library.md`에 있습니다. 구현 계획은 `docs/superpowers/plans/2026-12-14-skill-library-reference.md`입니다. 기준 코드는 main의 `47e6d2f`입니다.

## 무엇을, 왜

프로파일에 배정한 스킬을 프로파일 폴더로 복사하지 않고, 세션이 스킬 보관함의 그 폴더를 직접 읽게 합니다. 에이전트 서버가 세션을 시작할 때 배정된 스킬마다 `--skill <보관함>/<이름>`을 Pi에 넘깁니다. 확장 보관함이 이미 같은 방식입니다(`-e`).

이렇게 하면 스킬의 용량 한도를 올릴 수 있습니다. 지금은 스킬이 두 번 복사되어 한도(합계 2 MiB)를 올리면 세션 시작이 느려지고 공유 저장소를 세션 수만큼 씁니다.

## 목표와 목표가 아닌 것

- 목표: 배정된 스킬을 보관함에서 직접 읽는다(Pi 1.5 이상). 세션은 배정된 스킬 폴더만 읽고, 쓰지 못한다. 스킬 한도를 파일 2,000개, 한 파일 20 MiB, 합계 50 MiB로 올린다. 확장 보관함의 파일 올리기 한도를 10 MiB로 올린다.
- 목표가 아님: 스킬 버전 관리, 쓰는 중인 스킬의 변경 막기, 올리기 요청 모양 바꾸기(나눠 올리기), 손으로 넣은 스킬·확장의 참조, `--no-skills` 넘기기.
- 하면 실패인 것: 배정하지 않은 스킬을 세션이 읽는 것, 세션의 파일 도구가 보관함에 쓰는 것, 손으로 `agent/skills/`에 넣은 스킬이 사라지는 것, 채팅의 `/` 목록에서 배정된 스킬이 빠지는 것.

## 정해진 것 (소유자 결정)

| 번호 | 결정 |
|---|---|
| 1 | 세션은 배정된 스킬을 보관함에서 직접 읽는다(`--skill <보관함>/<이름>`). Pi 1.5 이상만. 그 아래 프로파일은 지금 동작 그대로 |
| 2 | Pi가 뜰 때마다 프로파일의 `agent/`를 실행 폴더로 복사하는 것은 그대로(ADR 0007). 손으로 넣은 것(`agent/skills/<x>`, `agent/extensions/`, `agent/npm/`)은 계속 복사된다 |
| 3 | 관문은 보관함의 스킬을 프로파일로 복사하지 않는다(배정할 때, 스킬을 다시 올릴 때). 이미 있는 사본은 세션 시작이 실행 폴더로 복사하지 않고, 그 프로파일의 스킬을 다음에 저장할 때 관문이 지운다. 손으로 넣은 스킬과 이름이 같은 스킬을 새로 배정하면 409 그대로 |
| 4 | 세션은 배정된 스킬 폴더만 읽는다. 스킬마다 경로 차단의 읽기 폴더 한 줄, 컨테이너의 읽기 전용 마운트 하나. 파일 쓰기 폴더에는 넣지 않는다 |
| 5 | 스킬은 세션에 읽기 전용이다. 파일 도구는 경로 차단, 컨테이너는 읽기 전용 마운트, 컨테이너가 아닌 세션의 셸과 자유 프로파일은 파일 권한만. 관문이 보관함에 넣는 파일과 폴더에서 쓰기 권한을 뺀다 |
| 6 | 배정된 스킬이 없거나 에이전트 서버 계정이 읽지 못하면 그 스킬 없이 세션을 시작하고 로그를 남긴다. 에이전트 서버가 보관함을 읽지 못하면 관리 화면 **현황**에 서버 경고를 띄운다 |
| 7 | 스킬 한도: 파일 2,000개, 한 파일 20 MiB, 합계 50 MiB. 깊이 6단계 제한은 없앤다. 파일 이름 규칙과 올리기 요청 모양은 그대로 |
| 8 | 스크립트 파일은 설치할 때 실행 권한을 준다. 누가 스크립트를 돌릴 수 있는지는 그대로 |
| 9 | 확장 보관함의 파일 올리기 한도 1 MiB를 10 MiB로. npm 설치 한도 200 MiB는 그대로 |
| 10 | 세션이 쓰는 중인 스킬을 고치거나 지우는 것은 막지 않고 주의사항 문서에 적는다 |
| 11 | 로그 구조화 서비스의 위키 세션도 같은 방식이다. 그 계정도 보관함을 읽을 수 있어야 한다 |
| 12 | 앞뒤를 잰다: 스킬 0개, 작은 스킬 10개, 50 MiB 스킬 하나인 프로파일의 세션 시작 시간과, 50 MiB 스킬을 올릴 때 관문의 메모리. "앞" 숫자는 `47e6d2f`에서 |
| 13 | 올리는 순서를 운영 안내서에 적는다: 에이전트 서버와 로그 구조화 서비스가 먼저(새 코드와 보관함 읽기 권한), 그다음 관문 |

### 결정과 어긋나는 것

코드와 실행 환경 때문에 결정대로 되지 않거나 결정에 없는 일이 더 필요한 곳입니다. 조용히 바꾸지 않고 여기에 적습니다.

- **결정 5: Windows에서는 폴더를 읽기 전용으로 만들 수 없습니다.** Node의 `chmod`는 Windows에서 파일의 읽기 전용 속성만 바꿉니다. 이 PC(Windows 11, NTFS, Node 24.15)에서 실행해 보니 읽기 전용으로 만든 스킬 폴더에서 있는 파일을 고치는 것은 `EPERM`으로 막히지만 **새 파일을 만드는 것은 됩니다**. 그래서 Windows의 단일 노드 실행과 데스크탑 앱에서는 "있는 파일을 실수로 고치는 것"만 막습니다. 주의사항 문서에 적습니다.
- **결정 3: 손으로 넣은 폴더와 남은 사본을 가르는 기준은 지금처럼 "그 이름이 이미 배정되어 있었는가" 하나입니다.** 그래서 409는 새로 배정하는 이름에만 납니다. 이미 배정된 이름과 같은 폴더를 나중에 손으로 `agent/skills/`에 넣으면 세션 시작이 건너뛰고, 다음 스킬 저장 때 관문이 지웁니다(지금도 그 폴더는 다음 저장 때 보관함 것으로 덮입니다).
- **결정 12: `47e6d2f`에서는 50 MiB 스킬을 올릴 수 없습니다**(합계 2 MiB, 본문 4 MiB). 세션 시작 시간의 "앞" 숫자는 스킬을 보관함과 프로파일에 손으로 놓고 잽니다(그 코드는 폴더 크기를 보지 않고 복사합니다). 올리기 메모리의 "앞" 숫자는 2 MiB 스킬로만 잴 수 있고, 50 MiB의 "앞" 숫자는 없습니다. "뒤"는 2 MiB와 50 MiB를 둘 다 잽니다.
- **결정에 없지만 고쳐야 하는 곳 1: 채팅의 `/` 목록.** `GET /v1/profiles/<프로파일>/commands`(`src/gateway/commands.ts`)는 프로파일의 `agent/skills/`만 읽습니다. 복사를 없애면 배정된 스킬이 목록에서 빠지므로, 배정된 이름은 보관함에서 읽게 고칩니다. 응답 모양은 그대로입니다.
- **결정에 없지만 고쳐야 하는 곳 2: 하위 에이전트.** `extensions/subagent/gateway-args.ts`가 만드는 자식 Pi는 부모의 `agent/` 복사본은 보지만 부모의 `--skill` 인자는 받지 않습니다. 지금은 사본이 `agent/skills/`에 있어 자식도 스킬을 봅니다. 부모의 `--skill` 인자를 자식에게 그대로 넘기게 고칩니다. 프로파일에 이미 복사해 둔 옛 `extensions/subagent`는 다시 넣기 전까지 자식에게 배정된 스킬이 없습니다(주의사항 문서).
- **결정에 없지만 바뀌는 응답: 스킬 올리기.** `PUT /v1/admin/skills/<이름>`의 응답에서 `rewritten`과 `failed`가 없어집니다(프로파일로 다시 복사하지 않으므로). 아래 "엔드포인트와 응답의 변경".
- **`Profile` 타입에 `skills`가 없습니다.** `src/shared/profile.ts`는 `skills`를 검사만 하고 돌려주지 않습니다(`extensions`는 돌려줌). `skills: string[]`을 더합니다.

## 지금 동작

- 배정(`PUT /v1/admin/profiles/<프로파일>/skills`): `syncProfileSkills`가 보관함의 폴더를 `agent/skills/<이름>/`으로 복사하고 `profile.json`의 `skills`에 이름을 적습니다. Pi 1.5 미만 프로파일은 빈 목록만 저장됩니다(422).
- 스킬 다시 올리기(`PUT /v1/admin/skills/<이름>`): 보관함을 교체한 뒤 그 스킬을 쓰는 모든 프로파일로 다시 복사합니다(`fanOut`). 응답에 `rewritten`, `failed`가 있습니다.
- 세션 시작(`src/agent-server/session-start.ts`): 프로파일의 `agent/` 전체를 실행 폴더로 복사합니다. Pi는 `agent/skills/`를 스스로 찾습니다. 경로 차단의 읽기 폴더에 실행 폴더의 `agent/skills`가 있습니다. 에이전트 서버는 보관함을 읽지 않습니다.
- 위키 세션(`src/log-structurer/wiki.ts`): 같은 복사를 하고 `agent/skills`를 읽기 폴더에 넣습니다.
- 한도: 파일 50개, 한 파일 1 MiB, 합계 2 MiB, 경로 200자, 6단계. 요청 본문 4 MiB.
- 권한(여러 서버): `skill-library/`는 `gw` 소유 700입니다. `agent` 계정은 접근하지 않습니다.

## 설계

### 공용: 보관함의 스킬 읽기 (`src/shared/skill-library.ts`, 새 파일)

`readExtension`과 같은 모양의 함수 하나와 복사 거르개 하나를 둡니다. 에이전트 서버와 로그 구조화 서비스가 함께 씁니다.

- `readSkill(lib, name)`은 `{ok: true, path}` 또는 `{ok: false, error}`를 돌려줍니다. `path`는 `<보관함>/<이름>`입니다. 검사는 다음뿐입니다.
  - 이름이 규칙(`^[a-z0-9]+(-[a-z0-9]+)*$`, 64자 이하)에 맞는가. 아니면 "스킬 이름이 규칙에 맞지 않습니다".
  - `<이름>`이 진짜 폴더인가(`lstat`. 링크를 따라가지 않음). 없으면 "보관함에 없습니다", 폴더가 아니면 "보관함의 스킬이 폴더가 아닙니다(링크나 파일은 쓰지 않습니다)", 그 밖의 오류는 "스킬 폴더를 읽지 못했습니다(<오류 코드>)".
  - 폴더를 열 수 있는가(`opendir` 뒤 닫기). 못 열면 "스킬 폴더를 읽지 못했습니다(<오류 코드>)".
  - `SKILL.md`가 일반 파일이고 읽을 수 있는가(`lstat`, `access(R_OK)`). 없으면 "SKILL.md가 없습니다", 일반 파일이 아니면 "SKILL.md가 일반 파일이 아닙니다(링크는 쓰지 않습니다)", 읽지 못하면 "SKILL.md를 읽지 못했습니다(<오류 코드>)".
- 폴더 안의 모든 파일을 훑지 않습니다. 파일 2,000개를 세션 시작마다 공유 저장소에서 조회하면 이 변경으로 없애려는 비용이 돌아옵니다. 보관함에 손으로 넣은 폴더 안의 링크는 경로 차단이 실제 경로로 막고, 컨테이너는 그 폴더만 마운트합니다.
- `assignedSkills(profile)`은 Pi 1.5 이상이면 `profile.skills`, 아니면 `[]`입니다(`runtimeAtLeast15`).
- `withoutSkills(agentDir, names)`는 `cp`의 `filter`로 쓸 함수를 돌려줍니다. `<agentDir>/skills/<이름>`과 그 아래를 빼고 나머지는 모두 복사합니다.

### 프로파일 (`src/shared/profile.ts`)

`Profile`에 `skills: string[]`을 더합니다(없으면 `[]`). 검사 규칙은 지금 그대로입니다.

### 에이전트 서버

`src/agent-server/session-start.ts`의 `specFor`:

1. `names = assignedSkills(profile)`.
2. `agent/` 복사에 `filter: withoutSkills(profile.agentDir, names)`를 줍니다. 배정된 이름의 사본은 보관함의 스킬을 읽을 수 있든 없든 복사하지 않습니다(Pi는 같은 이름이면 `agent/skills`의 것을 쓰므로. Pi 1.8.0에서 확인됨).
3. 이름마다 `readSkill(p.skillLibrary, n)`을 부릅니다. 되면 경로를 모으고, 안 되면 `profile <프로파일>: skill "<이름>" skipped: <이유>`를 로그에 남기고 건너뜁니다.
4. 모은 경로를 `spec.skills`에 넣고(`StartSpec`에 `skills?: string[]` 추가), `allowedRoots`에 하나씩 더합니다. `fileWriteRoots`에는 넣지 않습니다.
5. 컨테이너 프로파일은 모은 경로를 하나씩 읽기 전용 마운트로 더합니다(확장 폴더 마운트 다음 줄).

`src/agent-server/pi-adapter.ts`의 `piArgs`는 `spec.skills`의 경로마다 `--skill <경로>`를 더합니다(확장의 `-e` 뒤). 버전은 `specFor`가 이미 걸렀으므로 여기서 다시 보지 않습니다.

- 실행 폴더의 `agent/skills`는 읽기 폴더에 그대로 둡니다(손으로 넣은 스킬).
- 자유 프로파일은 경로 차단이 없지만 `--skill`은 똑같이 받습니다.
- 추가 경로와 워크스페이스는 `<NFS>/agent` 아래를 받지 않으므로(`extraForbidden`) 쓰기 경로가 보관함과 겹칠 수 없습니다. 새 검사는 필요 없습니다.
- 프로파일 하나에 스킬은 50개까지이므로 `--skill` 인자와 마운트도 50개까지입니다.
- 스킬을 부르면 Pi가 채팅 기록에 남기는 `<skill location="…">`의 경로가 에이전트 서버의 실행 폴더에서 보관함 경로(`<NFS>/agent/skill-library/<이름>/SKILL.md`)로 바뀝니다.

서버 경고(`src/agent-server/session-manager.ts`의 `writeServer`): 서버 파일을 쓸 때마다 보관함 폴더를 열어 봅니다(`opendir` 뒤 닫기). "없음"(`ENOENT`)이 아닌 오류면 서버 파일에 `skillLibraryError: "<오류 코드>"`를 적고, 되면 그 칸을 적지 않습니다. 보관함 폴더가 없는 것은 경고가 아닙니다(스킬을 한 번도 올리지 않은 설치). 상태가 바뀔 때 한 번 로그를 남깁니다: `skill library is not readable by this server (<오류 코드>): sessions start without their assigned skills`.

하위 에이전트(`extensions/subagent/gateway-args.ts`의 `confinementArgs`): 부모 인자에서 `--skill <경로>` 쌍을 찾아 자식 인자에 그대로 더합니다.

### 로그 구조화 서비스 (`src/log-structurer/wiki.ts`)

위키 세션도 같은 세 가지를 합니다: 복사에 `withoutSkills`, 이름마다 `readSkill`, 되는 경로를 `spec.skills`와 `allowedRoots`에 더하기. `writeRoots`는 그대로 위키 폴더뿐입니다. 건너뛴 스킬은 `cfg.log({ profile, msg: 'skill "<이름>" skipped: <이유>' })`로 남깁니다. 이 서비스는 서버 파일을 쓰지 않으므로 화면 경고는 없고 로그뿐입니다.

### 관문

`src/gateway/skills.ts`:

- **한도.** `MAX_FILES = 2000`, `MAX_FILE = 20_971_520`, `MAX_TOTAL = 52_428_800`. 문구는 "파일은 1~2000개여야 합니다", "파일이 20MiB를 넘습니다: <경로>", "합계가 50MiB를 넘습니다"가 됩니다(문구가 상수에서 나오게 고칩니다).
- **깊이.** 6단계 검사를 지웁니다. 깊이를 묶는 것은 지금도 있는 **경로 200자** 한도입니다(마디마다 한 글자 이상에 `/`가 붙으므로 많아야 100단계). 새 상수는 두지 않습니다. 200자를 그대로 두는 까닭은 Windows의 260자 경로 한도입니다. 보관함 경로와 작업 폴더 이름(`.incoming-<밀리초>-<uuid>`, 60자)이 앞에 붙기 때문에 더 올리면 Windows에서 Pi와 스킬의 스크립트가 파일을 열지 못할 수 있습니다.
- **요청 본문.** `bodyLimit`을 `73_400_320`(70 MiB)로, 스키마의 `maxItems`를 2000으로 올립니다. 계산: 50 MiB(52,428,800바이트)는 base64로 69,905,068자이고, 파일 2,000개의 경로와 JSON 글자(파일마다 많아야 225자)가 450,000자이므로 합이 70,355,068바이트입니다. 넘으면 413입니다.
- **기본 스킬.** `seedDefaultSkills`와 `readSkillDir`은 같은 상수를 씁니다. `readSkillDir`은 읽으면서 합계도 세어 50 MiB를 넘으면 멈춥니다(지금은 다 읽은 뒤에 `checkSkillFiles`가 셉니다).
- **읽기 전용과 실행 권한(`installSkill`).** 작업 폴더에 파일을 다 쓴 뒤, 이름을 바꾸기 전에 권한을 정합니다. 파일은 `0o444`, 스크립트 파일은 `0o555`, 폴더(작업 폴더 자신 포함)는 `0o555`입니다. 소유자만의 권한(`0o500`)으로 하지 않는 까닭은 POSIX ACL의 마스크입니다. 그룹 칸이 비면 `agent`와 구조화 계정에 준 읽기 ACL이 가려집니다.
- **스크립트 파일의 규칙.** 확장자가 `.sh`, `.bash`, `.py`, `.pl`, `.rb`, `.js`, `.mjs`, `.cjs`, `.ts`이거나(대소문자 구분 없음) 내용이 `#!`로 시작하면 스크립트입니다. 그 밖은 아닙니다. Windows에서는 실행 권한이 뜻이 없습니다.
- **지우기.** 읽기 전용 폴더는 Linux에서 그 안의 파일을 지울 수 없습니다(폴더에 쓰기 권한이 있어야 함). `rmTree(dir)` 하나를 둡니다: 폴더들에 쓰기 권한을 되돌리고(`0o755`) 지웁니다. 쓰는 곳은 넷입니다: 교체 뒤 옛 폴더(`.old-`), 실패한 작업 폴더(`.incoming-`), 한 시간 넘은 `.incoming-`·`.old-` 치우기(`clean`), 스킬 삭제(`DELETE`). 이름 바꾸기는 같은 부모 폴더 안이라 읽기 전용 폴더도 됩니다.
- **스킬 올리기.** 프로파일로 다시 복사하는 것(`fanOut`)을 지웁니다. 응답은 `{ok: true, created}`입니다.
- **배정 저장(`PUT /v1/admin/profiles/<프로파일>/skills`).** `syncProfileSkills`와 `undoSkills`를 지우고 다음 차례로 합니다.
  1. 이름 검사와 보관함 확인은 지금 그대로(400 `unknown skill "<이름>"`, Pi 1.5 미만 422).
  2. `agent/skills`가 링크나 파일이면 422 `agent/skills is not a regular folder; fix it on NFS`(그대로).
  3. 새로 배정하는 이름(전에 없던 이름)의 폴더가 `agent/skills/`에 있으면 409 `agent/skills/<이름> already exists and is not from the library`(그대로).
  4. 전에 배정되어 있던 이름의 폴더를 `agent/skills/`에서 지웁니다(남은 사본. 계속 배정하는 이름과 빼는 이름 모두). 지우지 못하면 오류로 끝내고 `profile.json`은 그대로 둡니다. `profile.json`을 먼저 쓰면, 뺀 이름의 사본이 남았을 때 손으로 넣은 스킬처럼 읽히기 때문입니다.
  5. 프로파일 잠금 안에서 `profile.json`을 다시 읽어 그사이 바뀌었으면 409 `profile skills changed meanwhile; save again`, 아니면 씁니다(그대로).
- 바뀐 것이 없어도 **스킬 저장**은 눌립니다(지금도 그렇습니다). 전에는 사본을 다시 만드는 길이었고, 이제는 남은 사본을 지우는 길입니다.

`src/gateway/commands.ts`: `agent/skills/`의 폴더 가운데 배정된 이름은 건너뛰고, 배정된 이름은 보관함의 `SKILL.md`에서 읽습니다(읽지 못하거나 머리말이 틀리면 뺌). 이름순으로 합쳐 지금과 같은 자리에 넣습니다. Pi 1.5 미만은 지금처럼 `[]`입니다.

`src/gateway/extension-library.ts`: `MAX_FILE = 10_485_760`, `bodyLimit`을 `15_728_640`(15 MiB)로 올립니다(10 MiB는 base64로 13,981,014자). 문구는 "파일이 10MiB를 넘습니다"입니다.

`src/gateway/admin.ts`의 `GET /v1/admin/servers`: 서버 파일의 `skillLibraryError`가 `^[A-Z0-9_]{1,32}$`에 맞는 문자열이면 그 줄에 그대로 싣습니다(`src/gateway/route.ts`의 `ServerInfo`에 칸 추가).

### 화면 (웹 화면과 앱 화면에 같은 것)

`web/src/admin/`과 `desktop/web/src/admin/`의 같은 이름 파일을 똑같이 고칩니다. 지금 두 벌은 내용이 같습니다(비교해 확인).

- `skill-files.ts`: 한도 상수 셋을 서버와 같게, 6단계 검사를 "경로 200자 초과"로, 문구를 "파일이 20MiB를 넘습니다: <경로>", "합계가 50MiB를 넘습니다"로.
- `Skills.tsx`:
  - 올리기 응답 타입에서 `rewritten`, `failed`를 뺍니다. 성공 문구는 "등록했습니다: <이름>" 또는 "교체했습니다: <이름>. 배정한 프로파일에는 다음에 시작하는 세션부터 반영됩니다"입니다. "사본을 갱신하지 못했습니다" 문구는 없앱니다.
  - 크기 표시는 1 MiB부터 `MB`로 보입니다(지금은 `KB`까지).
  - 올리기 카드에 한 줄을 더합니다: "파일 2,000개, 한 파일 20 MiB, 합계 50 MiB까지 올릴 수 있습니다. 스킬은 세션에서 읽기 전용입니다."
- `ProfileSkills.tsx`: 안내를 "스킬 탭의 보관함에서 골라 이 프로파일에 배정합니다. 세션은 배정된 스킬을 보관함에서 직접 읽고, 스킬 폴더에 쓰지 못합니다. 스킬에 든 스크립트는 셸 도구가 있는 프로파일에서만 실행됩니다. 채팅에서 /skill:이름 으로도 부를 수 있습니다."로. 저장 문구는 "저장했습니다. 다음에 시작하는 세션부터 반영됩니다"로.
- `gate.ts`: `saveLocked`의 주석만 고칩니다(바뀐 것이 없는 저장은 남은 사본을 지운다). 동작은 그대로입니다.
- `extension-form.ts`: `MAX_FILE = 10_485_760`, 문구 "파일이 10MiB를 넘습니다".
- `server-warnings.ts`: `ServerRow`에 `skillLibraryError?: string`을 더하고, 살아 있는 서버에 그 값이 있으면 경고 한 줄을 냅니다: `<주소>: 스킬 보관함을 읽지 못합니다(<오류 코드>). 이 서버에서 시작하는 세션은 배정된 스킬 없이 뜹니다`. **현황**(`Status.tsx`)은 `serverWarnings`를 그대로 그리므로 고치지 않습니다.

## 설치 모양별 권한

| 설치 | 계정 | 보관함 폴더(`skill-library/`) | 스킬 폴더와 파일 |
|---|---|---|---|
| 여러 서버(NFS) | `gw`, `agent`, 구조화 계정 | `gw` 소유. `gw`는 읽기·쓰기, `agent`와 구조화 계정은 ACL로 읽기만(기본 ACL 포함). 확장 보관함과 같은 방식이며 `chmod 700`은 그만둡니다 | 관문이 `0o555`(폴더, 스크립트)와 `0o444`(파일)로 만듭니다. `agent`와 구조화 계정은 ACL로 읽고, 쓰기는 권한이 없어 실패합니다 |
| 단일 노드 실행 | 한 계정 | 그 계정 소유 | 계정이 같아 권한이 막지 못하므로 쓰기 권한을 뺀 것이 실수로 쓰는 것만 막습니다. 일부러 `chmod`하면 쓸 수 있습니다. Windows에서는 폴더에 새 파일을 만드는 것도 막지 못합니다 |
| 데스크탑 앱 | 사용자 계정 하나 | 위와 같음 | 위와 같음(Windows) |

- 컨테이너 세션은 `CONTAINER_USER`(기본은 에이전트 서버 계정의 uid:gid)로 마운트된 폴더를 읽습니다. 그 계정에 읽기 권한이 있어야 합니다.
- 이미 보관함에 있는 스킬은 쓰기 권한이 그대로입니다(이 변경 전에 올린 것). 다시 올리면 읽기 전용이 됩니다. 여러 서버 설치는 ACL만으로 `agent`의 쓰기가 막힙니다. 단일 노드 실행과 앱에서 기존 스킬을 읽기 전용으로 만들려면 다시 올립니다.

## 기존 프로파일의 옮겨 가기

- 배포할 때 할 일은 없습니다. `profile.json`의 `skills`는 그대로 쓰입니다.
- Pi 1.5 이상 프로파일: 새 에이전트 서버는 `agent/skills/`의 배정된 이름을 복사하지 않고 보관함에서 읽습니다. 남은 사본은 자리만 차지하다가 그 프로파일의 **스킬 저장**을 누를 때(바뀐 것이 없어도) 지워집니다.
- Pi 1.5 미만 프로파일: 관문은 이 프로파일에 스킬을 배정하지 않으므로(422) `skills`가 있다면 손으로 고친 것입니다. 에이전트 서버는 지금처럼 `agent/` 전체를 복사하고 `--skill`을 넘기지 않습니다.
- 프로파일 복제는 `profile.json`의 `skills`가 함께 복사되므로 복제본도 같은 스킬을 보관함에서 읽습니다.
- **올리는 순서**(결정 13): 에이전트 서버와 로그 구조화 서비스에 새 코드와 보관함 읽기 권한을 먼저 주고, 그다음 관문을 올립니다.

| 섞인 상태 | 일어나는 일 |
|---|---|
| 새 에이전트 서버 + 옛 관문 | 정상. 관문은 계속 복사하지만 세션은 사본을 쓰지 않고 보관함을 읽습니다. 보관함 읽기 권한이 없으면 배정된 스킬 없이 뜨고 로그가 남습니다(화면 경고는 관문이 새 코드여야 보입니다) |
| 옛 에이전트 서버 + 새 관문 | 새로 배정한 스킬은 세션에 없고, 다시 올린 스킬은 옛 사본이 쓰이며, **스킬 저장**을 누른 프로파일의 스킬은 사라집니다. 아무 로그도 없습니다. 이 순서로 올리지 않습니다 |
| 되돌리기(새 관문에서 옛 관문으로) | 새 관문이 올린 스킬은 읽기 전용입니다. 옛 관문이 이것을 프로파일로 복사하면 사본도 읽기 전용이 되어, Linux에서 옛 코드가 사본과 실행 폴더를 지우지 못합니다. 되돌리기 전에 `chmod -R u+w <NFS>/agent/skill-library`를 합니다 |

## 엔드포인트와 응답의 변경

| 요청 | 바뀌는 것 | 함께 고칠 곳 |
|---|---|---|
| `PUT /v1/admin/skills/<이름>` | 한도(파일 2,000개, 20 MiB, 50 MiB, 6단계 제한 없음), 본문 70 MiB, 응답에서 `rewritten`·`failed` 삭제 | 두 화면의 `Skills.tsx`·`skill-files.ts`, `test/gateway/skills.test.ts`, `test/web/skill-files.test.ts`, `test/desktop-web/skill-files.test.ts`, 운영 안내서 |
| `PUT /v1/admin/profiles/<프로파일>/skills` | 요청과 응답 모양은 그대로. 복사하지 않고 남은 사본을 지움 | 두 화면의 `ProfileSkills.tsx`(문구), `test/gateway/skills.test.ts`, 운영 안내서 |
| `PUT /v1/admin/extensions/<이름>` | 파일 10 MiB, 본문 15 MiB | 두 화면의 `extension-form.ts`, `test/gateway/extension-library.test.ts`, `test/web/extension-form.test.ts`, `test/desktop-web/extension-form.test.ts`, 운영 안내서, 확장 보관함 설계 문서와 주의사항, `docs/guide-extensions.md` |
| `GET /v1/admin/servers` | 살아 있는 서버 줄에 `skillLibraryError?: string` | 두 화면의 `server-warnings.ts`, `test/gateway/http.test.ts`, `test/web/server-warnings.test.ts`, `test/desktop-web/server-warnings.test.ts`, 운영 안내서 |
| `GET /v1/profiles/<프로파일>/commands` | 응답 모양은 그대로. 배정된 스킬을 보관함에서 읽음 | `test/gateway/commands.test.ts`. 두 화면의 `Chat.tsx`는 모양이 같아 고치지 않음 |

- **예제(`examples/agent-api`, `examples/mcp-client`, `examples/web-client`, `examples/review-actions`)는 고칠 것이 없습니다.** 바뀌는 것은 관리자 엔드포인트 넷과, 모양이 그대로인 `commands` 하나입니다. `examples/`에서 `commands`를 찾아 쓰는 곳이 없음을 확인했습니다. `/mcp`의 도구와 `POST /review`는 건드리지 않습니다.
- 세션 메시지, 스트림 사건, 오류 모양은 바뀌지 않습니다.

## 오류와 가장자리

- **배정된 스킬이 보관함에 없음, 링크임, 읽지 못함**: 그 스킬 없이 시작하고 로그 한 줄. 같은 이름의 남은 사본이 프로파일에 있어도 쓰지 않습니다.
- **확인과 Pi 시작 사이에 스킬이 지워짐**: Pi가 없는 `--skill` 경로를 받습니다. Pi가 이때 어떻게 하는지는 확인하지 않았습니다. 계약 시험으로 확인하고, 시작에 실패한다면 주의사항 문서에 적습니다(교체는 순간이지만 재시도가 이어지면 길어질 수 있음).
- **교체 중**: 옛 폴더를 옮긴 뒤 새 폴더를 들일 때까지 `<이름>` 폴더가 잠깐 없습니다. 그동안 시작한 세션은 그 스킬 없이 뜹니다.
- **쓰는 중에 바뀜**(결정 10): 도는 세션은 다음에 읽을 때 새 내용을 보거나 파일 없음을 만납니다. 스킬 삭제는 배정된 동안 409이므로, 배정을 빼고 지운 스킬을 아직 도는 세션이 읽다가 파일 없음을 만나는 경우가 남습니다.
- **스킬이 자기 폴더에 씀**(캐시, `__pycache__`, 결과 파일): 실패합니다. 결과와 캐시는 워크스페이스에 쓰게 스킬을 고칩니다.
- **배정된 이름과 같은 손으로 넣은 폴더**: 위 "결정과 어긋나는 것".
- **경로 차단의 구분자**: 보관함 경로에 `:`(Linux)이나 `;`(Windows)이 있으면 지금도 세션이 시작하지 못합니다(`piEnv`). NFS 뿌리의 규칙과 같아 새 문제는 아닙니다.
- **큰 올리기**: 요청 하나에 70 MiB JSON이 옵니다. 관문은 본문, 풀어낸 문자열, 디코드한 버퍼를 한꺼번에 메모리에 둡니다. 재어서 운영 안내서에 적습니다(결정 12). 앞단 프록시의 본문 상한(nginx 기본 1m)과 시간 제한도 올려야 합니다.
- **기본 스킬**: 관문이 시작할 때 `skills/`의 폴더를 같은 한도로 읽습니다. 저장소의 기본 스킬은 작아 영향이 없습니다.

## 재기 (결정 12)

`tools/bench/`에 스크립트 둘을 둡니다. 둘 다 임시 폴더에서 돌고 실제 Pi를 쓰지 않습니다.

- `skill-start.mjs`: 프로파일 셋(스킬 0개, 작은 스킬 10개, 50 MiB 스킬 하나)을 "옛 관문이 남긴 모양"(보관함에 스킬, 프로파일의 `agent/skills/`에 사본, `profile.json`의 `skills`)으로 손으로 만들고, 세션 시작(`createSessionStart(...).specFor`)에 걸린 시간의 중앙값을 냅니다. 재는 코드의 위치를 인자로 받아 `47e6d2f`와 새 코드에서 같은 스크립트가 돕니다.
- `skill-upload-mem.mjs`: 관문을 한 프로세스에 띄우고 다른 프로세스가 스킬을 올리는 동안 관문 프로세스의 메모리 최댓값을 잽니다(2 MiB와 50 MiB).

숫자는 이 PC의 Windows 로컬 디스크에서 잰 것이고 NFS가 아닙니다. 결과는 `docs/skill-library-cautions.md`의 "잰 값"과 운영 안내서에 적고, 이 조건을 함께 적습니다.

## 문서

- 새 문서: `docs/skill-library-cautions.md`(읽기 전용의 한계, 쓰는 중에 바뀌는 스킬, 섞인 판과 되돌리기, Windows, 하위 에이전트, 잰 값, 확인하지 않은 것).
- `docs/runbook.md`: 1장의 권한(7단계에서 `skill-library`를 빼고 확장 보관함의 ACL 단계로), 폴더 표, 3장 "참고: 스킬 보관함"(복사 없음, 한도, 응답, 읽기 전용, 스크립트 실행 권한, 채팅 기록의 경로), 프로파일 편집 안내(스킬 저장), 서버 경고, 앞단 프록시의 본문 상한, 확장 올리기 한도, 올리는 순서와 되돌리기, 복구 절차의 권한, 위키 에이전트의 읽기 범위.
- `docs/ops-manual.html`, `docs/design-overview.html`, `docs/guide-skills.md`, `docs/guide-extensions.md`, `docs/extension-library-cautions.md`, `docs/profile-session-faq.md`, `desktop/web/docs/parity.md`, `extensions/subagent/README.md`.
- 설계 문서: `2026-12-06-extension-library-design.md`(1 MiB를 10 MiB로, "스킬과 같은 방식" 문장), `2026-11-18-admin-pi15-design.md`(D-6의 스킬 복사와 한도에 이 문서를 가리키는 한 줄).
- ADR 0010: Windows에서 폴더를 읽기 전용으로 만들지 못한다는 한 줄을 Consequences에 더합니다.
- `single-node.env.example`: 스킬과 관련한 설정 값이 없어 고칠 것이 없습니다(확인함).

## 시험

- 공용(`test/shared/skill-library.test.ts`, 새 파일): `readSkill`의 경우들(없음, 링크, 파일, `SKILL.md` 없음·링크), `assignedSkills`의 버전, `withoutSkills`가 배정된 이름만 빼는지.
- 프로파일(`test/shared/profile.test.ts`): `skills`가 돌려지는지.
- 에이전트 서버(`test/agent-server/session-start.test.ts`, `pi-adapter.test.ts`, `container-session.test.ts`나 `container.test.ts`, `subagent-args.test.ts`, `session-manager.test.ts`): `--skill` 인자, 읽기 폴더에만 들어가는지, 사본을 복사하지 않는지, 손으로 넣은 스킬은 복사하는지, 건너뛰기 로그, Pi 1.5 미만의 지금 동작, 마운트, 자식 인자, 서버 파일의 `skillLibraryError`.
- 로그 구조화(`test/log-structurer/`의 위키 시험): 위키 세션의 `--skill`과 읽기 폴더.
- 관문(`test/gateway/skills.test.ts`, `commands.test.ts`, `extension-library.test.ts`, `http.test.ts`): 새 한도와 413, 깊이, 읽기 전용과 실행 권한, 읽기 전용 스킬의 교체·삭제·치우기, 배정이 복사하지 않고 남은 사본을 지우는지, 409, 올리기 응답, `/` 목록, 서버 줄.
- 화면(`test/web/`, `test/desktop-web/`의 `skill-files`, `extension-form`, `server-warnings`).
- 실제 Pi(`test/contract/skill-library-pi.test.ts`, 새 파일): 아래 "확인하지 못한 것"의 Pi 항목.

## 확인하지 못한 것

- **Pi 1.5.x의 `--skill`.** 이 PC에는 1.8.0만 있습니다. 지원하는 가장 낮은 판(1.5.0, `desktop/lib/pi-versions.mjs`의 `MIN`)에서 `agentDir` 밖의 `--skill <폴더>`가 읽히는지 계약 시험으로 확인해야 합니다. 다르게 동작하면 구현을 멈추고 소유자에게 알립니다(결정 1의 범위를 다시 정해야 함).
- **없는 폴더를 `--skill`로 받은 Pi의 동작**(1.8.0과 1.5.0).
- **Linux에서 읽기 전용 폴더의 이름 바꾸기와 지우기.** Windows에서만 실행해 봤습니다(이름 바꾸기와 지우기는 됨, 있는 파일 고치기는 `EPERM`, 새 파일 만들기는 됨). Linux의 동작은 POSIX 규칙으로 추정한 것이고 시험이 Linux에서 돌 때 확인됩니다.
- **NFS와 ACL.** `chmod 0o555`·`0o444` 뒤에 `agent` 계정의 읽기 ACL이 남는지, 기본 ACL이 새 스킬에 붙는지, SMB 공유에서 읽기 전용 속성이 어떻게 보이는지.
- **컨테이너.** 스킬 50개의 마운트, `CONTAINER_USER`의 읽기.
- **큰 올리기.** 브라우저가 50 MiB 폴더를 base64 JSON으로 만들어 보내는 것, 앞단 프록시의 시간 제한, 관문의 메모리(재기 전).
- **Windows의 명령줄 길이.** `--skill` 50개와 긴 NFS 경로가 한 명령줄에 들어가는지(계산으로는 여유가 있음).
- **옛 `extensions/subagent` 사본**이 있는 프로파일의 수.

## 범위 밖에서 발견한 것

- 플랫폼은 Pi에 `--no-skills`를 넘기지 않습니다. Pi는 서버 계정의 홈(`~/.agents/skills`)에서도 스킬을 스스로 찾습니다. 그래서 서버 계정의 홈에 있는 스킬이 모든 세션에 실립니다. 이 작업에서는 바꾸지 않습니다.
- 스킬 올리기는 파일 전체를 base64 JSON 하나로 받습니다. 50 MiB에서는 관문 메모리를 수백 MiB 쓸 것으로 보입니다(재기 전 추정). 나눠 올리기는 이 작업의 범위가 아닙니다.
- 옛 관문과 옛 에이전트 서버가 섞였는지를 화면이 알려 주지 않습니다. 서버 파일에 판 표시가 없기 때문입니다.
