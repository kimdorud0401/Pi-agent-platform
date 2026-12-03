# 세션 묶음 설계

용어는 `GLOSSARY.md`의 **세션 폴더**, **워크스페이스**, **세션 묶음**, **lot 세션**을 따른다.

## 왜

세션이 늘면 한 줄 목록으로는 찾기 어렵다. 사용자가 세션을 이름 붙은 묶음에 모아 두게 한다. 묶음에 워크스페이스를 적어 두면 그 묶음에서 만드는 세션이 그 폴더에서 일한다(같은 폴더에서 여러 세션을 이어 가는 쓰임).

## 하는 것과 하지 않는 것

- 한다: 묶음 만들기·고치기·지우기, 세션을 묶음에 넣기·빼기, 묶음에서 세션 만들 때 워크스페이스 채우기, 웹 세션 목록을 묶음 기준으로 보이기.
- 하지 않는다: 묶음 안의 묶음, 한 세션이 여러 묶음에 속하기, 사용자 사이 공유, 프로파일을 가로지르는 묶음, 손으로 순서 바꾸기, MCP 도구·메신저·예약에서 묶음 쓰기, 관리자 "모든 세션" 화면에 묶음 보이기, 워크스페이스와 lot을 함께 쓰기.

## 고른 방식

| 방식 | 내용 | 판단 |
|---|---|---|
| 저장된 묶음 + 세션 메타에 id | 관문이 묶음 목록을 파일로 두고 세션 메타는 묶음 id만 가진다 | 고름. 이름을 바꿔도 세션을 고치지 않는다 |
| 세션 메타에 묶음 이름을 직접 | 묶음 파일 없이 세션마다 이름을 적는다 | 버림. 빈 묶음과 묶음의 워크스페이스를 둘 곳이 없다 |
| 지금처럼 워크스페이스 경로에서 만들기 | 저장 없이 경로가 같은 세션을 묶어 보인다 | 버림. 이름을 못 붙이고 워크스페이스 없는 세션을 못 묶는다 |

## 묶음 하나의 내용

| 칸 | 값 |
|---|---|
| `id` | 관문이 만드는 무작위 값(UUID). 다시 쓰지 않는다 |
| `name` | 한 줄 이름. 앞뒤 공백을 뗀 뒤 1자 이상 60자 이하, 제어 문자 없음. 한 사용자·프로파일 안에서 같은 이름은 409 |
| `workspace` | 선택. 세션을 만들 때 보내는 `workspace`와 같은 모양의 문자열(지금 스키마의 길이 한도). 저장할 때 경로가 있는지는 보지 않는다 |

- 저장 자리: `<NFS>/agent/session-groups/<프로파일>/<사용자 식별자의 SHA-256 16진수>.json`. 내용은 `{ owner, groups: [...] }`. 사용자 식별자에는 경로 문자가 올 수 있어 파일 이름에 그대로 쓰지 않는다.
- 한 사용자·프로파일에 50개까지(넘으면 422). 개수와 이름 겹침은 `withLock` 안에서 본다.
- 사용자가 그 프로파일을 쓸 수 있어야 한다(지금의 `profileOk`).

## 세션과 묶음

- `SessionMeta`에 `group?: string`(묶음 id)을 더한다.
- `POST /v1/sessions`가 `group`을 받는다. 관문이 부른 사람의 그 프로파일 묶음에서 찾고, 없으면 404 `session group not found`.
  - 요청에 `workspace`가 없고 묶음에 `workspace`가 있으면 그 값을 채워 에이전트 서버에 넘긴다. 요청의 `workspace`가 있으면 그것이 이긴다.
  - 경로 검사, 프로파일이 워크스페이스를 받는지, lot과 함께 못 쓰는 것은 에이전트 서버의 지금 검사(`confinement.ts`의 `checkCreate`)가 그대로 답한다. 워크스페이스가 있는 묶음에 `lot`을 주면 지금의 400 `a workspace session cannot have a lot`이 난다.
- 묶음의 `workspace`를 고쳐도 이미 있는 세션은 바뀌지 않는다. 세션을 옮겨도 세션의 `workspace`는 그대로다.
- 옮기기: `PUT /v1/sessions/:profile/:id/group { group: <id> | null }`. **세션의 주인만** 할 수 있고(관리자라도 남의 세션은 403), 자기 묶음으로만 옮긴다(없는 id는 404). `null`은 묶음에서 뺀다.
- 묶음을 지워도 세션은 남는다. 세션 메타는 고치지 않고, 없는 id를 가진 세션은 묶음 없는 세션으로 본다.
- `group`은 `/v1`의 세션 응답에만 나간다. MCP 도구의 결과에는 넣지 않는다(`examples/mcp-client`는 바뀌지 않는다).

## 경로

| 경로 | 내용 |
|---|---|
| `GET /v1/session-groups?profile=` | 부른 사람의 그 프로파일 묶음 목록 `{ groups: [{ id, name, workspace? }] }` |
| `POST /v1/session-groups` `{ profile, name, workspace? }` | 만든다. 201과 묶음 |
| `PUT /v1/session-groups/:profile/:id` `{ name, workspace? }` | 통째로 바꾼다(`workspace`를 빼면 지워진다). 없는 id는 404 |
| `DELETE /v1/session-groups/:profile/:id` | 지운다. 204. 없는 id는 404 |
| `PUT /v1/sessions/:profile/:id/group` `{ group }` | 세션을 옮긴다. 바뀐 세션 정보를 답한다 |
| `POST /v1/sessions` | `group` 칸을 더 받는다 |

## 화면

- 세션 목록(`web/src/Sessions.tsx`)의 내 세션: 묶음 없는 세션을 먼저, 그 아래 묶음을 이름순으로 보인다. 묶음 줄에는 이름(워크스페이스가 있으면 title로 경로), "이 묶음에 새 세션", 고치기(이름·워크스페이스), 지우기(확인 뒤)가 있다. 빈 묶음도 보인다.
- 세션 줄에 "묶음으로 옮기기"를 더한다(묶음 고르기, "묶음 없음" 포함).
- "묶음 만들기": 이름과, 그 프로파일이 워크스페이스를 받으면(`/v1/extra-paths`의 `workspace`) 워크스페이스 입력. 입력 방식은 새 세션의 워크스페이스 입력과 같다(자유 프로파일은 절대 경로, 그 밖에는 루트와 하위 경로).
- 경로에서 만들던 묶어 보기(`groupByWorkspace`)는 없앤다. 워크스페이스가 있는 세션은 줄의 title에 경로를 보인다.
- 검색은 지금처럼 화면에서 거른다. 거른 결과에 세션이 없는 묶음은 검색 중에는 숨긴다.
- 다른 사람의 세션(관리자가 보는 것)은 묶음 없이 지금처럼 보인다.

## 구현에서 정한 것

- 관문 쪽 모듈은 `src/gateway/session-groups.ts` 하나다. `groupStore(dir)`가 `list`·`find`·`create`·`update`·`remove`를 갖고, `registerSessionGroups`가 네 경로를 단다. 관문은 저장소를 하나 만들어 경로와 `createOps`(세션 만들기의 `group`, 옮기기 `moveSession`)에 함께 준다. 저장 자리는 `paths().sessionGroupsDir`(`<NFS>/agent/session-groups`)이고, 관문 계정이 쓸 수 있도록 운영자가 미리 만든다(`tools/single-node.mjs`는 스스로 만든다).
- 감사 로그에는 사건을 남기지 않는다. 지금의 세션 이름 바꾸기와 같다. 관문 로그의 요청 줄에 `profile`과 검사를 지난 묶음 `id`가 남는다. 묶음의 워크스페이스로 만든 세션은 지금처럼 `session_paths`에 경로가 남는다.
- 에이전트 서버의 내부 경로는 `PUT /internal/sessions/:profile/:id/group { group: string | null }`이다(이름 바꾸기와 같은 모양, 바뀐 meta를 답한다). 세션 만들기 본문은 `group`(1~200자 문자열)을 더 받는다. 에이전트 서버는 묶음을 모르고 받은 id를 `meta.json`에 적기만 한다. 관문은 `group`이 있을 때만 보내므로 예전 에이전트 서버도 묶음 없는 요청은 그대로 받는다.
- 이름은 스키마에서 1~200자 문자열로 받고, 앞뒤 공백을 뗀 뒤 1~60자·제어 문자(C0, DEL, C1 U+0080~U+009F) 없음을 코드에서 본다(400 `session group name must be 1 to 60 characters without control characters`). 이름 겹침은 대소문자를 가린다.
- 오류 문구: 404 `session group not found`, 409 `session group name already exists`, 422 `at most 50 session groups per profile`, 500 `session group store is not writable`(관문 계정이 쓰지 못할 때), 500 `session group store is not readable`(읽지 못할 때), 422 `session group file is broken; an operator must fix or remove it`(아래).
- 목록은 만든 순서로 답한다. 화면이 이름순으로 늘어놓는다(`web/src/session-groups.ts`의 `groupSessions`).
- 저장 파일이 없으면 묶음이 없는 것이다. 파일이 JSON이 아니거나, 모양이 `{ owner: string, groups: {id: string, name: string, workspace?: string}[] }`가 아니거나, `owner`가 부른 사람과 다르면 그 파일은 보이지도 쓰이지도 덮어써지지도 않는다. 묶음을 읽는 모든 경로(목록·만들기·고치기·지우기, 묶음을 준 세션 만들기, 묶음으로 옮기기)가 422 `session group file is broken; an operator must fix or remove it`로 답하고 관문 로그에는 파일 경로만 남긴다(내용도 JSON 오류 문구도 남기지 않는다). 파일을 읽을 권한이 없으면(`EACCES`, `EPERM`) 500 `session group store is not readable`이다.
- MCP 결과에서 `group`을 빼는 것은 `publicSession(r, ["group"])`로 한다. `/v1`은 그대로 `publicSession(r)`을 쓴다.
- 화면의 묶음 고치기는 워크스페이스를 경로 전체 한 칸으로 보인다(이름만 고쳐도 워크스페이스가 남게). 새 묶음의 워크스페이스 입력만 새 세션과 같은 방식이다. 지금 화면의 "작업 폴더" 문구(새 세션 칸, 검색 칸)는 그대로 두었다. 새로 더한 문구는 "워크스페이스"를 쓴다.
- 화면의 묶음 줄은 폴더 그림, 이름, 세션 수를 보이고 이름은 보통 글자색이다. 세션 줄의 옮기기(화살표 그림)는 고르는 상자와 저장·취소를 열고(Enter 저장, Esc 취소, 닫으면 옮기기 단추로 포커스), 저장 전에는 요청이 없으며 지금 묶음을 고르면 요청도 없다.
- 확인하지 않은 것과 남은 위험은 `docs/session-groups-cautions.md`에 있다.
