# 자유 프로파일 설계

2026-11-30. 사용자와 질문·답으로 확정한 내용이다. 용어는 `GLOSSARY.md`, 결정의 이유는 `docs/adr/0004-free-profile-runs-without-the-path-guard.md`, 위험은 `docs/free-profile-cautions.md`를 본다.

## 목적

세션을 가두는 제약 없이, 서버 계정 권한으로 모든 폴더와 모든 도구를 쓰는 세션을 만든다.

## 결정

1. 단위는 프로파일이다. `profile.json`의 `free: boolean`(기본 `false`). 세션이나 요청마다 켜는 스위치는 없다.
2. 에이전트 서버 환경 변수 `ALLOW_FREE_PROFILES=1`이 있어야 한다. 없으면 자유 프로파일의 세션을 만들 때와 시작할 때 422 `free profiles are not allowed on this server (ALLOW_FREE_PROFILES)`. 프로파일 저장은 된다.
3. 경로 차단을 싣지 않는다(읽기, 쓰기, 셸 글 검사 없음). 워크스페이스는 있는 절대 경로 폴더면 어디든 된다(금지 구역 검사 없음). 기본 작업 폴더는 지금과 같다(세션 폴더, lot 폴더).
4. 도구: `tools`는 쓰지 않고 Pi에 `--tools *`를 준다. `allowShellWithoutContainer`가 없어도 된다. MCP 서버와 스크립트 묶음의 배정은 그대로다.
5. `free`와 `isolation: "container"`는 함께 쓸 수 없다(프로파일 검사 422 `free cannot be used with isolation "container"`).
6. 확장이 띄우는 자식 Pi도 경로 차단 없이 돈다.
7. 받아들인 위험: 세션이 키 저장소, 사용자 정보, 다른 사용자의 세션, 스크립트 뿌리, 설치 폴더, lot 결과, 원본 로그, 위키를 읽고 고칠 수 있다.
8. 용어는 자유 프로파일, JSON 필드는 `free`.
9. `--no-approve`는 그대로다.
10. 워크스페이스는 `sessionWorkspace`와 상관없이 받는다. `extraPaths`, `allowSessionPaths`는 쓰지 않는다(세션을 만들 때 `extraPaths`는 400 `this profile does not take session paths`).
11. 웹, HTTP API, MCP, 메신저 연결 모두 만들 수 있다. MCP는 지금처럼 워크스페이스를 받지 않는다.
12. 프로파일을 바꿔도 있는 세션은 거절하지 않고 다음 시작 때 새 설정을 따른다. 자유일 때 잡은 금지 구역 워크스페이스는 일반으로 돌리면 지금의 422를 받는다.
13. 관리 화면: 도구 탭의 "자유 프로파일" 체크 하나. 켜면 도구 목록, 셸 허용, 추가 경로, 워크스페이스 칸이 잠긴다. 일반에서 자유로 바꿔 저장할 때 `Confirm`으로 "이 프로파일의 세션은 서버 계정 권한으로 모든 파일과 명령을 씁니다"를 한 번 묻는다. 서버에 `ALLOW_FREE_PROFILES`가 없으면 시작이 422라는 안내를 보인다. 채팅 화면은 세션 머리에 "자유" 표시.
14. 감사: 자유 프로파일의 세션 만들기는 `session_paths`에 `free: "1"`로 남는다. 프로파일 저장은 지금의 `admin` 이벤트.

## 구조

- `Profile.free`(`src/shared/profile.ts`).
- `StartSpec.unconfined?: true`(`src/agent-server/adapter.ts`). 붙이는 곳은 `session-start.ts`의 `specFor` 하나이고, 붙일지는 `confinement.ts`의 `forStart`가 정한다. `profile.free`이고 `StartConfig.allowFreeProfiles`일 때만 붙인다. `piArgs`와 `piEnv`는 `profile.free`가 아니라 이 표시만 본다. 위키 실행(`src/log-structurer/wiki.ts`)처럼 다른 곳에서 만든 명세는 프로파일이 `free`여도 경로 차단을 받는다.
- `piArgs`: `--tools *`, 경로 차단의 `-e`를 뺀다. `code_at`·`run_script` 확장의 `-e`는 그대로다.
- `piEnv`: `AGENT_ALLOWED_ROOTS`, `AGENT_GUARD_PATH`, `AGENT_SHELL_CHECK`, `AGENT_FILE_WRITE_ROOTS`, `AGENT_WRITE_ROOTS`를 넘기지 않는다. 자식 Pi(`extensions/subagent/gateway-args.ts`)는 이 둘이 없으면 경로 차단을 싣지 않는다. `unconfined`와 `writeRoots`가 함께 오면 던진다.
- 공개 응답: `GET /v1/extra-paths`에 `free`를 더한다(프로파일이 `free`이고 그 서버가 허용할 때 `true`). 그때 `workspace`는 `true`, `sessionPaths`는 `false`. 에이전트 서버의 세션 만들기 답에 `free: true`가 붙고(`meta.json`에는 쓰지 않음), 관문은 그것으로 감사한 뒤 응답에서 뺀다. 그래서 `POST /v1/sessions`와 MCP `create_session`의 응답 모양은 바뀌지 않는다. MCP 도구 호출은 앱 로그에만 남으므로 자유 프로파일의 `create_session`은 감사 파일에 따로 한 줄 쓴다.
