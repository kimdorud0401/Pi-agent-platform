# 프로파일별 Pi 확장 설치 안내 (따라 하기)

이 문서는 **프로파일 하나에만** Pi 확장(extension)을 붙이는 방법을 순서대로 설명합니다. 명령은 복사해서 붙여 넣기만 하면 됩니다. `<...>`로 표시한 부분만 내 값으로 바꿉니다.

> 확장은 에이전트 서버 안에서 **프로그램 코드로 실행**됩니다. 경로 차단(path guard)은 확장을 막지 못합니다. 믿을 수 있는 확장만 설치하세요.

---

## 0. 먼저 알아 둘 것 (1분)

에이전트 서버는 Pi를 **오프라인 모드**(`PI_OFFLINE=1`)로 실행합니다. 그래서:

- 대화 중에 Pi가 스스로 npm 패키지를 **내려받거나 설치하지 않습니다.** 설정에 적혀 있어도 설치되어 있지 않으면 조용히 건너뜁니다.
- 그러니 **관리자가 미리 설치**해 둬야 합니다. 이 문서가 그 방법입니다.
- 미리 설치할 때는 npm의 설치 hook(`postinstall` 등)이 **그대로 실행됩니다.** hook이 있는 확장도 아래 방법으로 설치하면 됩니다.

설치 방법은 세 가지입니다. 하나만 고르세요.

| 방법 | 언제 쓰나 | 난이도 |
|---|---|---|
| **A. 파일 하나 넣기** | 확장이 `.ts`/`.js` 파일 하나이고, npm 의존성이 없을 때 | 가장 쉬움 |
| **B. 프로파일 안에 npm 설치** | npm에 올라온 확장(설치 hook 포함). 크기가 작을 때 | 보통 |
| **C. 공용 폴더에 설치하고 경로로 연결** | npm 확장인데 크기가 크거나(수십 MB 이상) 여러 프로파일이 같이 쓸 때 | 보통 |

> 왜 B와 C를 나누나요? 세션이 시작될 때마다 에이전트 서버는 프로파일의 `agent` 폴더 **전체를** 세션용 폴더로 복사합니다. B는 설치한 패키지가 이 폴더 안에 들어가므로, 패키지가 크면 세션 시작이 느려지고 디스크를 세션 수만큼 씁니다. C는 패키지를 밖에 두고 경로만 적으므로 복사되지 않습니다.

---

## 1. 준비: 세 가지 값 확인하기

아래 표를 채워 두세요. 이후 명령에 그대로 넣습니다.

| 이름 | 확인 방법 | 예 |
|---|---|---|
| `<NFS>` | `single-node.env` 파일의 `NFS_ROOT` 값. 비어 있으면 Windows는 `C:/nfs`, Linux는 저장소 아래 `data/nfs` | `C:/nfs` |
| `<프로파일>` | 관리 화면 **프로파일 관리** 목록에 보이는 이름 | `lot-status` |
| `<버전>` | 그 프로파일의 **도구·실행 설정 → 런타임 버전** | `1.5.2` |

이 값으로 두 경로가 정해집니다.

- **프로파일의 agent 폴더**: `<NFS>/agent/profiles/<프로파일>/agent`
- **Pi 실행 파일**: `<NFS>/agent/runtime/pi/<버전>/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js`

**확인:** 탐색기(또는 `ls`)로 두 경로가 실제로 있는지 봅니다. Pi 실행 파일이 없으면 운영 안내서(`runbook.md`) 2장대로 Pi를 먼저 설치합니다.

**폐쇄망이면:** npm이 사내 미러를 보고 있어야 합니다. PowerShell이나 터미널에서 다음을 실행해 사내 주소가 나오는지 확인합니다.

```sh
npm config get registry
```

---

## 2. 관리 화면에서 "확장 자동 로드" 켜기 (모든 방법 공통)

웹에서 새로 만든 프로파일은 이 설정이 **꺼진 채로** 시작합니다. 꺼져 있으면 무엇을 설치해도 읽지 않습니다.

1. 관리자로 로그인합니다.
2. 위쪽 탭에서 **프로파일 관리**를 누릅니다.
3. 목록에서 `<프로파일>`을 눌러 편집 화면을 엽니다.
4. **도구·실행 설정** 칸으로 내려갑니다.
5. **Pi 1.5 자동 로드** 묶음에서 **확장 자동 로드 (agent/extensions, settings.json의 extensions·packages)**에 체크합니다.
   - "확장은 에이전트 서버에서 코드로 실행됩니다."라는 경고가 뜨는 것이 정상입니다.
6. **도구·실행 설정 저장**을 누릅니다.

> 이 칸이 회색으로 잠겨 있으면 런타임 버전이 1.5보다 낮은 것입니다. 런타임 버전을 1.5 이상으로 바꾸고 저장한 다음 다시 합니다.

---

## 3-A. 방법 A: 확장 파일 하나 넣기

1. 확장 파일(예: `my-ext.ts`)을 준비합니다.
2. `<NFS>/agent/profiles/<프로파일>/agent/` 안에 `extensions` 폴더를 만듭니다(없으면).
3. 파일을 그 폴더에 복사합니다. 결과:
   ```
   <NFS>/agent/profiles/<프로파일>/agent/extensions/my-ext.ts
   ```
4. **4장(적용 확인)**으로 갑니다.

> 이 방법은 확장이 다른 npm 패키지를 `import`하면 동작하지 않습니다. 그런 확장은 B나 C를 쓰세요.

---

## 3-B. 방법 B: 프로파일 안에 npm으로 설치

### Windows (PowerShell)

시작 메뉴에서 **PowerShell**을 열고, 아래 네 줄을 **값만 바꿔서** 한 줄씩 붙여 넣고 Enter를 누릅니다.

```powershell
$env:PI_CODING_AGENT_DIR = "<NFS>/agent/profiles/<프로파일>/agent"
$PI = "<NFS>/agent/runtime/pi/<버전>/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js"
cd "<NFS>/agent/profiles/<프로파일>"
node $PI install npm:<패키지 이름>@<정확한 버전>
```

예:
```powershell
$env:PI_CODING_AGENT_DIR = "C:/nfs/agent/profiles/lot-status/agent"
$PI = "C:/nfs/agent/runtime/pi/1.5.2/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js"
cd "C:/nfs/agent/profiles/lot-status"
node $PI install npm:@example/pi-tools@1.2.3
```

### Linux (터미널)

프로파일 폴더 주인 계정(운영 안내서 1장의 `ops`)으로 실행합니다. ACL 대신 그룹 방식을 쓰는 서버라면 앞에 `sudo -u gw`를 붙입니다.

```sh
cd <NFS>/agent/profiles/<프로파일>
PI_CODING_AGENT_DIR=<NFS>/agent/profiles/<프로파일>/agent \
  node <NFS>/agent/runtime/pi/<버전>/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js \
  install npm:<패키지 이름>@<정확한 버전>
```

### 성공했는지 보기

- 화면에 `Installed npm:...`이 나오면 성공입니다.
- 다음 두 가지가 생깁니다.
  - 패키지 파일: `<프로파일>/agent/npm/node_modules/<패키지 이름>/`
  - 설정 한 줄: `<프로파일>/agent/settings.json`의 `"packages": ["npm:<패키지 이름>@<버전>"]`
- 설치 목록을 보려면 같은 창에서 다음을 실행합니다(Linux는 앞에 `PI_CODING_AGENT_DIR=...`를 다시 붙입니다).
  ```powershell
  node $PI list
  ```

### 꼭 지킬 것

- **버전을 정확히 적습니다** (`@1.2.3`). `@latest`나 버전 없이 설치하면, 나중에 다시 설치할 때 다른 버전이 들어올 수 있습니다.
- **에이전트 서버와 같은 OS, 같은 Node 버전에서** 설치합니다. 설치 hook이 네이티브 모듈을 빌드하는 확장이면, 다른 OS에서 빌드한 파일은 동작하지 않습니다.
- 관리 화면의 **Pi 설정**을 저장해도 `packages` 줄은 지워지지 않습니다. 안심하고 써도 됩니다.

그다음 **4장(적용 확인)**으로 갑니다.

---

## 3-C. 방법 C: 공용 폴더에 설치하고 경로로 연결 (큰 확장용)

### 1단계: 공용 폴더에 npm으로 설치 (설치 hook은 여기서 실행)

공용 폴더는 에이전트 서버 계정이 **읽을 수 있는 곳**이어야 합니다. Pi 런타임 폴더 옆을 권장합니다(같은 권한을 받습니다).

Windows (PowerShell):
```powershell
mkdir "<NFS>/agent/runtime/pi-packages/<폴더 이름>"
cd "<NFS>/agent/runtime/pi-packages/<폴더 이름>"
npm init -y
npm install <패키지 이름>@<정확한 버전>
```

Linux:
```sh
mkdir -p <NFS>/agent/runtime/pi-packages/<폴더 이름> && cd <NFS>/agent/runtime/pi-packages/<폴더 이름>
npm init -y
npm install <패키지 이름>@<정확한 버전>
```

`<폴더 이름>`은 아무 이름이나 됩니다(예: `pi-tools-1.2.3`). 여기서는 `npm install`에 `--ignore-scripts`를 붙이지 **않습니다**. 그래야 설치 hook이 돕니다.

### 2단계: 프로파일의 settings.json에 **절대 경로**로 적기

1. 메모장 등으로 `<NFS>/agent/profiles/<프로파일>/agent/settings.json`을 엽니다. 파일이 없으면 새로 만듭니다.
2. `"packages"` 항목에 패키지 폴더의 **절대 경로**를 적습니다.

파일이 없거나 비어 있었다면 내용 전체를 이렇게 씁니다.
```json
{
  "packages": ["C:/nfs/agent/runtime/pi-packages/pi-tools-1.2.3/node_modules/@example/pi-tools"]
}
```

파일에 이미 다른 내용이 있으면 맨 바깥 `{ }` 안에 `"packages": [...]` 한 줄만 추가하고, 앞 줄 끝에 쉼표(`,`)를 붙입니다.
```json
{
  "retry": { "maxRetries": 3 },
  "packages": ["C:/nfs/agent/runtime/pi-packages/pi-tools-1.2.3/node_modules/@example/pi-tools"]
}
```

> **절대 경로만 됩니다.** 이 방법에 `pi install <폴더>`를 쓰면 `..\pkg` 같은 **상대 경로**가 적히는데, 세션이 agent 폴더를 다른 곳으로 복사하면 그 경로가 깨져 확장이 읽히지 않습니다(직접 시험해 확인함). Windows에서도 경로 구분자는 `/`로 적으면 됩니다.

- 여러 프로파일이 같은 확장을 쓰려면, 각 프로파일의 `settings.json`에 같은 경로를 적습니다. 설치는 한 번이면 됩니다.
- 이 방법에서는 패키지의 의존성을 Pi가 챙겨 주지 않습니다. 1단계의 `npm install`이 설치한 것이 전부입니다.

그다음 **4장(적용 확인)**으로 갑니다.

---

## 4. 적용 확인

확장은 **새로 뜨는 Pi 프로세스부터** 적용됩니다.

1. 관리 화면 **채팅**에서 그 프로파일로 **새 세션**을 만듭니다.
   - 이미 열려 있던 세션은 일정 시간(유휴 종료 시간, 기본 600초) 동안 아무도 쓰지 않아 내려간 뒤 다음 메시지부터 적용됩니다.
2. 확장이 만든 명령이 있으면 채팅 입력창에 `/명령이름`을 쳐 봅니다. 도구를 만드는 확장이면 그 도구가 필요한 질문을 해 봅니다.
3. 관리 화면 **프로파일 편집**의 **확장 목록**에서 패키지·확장 경로가 "설치됨"인지 봅니다(읽기 전용). "미설치"나 "상대 경로" 경고가 뜨면 그 항목은 읽히지 않으니 절대 경로로 고치거나 다시 설치합니다. "확장 자동 로드가 꺼져 있어" 경고는 2장에서 켭니다.
4. 안 되면 에이전트 서버 로그(`data/run-logs/agent-server.log` 또는 실행 창)에서 `extension`이나 패키지 이름으로 경고를 찾습니다.

---

## 5. 지우기

- **방법 A**: `agent/extensions/`에서 그 파일을 지웁니다.
- **방법 B**: 설치할 때와 같은 창 설정(`PI_CODING_AGENT_DIR`, `$PI`)에서 다음을 실행합니다.
  ```powershell
  node $PI remove npm:<패키지 이름>
  ```
- **방법 C**: `settings.json`의 `packages`에서 그 경로를 지웁니다. 다른 프로파일이 쓰지 않으면 공용 폴더도 지웁니다.

어느 방법이든 새 세션부터 빠집니다.

---

## 6. 문제 해결

| 증상 | 원인 | 해결 |
|---|---|---|
| 설치는 됐는데 채팅에서 확장이 안 보임 | "확장 자동 로드"가 꺼져 있음 | 2장 |
| 그대로 안 보임 | 열려 있던 세션이라 아직 옛 프로세스 | 새 세션으로 확인 (4장) |
| 방법 C에서 안 보임 | `settings.json`에 상대 경로를 적었거나 경로 오타 | 절대 경로로 다시 적기. 탐색기에서 그 폴더가 있는지 확인 |
| `npm ERR! network` / `ETIMEDOUT` | npm이 사내 미러를 보지 않음 | `npm config set registry <사내 미러 주소>` 후 다시 설치 |
| 설치 중 `gyp`·`node-pre-gyp` 오류 | 네이티브 모듈 빌드 도구 없음 | 빌드 도구(Windows: Visual Studio Build Tools, Linux: `build-essential`, `python3`)를 설치하거나 확장 제작자 안내를 따름 |
| 에이전트 서버에서만 `EACCES`·읽기 오류 | 에이전트 서버 계정이 설치 파일을 못 읽음 | Linux: `getfacl`로 `user:agent:r-x` 확인 (운영 안내서 1장) |
| 관리 화면 저장 시 "settings.json is not valid JSON" | 손으로 고칠 때 쉼표·따옴표가 틀림 | 메모장으로 열어 2단계 예와 비교해 고치기 |

---

## 7. 알아 둘 위험

- **보안**: 확장과 설치 hook은 에이전트 서버 계정의 권한으로 아무 코드나 실행할 수 있습니다. 설치 전에 소스를 확인하세요.
- **컨테이너 격리 프로파일** (`isolation: container`): Windows에서 빌드한 파일은 Linux 컨테이너에서 돌지 않습니다. 방법 C의 공용 폴더는 컨테이너에 연결되지 않습니다. 이런 프로파일은 컨테이너 이미지 안에 설치해야 하며, **이 경우는 시험하지 않았습니다.**
- **시험한 범위**: Pi 1.5.0에서 로컬 패키지를 절대 경로로 연결하면 오프라인 모드와 복사된 agent 폴더에서도 읽히고, 상대 경로는 읽히지 않는 것을 확인했습니다. npm 원격 설치(방법 B)는 Pi 코드를 읽어 확인한 동작이며, 실제로 내려받아 보지는 않았습니다.
