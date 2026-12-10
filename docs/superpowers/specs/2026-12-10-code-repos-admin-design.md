# 코드 저장소 관리 화면 설계

상태: 2026-12-10 승인, 구현됨

## 왜 하는가

`code_at`·`code_pr`을 쓰려면 지금은 서버의 설정 파일에 `CODE_REPOS_FILE=<경로>`를 손으로 적고, 그 경로에 저장소 목록 JSON을 손으로 만들어야 한다. 데스크탑 앱은 이 줄을 쓰지 않으므로 앱 사용자는 `cowork.env`를 직접 고쳐야 하고, 고치지 않으면 프로파일에 저장소 이름을 적어도 도구가 생기지 않는다. 이때 라이브러리 화면에는 `code` 카테고리가 그대로 보이고 서버 기록에도 아무 줄이 남지 않는다(2026-12-10에 포장된 앱에서 확인).

관리 화면에서 저장소 목록을 등록하면 다시 시작 없이 켜지게 한다.

## 목표

- 관리자가 관리 화면 **코드 저장소**에서 저장소(이름, 주소, 브랜치)를 더하고 고치고 지운다.
- 저장하면 새 세션부터 반영된다. 서버를 다시 시작하지 않는다.
- 화면이 목록 파일의 전체 경로와, 코드 읽기가 꺼져 있는 까닭(git 없음 등)을 보여 준다.
- 데스크탑 앱에서 `cowork.env`를 손대지 않고 켤 수 있다.

## 하지 않는 것

- 목록 파일의 경로를 화면에서 고르기. 위치는 고정이다(아래 "정한 것" 1).
- 받아 둔 사본 폴더(`agent/code/<이름>/`) 지우기.
- git 인증(토큰, SSH 키) 관리. 지금처럼 서버 계정의 git 설정에 둔다.
- 저장소별로 쓰는 프로파일 보여 주기, 저장할 때 원격 접속 시험.

## 해서는 안 되는 것

- `CODE_REPOS_FILE`을 손으로 적어 둔 기존 설치의 동작이 바뀌는 것.
- 화면에서 받은 값으로 서버의 임의 파일을 쓰는 것.
- 주소에 든 인증 정보가 파일, 기록, 감사 로그에 남는 것.

## 정한 것 (2026-12-10 사용자 승인)

1. **파일 위치는 고정이다.** `NFS_ROOT/agent/registry/code-repos.json`(라이브러리 등록부 `library.json` 옆). 화면은 이 경로를 보여 주기만 한다.
2. **`CODE_REPOS_FILE`이 비어 있으면 에이전트 서버가 이 파일을 읽는다.** 파일이 없거나 빈 배열이면 꺼진 상태다. `CODE_REPOS_FILE`을 적은 설치는 지금처럼 그 파일만 읽고, 화면은 읽기 전용이 된다.
3. **등록부를 읽는 서버는 git이 없어도 시작한다.** 코드 읽기만 꺼지고 화면에 까닭이 보인다. `CODE_REPOS_FILE`을 적은 설치는 지금처럼 시작하지 않는다.
4. **화면에서 받는 주소는 원격 주소뿐이다.** 로컬 폴더는 `CODE_LOCAL_REPOS=true`인 서버에서만 받는다. 데스크탑 앱은 이 값을 켠다.
5. **지우기는 목록에서만 뺀다.** 사본 폴더는 남는다.

## 살펴본 방법

| 방법 | 장점 | 단점 |
|---|---|---|
| A. 고정 위치의 등록부 파일을 관문이 쓰고 에이전트 서버가 기본으로 읽는다 (고름) | 다시 시작이 없다. 서버 여러 대에서도 공유 저장소로 닿는다. 임의 경로 쓰기가 없다. 라이브러리 등록부와 같은 꼴이다 | 에이전트 서버의 "변수가 없으면 꺼짐" 규칙이 "등록부가 비면 꺼짐"으로 바뀐다 |
| B. 서버 설정 화면에서 `CODE_REPOS_FILE` 경로를 고치고 그 파일을 화면에서 편집한다 | 요청한 말 그대로다 | 관리자가 웹으로 아무 파일이나 덮어쓴다. 경로를 바꿀 때마다 다시 시작한다. 단일 노드 실행기 설치에서만 된다 |
| C. 앱이 켤 때 `CODE_REPOS_FILE`을 고정 경로로 써 준다 | 서버 코드가 안 바뀐다 | 앱에서만 된다. git이 없는 PC에서는 앱이 켜지지 않는다 |

## 동작

### 에이전트 서버

- `src/shared/paths.ts`에 `codeReposFile`(`registry/code-repos.json`)을 더한다.
- 시작할 때:
  - `CODE_REPOS_FILE`이 있으면 지금과 같다(파일 검사, git 검사, 실패하면 시작하지 않음).
  - 없으면 등록부를 읽는 방식으로 `createCodeRepos`를 만든다. git이 없으면 만들지 않고 `code repositories are off: git is not available`을 한 번 남긴다.
- 등록부 방식에서 파일이 없으면 빈 목록이다(기록을 남기지 않는다). 읽을 수 없거나 모양이 틀리면 지금처럼 마지막으로 읽은 올바른 내용을 쓴다.
- 등록부 방식에서는 아래 "주소 규칙"에 맞지 않는 항목을 건너뛰고 `code repository "<이름>" left out: its url is not allowed here`를 한 번 남긴다. 등록부 폴더는 관문 계정이 쓰는 곳이므로 에이전트 서버도 스스로 검사한다.
- `GET /internal/health`에 `code`를 더한다: `"file"`(`CODE_REPOS_FILE` 사용), `"registry"`(등록부 사용), `"no-git"`(등록부 방식인데 git 없음).
- 세션을 시작할 때 프로파일에 `codeRepos`가 있는데 서버의 코드 읽기가 꺼져 있으면(`"no-git"`) `profile <이름>: code repositories skipped, git is not available on this server`를 남긴다. 이름이 목록에 없을 때의 기존 경고는 등록부 방식에서도 그대로 나온다.
- 새로 등록한 저장소는 처음 `code_at`을 부를 때 복제한다(지금 규칙 그대로. 큰 저장소는 첫 호출이 `timed out`일 수 있다).

### 주소 규칙 (등록부에만 적용)

`src/shared/code-repos.ts`로 `parseCodeRepos`를 옮기고, 등록부용 검사 `checkManagedRepo(repo, { local })`를 더한다. 관문(저장할 때)과 에이전트 서버(읽을 때)가 같은 함수를 쓴다.

- 받는 주소: `https://…`, `http://…`, `ssh://…`, `사용자@호스트:경로`. 호스트는 `-`로 시작하지 않는다.
- `local`이 참이면 절대 경로의 폴더도 받는다(`C:/…`, `C:\…`, `/…`). `file://`은 받지 않는다.
- 그 밖(`ext::`, `git://`, 상대 경로, `-`로 시작하는 값)은 거절한다.
- 인증 정보가 든 주소는 지금 규칙으로 거절한다.
- 주소 2000자, 브랜치 200자까지. 브랜치는 `A-Za-z0-9._/-`만, `-`로 시작하지 않는다.
- 저장소는 50개까지. 이름 규칙과 중복 검사는 지금과 같다.

`CODE_REPOS_FILE`로 적은 파일에는 이 규칙을 적용하지 않는다.

### 관문

- `GET /v1/admin/code-repos` (관리자)
  ```json
  { "source": "registry", "file": "<전체 경로>", "repos": [{ "name": "", "url": "", "branch": "" }],
    "local": false, "error": "code-repos.json: …", "servers": [{ "id": "", "code": "registry" }] }
  ```
  - `source`: 관문 자신의 환경에 `CODE_REPOS_FILE`이 있으면 `"file"`(단일 노드 실행기는 모든 값을 관문에도 넘긴다), 아니면 `"registry"`.
  - `"file"`이면 `file`은 그 경로이고 `repos`는 그 파일을 읽은 것이다(읽지 못하면 빈 배열과 `error`).
  - `local`: 관문 환경의 `CODE_LOCAL_REPOS === "true"`.
  - `servers`: 살아 있는 에이전트 서버마다 health의 `code`. 값이 없는 옛 서버는 넣지 않는다.
- `PUT /v1/admin/code-repos` (관리자) 본문 `{ "repos": [...] }`. 목록 전체를 바꾼다.
  - `source`가 `"file"`이면 409 `code repositories are managed by CODE_REPOS_FILE on this server`.
  - 검사에 걸리면 422 `code-repos.json: item <n>: <까닭>`.
  - 잠금 아래에서 쓴다(라이브러리와 같다). 쓰지 못하면 500 `code repository registry is not writable`.
  - 감사 로그 대상은 저장소 이름 목록이다. 주소는 넣지 않는다.
  - 응답은 GET과 같다.
- 서버 설정 표(`settings-table.ts`)에 파일 전용 항목 `CODE_LOCAL_REPOS`("guard" 묶음)를 더한다.

### 화면 (웹 화면과 앱 화면 양쪽)

- 관리 메뉴 "에이전트 설정"에 **코드 저장소**를 더한다(`web/src/admin/CodeRepos.tsx`, `desktop/web/src/admin/CodeRepos.tsx`).
- 위쪽에 `목록 파일: <전체 경로>`를 보여 준다.
- 표: 이름, 주소, 브랜치, 지우기. 아래에 **저장소 추가**와 **저장**.
- 상태 문구:
  - `source`가 `"file"`: "서버 설정 파일의 CODE_REPOS_FILE로 관리합니다. 이 화면에서는 고칠 수 없습니다." 표는 읽기 전용.
  - `servers`에 `"no-git"`: "서버 <id>에 git이 없어 코드 읽기가 꺼져 있습니다."
  - `servers`에 `"file"`인데 `source`가 `"registry"`: "서버 <id>는 자신의 CODE_REPOS_FILE을 읽습니다. 이 목록이 적용되지 않습니다."
  - `error`: 그 글 그대로.
- 지우기를 누르면 줄 아래에 "받아 둔 사본 폴더(agent/code/<이름>)는 남습니다. 같은 이름을 다른 주소로 다시 쓰려면 그 폴더를 지워야 합니다."
- 저장 뒤: "저장했습니다. 새 세션부터 적용됩니다. 프로파일의 코드 저장소 칸에 이름을 적어야 그 프로파일이 읽습니다."
- 주소 칸 도움말은 `local`에 따라 로컬 폴더 설명을 넣거나 뺀다.
- 프로파일 화면의 코드 저장소 도움말을 "관리 화면 **코드 저장소**에 등록한 이름(또는 서버의 CODE_REPOS_FILE에 있는 이름)만 적용된다"로 고친다.

### 데스크탑 앱

- `ownedSettings`에 `CODE_LOCAL_REPOS: "true"`를 더한다. 이 PC의 내 저장소 폴더를 바로 읽힐 수 있다.
- `CODE_REPOS_FILE`은 여전히 쓰지 않는다. 손으로 적은 사용자는 지금처럼 그 파일이 우선한다.

## 위험

- **관리자가 서버 계정으로 임의 주소에 git 접속을 시킬 수 있다.** 사내 주소 포함이다. 관리자 권한의 일로 받아들이고 주의사항 문서에 적는다.
- **`CODE_LOCAL_REPOS=true`인 서버에서는 관리자가 서버의 아무 git 폴더나 세션이 읽게 할 수 있다.** 앱 전용 값으로 두고 문서에 적는다.
- **git이 없는 서버에서 조용히 꺼진다.** 화면 문구와 기록 한 줄로 알린다.
- **기존 설치:** 변수가 없던 서버도 이제 등록부를 읽지만, 파일이 없으면 지금처럼 아무 프로파일도 도구를 받지 않는다. 달라지는 것은 프로파일에 이름이 있을 때 "not configured" 경고가 남는다는 것뿐이다.

## 함께 고칠 것

- 예제(`examples/*`): 관리 엔드포인트를 다루지 않으므로 바뀌지 않는다(구현에서 다시 확인).
- 테스트: `test/agent-server/`(등록부 방식, git 없음, 주소 규칙), `test/gateway/`(GET/PUT, 409, 422, 감사), `test/web/`·`test/desktop-web/`(화면 규칙), `test/desktop/`(`ownedSettings`).
- 문서: `docs/runbook.md` 20장과 환경 변수 표, `docs/ops-manual.html` 7.12, `docs/design-overview.html`, `docs/code-at-cautions.md`, `docs/desktop-app-cautions.md`, `desktop/README.md`(앱이 정하는 값의 수), `desktop/web/docs/parity.md`, `single-node.env.example`, `GLOSSARY.md`("코드 저장소 등록부").

## 구현하는 사람에게 맡기는 것

- `createCodeRepos` 안에서 두 방식을 나누는 꼴.
- 관문이 health의 `code`를 모으는 자리(서버 화면이 쓰는 기존 경로를 따른다).
- 화면의 칸 배치와 저장 전 검사 문구.

## 구현에서 달라진 점

| 설계 | 구현 | 까닭 |
|---|---|---|
| 422는 `code-repos.json: item <n>: <까닭>` | 항목 하나의 규칙은 그대로이고, 목록 전체의 규칙은 항목 번호 없이 `code-repos.json: duplicate name "<이름>"`, `code-repos.json: at most 50 repositories` | 중복과 개수는 한 항목의 일이 아니다. 중복 문구는 `parseCodeRepos`의 기존 문구를 그대로 쓴다 |
| `error`의 예 `"code-repos.json: …"` | 오류가 없으면 `null`. `source`가 `"file"`이면 글머리가 `CODE_REPOS_FILE: …`이고, 읽지 못하면 `<글머리>: unreadable`(경로를 싣지 않음) | 라이브러리 화면(`GET /v1/admin/library`)과 같은 꼴. 파일 시스템 오류 글에는 경로가 들어 있다 |
| 지우기를 누르면 줄 아래에 사본 폴더 안내 | 줄 아래에 안내 글 뒤에 "이 저장소를 목록에서 뺄까요?"와 예/아니오를 붙여, 예를 눌러야 줄이 빠진다(저장해야 파일에 반영) | 라이브러리 화면의 지우기와 같은 확인 방식. 안내를 읽기 전에 줄이 사라지지 않게 |
| 등록부 방식의 시작 | git이 있으면 `CODE_FETCH_SEC`·`CODE_KEEP_DAYS`·`CODE_TIMEOUT_SEC`을 시작 때 읽는다. 범위를 벗어난 값이 있으면 예전과 달리 `CODE_REPOS_FILE` 없이도 시작하지 않는다. 시작 뒤 받아 두기(warm)도 `CODE_REPOS_FILE`과 같이 돈다 | `createCodeRepos`를 두 방식에 같은 설정으로 만든다. 값은 서버 설정 화면이 범위를 검사하므로 손으로 고친 경우만 걸린다(`docs/code-at-cautions.md`) |
| `checkManagedRepo(repo, { local })` | 까닭 문자열(주소를 싣지 않음) 또는 규칙에 맞으면 `null`을 돌려준다. 공백과 제어 문자가 든 주소도 거절한다 | 관문은 그 글로 422를 만들고 에이전트 서버는 그 항목을 뺀다. 같은 함수를 두 쪽이 쓴다 |
| 화면 아이콘 | 기존 `folder` 아이콘 | 두 화면의 `icons.tsx`가 이미 다르므로 새 아이콘을 더하지 않았다 |
