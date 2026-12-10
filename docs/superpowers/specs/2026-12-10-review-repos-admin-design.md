# PR 리뷰 연결 목록 관리 화면 설계

상태: 2026-12-10 승인, 구현됨

앞선 설계: `docs/superpowers/specs/2026-12-10-code-repos-admin-design.md`(코드 저장소 관리 화면). 이 설계는 그 위에 쌓는다.

## 왜 하는가

리뷰 연결 서비스(`src/review-bridge/`)는 어느 GitHub 저장소의 PR을 어느 프로파일로 리뷰할지를 `REVIEW_REPOS_FILE`이 가리키는 JSON 파일에서 읽는다. 이 값은 필수라 없으면 서비스가 시작하지 않고, 파일은 서버에서 손으로 만들어야 한다. 서버 설정 표에도 없어 관리 화면에서는 이 설정이 있는지조차 보이지 않는다.

코드 저장소를 관리 화면에서 등록하게 되었으므로, 그 저장소를 리뷰에 잇는 목록도 같은 화면에서 고치게 한다.

## 목표

- 관리자가 관리 화면 **코드 저장소** 아래의 "PR 리뷰 연결" 묶음에서 항목(GitHub 저장소, 코드 저장소 이름, 프로파일, 댓글 방식)을 더하고 고치고 지운다.
- 저장하면 리뷰 연결 서비스의 다음 요청부터 반영된다. 서비스를 다시 시작하지 않는다.
- 항목이 가리키는 프로파일이 그 저장소의 PR을 읽지 못하는 상태면 화면이 알려 준다.

## 하지 않는 것

- 리뷰 연결 서비스가 떠 있는지, 이 목록을 실제로 읽는지 보여 주기(아래 "정한 것" 4).
- 리뷰 연결 서비스의 다른 값(`REVIEW_KEY`, `GITHUB_TOKEN`, `GITHUB_WEBHOOK_SECRET` 등) 관리.
- 단일 노드 실행기나 데스크탑 앱이 리뷰 연결 서비스를 띄우게 하기.

## 해서는 안 되는 것

- `REVIEW_REPOS_FILE`을 적어 둔 기존 설치의 동작이 바뀌는 것.
- 맞지 않는 항목 때문에 저장이 막혀, 프로파일을 나중에 고치는 순서로 일할 수 없게 되는 것.

## 정한 것 (2026-12-10 사용자 승인)

1. **코드 저장소와 같은 방식이다.** 파일은 `NFS_ROOT/agent/registry/review-repos.json` 고정. `REVIEW_REPOS_FILE`이 비어 있으면 서비스가 이 파일을 읽고, 적어 둔 설치는 지금처럼 그 파일만 읽는다. 등록부 파일이 없으면 빈 목록으로 시작한다. `REVIEW_REPOS_FILE`은 필수에서 선택이 된다.
2. **새 메뉴를 만들지 않는다.** **코드 저장소** 화면 아래에 "PR 리뷰 연결" 묶음을 둔다. 코드 저장소 이름과 프로파일은 선택 상자에서 고른다.
3. **맞지 않는 항목도 저장한다.** 화면에 경고만 보인다.
4. **서비스 상태는 보여 주지 않는다.** 고정 안내 한 줄만 둔다.

## 살펴본 방법

| 방법 | 장점 | 단점 |
|---|---|---|
| A. 등록부 파일을 관문이 쓰고 리뷰 연결 서비스가 기본으로 읽는다 (고름) | 코드 저장소와 같은 꼴이다. 서비스는 이미 `NFS_ROOT`를 받고 요청마다 파일을 다시 읽는다 | 관문은 서비스가 이 파일을 읽는지 알 수 없다 |
| B. 서비스가 관문에 목록을 물어본다(새 엔드포인트) | 파일 권한이 필요 없다 | 관문이 죽으면 리뷰가 멈춘다. 서비스 쪽 호출과 인증을 새로 만든다 |
| C. 서버 설정 표에 `REVIEW_REPOS_FILE`을 올려 경로만 보여 준다 | 가장 작다 | 내용은 여전히 손으로 고친다 |

## 동작

### 공통

- `parseReviewRepos`를 `src/review-bridge/config.ts`에서 `src/shared/review-repos.ts`로 옮긴다(관문과 서비스가 같은 검사를 쓴다). 오류 글머리를 인자로 받는다: 손으로 적은 파일은 지금처럼 `REVIEW_REPOS_FILE: …`, 등록부는 `review-repos.json: …`.
- 등록부에는 항목 200개 상한을 더한다(`at most 200 items`). 항목의 검사는 지금과 같다: `github`는 `owner/저장소`, `repo`와 `profile`은 이름 규칙, `comments`는 `summary` 또는 `inline`(기본 `summary`), `github` 중복 금지(대소문자 구분 없음).
- `src/shared/paths.ts`에 `reviewReposFile`(`registry/review-repos.json`)을 더한다.

### 리뷰 연결 서비스

- `REVIEW_REPOS_FILE`은 필수 목록에서 뺀다.
  - 있으면 지금과 같다(시작할 때 읽지 못하거나 틀리면 시작하지 않음).
  - 없으면 등록부 파일을 읽는다. 시작할 때 파일이 없으면 빈 목록, 있는데 틀리면 `review-repos.json: <까닭>`을 남기고 빈 목록으로 시작한다(화면에서 고치면 되므로 멈추지 않는다).
- 요청마다 다시 읽는 것과 "틀리면 마지막 올바른 목록을 쓴다"는 지금과 같다. 등록부 방식에서 파일이 없어졌으면 빈 목록이다.
- 목록에 없는 저장소의 요청은 지금 규칙대로 답한다(바꾸지 않는다).

### 관문

- `GET /v1/admin/review-repos` (관리자)
  ```json
  { "file": "<전체 경로>", "items": [{ "github": "", "repo": "", "profile": "", "comments": "summary" }],
    "error": null, "warnings": [{ "github": "", "why": "" }] }
  ```
  - `error`: 파일을 읽지 못하거나 틀리면 `review-repos.json: …`(경로는 넣지 않는다), 아니면 `null`.
  - `warnings`: 항목마다 아래를 순서대로 보고 처음 걸린 것 하나.
    - `profile not found`: 그 이름의 프로파일이 없다.
    - `profile does not read this repository`: 프로파일의 `codeRepos`에 `repo`가 없다.
    - `profile does not read pull requests`: 프로파일의 `codePullRequests`가 꺼져 있다.
    - `repository is not registered`: 코드 저장소 등록부를 쓰는 관문인데(`CODE_REPOS_FILE` 없음) `repo`가 등록부에 없다.
- `PUT /v1/admin/review-repos` (관리자) 본문 `{ "items": [...] }`. 목록 전체를 바꾼다.
  - 검사에 걸리면 422 `review-repos.json: item <n>: <까닭>`(목록 전체 오류는 번호 없이).
  - 본문 스키마에 `maxItems` 200과 칸마다 `maxLength`를 둔다.
  - 잠금 아래에서 쓴다. 쓰지 못하면 500 `review repository registry is not writable`.
  - 감사 로그 대상은 `github` 이름 목록이다.
  - 응답은 GET과 같다. 경고가 있어도 저장한다.
- 관문은 `REVIEW_REPOS_FILE`을 보지 않는다(서비스의 값이라 관문에 넘어오지 않는다). 409는 없다.

### 화면 (웹 화면과 앱 화면 양쪽)

- **코드 저장소** 화면(`admin/CodeRepos.tsx`)의 저장소 표 아래에 "PR 리뷰 연결" 묶음을 둔다. 저장은 묶음마다 따로 한다(저장소 표의 **저장**과 섞지 않는다).
- 설명: "GitHub 저장소의 PR을 어느 프로파일로 리뷰할지 정합니다. 리뷰 연결 서비스가 읽습니다."
- 고정 안내: "리뷰 연결 서비스에 REVIEW_REPOS_FILE을 적어 두었다면 이 목록은 쓰이지 않습니다."
- `목록 파일: <전체 경로>`.
- 표: GitHub 저장소(`owner/저장소` 입력 칸), 코드 저장소(위 표에 저장된 이름의 선택 상자), 프로파일(프로파일 목록의 선택 상자), 댓글(`요약 댓글` = `summary`, `줄별 댓글` = `inline`), 지우기. 아래에 **연결 추가**와 **저장**.
  - 저장된 값이 선택지에 없으면(지워진 저장소나 프로파일) 그 값을 "(없음) <값>"으로 선택지에 넣어 그대로 보여 준다.
  - 코드 저장소가 `CODE_REPOS_FILE`로 관리되는 관문에서는 그 파일에서 읽은 이름이 선택지다.
- 경고 문구(항목 줄 아래):
  - `profile not found`: "프로파일 <이름>이 없습니다."
  - `profile does not read this repository`: "프로파일 <이름>의 코드 저장소 칸에 <repo>가 없습니다."
  - `profile does not read pull requests`: "프로파일 <이름>의 PR(병합 전 코드) 읽기가 꺼져 있습니다."
  - `repository is not registered`: "코드 저장소 <repo>가 위 목록에 없습니다."
- 저장 뒤: "저장했습니다. 리뷰 연결 서비스의 다음 요청부터 적용됩니다."
- 데스크탑 앱은 리뷰 연결 서비스를 띄우지 않는다. 앱 화면에도 같은 묶음이 들어가지만(ADR 0006) 앱만 쓰는 설치에서는 등록해도 쓰이지 않는다. 이 점은 주의사항 문서에 적는다.

## 위험

- **관문이 서비스의 방식을 모른다.** `REVIEW_REPOS_FILE`을 적어 둔 서비스에는 화면의 목록이 적용되지 않는데 화면은 저장에 성공했다고 말한다. 고정 안내로만 알린다.
- **등록부 폴더 권한.** 리뷰 연결 서비스 계정이 `agent/registry/`를 읽을 수 있어야 한다. 서버 여러 대의 실제 NFS에서는 확인하지 않는다.
- **기존 설치:** `REVIEW_REPOS_FILE` 없이 띄우면 전에는 시작 실패였고 이제는 빈 목록으로 뜬다. 값을 빠뜨린 설치가 조용히 "아무 저장소도 리뷰하지 않는" 상태로 뜰 수 있으므로, 시작할 때 `review repositories: registry (<n> items)`를 한 줄 남긴다.

## 함께 고칠 것

- `examples/review-actions/`(`review.yml`, `README.md`): `POST /review`의 모양은 바뀌지 않는다. README가 `REVIEW_REPOS_FILE`을 필수로 적고 있으면 고친다.
- 테스트: `test/shared/`(옮긴 검사), `test/review-bridge/`(등록부 방식, 파일 없음, 틀린 파일, 필수 목록), `test/gateway/`(GET/PUT, 422, 경고 네 가지, 감사), `test/web/`·`test/desktop-web/`(화면 규칙).
- 문서: `docs/guide-code-review.md`, `docs/runbook.md`(리뷰 장과 환경 변수 표), `docs/ops-manual.html`, `docs/design-overview.html`, `docs/pr-review-cautions.md`, `docs/desktop-app-cautions.md`, `desktop/web/docs/parity.md`, `GLOSSARY.md`("PR 리뷰 연결 목록").

## 구현하는 사람에게 맡기는 것

- 화면 파일을 나눌지(`CodeRepos.tsx` 안에 둘지, 옆 파일로 뺄지).
- 프로파일 목록과 코드 저장소 이름을 화면이 가져오는 길(이미 있는 호출을 쓴다).

## 구현에서 달라진 점

| 설계 | 구현 | 까닭 |
|---|---|---|
| 항목 200개 상한(`at most 200 items`), 칸마다 `maxLength` | `PUT` 본문 검사가 201개 이상, 객체가 아닌 항목, `github` 200자·`repo`·`profile` 64자·`comments` 16자 초과를 먼저 400으로 거절한다(다른 관리 API처럼 숫자 값은 문자열로 바뀐다). `review-repos.json: at most 200 items`는 손으로 고친 등록부를 읽을 때만 나온다(`GET`의 `error`, 서비스 시작 기록) | 코드 저장소 화면과 같은 꼴. 본문 검사가 일을 묶는다 |
| 경고 네 가지를 순서대로 | 검사의 재료를 읽지 못하면 그 검사만 건너뛴다: 프로파일 목록을 읽지 못하면 프로파일 검사 셋을, 프로파일 파일이 깨졌으면(`loadProfile` 실패) 그 프로파일의 두 검사를, 코드 저장소 등록부가 틀렸거나 읽지 못하면 등록 검사를(파일이 없으면 빈 목록으로 보고 검사한다). `profile not found`는 프로파일 폴더 이름과 대소문자까지 같은 이름이 없을 때다 | 깨진 프로파일에 "프로파일 <이름>이 없습니다."를 보이면 틀린 말이 된다. 깨진 프로파일과 등록부는 그 화면에서 따로 보인다. 읽기 실패로 `GET`·`PUT`이 500이 되지 않게 |
| 읽지 못하는 등록부 | 관문 `GET`의 `error`는 `review-repos.json: unreadable`, 서비스 시작 기록은 `review-repos.json: cannot read` | 파일 시스템 오류 글에는 경로가 들어 있다. 관문은 코드 저장소 화면의 문구를, 서비스는 `REVIEW_REPOS_FILE: cannot read`의 문구를 따랐다 |
| 틀린 등록부로 시작하면 `review-repos.json: <까닭>`을 남긴다 | `{"err":"review-repos.json: <까닭>"}`과 글 `starting with an empty repository list` 한 줄, 그리고 `review repositories: registry (<n> items)` 한 줄. 두 줄 모두 서버가 준비될 때(`onReady`) 남기고, `REVIEW_REPOS_FILE`을 적은 설치는 새 줄을 남기지 않는다 | 서비스의 다른 오류 기록과 같은 꼴(고정 글 + `err`). `REVIEW_REPOS_FILE` 설치의 동작과 기록을 바꾸지 않는다 |
| 경고는 항목 줄 아래 | 줄의 GitHub 저장소(대소문자 무시)로 저장된 항목과 경고를 찾아, 저장된 값의 이름으로 문구를 만든다. 고친 뒤 저장하기 전에는 저장된 줄의 경고가 그대로 보인다 | 경고는 관문이 저장된 목록을 보고 낸 것이다 |
| 저장된 값이 선택지에 없으면 "(없음) <값>" | 코드 저장소 목록이나 프로파일 목록을 아직 받지 못했거나 받기에 실패했으면 값을 표시 없이 그대로 보인다 | 코드 저장소 목록은 에이전트 서버마다 상태를 묻느라 늦게 올 수 있다. 그 사이 모든 줄이 지워진 값처럼 보이지 않게 |
| 화면 파일 | `admin/ReviewRepos.tsx`·`admin/review-repos-form.ts`를 따로 두고 `CodeRepos.tsx`가 저장소 표 아래에 붙인다(두 `form`). 새 줄의 선택 상자는 첫 선택지로 시작하고, 선택지가 없거나 값이 비면 "고르세요"를 보인다. 지우기는 묻지 않고 줄을 뺀다(저장해야 파일에 반영) | 저장소 표의 저장·"저장 안 됨"·읽기 전용과 섞이지 않게 한다. 지울 때 남는 것이 없어 확인을 묻지 않는다 |
| 항목의 검사는 지금과 같다(`github`는 `owner/저장소`) | 등록부(`review-repos.json`)는 소유자나 저장소가 `.`·`..`인 `github`도 `item <n>: github must be owner/repository`로 거절한다. `REVIEW_REPOS_FILE`은 예전처럼 받는다 | `../x`, `t/..`가 GitHub API 경로를 다른 곳으로 돌릴 수 있었다(최종 리뷰) |
| 항목 200개 상한 | 등록부는 1 MiB(라이브러리 등록부와 같은 크기)를 넘으면 파일 전체를 거절한다(`review-repos.json: file is larger than 1 MiB`). 관문 `GET`은 읽기 전에 크기를 보고, 서비스는 시작 때 빈 목록, 실행 중에는 마지막 올바른 목록 | 읽는 쪽에 크기 한도가 없었다 |
| 경고 `repository is not registered` | 코드 저장소 등록부를 에이전트 서버와 같은 함수로 읽어, 서버가 규칙에 걸려 빼는 항목도 등록되지 않은 것으로 본다(등록부에 틀린 항목 하나가 있어도 이 검사를 건너뛰지 않는다) | 에이전트 서버가 항목 하나만 빼게 바뀌었다(코드 저장소 설계의 "구현에서 달라진 점") |
| 저장된 값이 선택지에 없으면 "(없음) <값>" | 위 코드 저장소 목록을 읽지 못했으면(`error`) 그 목록도 "불러오지 않음"으로 넘겨 값을 그대로 보인다 | 읽지 못한 목록 때문에 모든 줄이 "(없음) <값>"이었다 |
| 두 묶음은 따로 저장 | 위 저장소 표를 저장하면 이 묶음이 `GET`을 다시 불러 경고를 바꾼다. 저장하지 않은 고침이 있으면 줄은 그대로 두고 경고와 저장된 값만 바꾼다. 저장하는 동안에는 묶음 전체(`fieldset`)를 막는다 | 경고가 낡았고, 저장하는 사이의 고침이 답으로 덮였다. 막힘은 소스 글 검사로만 시험했다 |
| 서비스가 `REVIEW_REPOS_FILE`을 읽다 틀리면 마지막 올바른 목록 | 실행 중에 그 파일이 지워져도 마지막 올바른 목록을 쓴다(등록부는 빈 목록). 이 차이를 시험으로 고정했다 | 시험이 없던 동작이었다 |
