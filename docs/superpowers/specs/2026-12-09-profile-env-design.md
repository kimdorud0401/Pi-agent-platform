# 프로파일의 환경 변수와 실행 경로: 설계

날짜: 2026-12-09. 브랜치: `feat/profile-env`.

## 왜

관리자가 프로파일마다 세션에 환경 변수(예: 프록시 주소, `GH_TOKEN`)를 주고, 특정 폴더의 프로그램을 명령어로 바로 쓰게 하고 싶다. 지금은 방법이 서버 전체에 하나뿐인 `CONTAINER_EXTRA_ARGS`밖에 없고, 컨테이너를 쓰지 않는 프로파일에는 방법이 없다.

## 지금 동작 (코드로 확인)

- 세션 프로세스의 환경 변수는 서버가 정한 것뿐이다: `PI_*`, 경로 검사용 `AGENT_*`, `PATH`, 윈도우의 몇 개(`src/agent-server/pi-adapter.ts`의 `piEnv`).
- 컨테이너 세션에는 서버의 `PATH`를 넘기지 않는다. 이미지의 `PATH`를 쓴다(`src/agent-server/container.ts`의 `containerArgs`). 나머지 변수는 `-e KEY=VALUE`로 명령줄에 실린다.
- 프로파일에는 추가 경로(`extraPaths`)가 이미 있다. `EXTRA_PATH_ROOTS` 안의 폴더를 붙이고, 컨테이너에는 같은 경로로 마운트한다(`session-start.ts`).
- 구독 로그인의 접근 토큰은 관문 전용 폴더에 있고, 관문이 메시지를 보낼 때 헤더(`x-subscription`, 8192자 상한)로 에이전트 서버에 넘기며, 에이전트 서버는 메모리에만 둔다(ADR 0007, `src/gateway/ops.ts`의 `subscriptionHeader`).

## 목표와 범위 밖

목표
- 관리자가 프로파일에 환경 변수, 비밀 환경 변수, 실행 경로를 정한다. 그 프로파일의 새 세션 프로세스에 적용된다.
- 계정 격리와 컨테이너 격리 프로파일 모두에서 같게 동작한다.
- 비밀 값은 `profile.json`, 세션 폴더, 화면, 로그, 프로세스 목록에 나오지 않는다.

범위 밖
- 세션이나 사용자마다 다른 값.
- 프로파일마다 다른 도커 옵션(이미지, 자원, 네트워크). `CONTAINER_*`는 그대로 서버 전체 값이다.
- 에이전트가 자기에게 주어진 비밀 값을 읽지 못하게 하는 것. 세션 안의 명령이 쓰는 값은 에이전트도 읽는다.
- 데스크탑 앱 전용 화면. 앱 화면은 웹 화면과 같은 칸을 갖는다(ADR 0006).

## 접근

비밀 값을 어디에 두느냐가 갈림길이었다.

| 안 | 내용 | 판단 |
|---|---|---|
| `.env`를 세션 폴더에 복사 | 관리자가 만든 파일을 세션마다 복사 | 버림. 파일만으로는 환경 변수가 되지 않고, 사본이 세션 수만큼 공유 저장소에 남고, 토큰을 바꿔도 옛 사본이 남는다 |
| 값을 `profile.json`에 평문으로 | 화면에서 바로 고침 | 버림. 공유 저장소를 읽는 계정과 모든 관리자에게 보인다 |
| 에이전트 서버 로컬 파일 | 호스트의 프로파일별 env 파일 | 버림. 화면에서 관리하려면 관문이 그 호스트에 써야 한다 |
| **관문 전용 폴더 + 넘겨주기** | 관문만 읽는 곳에 두고 메시지를 보낼 때 에이전트 서버에 넘긴다. 에이전트 서버는 메모리에만 둔다 | 채택(Q10). 구독 토큰과 같은 길이다 |

## 정해진 것

| 번호 | 결정 |
|---|---|
| Q1 | 프로파일마다 지정하는 기능을 만든다 |
| Q2 | 다루는 것은 환경 변수와 실행 경로다 |
| Q3 | 관리자만 정한다 |
| Q4 | 데스크탑 앱 전용으로 만드는 것은 없다 |
| Q5 | 계정 격리와 컨테이너 격리 모두에 적용한다 |
| Q6 | 비밀 값과 비밀이 아닌 값을 나눈다. 둘 다 관리 화면에서 관리한다 |
| Q7 | 위험한 이름과 서버가 쓰는 이름은 저장을 거절한다 |
| Q8 | ~~실행 경로는 `EXTRA_PATH_ROOTS` 안의 폴더만 된다~~ (Q11로 바뀜) |
| Q9 | 컨테이너에서는 이미지의 `PATH` 앞에 덧붙인다 |
| Q10 | 비밀 값은 관문 전용 폴더에 두고 에이전트 서버에는 메모리로만 넘긴다. 화면은 값을 다시 보여 주지 않는다 |
| Q11 | 실행 경로는 전용 상한 `RUN_PATH_ROOTS`(에이전트 서버의 파일 설정) 안의 폴더만 된다. 이 상한은 `EXTRA_PATH_ROOTS`·`LIBRARY_ROOTS`·`SCRIPT_ROOT`·금지 구역과 겹치면 서버가 시작하지 않는다(보안 검토 뒤 소유자 결정 "가", Q8을 바꿈) |

## 설계

### 1. 프로파일 설정

`profile.json`에 두 칸을 더한다. 없으면 지금과 같다.

```json
{ "env": { "HTTP_PROXY": "http://proxy:3128" }, "pathDirs": ["/opt/tools/bin"] }
```

- `env`: 이름 → 값. 비밀이 아닌 값만. 20개까지, 값은 4096자까지.
- `pathDirs`: 절대 경로 폴더. 10개까지, 하나에 1024자까지, 같은 폴더를 두 번 쓰지 않는다. 적은 순서대로 `PATH` 맨 앞에 온다.
- 두 칸은 전용 엔드포인트(6절)로만 바꾼다. 원본 편집기(`PUT /v1/admin/profiles/<이름>`)로 바꾸면 400이다(`keepDerived`).

비밀 환경 변수는 `profile.json`에 없다. 관문 전용 폴더의 파일 하나(`auth/profile-secrets.json`, 프로파일 이름 → 이름 → 값, 권한 0600, 맨 위 `#revisions`에 프로파일 → 리비전(5절))에 둔다. 프로파일당 20개까지, 한 프로파일의 넘겨주는 묶음(base64 JSON)이 6144자를 넘지 않게 저장할 때 막는다(구독 토큰 헤더 8192자와 함께 Node의 기본 헤더 한도 16 KiB 안에 들게, 5절). 파일 자체가 깨졌으면(읽지 못함, JSON이 아님, 맨 위가 객체가 아님) 빈 파일로 읽지도 덮어쓰지도 않고 503 `profile secrets file cannot be read`로 거절한다(`subscriptions.json`과 같은 규칙). 한 프로파일의 항목만 이름·값 규칙에 어긋나면(손으로 고친 이름, 나중에 막게 된 이름, 객체가 아닌 항목) 그 항목은 그 프로파일이 쓸 때만 검사해 그 프로파일의 요청만 422 `the secret environment variables of this profile are not valid in the secrets file; clear them and enter them again`으로 거절하고, 다른 프로파일은 그대로 돈다. 파일의 프로파일 이름과 변수 이름은 자기 키로만 찾는다(`constructor` 같은 프로파일 이름).

### 2. 이름 규칙 (두 종류 모두)

- 모양: `^[A-Z_][A-Z0-9_]*$`, 64자까지. 소문자가 든 이름은 쓸 수 없다.
- 거절하는 이름(`src/shared/profile-env.ts`의 `ENV_DENY`, `ENV_DENY_PREFIX`. 대소문자 없이 비교): `PATH`, `HOME`, `NO_PROXY`, `PI_`·`AGENT_`·`LD_`·`DYLD_`로 시작하는 것, `NODE_OPTIONS`, `NODE_PATH`, 윈도우에서 서버가 넘기는 것(`SYSTEMROOT`, `USERPROFILE`, `TEMP`, `TMP`).
- 구현 때 더한 것: 세션이 띄우는 모든 셸에 코드를 넣는 `BASH_ENV`, `ENV`, `SHELLOPTS`, `BASHOPTS`, `PS4`, 윈도우에서 셸을 고르는 `COMSPEC`, `PROGRAMFILES`(Pi가 `ProgramFiles`로 Git Bash를 찾는다), 비밀 값이 함께 실리는 컨테이너 런타임 클라이언트의 동작을 바꾸는 `DOCKER_`·`CONTAINER_`·`CONTAINERS_`·`PODMAN_`·`BUILDAH_`·`XDG_`로 시작하는 것과 `REGISTRY_AUTH_FILE`, `TMPDIR`, `SSL_CERT_FILE`, `SSL_CERT_DIR`, `SSH_AUTH_SOCK`(보안 검토 뒤 더함). `HTTP_PROXY`·`HTTPS_PROXY`는 막지 않는다. 두 화면의 사본은 시험이 서버 목록과 비교한다.
- 한 프로파일에서 같은 이름을 `env`와 비밀 양쪽에 둘 수 없다(409).
- 값에 줄바꿈(`\r`, `\n`)과 NUL은 안 된다.
- 검사는 저장할 때(관문)와 세션을 띄울 때(에이전트 서버의 `validateProfile`, 넘겨받은 헤더의 `decodeSecrets`) 둘 다 한다. 손으로 고친 `profile.json`이 규칙을 어기면 그 프로파일은 읽기 오류(422)다.
- 오류 문구: 이름 `must be 1-64 characters of A-Z, 0-9 and _, not starting with a digit`, 막는 이름 `is reserved: the server sets it or it can run code in every session`, 값 `must be a string of at most 4096 characters without line breaks or NUL`.

### 3. 실행 경로 규칙

- 범위는 에이전트 서버의 파일 설정 `RUN_PATH_ROOTS`다(Q11). `EXTRA_PATH_ROOTS`와 같은 모양(절대 경로를 OS 경로 구분자로 이음)과 같은 금지 구역 검사(`parseExtraRoots`)이고, 비우면 실행 경로가 꺼진다. 그에 더해 각 폴더가 `EXTRA_PATH_ROOTS`, `LIBRARY_ROOTS`, `SCRIPT_ROOT`의 폴더를 포함하거나 그 안에 있으면 에이전트 서버가 시작하지 않는다(`extra-paths.ts`의 `parseRunPathRoots`, `RUN_PATH_ROOTS: "<경로>" overlaps EXTRA_PATH_ROOTS, LIBRARY_ROOTS or SCRIPT_ROOT`). 금지 구역이나 에이전트 서버에 준 `WIKI_RUN_DIR`(와 이 호스트의 `<임시 폴더>/lot-wiki-run`. 관문은 관문에 준 값으로 같은 검사를 함)와 겹치면 `RUN_PATH_ROOTS: "<경로>" overlaps a folder that must stay private`. 로그 구조화 서비스에만 `WIKI_RUN_DIR`을 준 설치는 같은 값을 에이전트 서버에도 줘야 한다.
  - 왜: 실행 경로는 `PATH` 맨 앞이라, 세션이 그 안에 쓸 수 있으면 `git` 같은 이름의 프로그램을 심어 같은 실행 경로를 쓰는 모든 프로파일의 세션을 가로챌 수 있다. 처음 설계(Q8)는 실행 경로를 추가 경로와 같은 `EXTRA_PATH_ROOTS` 안에서 골라, 다른 프로파일의 세션이 같은 폴더를 쓰기 추가 경로나 워크스페이스로 받을 수 있었다(보안 검토 1번).
  - `LIBRARY_ROOTS`와 `SCRIPT_ROOT`는 세션에 읽기 전용이지만, 라이브러리 원본은 사람과 다른 프로그램이 채우고 스크립트는 서버 계정 권한으로 세션 격리 밖에서 돌므로 조건 없이 겹침을 막는다.
  - 세션이 쓰기로 받는 폴더는 모두 `EXTRA_PATH_ROOTS` 안(워크스페이스, 그룹 워크스페이스, 자식 세션이 물려받는 부모의 워크스페이스, 세션 추가 경로, 프로파일 `extraPaths`)이거나 금지 구역 안(세션 폴더와 `uploads`, 실행 복사본, 코드 저장소 작업 폴더, lot 폴더)이므로 실행 경로 안에 있을 수 없다. 자유 프로파일의 워크스페이스는 아무 폴더나 되므로 `RUN_PATH_ROOTS` 안(같은 폴더 포함)이면 422 `workspace "<경로>" is inside RUN_PATH_ROOTS`로 거절한다(범위를 품는 상위 폴더는 된다).
  - 자유 프로파일 세션은 경로 차단이 없어 서버 계정이 쓸 수 있는 곳 어디에나 쓴다. 셸 도구가 있는 계정 격리 세션도 경로 차단이 명령 글만 보므로 스크립트를 거쳐 서버 계정 권한으로 쓸 수 있다. 그래서 `RUN_PATH_ROOTS`의 폴더는 서버 계정이 쓸 수 없게 다른 계정 소유로 두라고 안내한다(주의사항 문서).
- 저장할 때(관문)는 모양만 본다: 절대 경로, 1024자까지, 제어 문자와 `PATH` 구분자(리눅스 `:`, 윈도우 `;`) 없음, 중복 없음, 10개까지. `RUN_PATH_ROOTS`는 에이전트 서버마다 있는 설정이기 때문이다.
- 세션 프로세스를 띄울 때마다 에이전트 서버가 확인한다(`confinement.ts`의 `runPaths`). 있는 폴더이고, 실제 경로가 `RUN_PATH_ROOTS` 안이며 금지 구역, 등록된 자료 라이브러리 `source`, 에이전트 서버에 준 `WIKI_RUN_DIR`, 실제 `EXTRA_PATH_ROOTS` 밖이어야 한다(추가 경로와 같은 검사를 다른 범위로). 반대로 워크스페이스와 추가 경로(쓰기·읽기 모두, 실행 경로가 없는 프로파일도)는 만들 때와 시작할 때 실제 경로가 실제 `RUN_PATH_ROOTS`와 겹치면 `extra path "<경로>" is not an existing directory inside an allowed root`로 거절한다. 시작 검사는 설정의 경로를 한 번 비교하므로, 서버가 뜬 뒤 루트가 링크가 되어 두 범위가 같은 실제 폴더가 되는 경우를 이 검사가 막는다. 아니면 그 세션은 시작하지 않고 422로 까닭을 알린다:
  - `RUN_PATH_ROOTS`가 없으면 `run paths are not enabled on this server (RUN_PATH_ROOTS)`. `EXTRA_PATH_ROOTS` 안이어도 마찬가지다.
  - 그 밖은 폴더마다 `run path "<경로>" is not an existing directory inside an allowed root`(어느 까닭인지는 말하지 않는다).
  - 방어로, 경로 차단이 있는 세션의 실행 경로가 그 세션이 쓸 수 있는 폴더(세션 폴더, 실행 복사본, 쓰기 추가 경로, 워크스페이스)와 겹치면 `run path "<경로>" overlaps a folder this session can write`(`session-start.ts`). 위 두 검사가 먼저 막으므로 이 문구가 나는 설정은 알려진 것이 없다. 자유 프로파일 세션은 이 검사를 하지 않는다(어디에나 쓰므로 뜻이 없고, 범위를 품는 워크스페이스를 막지 않으려고).
- 컨테이너 세션에는 읽기 전용으로 같은 경로에 마운트한다. 에이전트의 읽기 허용 경로(`AGENT_ALLOWED_ROOTS`)에 넣고 쓰기 허용 경로에는 넣지 않는다.
- 자유 프로파일에도 적용한다(경로 검사는 원래 없고 `PATH`만 바뀐다. `RUN_PATH_ROOTS` 검사는 같다).
- 화면은 `GET /v1/extra-paths?profile=<이름>` 응답의 `runPathRoots`(에이전트 서버의 `RUN_PATH_ROOTS`, 보안 검토 뒤 더함)가 비어 있으면 실행 경로 칸을 막는다.

### 4. 세션 프로세스에 넣기

- 계정 격리: `piEnv`가 만든 환경에 `env`와 비밀 값을 먼저 넣고(같은 이름이면 비밀이 이김) 서버가 정하는 이름을 그 위에 쓴다. `PATH`는 실행 경로 + 서버의 `PATH`다.
- 컨테이너 격리:
  - `env`는 지금처럼 `-e KEY=VALUE`.
  - 비밀 값은 `-e KEY`(값 없이)로 넘기고, 값은 런타임 클라이언트(도커 명령) 프로세스의 환경에만 더한다. 명령줄과 프로세스 목록에 값이 나오지 않는다. 클라이언트가 환경을 물려받지 못하면(`CONTAINER_RUNTIME`을 감싼 `sudo`·`ssh`) 값이 조용히 빠지므로, `CONTAINER_RUNTIME`의 요소가 둘 이상이고 그 프로파일에 비밀 값이 있으면 프로세스를 띄우기 전에 422 `this profile has secret environment variables, which cannot reach a container when CONTAINER_RUNTIME is a command with arguments (such as sudo); remove them or run the container runtime directly`로 거절한다(`session-manager.ts`의 `makeSpec`, 판정은 `parseContainerEnv`의 `wrapped`). 값을 명령줄이나 파일로 대신 넘기지 않는다.
  - `pathDirs`가 있으면 이미지 안에서 `sh -c '<스크립트>' sh <dirs> <원래 명령>`으로 띄운다(`container.ts`의 `RUN_PATH_SH`, 폴더는 `:`로 이은 인자 하나). 폴더는 스크립트 글자가 아니라 인자로 넘겨 따옴표나 `$`가 든 이름도 그대로 이름이다. 원래 명령의 프로그램(`node`)은 `PATH`를 바꾸기 전에 찾아, 실행 경로의 같은 이름 프로그램이 Pi를 대신하지 못한다. 없으면 지금과 똑같은 명령이다. 이미지에 `sh`가 있어야 한다.
- 적용 시점은 세션 프로세스를 띄울 때다. 이미 떠 있는 프로세스는 다음에 다시 뜰 때 새 값을 쓴다.

### 5. 비밀 값이 건너가는 길

- 관문은 그 프로파일에 비밀 값이 있으면 메시지를 보낼 때와 대화 기록을 읽을 때 구독 토큰처럼 헤더(`x-profile-env`, base64 JSON, 6144자까지)로 함께 넘긴다(구독 토큰과는 다른 헤더). 대화 기록 읽기도 Pi 프로세스를 띄우기 때문이다(`SessionRunner.history`). 없으면 보내는 것이 지금과 같다.
- 관문이 파일을 읽지 못하면 그 요청은 503 `profile secrets file cannot be read`다. 파일을 읽으므로 비밀 값이 없는 프로파일도 같다. 그 프로파일의 항목만 규칙에 어긋나면 그 프로파일의 요청만 422(1절의 문구)다. 묶음이 6144자를 넘으면(손으로 고친 파일) 비밀 값 없이 띄우지 않고 503 `profile secrets unavailable`, 로그 `profile secrets hand-off refused code=too_large`다.
- 에이전트 서버는 프로파일별로 메모리에만 둔다. 디스크, 로그, 세션 폴더, 감사 기록에 쓰지 않는다. 그 세션을 가진 뒤에 받는다. 헤더가 없는 메시지·기록 요청은 "이제 없음"으로 읽어 메모리에서 지운다(지운 비밀이 남지 않게). 풀 수 없는 헤더는 무시하고 메모리를 바꾸지 않는다(로그 `profile secrets hand-off ignored`).
- 리비전(최종 리뷰 뒤): 관문은 비밀 파일의 `#revisions`(프로파일 → 수)에 프로파일마다 리비전을 두고, 그 프로파일의 항목이 바뀌는 모든 쓰기에서 `max(이전+1, Date.now())`로 올린다(항목이 사라져도 남음). 넘겨주기는 헤더 `x-profile-env-rev`(1~15자리 수)를 함께 싣고, 값을 모두 지운 프로파일은 이 헤더만 보낸다(한 번도 없던 프로파일은 아무것도). 에이전트 서버는 프로파일마다 받은 리비전을 메모리에 두고 그보다 오래된 넘겨주기와 지우기를 무시한다. 리비전 헤더가 없으면(예전 관문) 예전처럼 적용하고, 수가 아니면 넘겨주기 전체를 무시한다. 관문이 값을 읽은 요청이 그 뒤의 지우기·바꾸기 요청보다 늦게 도착해 지운 값을 되살리는 길을 막는다.
- 맡긴 일의 자식 세션은 같은 프로파일이므로 메모리의 값을 쓴다.
- 예약과 메신저가 시작한 턴도 관문을 지나므로 같다.
- 로그 구조화 서비스(위키)는 관문을 지나지 않고 실행 정보를 따로 만든다(`src/log-structurer/wiki.ts`). 그래서 비밀 환경 변수를 받지 못한다. `env`는 받는다(프로파일을 그대로 쓰므로). `pathDirs`는 받지 않는다(그 서비스는 `RUN_PATH_ROOTS`를 읽지 않아 실행 경로를 검사할 수 없고, 셸 없는 고정 도구만 써서 실행 경로를 쓸 일도 없다. 구현 때 바꿈).
- 에이전트 서버를 다시 시작하면 메모리가 비고, 다음 메시지나 기록 읽기가 다시 채운다.
- 관문과 에이전트 서버 사이 구간은 내부 토큰과 같은 조건이다(다른 호스트면 보호된 망).

### 6. 엔드포인트와 화면

모두 관리자 전용이다(비관리자 403, 키 없음 401). 프로파일이 없으면 404. 감사 기록에는 프로파일(`target`)과 변수 이름(`id`)만 남고 값은 남지 않는다.

| 엔드포인트 | 본문 | 답 |
|---|---|---|
| `PUT /v1/admin/profiles/<이름>/env` | `{ env, pathDirs }`(둘 다 필수, 통째로 바꿈. 비우면 칸을 지움) | 200 `{ env, pathDirs }` |
| `GET /v1/admin/profiles/<이름>/secrets` | | 200 `{ names: [...] }`(값은 주지 않음) |
| `PUT /v1/admin/profiles/<이름>/secrets/<변수 이름>` | `{ value }` | 200 `{ names }` |
| `DELETE /v1/admin/profiles/<이름>/secrets/<변수 이름>` | | 200 `{ names }`(없는 이름도 200) |

- 오류: 본문 모양(빠진 칸, 개수 상한, 값 4096자 초과, 빈 실행 경로나 1024자 넘는 실행 경로)은 400(Fastify의 검사 문구). `PUT …/env`의 규칙 위반은 422 `profile "<이름>": env …` 또는 `profile "<이름>": pathDirs …`. 주소의 변수 이름이 틀리면 400 `variable name …`, 비밀 값에 줄바꿈이 있으면 400 `value must be …`. 양쪽에 같은 이름은 409 `<이름> is already a secret environment variable of this profile` / `<이름> is already a plain environment variable of this profile`. 비밀 개수는 422 `a profile has at most 20 secret environment variables`, 크기는 422 `the secret environment variables of this profile would not fit in the 6144-character hand-off`. `profile.json`이 깨졌으면 422 `profile.json is not valid; fix it first`. 비밀 파일이 깨졌으면 503, 그 프로파일의 항목만 규칙에 어긋나면 422(1절). `DELETE /v1/admin/profiles/:name/secrets`(보안 검토 뒤 더함)는 그 프로파일의 항목을 규칙에 맞든 아니든 통째로 지우고 `{ "names": [] }`를 돌려준다(관리자 전용, 감사 기록에는 프로파일 이름만). 원본 편집기(`PUT /v1/admin/profiles/:name`)는 저장된 `profile.json`이 JSON으로 읽히지 않아 `env`를 쓸 수 있을 때도 그 프로파일의 비밀 이름과 겹치면 409다. 비밀 파일은 그때만 읽는다(읽히는 파일은 `keepDerived`가 `env`를 고정하므로, 깨진 비밀 파일이 그 저장을 막지 않게. 최종 리뷰 뒤).
- `PUT …/env`는 비밀 파일 잠금 안에서 프로파일 잠금을 잡고 저장한다(잠금 순서: 비밀 파일 → 프로파일).
- 프로파일을 지우면 그 비밀 값도 지운다(폴더를 지우기 전). 복사로 만든 프로파일은 `env`와 `pathDirs`는 따라가고 비밀 값은 따라가지 않는다. 새로 만들 때 그 이름에 남은 비밀 값(손으로 지운 폴더)도 지운다.
- 화면(웹과 앱 화면 두 벌, `ProfileEnv.tsx`·`profile-env-form.ts`): 프로파일 편집의 "도구·실행" 탭, Pi 설정 아래에 "환경 변수와 실행 경로" 묶음을 둔다. 저장하지 않은 변경은 탭의 ●에 더한다.
  - 환경 변수: 이름과 값을 줄로 더하고(**환경 변수 추가**) 지운다. 안내: "이 프로파일의 세션 프로세스에 넣는 값입니다. 이름은 영문 대문자·숫자·_ 입니다. 비밀이 아닌 값만 넣으세요(최대 20개). 바꾼 값은 세션 프로세스가 다음에 시작할 때 반영됩니다."
  - 실행 경로: 폴더 줄 목록(**실행 경로 추가**). 안내: "이 폴더들에 있는 프로그램을 이름만으로 실행할 수 있습니다. 적은 순서대로 PATH 맨 앞에 옵니다(최대 10개). 있는 폴더의 절대 경로만 쓸 수 있고, 세션을 시작할 때 다시 확인합니다." `/v1/extra-paths`의 `runPathRoots`가 비어 있으면 "서버의 RUN_PATH_ROOTS 설정이 비어 있어 실행 경로를 쓸 수 없습니다."를 보이고 칸을 막는다.
  - 두 칸은 **환경 변수·실행 경로 저장** 하나로 저장한다. 성공 문구 "저장했습니다. 다음에 시작하는 세션부터 반영됩니다".
  - 비밀 환경 변수: 이름과 "설정됨"만 보인다. 값 칸은 쓰기만 되고(비밀번호 칸) 저장 뒤 비워진다. **비밀 환경 변수 추가**, 줄마다 **바꾸기**, **지우기**("<이름>을(를) 지울까요?")가 누르는 즉시 저장한다. 안내문: "세션의 에이전트는 이 값을 읽을 수 있습니다. 권한을 좁힌 값만 넣으세요.", "값은 저장한 뒤 다시 보이지 않습니다. 바꾸거나 지우면 바로 저장되며, 세션 프로세스가 다음에 시작할 때 반영됩니다(최대 20개)."
  - 화면은 서버의 이름 규칙과 한도를 미리 검사하고(`profile-env-form.ts`의 사본), 관문의 영어 오류 문구를 한국어로 바꾼다(`envErrText`, 공용 `errText`가 503을 "잠시 후"로 바꾸기 전에 보는 `envErrOf`). 서버를 바꾸면 이 사본도 손으로 맞춘다. 막는 이름 목록은 시험(`test/shared/profile-env.test.ts`)이 서버 목록과 비교한다. 비밀 환경 변수 목록을 읽지 못해도 환경 변수·실행 경로는 고칠 수 있고, 그 프로파일의 항목이 규칙에 어긋나면(422) "비밀 환경 변수 모두 지우기"가 보인다. 목록을 읽지 못한 동안 "비밀 환경 변수 추가"는 꺼지고(이미 있는 이름의 값을 모르고 덮어쓰지 않게) 알림 끝의 "다시 읽기"가 이름 목록만 다시 읽는다. 저장 중에는 환경 변수·실행 경로 칸도 잠긴다(최종 리뷰 뒤, `canAddSecret`·`listFailure`).
- 예제(`examples/*`)는 관리자 엔드포인트를 다루지 않으므로 영향이 없다(확인함).

### 7. 함께 고친 곳

- 코드: `src/shared/profile-env.ts`(새, 이름 규칙과 넘겨주기 인코딩), `src/shared/profile.ts`(두 칸과 검사), `src/agent-server/pi-adapter.ts`, `container.ts`, `confinement.ts`, `session-start.ts`, `session-manager.ts`(메모리), `http.ts`(헤더 받기), `src/gateway/ops.ts`(헤더 보내기), `src/gateway/profile-env.ts`(새, 비밀 저장과 엔드포인트), `src/gateway/admin.ts`(`keepDerived`, 프로파일 만들기·삭제).
- 화면: `web/src/admin/{Profiles.tsx,ProfileEnv.tsx,profile-env-form.ts}`와 `desktop/web/src/admin/`의 같은 파일, 두 화면의 `api.ts`, 시험(`test/web`, `test/desktop-web`).
- 문서: `docs/runbook.md`, `docs/ops-manual.html`, `docs/design-overview.html`, `docs/profile-session-faq.md`, 새 `docs/profile-env-cautions.md`, `docs/extension-library-cautions.md`·`docs/desktop-app-cautions.md`·`docs/server-settings-cautions.md`·`docs/free-profile-cautions.md`, `desktop/web/docs/parity.md`, `single-node.env.example`(주석), `GLOSSARY.md`, ADR 0009(`docs/adr/0009-profile-secrets-stay-with-the-gateway.md`).

## 구현하며 달라진 것

- 막는 이름을 넓혔다(2절의 "구현 때 더한 것"). 처음 설계의 "알려진 한계"는 `BASH_ENV`를 관리자 책임으로 두었으나 막는 쪽으로 바꿨다.
- 넘겨주기를 기록 읽기에도 싣는다. 처음 설계는 메시지만이었으나 기록 읽기도 Pi를 띄운다.
- 헤더가 없는 요청은 메모리를 지운다(처음 설계는 정하지 않음).
- 컨테이너의 실행 경로는 `sh -c` 감싸기로 넣고, `node`는 `PATH`를 바꾸기 전에 찾는다.
- 위키 실행은 실행 경로를 받지 않는다(처음 설계는 `env`와 함께 받는 것으로 적음).
- 감사 기록에는 규칙에 맞는 이름만 남긴다(이름 칸에 값을 붙여 넣은 경우가 감사 기록에 남지 않게).
- 보안 검토 뒤(2026-12-09): 넘겨주기 상한을 8192자에서 6144자로 낮췄다(구독 토큰 헤더와 함께 16 KiB 안). 한 프로파일의 어긋난 항목이 모든 프로파일을 막지 않게 하고 `DELETE …/secrets`(모두 지우기)를 더했다. 감싸는 `CONTAINER_RUNTIME`에서 비밀 값이 있는 컨테이너 세션을 거절한다. 런타임 클라이언트가 읽는 이름(`PODMAN_`·`BUILDAH_`, `TMPDIR`, `SSL_CERT_FILE`, `SSL_CERT_DIR`, `SSH_AUTH_SOCK`)을 막는 이름에 더했다. 원본 편집기가 비밀과 같은 이름을 409로 거절한다.
- 비밀 파일 자체가 깨지면 빈 파일로 읽지 않고 503으로 멈춘다. 한 프로파일의 항목만 어긋나면 그 프로파일만 422로 멈추고 화면의 "비밀 환경 변수 모두 지우기"로 푼다.
- 실행 경로의 범위를 `EXTRA_PATH_ROOTS`에서 전용 설정 `RUN_PATH_ROOTS`로 옮겼다(Q11, Q8을 바꿈). 시작할 때 쓰기 범위와의 겹침을 막고, 자유 프로파일의 워크스페이스가 그 안이면 거절하며, 실행 경로가 쓰기 폴더와 겹치는 세션은 띄우지 않는다(이전에는 이미 있는 쓰기 마운트를 그대로 썼다). `GET /v1/extra-paths`에 `runPathRoots`를 더했고, 서버 설정 표의 읽기 전용 설정이 40개에서 41개가 되었다.

- 최종 리뷰 뒤(2026-12-09): 비밀 값을 받은 프로세스의 표준 오류 끝부분과 Pi의 오류 문구는 로그와 오류 응답으로 나가기 전에 그 값을 `[secret]`으로 가린다(`pi-adapter.ts`의 `secretMask`).
- 최종 리뷰 뒤: 원본 편집기는 저장된 `profile.json`이 읽히지 않을 때만 비밀 파일을 읽는다(읽히면 `env`가 고정되므로). 깨진 비밀 파일이 읽히는 프로파일의 원본 편집 저장을 막지 않는다.
- 최종 리뷰 뒤: 화면은 비밀 이름 목록을 읽지 못한 동안 "비밀 환경 변수 추가"를 끄고 "다시 읽기"를 보이며, 저장 중에는 환경 변수·실행 경로 칸을 잠근다.
- 최종 리뷰 뒤: 비밀 값은 프로파일 폴더의 철자에만 붙는다. 대소문자를 가리지 않는 저장소에서 다른 철자로 부른 비밀 엔드포인트·`PUT …/env`·프로파일 삭제는 404 `profile "<이름>" not found`, 넘겨주기와 원본 편집기의 겹침 검사는 폴더의 철자로 찾는다(`profile-env.ts`의 `storedName`). 다른 철자로 지운 프로파일의 비밀이 남아 같은 철자의 세션에 넘어가던 길을 막는다.
- 최종 리뷰 뒤: 넘겨주기에 리비전(`x-profile-env-rev`)을 더해, 늦게 도착한 오래된 넘겨주기가 지운 값을 되살리지 못하게 했다(5절).
- 최종 리뷰 뒤: 두 범위의 떨어짐을 세션을 만들고 시작할 때마다 실제 경로로도 본다(실행 경로는 실제 `EXTRA_PATH_ROOTS`와, 워크스페이스·추가 경로는 실제 `RUN_PATH_ROOTS`와). 리뷰어가 정션으로 같은 폴더를 만들어 확인한 길이다. 에이전트 서버에 준 `WIKI_RUN_DIR`(와 이 호스트의 기본값)를 실행 경로와 `RUN_PATH_ROOTS`의 금지 구역에 더했다.

## 알려진 한계 (주의사항 문서 `docs/profile-env-cautions.md`에 적었다)

- 에이전트는 자기 세션의 환경 변수를 읽을 수 있고, 값이 답과 대화 기록에 남을 수 있다. 토큰은 봇 계정의 최소 권한 토큰이어야 한다.
- 그 프로파일을 쓰는 모든 사용자가 같은 토큰으로 움직인다.
- 관문과 에이전트 서버가 같은 OS 계정으로 도는 설치에서는 셸이 있는 세션이 관문 전용 파일을 읽을 수 있다(ADR 0007과 같은 한계).
- 로그 구조화 서비스(위키)는 비밀 환경 변수와 실행 경로를 받지 못한다.
- 이름을 막는 목록은 알려진 위험한 이름만 막는다. 프로그램마다 있는 위험한 변수(예: `GIT_SSH_COMMAND`, `PYTHONPATH`, `NPM_CONFIG_*`, `HTTP(S)_PROXY`, `NODE_TLS_REJECT_UNAUTHORIZED`)는 관리자의 책임이다. `NO_PROXY`를 막으므로 프록시 예외를 정할 수 없다.
- 실행 경로의 프로그램은 세션 권한으로 돈다. 계정 격리에서는 서버 계정 권한이다. 같은 서버의 자유 프로파일 세션과 셸 도구가 있는 계정 격리 세션은 서버 계정이 쓸 수 있는 곳이면 실행 경로에도 쓸 수 있다(그래서 실행 경로 폴더는 다른 계정 소유로 둔다).
- 실행 경로는 세션을 시작할 때만 검사하므로 잘못된 폴더도 저장되고, 그 뒤 메시지가 422로 실패한다.
- 비밀 파일 자체가 깨지면 모든 프로파일의 메시지와 기록 읽기가 503이다(한 프로파일의 항목만 어긋나면 그 프로파일만 422).
- 컨테이너에서 `CONTAINER_RUNTIME`을 감싸는 명령이 환경을 지우면 비밀 값이 조용히 빠진다. 실행 경로에는 이미지의 `sh`가 필요하다.
- 구독 토큰 헤더(8192자)와 비밀 헤더(6144자)가 둘 다 상한이어도 가장 긴 사용자 이름·프로파일 이름·세션 id로 Node의 기본 헤더 한도(16 KiB) 안에 든다(시험함, 15자리 리비전 헤더 포함). 남는 여유는 약 460바이트이고, 길이 상한이 없는 내부 토큰과 에이전트 서버 주소가 그보다 길면 431이 날 수 있다.
- 예전 관문이나 예전 에이전트 서버가 섞이면 오류 없이 값 없는 세션이 뜬다.
- 화면의 막는 이름 목록과 오류 문구 변환은 서버의 사본이라 손으로 맞춘다.

## 검증

- 단위·통합 시험(했다): 이름 규칙(`test/shared/profile-env.test.ts`), 실행 경로 검사(범위 밖, `EXTRA_PATH_ROOTS` 안이어도 `RUN_PATH_ROOTS` 밖이면 거절, 없는 폴더, 루트 밖을 가리키는 심볼릭 링크, 실제 경로의 구분자, 루트 없음), 다른 프로파일의 세션이 실행 경로 안을 워크스페이스·쓰기 경로로 받지 못하는 것(자유 프로파일의 워크스페이스 포함), 실행 경로가 쓰기 폴더와 겹치면 세션을 띄우지 않는 것(`test/agent-server/profile-env.test.ts`), `RUN_PATH_ROOTS`가 쓰기 범위와 양방향으로 겹치면 거절(`test/shared/extra-paths.test.ts`, 실제 에이전트 서버 시작은 `test/agent-server/scripts.test.ts`), `/v1/extra-paths`의 `runPathRoots`(`test/gateway/http.test.ts`), `piEnv`의 `PATH` 순서, 컨테이너 명령줄(값 없는 `-e`, `sh` 감싸기, 없을 때 명령이 지금과 같음)(`test/agent-server/{profile-env,container,pi-adapter}.test.ts`), 헤더 넘기기와 메모리 보관, 헤더가 없으면 지움, 풀 수 없는 헤더는 무시(`test/agent-server/http.test.ts`), 엔드포인트, 비밀 값이 로그·응답·감사·`profile.json`에 없는 것, 프로파일 삭제와 복사, 깨진 비밀 파일의 503(비밀 엔드포인트와 메시지 보내기), 한 프로파일의 어긋난 항목이 그 프로파일만 422로 막고 모두 지우기로 풀리는 것, `constructor`·`toString`·`hasOwnProperty` 이름의 프로파일, 원본 편집기의 409, 두 헤더가 상한일 때 실제 Node 서버가 받는 것, 관문에서 에이전트 서버까지(`test/gateway/profile-env.test.ts`), 감싸는 런타임에서 비밀 값이 있는 세션의 거절(`test/agent-server/profile-env.test.ts`), 화면 사본의 막는 이름 목록 비교(`test/shared/profile-env.test.ts`), 화면의 검사와 오류 변환(`test/web/profile-env-form.test.ts`, `test/desktop-web/profile-env-form.test.ts`), 두 화면의 API 함수.
- 가짜 Pi로 세션이 받은 환경을 확인했다(`test/fixtures/fake-pi.mjs`).
- 실제 도커로 띄우는 확인은 하지 않았다(이 PC는 도커 데몬이 꺼져 있었다). 명령줄 인자 목록과 가짜 런타임(`test/fixtures/fake-runtime.mjs`)으로만 확인했다. 주의사항 문서에 적었다.
- 브라우저(했다, 2026-12-09): 두 화면에서 넣기, 바꾸기, 지우기, 값이 다시 보이지 않는 것. 앱 화면은 앱 창이 아니라 브라우저에서 보았다. 무엇을 보았고 무엇을 보지 않았는지는 주의사항 문서의 "브라우저 확인 기록"에 있다. 최종 리뷰 뒤 더한 화면 동작(비밀 목록을 읽지 못할 때의 "다시 읽기"와 꺼진 추가, 저장 중 잠금)은 브라우저에서 보지 않았다.
