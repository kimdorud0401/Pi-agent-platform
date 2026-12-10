# 저장소에 둔 Pi 런타임(`tools/pi-runtime/`) 주의사항

`npm run setup:pi`는 `tools/pi-runtime/`에 `@earendil-works/pi-coding-agent@1.8.0`을 lock 파일대로 설치합니다(`--ignore-scripts`). 단일 노드 실행기(`tools/single-node.mjs`)는 `NFS_ROOT/agent/runtime/pi/<버전>`이 없을 때 이 폴더를 통째로 복사하고, `npm run test:pi`는 실제 Pi 시험 파일만 차례로 돌리며, `PI_CLI`가 없을 때 이 Pi를 씁니다(`test/pi-cli-default.ts`). `npm test`는 바뀌지 않았습니다(`PI_CLI`가 없으면 실제 Pi 시험을 건너뜀).

## 왜 패키지 폴더만 복사하지 않는가

Pi 1.5.2의 `dist/bundle/cli.js`는 패키지 폴더만 떼어 둬도 `--version`과 경로 차단 계약 시험(`pi-adapter`, `path-guard-pi`)이 통과했습니다. 그러나 묶음 파일 안에 `typebox`, `undici`, `@silvia-odwyer/photon-node`를 바깥에서 불러오는 곳이 있어, 확장이나 이미지 처리에서 깨질 수 있습니다. 그래서 의존 패키지를 포함한 `node_modules` 전체를 복사합니다.

## 왜 `npm test`에 넣지 않았나

Windows 11에서 `npm test`가 기본으로 이 Pi를 쓰게 하자(실제 Pi 시험 61개가 더 돎) 전체 실행 열한 번 중 네 번이 시험 하나씩 실패했습니다. 실패한 곳은 매번 달랐습니다: `path-guard-pi`의 Pi 프로세스 종료(502 `agent process exited`), `agent-to-agent-pi`의 MCP 시간 제한 시험, `messenger-bridge/server.test.ts`의 `ECONNRESET`. 실제 Pi 없이 돌린 다섯 번은 모두 통과했습니다. 실제 Pi 시험만 하나씩 차례로 돌린 세 번(`npm run test:pi`, 약 119초)은 모두 통과했습니다(190 통과, 16 건너뜀. 잰 커밋은 기록에 없고 이 문장은 커밋 bb3910a에서 적었습니다). 동시에 도는 실제 Pi 프로세스의 부하로 시간에 민감한 시험이 흔들리는 것으로 보지만(추정) 원인은 따로 확인하지 않았습니다. `PI_CLI`를 주고 `npm test`를 돌리면 예전처럼 같은 흔들림이 생길 수 있습니다. 이 흔들림과 별개로, 실제 Pi 없이도 20개 스레드 Windows PC에서 기본 동시성(최대 약 90개 node 프로세스)으로 `npm test`를 돌리면 둘에 한 번꼴로 시험이 매번 다른 곳에서 실패했고, 하나씩 따로 돌리면 모두 통과했습니다. 그래서 `npm test`는 `--test-concurrency=8`로 동시에 도는 시험 파일을 8개로 제한합니다(8·6·12개로 각각 여섯 번 돌려 모두 통과했고 8개가 가장 빨랐습니다). `PI_CLI`를 준 `npm test`는 이 제한으로도 위의 흔들림이 없어졌는지 확인하지 않았습니다.

2026-12-01에는 하나씩 차례로 돌려도 같은 증상이 나왔습니다. `test/contract/path-guard-pi.test.ts`만 돌렸을 때 브랜치 `refactor/path-overlap`(커밋 c643d9c)에서 여덟 번 중 세 번, 시험 하나씩이 502 `agent process exited`로 실패했고(Pi 프로세스가 약 0.4초 만에 끝남), 실패한 시험은 매번 달랐습니다. 같은 날 `main`(237b83b)에서 돌린 다섯 번은 모두 통과했습니다. 그 브랜치는 `path-guard.ts`와 `pi-adapter.ts`를 바꾸지 않았으므로 변경 때문은 아니라고 보지만(추정), 횟수가 적어 가려내지 못했고 Pi가 왜 끝나는지는 확인하지 않았습니다.

## Pi 1.8.0으로 옮길 때 달라지는 것

2026-12-06에 저장소의 Pi를 1.5.2에서 1.8.0으로 올렸습니다(정확히 1.8.0으로 고정). 이미 있는 프로파일은 저절로 옮겨지지 않습니다(옮기는 순서: `docs/runbook.md` 8장 "참고: 이미 쓰던 설치를 Pi 1.8.0으로 올릴 때"). 1.5.2 → 1.8.0의 변경 기록(`pi-coding-agent/CHANGELOG.md`, `pi-mcp/CHANGELOG.md`)과 두 판의 코드를 견주어 이 플랫폼이 기대는 곳만 적습니다.

- **바뀌지 않은 것(두 판의 파일을 견줌):** RPC 명령과 사건의 모양(Pi의 `docs/rpc.md`가 같고, `docs/rpc-commands.md`는 bash 결과의 `fullOutputError`가 다름. `get_last_assistant_text`는 설명만 다른 것이 아니라 동작이 바뀌었음: 아래 "글 없이 끝난 답"), 경로 해석 규칙(`dist/utils/paths.js`가 같음), Pi의 슬래시 명령(`core/slash-commands.js`의 24개와 확장의 `llama`, `mcp`), 머리말 해석기(`utils/frontmatter.js`와 `yaml` 2.9.0이 같음. 스킬 검사 시험의 사례를 1.8.0의 해석기에 넣어 1.5.2와 같은 결과), 내장 provider 이름(`KnownProvider`), 구독 로그인이 쓰는 OAuth 객체와 토큰 주소, Anthropic 요청의 Claude Code 모양(`claude-cli/2.1.322`), 요청 경로(`/v1/messages`, `/codex/responses`), `PI_OFFLINE`의 rg·fd 내려받기 막기, `get_messages` 맨 앞의 `role: "system"` 항목. 위키 정제가 보는 오류 글(`Connection error.: ...`, `503: ...`, `429: ...`)은 두 판을 실제로 돌려 같음을 봤습니다(가짜 서버, 재시도 끔).
- **구독 모델 카탈로그:** Anthropic은 18개에서 16개(`claude-sonnet-4-5`, `claude-sonnet-4-5-20250929`가 빠짐), OpenAI Codex는 8개에서 10개(`gpt-6.2-astra`, `gpt-6.2-sol`이 더해짐)입니다. 빠진 모델을 넣은 프로파일은 1.8.0으로 옮기는 저장이 400입니다(`docs/subscription-login-cautions.md`).
- **OpenAI Codex 요청 본문:** 1.8.0은 시스템 프롬프트를 맨 위 `instructions`가 아니라 입력의 첫 항목으로 보냅니다. 중계기는 본문을 보지 않으므로 상관없습니다.
- **`PI_TELEMETRY`가 없어졌습니다(1.7.0).** 에이전트 서버는 1.5.2 프로파일을 위해 계속 `PI_TELEMETRY=0`을 줍니다. 1.8.0은 이 값을 읽지 않습니다. 1.8.0의 모델 요청에는 **어느 주소로 가든** `User-Agent: pi/1.8.0 (운영체제; node/Node 버전; CPU 구조)`가 붙습니다(`pi-ai/dist/utils/identity.js`의 `getIdentityHeaders`를 `openai-completions.js` 등 모델 서버가 쓸 수 있는 api 파일이 모두 부릅니다). 사내 모델 서버로 가는 요청도 같고, 서버 설정의 `headers`가 같은 이름을 주면 그것이 이깁니다. 그 위에 Pi를 알리는 머리글(`HTTP-Referer`, `X-OpenRouter-Title`, `X-OpenRouter-Categories`, `X-BILLING-INVOKE-ORIGIN`, `x-opencode-client`)은 OpenRouter, NVIDIA NIM, OpenCode 주소로 가는 요청에만 붙고, 1.8.0은 이것을 늘 붙입니다(1.5.2는 `PI_TELEMETRY=0`이면 뺐습니다). 구독 모델 중 OpenAI Codex 요청에는 `originator: pi`도 붙습니다. 1.5.2도 같은 `User-Agent`를 보냈습니다(`C:\nfs\agent\runtime\pi\1.5.2`의 `pi-ai/dist/utils/identity.js`와 `pi-coding-agent/dist/core/client-identity.js`를 읽어 확인했고, 실제 요청을 잡아 보지는 않았습니다).
- **`supportsDeveloperRole`의 기본값(1.6.0):** OpenAI 호환 서버에는 `api.openai.com`이 아니면 시스템 프롬프트를 `system` 역할로 보냅니다. 예전에는 주소로 짐작했습니다. 추론 모델을 쓰는 사내 모델 서버가 `developer` 역할을 기대하면 모델 항목에 `compat.supportsDeveloperRole: true`를 적어야 합니다(실제 모델로 확인하지 않았습니다).
- **Anthropic 메시지 스레드(1.6.0):** 주소가 `api.anthropic.com`이면 provider 이름과 상관없이 켜집니다. 모델 서버로 `api.anthropic.com`을 등록한 프로파일의 요청 모양이 바뀝니다(확인하지 않았습니다). 구독 모델은 중계기 주소를 쓰므로 해당하지 않습니다.
- **`find` 도구의 패턴(1.6.0):** `/`가 든 패턴은 찾는 폴더 기준입니다(`src/*.ts`가 더는 `pkg/src/a.ts`를 찾지 않음). 경로 차단은 패턴을 더 좁게 볼 뿐이라 영향이 없습니다.
- **MCP 명령 서버(1.8.0, Windows):** 명령 칸에 인자를 함께 적은 서버(`npx -y foo`)는 뜨지 않습니다. 인자는 인자 칸에 적습니다(`docs/runbook.md`의 명령 서버 등록 항목). 변경 기록에서 읽었고 실행해 보지 않았습니다.
- **1.5.2에서 만든 세션을 1.8.0으로 이어 쓰기:** 이어집니다. 다만 1.8.0이 대화 가운데에 `role: "system"` 항목을 하나 더 넣습니다. 에이전트 서버의 기록 읽기는 이 항목을 빼므로 화면에는 보이지 않고, 모델에게 가는 요청에도 들어가지 않았습니다(가짜 OpenAI 호환 모델로 한 번 해 봄. 다른 API 형식은 보지 않았습니다).
- **Windows의 bash 도구:** 1.8.0은 Git Bash에 명령을 환경 변수로 넘깁니다. 실제 Pi 1.8.0에서 자유 프로파일의 bash(산술 확장, 9,000자 명령)와 갇힌 프로파일의 셸 검사(허용 밖 경로 거절, 안쪽 명령 실행)가 동작했습니다. 같은 9,000자 명령을 1.5.2는 일부만 돌렸습니다(1.8.0 변경 기록의 8KB 문제).
- **확장 API:** 이 저장소의 확장(`path-guard.ts`, `code-tool.ts`, `script-tool.ts`, `extensions/subagent/`)이 쓰는 `pi.on("tool_call")`, `registerTool`, `getAllTools`, `getActiveTools`, `ctx.ui.input`은 그대로입니다(시험 통과). 1.8.0의 새 `pi.appendUsage()`로 서브에이전트 사용량을 셀 수 있게 됐지만 쓰지 않았습니다.
- **`mcp.json`:** 관문이 쓰는 `"enabled": false`와 모르는 필드(`"x-agent-gateway"`)는 1.8.0도 받습니다(`pi-mcp/dist/config-schema.js`, Pi 문서 `mcp.md`의 "Pi keeps unknown fields"). 꺼진 항목이 정말 연결되지 않는지는 실제 Pi로 시험하지 않았습니다.
- **새 프로파일 화면의 기본 버전:** `GET /v1/admin/runtimes`는 이름을 글자 순으로 늘어놓고 화면은 마지막 것을 고릅니다. `1.5.2`와 `1.8.0`에서는 `1.8.0`이지만, 나중에 `1.10.0`이 생기면 `1.8.0`이 기본이 됩니다. 구독 로그인은 숫자 순으로 가장 높은 판을 쓰므로 둘이 달라질 수 있습니다.
- **글 없이 끝난 답:** `get_last_assistant_text`는 1.6.0에서 바뀌었습니다(Pi 변경 기록 #12119). 1.8.0은 끝에서부터 찾다가, 종료 이유(`stopReason`)가 `stop`이 아니고 글(공백뿐인 글은 글이 아님)도 없는 답(길이 한도로 끊김, 생각만 하다 끊김, 도구만 부르고 끝남, 오류, 중단)을 모두 건너뛰고 그 앞의 답을 줍니다(`tools/pi-runtime/node_modules/@earendil-works/pi-coding-agent/dist/core/agent-session.js`의 `getLastAssistantText`를 읽었습니다). `stop`으로 끝난 답은 글이 없어도 마지막 답으로 남습니다. 그래서 글 없이 끊긴 턴의 답으로 앞 턴의 답이 돌아오고, 에이전트 서버가 이 경우를 "model returned no answer"로 보는 처리(커밋 `92e7da7`, `src/agent-server/pi-adapter.ts`, 시험 `test/agent-server/pi-adapter.test.ts`)가 1.8.0에서 필요합니다. 전에는 앞 턴의 답을 이번 답으로 돌려줬습니다. **1.5.2의 동작은 이번에 다시 확인하지 않았습니다.** 1.6.0 전의 함수는 중단(aborted)한 빈 답만 건너뛰었다고 알려져 있는데, 그렇다면 길이 한도로 끊긴 빈 답에서 1.5.2가 앞의 답을 주지 않아야 하므로, 그 커밋 설명의 "1.5.2에서도 봤다"와 어긋납니다. 어느 쪽이 맞는지는 1.5.2를 다시 돌려 봐야 압니다.

## Pi 프로세스가 턴 도중 끝나는 일(502 `agent process exited`)

Windows 11, Node 24.15.0에서 실제 Pi 시험이 가끔 502 `agent process exited`로 실패합니다. 원인은 찾지 못했습니다. 2026-12-06에 알아낸 것:

- **1.8.0 때문이 아닙니다.** 같은 부하에서 두 판을 함께 돌렸을 때(`path-guard-pi.test.ts`를 1.8.0 두 줄, 1.5.2 두 줄로 동시에 15번씩) 1.5.2가 30번 중 1번, 1.8.0이 30번 중 0번 실패했습니다. 따로 차례로 돌렸을 때는 1.8.0이 55번 중 2번, 1.5.2가 30번 중 0번이었습니다. 위의 2026-12-01 기록(1.5.2, 여덟 번 중 세 번)도 있습니다. 횟수가 적어 두 판의 빈도 차이는 말할 수 없습니다.
- **에이전트 서버가 끈 것이 아닙니다.** 프로세스마다 시작, 멈춤 요청, 주고받은 줄, 끝을 기록해 보니, 끝난 세 프로세스 모두 멈춤 요청 없이 끝났습니다.
- **Pi가 스스로 비정상 종료합니다.** 종료 코드는 `3221226505`(0xC0000409, Windows의 즉시 종료)이고 stderr에는 아무것도 없었습니다(세션 시작 경고 한 줄만).
- **끝나는 때:** 주고받은 줄의 기록이 남은 한 번(1.5.2, `path-guard-pi`의 제한된 라이브러리 카테고리 시험)은 첫 모델 호출이 도구 호출을 주고, 도구 결과(경로 차단으로 거절)가 나온 뒤 두 번째 턴의 `turn_start` 다음, 두 번째 모델 호출 중(약 87ms 뒤)에 끝났습니다. 시작 뒤 약 0.4초입니다. 실패한 시험 다섯 번(이전 기록 포함)이 모두 경로 차단으로 거절되는 시험이었지만 가려내지 못했습니다. 같은 흐름을 시험 실행기 밖에서 에이전트 서버의 Pi 띄우기(`piAdapter`)로 직접 돌렸을 때, 처음 19번(1.8.0, 거절, 넷씩 동시)에서 1번 끝났고, 그 뒤 1,890번(두 판, 거절·허용·도구 없음, 여섯씩 동시)은 한 번도 끝나지 않았습니다. 시험에만 있는 일이 아니라 실제 서비스 경로에서도 생깁니다.
- **별개로, 이 PC에서 Pi는 끝날 때마다 같은 코드로 끝납니다.** 에이전트 서버가 멈출 때(stdin을 닫음) 두 판 모두 거의 매번 stderr에 `Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), file src\win\async.c, line 76`을 남기고 0xC0000409로 끝났습니다(1.8.0 프로세스 2,040개 중 1,953개, 1.5.2 1,440개 중 1,378개. 나머지는 0으로 끝났거나 위의 턴 도중 종료). Pi 없이 같은 방식(로컬 `fetch` 뒤 stdin 끝에 `process.exit`)으로 끝나는 작은 스크립트는 0으로 끝났습니다. 턴 도중의 종료도 같은 Node 쪽 문제일 수 있지만(추정) 확인하지 않았습니다. 다른 Node 판과 Linux에서는 이번에 돌려 보지 않았습니다.
- 고친 뒤 `npm run test:pi`를 세 번 돌렸을 때(1.8.0, 각 220개) 두 번째에 `agent-to-agent-pi.test.ts`의 "자기 세션에 get_history하면 기다리지 않고 바로 거절"이 같은 502로 실패했습니다. 이 시험도 도구가 오류(409)로 끝난 뒤 모델을 다시 부르는 흐름입니다(그 프로세스의 기록은 남기지 않았으므로 끝난 때는 추정). 나머지 두 번은 모두 통과했습니다.
- 에이전트 서버는 이제 턴 도중 끝난 Pi의 종료 코드와 stderr 끝부분을 502와 함께 서버 로그(`internalDetail`)에 남깁니다(`src/agent-server/session-runner.ts`). 응답에는 들어가지 않습니다. 이 줄은 가려 쓰지 않으니, 에이전트 서버 로그는 민감한 파일로 다루고 남에게 보내기 전에 안을 확인합니다(모델 서버의 키가 stderr에 찍혔다면 섞일 수 있습니다. `docs/subscription-login-cautions.md`).

## 확인한 것

- Windows 11에서 실제 `tools/pi-runtime`을 임시 `NFS_ROOT`로 복사(약 11초)한 뒤, 복사된 `cli.js`로 `test/contract/path-guard-pi.test.ts`가 통과했습니다(22개 통과, 심볼릭 링크 3개는 Windows라 건너뜀. 이 문장은 커밋 bb3910a에서 적었습니다).
- 2026-11-27(잰 커밋은 기록에 없고 이 줄과 다음 줄은 커밋 2b24205에서 적었습니다. 지금 시험 수가 아닙니다) Linux(Docker `node:22-bookworm`, Node 22.23.5, root가 아닌 `node` 사용자, Docker Desktop의 WSL2 커널 6.6, ripgrep 13·fd 8.6): `npm run typecheck` 통과. `npm run setup:pi` 뒤 `npm run test:pi`가 네 번 모두 통과(193 통과, 12 건너뜀: 컨테이너 시험 11개는 `CONTAINER_TEST_*`가 없어서, 1개는 Windows 전용). 실행기가 `/tmp/sn/nfs/agent/runtime/pi/1.5.2`로 복사한 Pi를 `PI_CLI`로 준 `test:pi`도 통과(193 통과). 관문 → 에이전트 서버 → Pi 전체 흐름(`service-pi`)도 그 안에 있습니다.
- 같은 환경의 `npm test`: `--init` 없이 띄운 컨테이너에서는 `container-session.test.ts`의 "임대를 잃으면 rm -f로 내림"이 매번 실패했습니다(내린 가짜 런타임 프로세스가 좀비로 남아 `kill(pid, 0)`이 살아 있다고 답함. 컨테이너의 1번 프로세스가 자식을 거두지 않기 때문으로 추정). `docker run --init`으로는 세 번 중 두 번 통과(1155 통과)했고, 한 번은 시간에 민감한 시험 2개(`C1: 시간 초과는 504`, 임대 만료 일꾼 시험)가 실패했습니다. 그 파일만 따로 세 번 돌리면 한 번 1개가 실패했습니다. 이 변경과 관계없는 기존 시험이며, 원인은 따로 확인하지 않았습니다.
- 복사, 이미 있는 폴더를 건드리지 않음, `cli.js` 없는 폴더를 지우지 않음, 원본이 없을 때 안내 한 줄은 `test/tools/single-node.test.ts`에서 가짜 원본으로 시험합니다.

## 확인하지 않은 것과 남은 위험

- **확인 카드의 도구 `ask_user`(Pi 확장 `src/agent-server/ask-tool.ts`)는 Pi 1.8.0에서만 확인했습니다.** 턴마다 `ask_user`를 켜고 끄는 것(`before_agent_start`의 `pi.setActiveTools`), 도구의 `execute` 인자, 기록의 모양, 중단 뒤의 기록은 가짜 모델로 직접 돌려 보았고(`test/contract/ask-user-pi.test.ts`), Pi 1.5.2에서는 확인하지 못했습니다(`docs/confirm-cards-cautions.md`).
- **실제 모델로 채팅하기, 컨테이너 격리 세션(podman/docker)이 복사한 런타임을 읽는 것**은 시험하지 않았습니다. Linux의 실제 Pi 시험은 가짜 모델로만 돌았습니다.
- **사내 npm 미러에서 `npm run setup:pi`**는 시험하지 않았습니다. lock 파일의 `resolved` 주소는 공개 레지스트리지만 npm은 설정된 레지스트리로 바꿔 받습니다(`replace-registry-host` 기본값).
- 복사가 끊기면 `<버전>.tmp-<pid>` 폴더가 남습니다. 실행기는 다음 시작에 그 pid가 끝났으면 지웁니다(같은 호스트의 pid만 봅니다).
- 저장소 쪽 Pi 버전을 올려도 이미 복사된 버전 폴더는 바뀌지 않습니다. 새 버전은 새 폴더로 복사되고, 프로파일의 `runtimeVersion`을 바꿔야 쓰입니다. 1.5.2 → 1.8.0에서 이것은 가짜 Pi로만 시험했습니다(`test/tools/single-node.test.ts`). 실제 데스크탑 앱을 덮어 설치해 보지는 않았습니다.
- 여러 대 운영은 이 복사를 쓰지 않습니다. `runtime/`은 `ops` 계정이 설치 장(runbook 2장)의 순서로 설치합니다.
