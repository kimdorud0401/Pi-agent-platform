# 운영 안내서 (1단계: 관문 + 에이전트 서버)

대상: 서버를 설치하고 운영하는 사람. 구조 설명은 `docs/superpowers/specs/2026-11-17-agent-server-design.md`를 본다.
구성: 관문(`src/gateway/main.ts`, 공개 `/v1` API) → 에이전트 서버(`src/agent-server/main.ts`, 내부 API) → 세션마다 Pi 프로세스 하나. 모든 상태는 공유 NFS 폴더에 있다.

## 1. NFS 폴더 만들기

`<NFS>`는 NFS 마운트 지점이다. 계정 이름은 예시다.
- `gw`: 관문을 실행하는 계정
- `agent`: 에이전트 서버를 실행하는 전용 저권한 계정. 셸 로그인 없음, 다른 파일 접근 권한 없음
- `ops`: 관리자(프로파일 편집, Pi 설치)

```sh
# 첫 줄의 중괄호 확장은 bash 문법이다(sh/dash에서는 폴더 이름이 그대로 만들어진다)
mkdir -p <NFS>/agent/{runtime/pi,profiles,sessions,servers,auth,lots}
chown -R ops:agentsvc <NFS>/agent/runtime                         # agentsvc: gw와 agent 계정만 든 그룹
chmod -R u+rwX,g+rX,o-rwx  <NFS>/agent/runtime                    # runtime: gw·agent는 읽기만, 그 밖의 계정은 접근 불가
chown -R ops <NFS>/agent/profiles
setfacl -R -m u:gw:rwX,u:agent:rX,m::rwX,o::--- <NFS>/agent/profiles        # 기존 파일: gw 읽기·쓰기, agent 읽기, 그 밖은 없음
setfacl -R -d -m u:gw:rwX,u:agent:rX,m::rwX,o::--- <NFS>/agent/profiles     # 새 파일·폴더도 같은 권한(기본 ACL), 그 밖은 없음
chmod -R o-rwx <NFS>/agent/profiles                                  # 그 밖의 계정은 접근 불가
chown agent:agent  <NFS>/agent/sessions <NFS>/agent/servers <NFS>/agent/lots
chown gw:gw        <NFS>/agent/auth && chmod 700 <NFS>/agent/auth
```
권한은 ACL이 정한다. 관문의 umask는 바꾸지 않는다. 마스크 `m::rwX`를 넓게 두는 이유: 기본 마스크가 좁으면 새로 만든 파일에서 gw의 쓰기나 agent의 읽기가 마스크에 막혀 사라지기 때문이다.
확인(`<프로파일>`은 실제 이름): `getfacl <NFS>/agent/profiles/<프로파일>/agent/models.json` 결과(유효 권한)에 `user:gw:rw-`, `user:agent:r--`가 보여야 한다.
NFSv4 마운트에서는 POSIX `setfacl`이 적용되지 않는다. 이때는 `nfs4_setfacl`로 같은 항목(gw 읽기·쓰기, agent 읽기, 그 밖은 없음)을 주거나, 아래 폴백 그룹 방식을 쓴다.

NFS가 ACL을 지원하지 않으면(NFSv4 ACL도 POSIX ACL도 없으면) 대신 이렇게 한다: `profiles/`를 `gw` 소유, 그룹 `agentsvc`(그룹에는 `gw`와 `agent`)로 두고, 폴더는 2750, 파일은 0640으로 맞추고, 관문은 **umask 027**로 실행한다. `gw`와 `agent`를 그룹에 넣는 명령은 `usermod -aG agentsvc gw`, `usermod -aG agentsvc agent`이다. 그룹은 새로 로그인해야 적용되므로 두 서비스를 재시작한다. 이 방식에서는 `profiles/`가 `gw` 소유(2750)이므로, 운영자는 프로파일을 만들거나 고칠 때 `sudo -u gw ...` 또는 root로 한다. `agent`는 그룹으로 읽기만 하고 쓸 수 없다. `gw`를 그룹에 넣는 이유: 그러지 않으면 관문이 저장하거나 복사한 프로파일 파일이 gw 자신의 그룹으로 만들어져 에이전트 서버가 읽지 못하는데, 저장할 때는 오류가 나지 않는다.

| 폴더 | 쓰는 쪽 | 읽는 쪽 |
|---|---|---|
| `runtime/` | ops | 관문, 에이전트 서버 |
| `profiles/` | ops(폴백 그룹 방식에서는 `gw` 소유라 ops는 `sudo -u gw`/root로만), 관문(관리자 화면의 프로파일 생성·저장) | 관문, 에이전트 서버 |
| `sessions/` | 에이전트 서버 | 관문, 에이전트 서버 |
| `servers/` | 에이전트 서버 | 관문 |
| `lots/` | 에이전트 서버(작업 폴더), 다른 시스템(`summary.md`, `index.jsonl`) | 에이전트 서버 |
| `auth/` (`keys.json`, `users.json`) | 관문 | 관문만 |

- **`profiles/<이름>/agent/models.json`에는 모델 서버 접속 키(자격 증명)가 들어 있다.** 모든 사용자에게 읽기를 열지 않는다(`a+rX` 금지). 위 ACL 명령으로 `gw`와 `agent` 계정에만 준다(ACL을 쓸 수 없으면 위 폴백 그룹).
- **관문 계정 `gw`는 `sessions/`, `servers/`에 읽기 권한, `profiles/`에 읽기·쓰기 권한이 있어야 한다.** 쓰기가 없으면 관리자 화면의 프로파일 생성·저장이 500(`internal error`)으로 실패한다.
- **관리자 화면에서 프로파일을 다른 프로파일로부터 만들면 `agent/models.json`(접속 키)도 함께 복사된다.** 복사본도 같은 기본 ACL을 받으므로 `agent`는 읽기만 하고 프로파일을 바꿀 수 없다. 그래서 세션(셸 도구 포함)이 프로파일을 바꾸는 일은 없다.
- `gw`가 만든 파일은 `gw` 소유다. `ops`가 그 파일을 고치려면 root(sudo)로 고치거나, ACL `d:u:ops:rwX`를 함께 준다.
- 프로파일 쓰기는 `gw`와 ops만 가진다. 그래서 관리자 화면에서 `profile.json`의 `allowShellWithoutContainer`를 켤 수 있다(3장). 관리자 권한은 이것까지 할 수 있는 사람에게만 준다.
- `lots/`에 `summary.md`, `index.jsonl`을 쓰는 다른 시스템의 계정에는 쓰기 권한이 필요하다. 공유 그룹(예: `lotwriters`)을 만들어 `lots/`를 그 그룹 소유로 하고 setgid(`chmod 2775 <NFS>/agent/lots`)를 건다. `agent` 계정도 그 그룹에 넣는다. 또는 `setfacl -m u:<계정>:rwx,d:u:<계정>:rwx <NFS>/agent/lots`(ACL) 로 준다.
- **에이전트 서버 호스트는 `auth/`를 마운트하지 않는다.** NFS를 통째로 마운트해야 하면 `auth/`를 별도 export로 분리하거나 `agent` 계정이 접근할 수 없게 700으로 막는다. 에이전트 서버 코드는 이 경로를 읽지 않는다.
- 원본 로그 폴더(`LOG_ROOT`, 예: `/data/lot-logs`)는 에이전트 서버에 읽기 전용으로 마운트한다. 다른 시스템이 `<LOG_ROOT>/<lot>/`로 복사해 넣는다.
- 에이전트 서버는 반드시 전용 저권한 계정으로 실행한다. 경로 차단(`path-guard`)은 같은 계정의 다른 세션을 읽지 못하게 하는 장치이고, 계정 권한이 최종 방어선이다.

## 2. Pi 설치 (폐쇄망)

Node 22.19 이상이 필요하다(`node -v`). 사내 npm 미러에 `@earendil-works/pi-coding-agent@1.5.2`와 의존 패키지가 있어야 한다(없으면 미리 올린다).

```sh
mkdir -p <NFS>/agent/runtime/pi/1.5.2 && cd <NFS>/agent/runtime/pi/1.5.2
npm init -y
npm install --ignore-scripts @earendil-works/pi-coding-agent@1.5.2
ls node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js    # 서버가 쓰는 경로
```

서버는 프로파일의 `runtimeVersion`으로 `runtime/pi/<버전>/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js`를 찾는다. `--ignore-scripts`는 설치 스크립트가 돌지 않게 한다.

**`grep`/`find` 도구에는 `rg`(ripgrep)와 `fd`(또는 `fdfind`)가 필요하다.** Pi는 이것들을 PATH 또는 `profiles/<프로파일>/agent/bin`에서 찾고, `PI_OFFLINE=1`이므로 없어도 내려받지 않는다. 사내 미러에서 ripgrep과 fd를 에이전트 서버 호스트에 설치하고(에이전트 서버 계정의 PATH에 보여야 한다) 확인한다.
```sh
rg --version
fd --version        # 배포판에 따라 fdfind --version
```

서비스 코드는 관문·에이전트 서버 호스트마다 같은 버전을 두고 `npm ci --omit=dev`로 의존성(`fastify`, `ajv`)을 설치한다. 실행은 `node src/.../main.ts`(Node가 타입을 지우고 실행한다).

서비스 코드를 갱신할 때: 에이전트 서버는 **한 대씩** 순서대로 재시작한다(롤링). 재시작하는 서버가 받은 SIGTERM은 그 서버에서 진행 중이던 요청을 503으로 끝내므로 호출자는 재시도해야 한다. 관문은 다른 서버로 보내고, 내려간 서버의 임대는 반환되어 다음 요청이 다른 서버에서 세션 파일로 이어서 처리한다. 한 대가 완전히 다시 뜬 것(`/internal/health` 응답)을 확인한 뒤 다음 대로 넘어간다.

**예외: 4단계(컨테이너 격리, `meta.json`의 `filesDir: "pi"`)를 처음 들이는 갱신은 롤링으로 하지 않는다.** 이 버전이 만든 세션은 Pi 파일을 `<세션>/pi/`에 두는데, 이전 버전 서버는 이를 모르고 세션 폴더 자체에서 Pi를 띄운다. 섞여 도는 동안 새 세션이 이전 서버로 가면 오류도 로그도 없이 빈 대화로 시작하고, 거기서 한 turn은 새 서버로 돌아오면 보이지 않는다. 그래서 모든 에이전트 서버를 내린 뒤(10장 방식으로 임대 반환 확인) 새 버전으로 함께 올린다. 관문은 그대로 두어도 된다(그동안 요청은 503). **되돌리기도 같다**: 이전 버전으로 되돌리면 이 버전이 만든 세션(`filesDir: "pi"`)은 모두 빈 대화로 보이고, 되돌린 동안 그 세션에서 한 대화는 다시 올렸을 때 보이지 않는다(파일은 세션 폴더에 남는다). 되돌릴 때도 전부 내린 뒤 함께 올리고, 되돌린 동안에는 새 구조 세션을 쓰지 않게 안내한다. 이 갱신 뒤의 갱신은 다시 롤링으로 해도 된다.

## 3. 프로파일 폴더 예시

`<NFS>/agent/profiles/<이름>/` (이름 규칙: 영문·숫자·`.`·`_`·`-`, 최대 64자, `..` 불가)

```
profiles/lot-status/
  profile.json
  agent/
    models.json
    SYSTEM.md
    skills/            (선택)
```

`profile.json`
```json
{
  "agent": "pi",
  "runtimeVersion": "1.5.2",
  "model": "internal/<모델 ID>",
  "tools": ["read", "grep", "find", "ls"],
  "isolation": "account",
  "allowShellWithoutContainer": false,
  "attachLotSummary": true,
  "idleTimeoutSec": 600
}
```
- `tools`를 생략하면 `read,grep,find,ls`. `read`, `grep`, `find`, `ls` 외의 도구(`bash`, `write`, `edit`, `powershell` 등)를 넣으려면 `"allowShellWithoutContainer": true`가 필요하다(도구 이름은 소문자·숫자·`_`·`-`만, `"read,bash"`처럼 쉼표나 공백이 든 값은 거부)(이 경우 경로 차단이 셸을 막지 못한다). `"isolation": "container"`는 아직 지원하지 않아 거부된다.
- `model`은 `<models.json의 provider 이름>/<모델 ID>`.
- `idleTimeoutSec`: 요청이 없으면 이 시간(초) 뒤 프로세스를 내린다.

`agent/models.json` (사내 모델 서버, OpenAI 호환)
```json
{"providers":{"internal":{"baseUrl":"http://<모델 서버>:<포트>/v1","api":"openai-completions","apiKey":"<키>","models":[{"id":"<모델 ID>","contextWindow":64000,"maxTokens":4096}]}}}
```
`contextWindow`는 **실제 모델 값**으로 적는다. Pi가 자동 요약하는 시점이 이 값으로 정해진다. 이 파일에는 접속 정보가 있어 세션 프로세스가 읽지 못하게 막혀 있다(서버가 로컬 복사본을 만들어 쓴다).

`agent/SYSTEM.md`: 시스템 프롬프트(자유 문장). `agent/skills/`: Pi 스킬 폴더(선택). 프로파일 수정은 새로 뜨는 프로세스부터 적용된다.

## 4. 환경변수와 실행

관문 (`gw` 계정)

| 변수 | 필수 | 기본 | 설명 |
|---|---|---|---|
| `NFS_ROOT` | 예 | | `<NFS>` (그 아래 `agent/`) |
| `LOG_ROOT` | 예 | | 원본 로그 경로 |
| `INTERNAL_TOKEN` | 예 | | 관문과 에이전트 서버가 공유하는 비밀값 |
| `PORT` | 아니오 | 8080 | |
| `PUBLIC_URL` | `COOKIE_SECRET`을 쓰면 예 | | 사용자가 브라우저로 여는 주소. 브라우저 주소창의 origin(스킴·호스트·포트)과 **정확히 같아야** 한다(다르면 모든 POST가 403 `cross-site request`). 운영에서는 `https://`(TLS는 앞단 프록시에서 끝내도 된다). `http://`이면 `COOKIE_SECURE=false`가 없을 때 기동 실패 |
| `COOKIE_SECRET` | 아니오 | | 로그인 쿠키 서명 비밀값. 32바이트 이상. 없으면 쿠키 로그인과 `/auth`가 꺼진다. 관문이 여러 대면 모두 같은 값 |
| `ADMIN_SUBJECTS` | 아니오 | | 관리자로 둘 사번 목록(쉼표로 구분) |
| `SESSION_HOURS` | 아니오 | 8 | 로그인 유지 시간(시간). 0 이하면 기동 실패 |
| `COOKIE_SECURE` | 아니오 | true | `false`는 로컬 개발(http)에서만 쓴다. 브라우저는 localhost가 아닌 http 페이지에서 `Secure` 쿠키를 저장하지 않으므로 http `PUBLIC_URL`과 함께 쓰면 기동을 거부한다 |
| `KEY_LOGIN` | 아니오 | true | 화면에서 API 키로 로그인 허용. SAML을 붙인 뒤 `false` |
| `WEB_DIR` | 아니오 | `<저장소>/web/dist`(있을 때) | 화면 파일 폴더. 지정했는데 `index.html`이 없으면 기동 실패 |

```sh
NFS_ROOT=<NFS> LOG_ROOT=/data/lot-logs INTERNAL_TOKEN=<비밀값> PORT=8080 node src/gateway/main.ts
```

에이전트 서버 (`agent` 계정, 서버마다)

| 변수 | 필수 | 기본 | 설명 |
|---|---|---|---|
| `NFS_ROOT`, `LOG_ROOT`, `INTERNAL_TOKEN` | 예 | | 관문과 같은 값 |
| `ADVERTISE_ADDR` | 예 | | 관문이 접속할 `host:port`. 서버 식별자로도 쓰이므로 서버마다 달라야 한다 |
| `PORT` | 아니오 | 8081 | `ADVERTISE_ADDR`의 포트와 같게 한다 |
| `MAX_ACTIVE` | 아니오 | 50 | 동시 활성 Pi 프로세스 상한. 정수가 아니면 기동 실패 |
| `LOCAL_RUN_DIR` | 아니오 | OS 임시 폴더/agent-run | 서버 로컬 디스크. 프로파일 `agent/`의 복사본(접속 키 포함)이 여기에 생긴다. **이 서비스 전용 폴더**여야 하고 절대 경로여야 한다: 기동할 때마다 `.agent-run-dir` 표식이 있는 폴더의 내용만 지우고 권한 700으로 쓴다(없거나 빈 폴더는 첫 기동에 표식을 만든다). 표식 없는 비어 있지 않은 폴더는 지우지 않고 기동을 거부한다 |

컨테이너 설정(`CONTAINER_*`)은 13장.

```sh
NFS_ROOT=<NFS> LOG_ROOT=/data/lot-logs INTERNAL_TOKEN=<비밀값> \
ADVERTISE_ADDR=agent1.example:8081 PORT=8081 MAX_ACTIVE=50 LOCAL_RUN_DIR=/var/lib/agent/run \
node src/agent-server/main.ts
```
종료는 SIGTERM 또는 SIGINT. 필수 변수가 빠지면 이유를 출력하고 바로 종료한다. 프로세스 관리(systemd 등)는 환경에 맞게 구성한다.

## 5. 최초 관리자 키 발급

관문 호스트에서(`gw` 계정, `NFS_ROOT`만 필요):
```sh
NFS_ROOT=<NFS> node src/gateway/main.ts issue-key --subject admin --profiles lot-status --admin --base
```
키(`ak_...`)가 한 번만 출력된다. 저장소에는 해시만 남으므로 분실하면 새로 발급한다. `--base`는 기준 세션에 메시지를 보낼 수 있는 권한(`canWriteBaseSession`)이다. 이 명령에는 만료 옵션이 없다.

이후 키는 관리자 키로 `POST /v1/admin/keys`(발급), `GET /v1/admin/keys`(목록), `DELETE /v1/admin/keys/<id>`(폐기)를 쓴다. `POST /v1/admin/keys`는 본문에 `expiresAt`(ISO 시각)을 받는다. 이미 지난 `expiresAt`으로는 키를 발급할 수 없다(거부된다).

## 6. curl 예시

```sh
GW=http://gateway:8080; KEY=ak_...

# (1) 세션 생성. 기준 세션은 -d '{"profile":"lot-status","base":true,"lot":"L1"}' (base 권한 필요)
curl -s -X POST $GW/v1/sessions -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d '{"profile":"lot-status","name":"test"}'            # -> {"id":"<ID>", ...}

# (2) 메시지: 일반(JSON) 응답, 그리고 스트림(SSE) 응답
curl -s -X POST $GW/v1/sessions/lot-status/<ID>/messages -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d '{"message":"현황 알려줘","stream":false}'           # -> {"text":"..."}
curl -N -X POST $GW/v1/sessions/lot-status/<ID>/messages -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d '{"message":"현황 알려줘","stream":true}'            # -> data: {...} 줄들, 마지막이 {"type":"done",...}

# (3) 복사 (기준 세션 -> 내 복사본)
curl -s -X POST $GW/v1/sessions/lot-status/lot-L1/copy -H "Authorization: Bearer $KEY" -H 'content-type: application/json' -d '{"name":"mine"}'

# (4) 이력
curl -s $GW/v1/sessions/lot-status/<ID>/messages -H "Authorization: Bearer $KEY"
```
기준 세션 ID는 `lot-<lot ID>`. `<NFS>/agent/lots/<lot>/summary.md`가 있으면 그 lot 세션의 메시지마다 앞에 `[lot 현황 요약]`으로 붙는다.

## 7. 에이전트 서버 추가

새 호스트에 같은 코드와 같은 NFS(`auth/` 제외)를 마운트하고 4장의 명령으로 기동한다. `ADVERTISE_ADDR`만 서버마다 다르게 한다. 기동하면 `servers/<ADVERTISE_ADDR>.json`이 생기고 주기적으로 갱신되며, 관문이 자동으로 대상에 넣는다. 관문 설정 변경은 없다. 확인:
```sh
curl -H "x-internal-token: <비밀값>" http://<서버>/internal/health      # -> {"active":0,"max":50}
```
갱신이 끊긴 서버는 관문이 건너뛴다. 서버를 내릴 때는 SIGTERM을 쓴다(진행 중 요청은 중단되고 임대는 반환된다).

## 8. Pi 업데이트 절차

1. 새 버전을 새 폴더에 설치한다(기존 버전은 그대로): `runtime/pi/<새 버전>/`에 2장 명령으로.
2. **경로 규칙 재확인**: 경로 차단(`src/agent-server/path-guard.ts`)은 Pi가 도구 인자의 경로를 해석하는 규칙(`~`, `@` 접두 등)에 맞춰 만들어져 있다. 새 버전의 `node_modules/@earendil-works/pi-coding-agent/dist/utils/paths.js`를 이전 버전과 비교해 바뀐 규칙이 있으면 `path-guard.ts`와 `test/contract/path-guard-pi.test.ts`를 먼저 고친다.
3. 계약 시험: 코드 저장소에서
   `PI_CLI=<NFS>/agent/runtime/pi/<새 버전>/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js npm test`
   실제 Pi를 쓰는 시험(`test/contract/*`, `test/agent-server/pi-adapter.test.ts`)이 모두 통과해야 한다. `PI_CLI`가 없으면 이 시험들은 건너뛰어진다.
4. 시험용 프로파일 하나의 `profile.json`에서 `runtimeVersion`만 새 버전으로 바꿔 써 본다(새로 뜨는 프로세스부터 적용).
5. 문제가 없으면 다른 프로파일을 같은 방식으로 올린다. 문제가 생기면 `runtimeVersion`을 되돌린다.

## 9. 운영 투입 전 측정

운영 서버(Linux, 실제 NFS)에서 다음을 재고 기록한다. 개발 PC(Windows) 값은 참고만 한다.
- **프로세스당 메모리**: `PI_CLI=<cli.js> node tools/bench/bench-rpc.mjs 20`. Linux에서는 `/proc/<pid>/status`의 `VmRSS`/`VmHWM`을 읽는다(출력 `workingSetMB`는 RSS, `privateMB`는 최대 RSS). `MAX_ACTIVE`를 이 값으로 정한다.
- **응답 지연과 상한 동작**:
  `node tools/bench/load.mjs --url http://gateway:8080 --key <키> --profile <이름> --sessions 50 --turns 5 --agent-url http://<서버> --internal-token <비밀값>`
  출력의 `latencyMs`, `errorsByStatus`, `maxActiveSeen`을 본다. 모든 서버가 상한이면 새 세션 요청은 503이다. 실패가 하나라도 있으면 종료 코드 1.
- **NFS 임대 원자성**: 임대는 `link`의 원자성에 의존한다. 두 호스트에서 같은 대상 이름(`.../lease.json.1`)으로 동시에 `ln <각자의 파일> <대상>`을 수백 번 시도해 한쪽만 성공하고 다른 쪽은 `EEXIST`가 나는지 확인한다.
- **시계 동기화**: 서버 간 시각 차이가 임대 만료(30초)에 비해 충분히 작아야 한다. 모든 서버에서 NTP 동기화 상태를 확인한다(`chronyc tracking`).
- **NFS 마운트 옵션**: `lookupcache`, `actimeo`를 확인한다. 한 서버가 만든 새 파일(`lease.json.N`, `meta.json`)을 다른 서버가 늦게 보면 임대 판단이 늦어진다(예: `lookupcache=positive`). 서버 A에서 파일을 만들고 B에서 보일 때까지의 시간을 잰다.
- **이벤트 루프 지연(M10)**: 에이전트 서버의 이벤트 루프가 약 25초 넘게 멈추면 임대 갱신이 못 돌아 임대 보호(펜스)가 무력해지고, 다른 서버가 세션을 인수해 같은 세션의 Pi가 둘이 될 수 있다. 에이전트 서버 프로세스의 event-loop lag를 감시하고 수 초 이상이면 경보를 건다.
- **모델 컨텍스트 창**: `models.json`의 `contextWindow`가 실제 사내 모델의 입력 한도와 같은지, 상태 메시지 수십 건과 `summary.md`가 쌓였을 때 자동 요약이 언제 일어나는지 본다.

## 10. 종료 확인(스모크)

```sh
# 1) 에이전트 서버를 기동하고 세션을 만든 뒤, 오래 걸리는 요청을 보낸다
curl -N -X POST $GW/v1/sessions/lot-status/<ID>/messages -H "Authorization: Bearer $KEY" \
  -H 'content-type: application/json' -d '{"message":"긴 작업","stream":true,"timeoutSec":300}' &
# 2) 에이전트 서버에 SIGTERM
kill -TERM <에이전트 서버 PID>
# 3) 몇 초 안에 서버와 Pi 자식 프로세스가 모두 사라졌는지 확인
sleep 5; ps -p <에이전트 서버 PID>; pgrep -af 'pi-coding-agent'
# 4) 임대 확인: 번호가 가장 큰 lease.json.<N>의 expiresAt이 0이거나 파일이 없어야 한다
ls <NFS>/agent/sessions/lot-status/<ID>/; cat <NFS>/agent/sessions/lot-status/<ID>/lease.json.<가장 큰 N>
```
서버는 몇 초 안에 종료해야 하고(두 번째 신호를 받으면 즉시 종료), `servers/<ADVERTISE_ADDR>.json`도 지워져야 한다. 임대가 남아 있으면 만료(30초)될 때까지 다른 서버가 그 세션을 인수하지 못한다.

## 11. 웹 화면 (2단계)

관문이 화면(`web/dist`)도 같이 내보낸다. 응답에 CSP 헤더를 붙이고, 점(`.`)으로 시작하는 파일은 거부한다. 화면은 외부 주소를 쓰지 않는다(시험 `test/web/no-external.test.ts`가 확인한다).

**빌드** (관문 호스트 또는 빌드 PC, 사내 npm 미러 필요):
```sh
npm run build:web      # web/ 의존성 설치 후 web/dist 생성
```
`web/dist`는 git에 없다. 코드를 갱신할 때마다 다시 빌드한다. 다른 곳에 두려면 `WEB_DIR`로 지정한다.

**로그인 켜기**: `PUBLIC_URL`, `COOKIE_SECRET`(32바이트 이상), 필요하면 `ADMIN_SUBJECTS`를 정해 관문을 기동한다.
```sh
NFS_ROOT=<NFS> LOG_ROOT=/data/lot-logs INTERNAL_TOKEN=<비밀값> PUBLIC_URL=https://agent.example COOKIE_SECRET=<32바이트 이상> ADMIN_SUBJECTS=<사번> node src/gateway/main.ts
```
- `COOKIE_SECRET`을 바꾸면 모든 사용자의 로그인이 풀린다. 관문이 여러 대면 모두 같은 값을 쓴다.
- 사용자 정보는 `auth/users.json`에 저장된다. `keys.json`과 같은 폴더이므로 권한도 같다(`gw` 계정만, 700).

**최초 관리자 지정과 첫 로그인**
1. `ADMIN_SUBJECTS=<사번>`으로 관문을 기동한다.
2. 그 사번으로 키를 발급한다(5장과 같은 명령): `NFS_ROOT=<NFS> node src/gateway/main.ts issue-key --subject <사번> --profiles <프로파일,...> --admin`
3. 화면의 로그인에서 이 키를 입력한다. 관리자로 들어가진다(`ADMIN_SUBJECTS`에 있으므로).

**사용자 권한**: 키로 처음 로그인한 사용자는 **권한 없이** 등록된다(키의 권한은 쓰지 않는다). 관리자가 화면의 사용자 관리에서 프로파일·관리자·기준 세션 쓰기 권한을 준다. 미리 등록해 두면 첫 로그인 때 그 권한으로 들어간다. Bearer(API) 호출은 1단계처럼 키의 권한을 쓴다.

**사용자 차단**
- 차단은 **정지**(`disabled`)로 한다. 정지하면 그 사번의 로그인 쿠키와 Bearer 키가 모두 즉시 401이 된다. 그리고 그 사번의 키를 모두 폐기한다(`DELETE /v1/admin/keys/<id>`).
- **삭제는 차단이 아니다.** 기록이 없어지므로 남은 키로 Bearer 호출을 계속할 수 있고, 다시 로그인하면 권한 없이 다시 등록된다.
- **키 폐기는 이미 발급된 로그인 쿠키를 끊지 않는다**(최대 `SESSION_HOURS`). 쿠키를 끊는 것은 정지다.
- `ADMIN_SUBJECTS`에 있는 사번은 정지·관리자 해제가 적용되지 않는다. 막으려면 `ADMIN_SUBJECTS`에서 빼고 관문을 재기동한다.

**SAML**: 아직 연결되어 있지 않다. 지금은 사용자가 화면에서 API 키로 로그인한다(`KEY_LOGIN=true`). SAML을 붙인 뒤에는 `KEY_LOGIN=false`로 바꾼다.

**로컬 개발**: `node tools/bench/local-stack.mjs`가 가짜 에이전트 서버와 화면이 있는 관문을 띄운다. 출력되는 키가 관리자 키다. Vite 개발 서버(`npm --prefix web run dev`)를 쓰면 `PUBLIC_URL`을 Vite 주소로 맞춘다. 로컬 http에서만 `COOKIE_SECURE=false`를 쓴다.

## 12. MCP 접점 (3단계)

- **주소**: `<관문>/mcp` (streamable HTTP, POST만 받는다. GET·DELETE는 405). 추가 환경변수는 없고, 항상 켜져 있다.
- **인증**: `Authorization: Bearer <인증키>`만 받는다(쿠키 로그인 불가). 권한은 REST Bearer와 같고, 정지된 사번은 401이다.
- **클라이언트 설정 예시**(JSON):
  ```json
  { "url": "https://<관문>/mcp", "headers": { "Authorization": "Bearer ak_…" } }
  ```
- **도구 7개**. 세션 삭제와 관리자 기능은 MCP에 없으므로 REST나 화면을 쓴다.

| 도구 | 입력 | 결과 |
|---|---|---|
| `list_profiles` | 없음 | 쓸 수 있는 프로파일 목록 `profiles` |
| `list_sessions` | `profile`, 선택 `lot` | 본인 세션과 기준 세션 목록 `sessions` |
| `create_session` | `profile`, 선택 `lot`, `base`, `name` | 만든 세션 정보 |
| `copy_session` | `profile`, `id`, 선택 `name` | 복사된 본인 세션 정보 |
| `send_message` | `profile`, `id`, `message`, 선택 `timeoutSec`(1~3600) | 답변 `text`(끝날 때까지 기다린다) |
| `get_history` | `profile`, `id` | 메시지 기록 `messages` |
| `abort` | `profile`, `id` | 진행 중인 실행을 멈춘다. `{ ok: true }` |

- **오류**: 도구 오류(`isError`)로 오고, 글이 `error <상태>: <이유>`로 시작한다. 503·504는 잠시 후 다시 시도한다. `send_message`에서 5xx(500·502·503·504)가 나오면 실행이 이미 일부 또는 전부 되었을 수 있으니 `get_history`로 확인한 뒤에 다시 보낸다.
- **긴 응답**: `send_message`는 답변이 끝날 때까지 기다린다. 공식 SDK 클라이언트의 요청 시간 제한 기본값은 60초다. 클라이언트는 요청 `timeout`(또는 `maxTotalTimeout`)을 그 실행의 `timeoutSec`(생략하면 서버 쪽 제한 600초) 이상으로 잡아야 한다. `resetTimeoutOnProgress`만으로는 부족하다. 진행 알림은 글 조각과 도구 시작 때만 나가므로, 도구 하나가 60초 넘게 조용히 돌면 클라이언트가 먼저 시간 초과된다. 진행 알림은 클라이언트가 `progressToken`을 보낼 때만 오며, 250 ms마다 묶어 보낸다. 알림 글은 미리보기라서 쌓인 글의 마지막 2,000자만 담고 그 앞의 글은 알림에서 빠진다. 답 전체는 결과에 그대로 온다.
- **연결이 끊겨도 작업은 계속된다.** 다시 보내기 전에 `get_history`로 확인한다. 클라이언트 쪽 취소는 서버 작업을 멈추지 않는다. 멈추려면 `abort` 도구를 쓴다.
- **여러 대**: MCP 세션이 없으므로 로드밸런서에 고정(sticky) 설정이 필요 없다. 어느 관문이든 어떤 요청이든 처리한다. 앞단 프록시는 `/mcp` 응답(SSE)을 버퍼링하지 않아야 하고, 유휴 시간 제한을 15초(keep-alive 간격)보다 길게 둔다.
- **감사 로그**: 도구 호출마다 한 줄이 남는다. `route: "mcp"`, `tool`, 그리고 `profile`·`id`·`lot`(있을 때)이다. 메시지 본문과 인증키는 남지 않는다.
- **설치**: 사내 npm 미러에 `@modelcontextprotocol/sdk@1.32.2`와 그 하위 의존성(express, hono 등)이 있어야 `npm ci`가 된다. 미러에 준비할 서로 다른 패키지는 SDK를 포함해 79개다. lock 항목으로는 82개인데, `content-type@2.1.0`이 네 곳에 중첩되어 있기 때문이다. `ajv`·`zod` 등 몇 개는 이전부터 lock에 있었으므로 이 수에 들지 않는다.

## 13. 컨테이너 격리 (4단계)

### 언제 쓰나
셸·쓰기·수정 도구를 켜는 프로파일은 `profile.json`에 `"isolation": "container"`를 적는다. 이 경우 `allowShellWithoutContainer`는 필요 없다(`account`에서 셸 도구를 쓸 때만 필요). 프로파일에는 이미지·네트워크를 적지 않는다. 그 설정은 에이전트 서버 환경변수에만 있다.

### 환경변수 (에이전트 서버, 7개)

| 변수 | 필수 | 기본 | 설명 |
|---|---|---|---|
| `CONTAINER_RUNTIME` | 예 | | `docker`, `podman` 또는 실행 파일 경로. 인자가 필요하면 JSON 문자열 배열: `["sudo","-n","podman"]` (`[`로 시작하면 JSON 배열로 읽는다) |
| `CONTAINER_IMAGE` | 예 | | Node 22.19 이상이 든 이미지 |
| `CONTAINER_NETWORK` | 예 | | `--network` 값 |
| `CONTAINER_USER` | 아니오 | 서버 계정의 `uid:gid` | 컨테이너 안 실행 계정 |
| `CONTAINER_MEMORY` | 아니오 | `1g` | `--memory` |
| `CONTAINER_PIDS` | 아니오 | `256` | `--pids-limit` (1 이상 정수) |
| `CONTAINER_EXTRA_ARGS` | 아니오 | `[]` | `run`에 더 붙일 인자, JSON 문자열 배열 |

- 형식이 틀린 값(JSON 오류, 숫자가 아닌 `CONTAINER_PIDS` 등)은 서버 기동 실패다. 기동할 때 `<runtime> ps`로 런타임도 확인하며, 실행되지 않으면 기동 실패다.
- 필수 셋 중 하나라도 없으면 서버는 뜨지만 컨테이너 프로파일 세션은 422 `container runtime not configured`이고, 서버 로그에 빠진 변수 이름이 남는다.
- **모든 에이전트 서버에 같은 컨테이너 설정을 한다.** 422는 관문이 다른 서버로 재시도하지 않으므로, 서버마다 설정이 다르면 같은 요청이 서버에 따라 성공·실패한다.

### 이미지 요건
Node 22.19 이상의 `node`가 PATH에 있어야 하고, 셸 도구용 `bash`와 에이전트가 쓸 명령이 있어야 한다. Pi는 이미지에 넣지 않는다. NFS의 Pi 런타임 폴더(`runtime/<agent>/<version>`)를 읽기 전용으로 연결해 쓰므로 8장의 Pi 업데이트 절차가 그대로다. (확인한 이미지: `node:22-slim`, node 22.23.5, bash 포함.)

### 연결되는 폴더
모든 연결은 호스트와 같은 절대 경로다. 컨테이너는 `--read-only`(루트 파일 시스템 읽기 전용), `--tmpfs /tmp`, `--cap-drop ALL`, `--security-opt no-new-privileges`, `--init`, `--rm`으로 뜬다. `HOME=/tmp`.

| 연결 | 권한 |
|---|---|
| Pi 런타임 폴더(`runtime/<agent>/<version>`) | 읽기 전용 |
| 경로 차단 extension 파일(`path-guard.ts`) | 읽기 전용 |
| `LOCAL_RUN_DIR/<프로파일>/<세션>/agent` (프로파일 복사본) | 읽기·쓰기 |
| `<세션 폴더>/pi` (Pi 세션 파일, 작업 폴더) | 읽기·쓰기 |
| lot 세션: lot 산출물 폴더 | 읽기 전용 |
| lot 세션: lot 원본 로그 폴더 (있을 때만) | 읽기 전용 |
| 복사: 원본 세션의 Pi 파일 폴더(옛 구조면 그 `.jsonl` 하나) | 읽기 전용 |

연결되지 않는 것: 세션 폴더 자체(`meta.json`, `lease.json.N`), 다른 세션, `auth/`, `servers/`. 컨테이너 안에서 이 파일을 고치려는 시도는 실패하고 호스트 파일은 그대로다.

- NFS 경로와 `LOCAL_RUN_DIR`은 **런타임이 보는 호스트 경로**여야 한다(원격 런타임·VM 안의 podman이면 그 안에서 보이는 경로).
- **`LOCAL_RUN_DIR`과 NFS 마운트 경로를 `/tmp` 아래에 두지 않는다.** `--tmpfs /tmp`와 `/tmp` 아래의 `-v`는 함께 동작하지만(쓰기도 호스트에 반영됨), 연결 지점의 상위 폴더가 tmpfs 안에 만들어져 그 폴더(예: 세션 폴더)에 컨테이너 안에서 임시 파일을 만들 수 있다. 호스트에는 영향이 없으나 "세션 폴더에 쓰기 실패"라는 검증이 흐려진다.

### 네트워크
서버는 `--network <CONTAINER_NETWORK>`만 붙인다. 나가는 길 제한은 운영자가 만든다. 예시 둘:

1. 내부 전용 네트워크 + 프록시. `docker network create --internal agent-net`으로 외부 경로가 없는 네트워크를 만들고, 그 네트워크와 바깥 네트워크 양쪽에 붙은 프록시 컨테이너를 둔다. 프록시는 모델 서버와 MCP 주소만 통과시킨다. 에이전트 컨테이너(`CONTAINER_NETWORK=agent-net`)는 프록시로만 나갈 수 있다. 이때 `models.json`의 `baseUrl`은 프록시 주소다.
2. 호스트 방화벽. 네트워크 대역을 알고 있을 때 `DOCKER-USER` 체인에 규칙을 둔다(대역 `172.30.0.0/16`, 모델 서버 `10.0.0.5:8000` 예시):
   ```sh
   docker network create --subnet 172.30.0.0/16 agent-net
   iptables -I DOCKER-USER -s 172.30.0.0/16 -j DROP
   iptables -I DOCKER-USER -s 172.30.0.0/16 -d 10.0.0.5 -p tcp --dport 8000 -j ACCEPT   # 위에 끼워 넣으므로 ACCEPT가 DROP보다 먼저 평가된다
   iptables -I DOCKER-USER -s 172.30.0.0/16 -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
   ```
   MCP 주소도 같은 방식으로 ACCEPT를 더한다. DNS를 쓴다면 DNS 서버도 허용한다.

`models.json`의 `baseUrl`은 컨테이너 **안에서** 닿는 주소여야 한다(`127.0.0.1`은 컨테이너 자신이다. `--network host`일 때만 호스트와 같다). `CONTAINER_NETWORK=none`이면 모델에 닿지 못해 메시지가 오류로 끝난다(매달리지 않음, 시험으로 확인).

### rootless podman
`CONTAINER_EXTRA_ARGS='["--userns=keep-id"]'`를 쓰고 `CONTAINER_USER`는 서버 계정의 `uid:gid`로 한다. NFS에 쓰인 세션 파일의 소유자가 서버 계정과 같아야 서버가 다시 읽고 복사할 수 있다. `--userns=keep-id` 없이는 컨테이너 안 uid 1000이 호스트의 하위 uid(예: 100999)로 매핑되어 `LOCAL_RUN_DIR/.../agent`를 쓰지 못하고, Pi가 기동 단계에서 `Credential store read failed ... auth.json EACCES`로 실패한다(관측).

### SELinux
NFS에는 `:z` 재표시가 되지 않는 경우가 많다. `CONTAINER_EXTRA_ARGS='["--security-opt","label=disable"]'` 또는 사내 정책에 맞는 표시를 쓴다. (시험 환경은 SELinux가 꺼져 있어 확인하지 못했다.)

### 정지와 정리
- 임대 상실·중단 무시 때 서버는 클라이언트 SIGKILL과 동시에 `rm -f <이름>`을 부른다(2초 한도). 컨테이너는 `--stop-timeout 0`으로 띄우므로 podman의 `rm -f`도 유예 없이 바로 죽인다(docker는 원래 그렇다). 실패·시간 초과는 서버 로그에 `container rm ... failed: ...` 경고로 남는다. 이 경고가 보이면 그 컨테이너가 남아 세션 파일에 쓸 수 있으므로 직접 지운다.
- 서버가 뜰 때 자기 이름표(`agent-server=<서버ID 해시8>`)가 붙은 컨테이너를 모두 지운다(20초 한도, 실패는 같은 경고). 서버가 죽으며 남긴 것을 정리한다.
- 컨테이너 이름은 `agent-<서버ID 해시8>-<프로파일>-<세션ID 해시8>`이다.
- 수동 확인: `<runtime> ps -a --filter label=agent-server`

### 기존 세션
4단계 이전에 만든 세션(`meta.json`에 `filesDir`가 없음)을 컨테이너 프로파일로 열면 422 `session predates container isolation; copy it first`이다. 복사해서 쓴다(복사본은 새 구조로 생긴다).

### 접속 키 노출
컨테이너 안 에이전트는 자기 프로파일의 `models.json` 키를 셸로 읽을 수 있다(모델 서버 접속에 필요하기 때문). 프로파일마다 다른 키를 써서 피해 범위를 그 프로파일로 줄인다.

### 자원과 측정
`CONTAINER_MEMORY`·`CONTAINER_PIDS`로 세션당 상한을 둔다. 9장 측정 항목에 **컨테이너 생성 시간**과 **세션당 추가 메모리**를 더한다(운영 환경 값은 아직 없다).

### 실제 런타임 시험
`CONTAINER_TEST_RUNTIME`, `CONTAINER_TEST_IMAGE`, `PI_CLI`가 있고 Windows가 아닐 때 `test/contract/container-pi.test.ts`가 돈다(없으면 건너뜀). 선택 변수: `CONTAINER_TEST_NETWORK`(기본 `host`, 가짜 모델이 호스트 127.0.0.1에 있으므로), `CONTAINER_TEST_EXTRA_ARGS`, `CONTAINER_TEST_TMP`(임시 폴더 위치, `/tmp` 밖 권장). 임시 폴더는 시험을 실행하는 계정(서버 계정 역할)의 것이어야 한다.
```sh
CONTAINER_TEST_RUNTIME=podman CONTAINER_TEST_IMAGE=<Node 22 이미지> CONTAINER_TEST_TMP=<tmp 밖 폴더> \
PI_CLI=<cli.js> node --test test/contract/container-pi.test.ts
```

### 확인한 것과 아직 확인 못 한 것
확인(Ubuntu 24.04 WSL, podman 4.9.3, `node:22-slim`): 없는 이름의 `rm -f`는 종료 코드 0. `run --rm`은 컨테이너가 지워진 뒤에 돌아온다(`ps -a`에 남지 않음). 컨테이너 생성(`true` 실행) 약 0.9~1.0초(rootful, 이미지 로컬). rootful에서 `pi/` 폴더 소유자와 `--user`가 다르면 쓰기가 거부된다(`Permission denied`). rootless는 `--userns=keep-id`로 통과한다.

아직 확인 못 한 것(설계 10장):
- 운영 서버의 런타임 종류(docker/podman)와 rootless 여부. docker는 실행해 보지 않았다.
- 사내 레지스트리의 Node 22 이미지.
- NFS에서의 SELinux `:z`/`label=disable` 필요 여부.
- 운영 환경의 컨테이너 생성 시간과 세션당 추가 메모리(위 값은 개발 환경 한 대의 값).
