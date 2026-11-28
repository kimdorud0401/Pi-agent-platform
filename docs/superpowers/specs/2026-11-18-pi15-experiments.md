# Pi 1.5 실험 기록

작성일 2026-11-18 · 관련 설계: `2026-11-18-admin-pi15-design.md` · 계획: `../plans/2026-11-18-admin-pi15-plan.md`

관리 화면·Pi 1.5 기능(`docs/improve1.md`의 D 항목)을 만들면서 **실제 Pi 1.5.2**(`@earendil-works/pi-coding-agent`)로 확인한 결과다. 설계가 Pi 문서만 믿고 정하지 않도록, 단계마다 구현 전에 실험하고 결과가 판정(rulings)과 어긋나면 판정을 바꿨다. 이 문서는 그 결과와 결론만 적는다.

## 0. 공통 방법

- Pi의 `cli.js`를 에이전트 서버와 같은 방식(RPC 모드, 표준 입출력 JSON 줄)으로 직접 띄웠다. `PI_CODING_AGENT_DIR`로 실험용 `agent/` 폴더를 주었고, 실험마다 임시 폴더를 만들고 끝나면 지웠다. 저장소의 NFS 폴더나 런타임 연결은 쓰지 않았다.
- 모델은 가짜 OpenAI 호환 서버(로컬 루프백)를 썼다. 요청 본문·헤더를 기록하거나(`Authorization`, 모델 이름, `temperature`, `max_tokens`, 시스템 프롬프트), 정해진 말·도구 호출을 돌려준다.
- 실험 스크립트는 일회용이라 저장소에 두지 않았다. 같은 용도의 가짜 모델은 `test/fixtures/fake-model.mjs`에 있다.
- 실험 폴더가 홈 폴더 아래에 있으면 Pi가 홈 폴더의 전역 `AGENTS.md`·스킬도 읽는다(시험 환경 영향이며 운영과 무관). 아래 시스템 프롬프트 크기에는 그것이 들어 있다.

## 1. D-1 — 모델 키의 `$`·`!` 해석 (고치기 전과 후)

Pi는 `models.json`의 `apiKey`와 헤더 값에서 `$NAME`·`${NAME}`을 환경변수로 바꾸고, 값 전체가 `!`로 시작하면 명령으로 실행한다. `$$`, `$!`는 글자 그대로의 `$`, `!`다.

| 저장한 키 | 고치기 전 Pi가 보낸 것 |
|---|---|
| `ab$$cd` | `ab$cd` (`$$`가 `$` 하나로 풀림) |
| `k$USERPROFILE` | 환경변수 값으로 바뀐 문자열 |
| `!hostname` | 명령이 실행되어 요청 실패 |

- 결론: 관리 화면이 받은 키를 그대로 저장하면 정상 키가 다른 값으로 바뀐다. 저장할 때 `$`→`$$`, 맨 앞 `!`→`$!`로 바꿔 쓰도록 고쳤다(`652bde0`).
- 고친 뒤 실제 Pi로 `ab$cd`, `!hostname`, `!a$b`, `k$USERPROFILE`을 넣어 연결 시험과 채팅 모두에서 **입력한 그대로** 전송됨을 확인했다.
- 고치기 전에 그대로 저장된 키는 편집 화면에서 "키를 다시 입력하세요"(`keyNeedsReview`)로 표시하고, 연결 시험은 보내지 않고 이유를 알린다.
- 같은 처리를 모델 서버 등록부의 키·헤더 값과 MCP 토큰에도 넣었다(3·7절).

## 2. P1-E1 — 폴더 자동 로드를 끈 상태 (D-2)

세 플래그(`--no-context-files`, `--no-extensions`, `--no-mcp`)를 켠 채로 채팅·스킬·`--fork`·경로 차단이 되는지 본다. 프로파일: `agent/skills/hello`, 표식이 든 `agent/AGENTS.md`, `SYSTEM.md` 없음, 도구 `read,grep,find,ls`, 경로 차단 확장은 `-e <경로>`.

| 경우 | 추가한 인자 | 시작 | 프롬프트의 스킬 줄 | AGENTS 표식 | 허용 밖 읽기 |
|---|---|---|---|---|---|
| a | 없음 | 됨 | 있음 | 있음 | 막힘("path outside allowed roots"), 새지 않음 |
| b | `--no-context-files --no-extensions --no-mcp` | 됨 | 있음 | **없음**(의도대로) | 막힘, 새지 않음 |
| c | `--no-extensions -e builtin:mcp` | 됨(인자 받아들임) | 있음 | 있음 | 막힘, 새지 않음 |
| d | b + `--fork <a의 세션 파일>` + 새 `--session-id` | 됨 | - | - | - |

- b에서 `/skill:hello`가 성공했고 모델 요청에 `<skill name="hello" ...>` 블록이 실렸다.
- d에서 포크가 새 `.jsonl` 하나를 만들었고 `get_messages`에 원본 이력이 보였다.
- Pi 1.5.2는 `--no-mcp`와 `--no-extensions`를 함께 줘도 오류가 없다.
- 결론: 설계 변경 없음. 웹에서 만든 프로파일은 세 플래그를 false로 시작해도 되고, `-e builtin:mcp`가 받아들여지며, 포크도 플래그를 그대로 따른다.

## 3. P3-E3 — 등록부가 만든 `models.json` (D-4)

`syncProfileModels`가 쓰는 모양 그대로 제공자 `vllm-a`를 만든다: `apiKey "ab$$cd"`, `headers {"X-Org":"team$$1"}`, `compat {supportsUsageInStreaming:false}`, 모델 `qwen`(id만)과 `llama`(이름, `contextWindow` 32000, `reasoning` false, `input ["text"]`, `samplingParams {temperature:0.2}`, 네 값이 모두 있는 `cost`).

- `--list-models`: 둘 다 보인다. `qwen`은 컨텍스트 128K·최대 출력 16.4K(Pi 기본), `llama`는 32K·16.4K.
- `--model vllm-a/qwen`과 `--model vllm-a/llama` 모두 응답했고, 가짜 서버는 `Authorization: Bearer ab$cd`, `X-Org: team$1`을 받았다(`$$` 이스케이프가 헤더에도 통한다). `llama` 요청에는 `temperature: 0.2`가 실렸고 두 요청의 `max_tokens`는 16384였다.
- 결론: 설계 변경 없음. 헤더 값에도 같은 이스케이프를 쓰고, 모델 항목에서 `contextWindow`·`maxTokens`를 비우면 Pi 기본값(128000/16384)이 쓰인다.

## 4. P4-E4 — 다시 띄울 때 어느 모델이 이기나 (채팅 중 모델 전환)

제공자 `e4`에 모델 `m1`, `m2`. 같은 세션 id로 계속한다. 가짜 모델은 "answer from <모델>"로 답한다.

| 단계 | 동작 | 결과 |
|---|---|---|
| 1 | `--model e4/m1`로 시작해 질문 | `get_state` = `e4/m1`, m1이 답함 |
| 2 | `set_model e4/m2` 후 질문 | `success:true`, `data.id "m2"`, `data.provider "e4"`, m2가 답함 |
| 5 | `set_model openai/gpt-4o`, `set_model e4/nope` | 둘 다 `success:false`("Model not found: …"), 모델 그대로 |
| 6 | 질문을 보내고 곧바로 `set_model e4/m1` | `success:true`, 오류 없음. 그 턴은 m1이 답함(요청이 나가기 전에 바뀐 것으로 추정, 직접 확인하지는 않음) |
| 3 | 종료 후 `--model e4/m1`로 다시 시작(세션은 마지막에 m2) | `get_state` = `e4/m1`, m1이 답함 |
| 4 | 종료 후 `--model e4/m2`로 다시 시작 | `get_state` = `e4/m2`, m2가 답함 |

- 세션 `.jsonl`의 `model_change` 줄은 첫 프로세스 뒤 5개였고, 다시 띄워도 늘지 않는다(`--model`로 시작하면 아무것도 덧붙이지 않는다).
- 결론: **`--model`이 시작 때 이긴다.** 그래서 세션 `meta.json`에 고른 모델을 기록하고 다음 기동의 `--model`로 넘기면 되고, 시작할 때 `set_model`을 따로 부를 필요가 없다. Pi는 자기가 풀 수 없는 모델 이름을 스스로 거절하지만(내장 제공자 + 환경변수 키인 경우는 시험하지 않음), 허용 목록 검사는 어느 경우에나 관문에서 한다. `set_model`은 턴 사이에만 부른다(실행기가 줄 세운다).

## 5. P5-E5 — SYSTEM.md 방식, 프롬프트 템플릿, 생각 수준 (D-7)

### E5-1 — SYSTEM.md가 지우는 것

| 실행 | 시스템 프롬프트 |
|---|---|
| (a) 없음 | Pi 기본 문장("You are a coding assistant running inside pi…", `<tools>`, `<rules>`, `<docs>`), 스킬 목록(`hello`), 작업 폴더 |
| (b) `SYSTEM.md` = `E5-REPLACE` | `E5-REPLACE`로 시작. 기본 문장·도구 목록·규칙·문서 안내는 **없어짐**. `<project_context>`(AGENTS.md), `<skills>` 목록, `<cwd>`는 **남음** |
| (c) 빈 `SYSTEM.md`(0바이트) | (a)와 같음(4900자). 빈 파일은 기본 프롬프트를 지우지 않는다 |
| (d) `APPEND_SYSTEM.md` = `E5-APPEND` | 기본 프롬프트 + 스킬 + 표식이 뒤에 붙음(4934자) |

- 결론: 대체 방식에서도 스킬 목록은 남으므로 스킬 경고는 필요 없다. 대체는 도구 목록·규칙을 없애므로 화면이 그 점을 경고한다. 빈 `SYSTEM.md`는 없는 것과 같아서 웹이 새 프로파일에 빈 파일을 만들어도 문제 없다(빈 파일을 쓰지 않는 안은 적용하지 않음).

### E5-2 — 프롬프트 템플릿과 RPC

`agent/prompts/hi.md`를 두고 `{"type":"prompt","message":"/hi Bob"}`를 보내면 `data.disposition: "started"`로 평범한 턴이 시작되고 모델은 `Say hi to Bob.`을 받는다. `get_commands`에 `hi`(`source: "prompt"`, 머리말 설명)가 나온다. 세 플래그를 끈 상태에서도 같다. 없는 `/nope`는 글자 그대로 평범한 턴으로 모델에 간다. 결론: 설계 변경 없음(서버 쪽 템플릿 펼치기는 필요 없다).

### E5-3 — `settings.json`의 `defaultThinkingLevel`

`reasoning: true` 모델에서 `high`는 요청에 `reasoning_effort: "high"`로 나가고, `off`는 reasoning 필드가 없다(`get_state`의 생각 수준 off), 설정이 없으면 `medium`과 `reasoning_effort: "medium"`이다. `reasoning: false` 모델은 수준이 off로 고정되고 필드가 없다. 결론: `--thinking` 인자는 필요 없다.

## 6. P6-E6 — 보관함 스킬을 프로파일로 복사 (D-6)

스킬 여섯 개를 만들어 실제 복사 함수로 `agent/skills/<이름>/`에 복사하고 Pi에 물었다: `good`, `nodesc`(description 없음), `upper`(`name: Upper_Name`), `mismatch`(폴더 `mismatch`, `name: other`), `multiline`(`description: >`), `long`(설명 1100자). 각 스킬에 `scripts/x.sh`가 있다.

- `get_commands`: `skill:good`, `skill:long`, `skill:other`, `skill:multiline`, `skill:Upper_Name`(과 사용자의 전역 스킬). **`nodesc`는 나오지 않는다.**
- `/skill:good hello there`: 성공. 모델 요청에 본문이 든 `<skill name="good" location=".../agent/skills/good/SKILL.md">`가 실렸고, 시스템 프롬프트의 `<available_skills>`에 good이 들어 있다.
- `/skill:nodesc`, `/skill:mismatch`, `/skill:upper`는 펼쳐지지 않고 글자 그대로 모델에 간다(`nodesc`는 아예 로드되지 않고, `mismatch`는 `/skill:other`로만, `Upper_Name`은 `/skill:Upper_Name`으로만 닿는다).
- `multiline`과 `long`은 Pi가 로드해 펼친다.
- 결론: 보관함에서 복사하는 것만으로 스킬이 동작한다. `description`이 없는 스킬은 Pi가 읽지 않으므로 올릴 때 거절하는 것이 맞고, 폴더와 `name`이 다르면 명령 이름이 폴더와 달라지므로 "`name`은 폴더 이름과 같아야 한다"를 규칙으로 둔다. 여러 줄 `description`, 1025자 이상, 대문자 이름을 거절하는 것은 Pi보다 엄격한 우리 규칙이다.

## 7. P7-E7 — MCP (D-5)

실험 도구: `@modelcontextprotocol/sdk`로 만든 일회용 streamable HTTP 서버(로컬 루프백, 임의 포트; 도구 `echo`, `read_file`(디스크를 읽지 않고 `remote:<경로>`를 돌려줌), `slow`; 받은 헤더 기록; `initialize` 지연 옵션), 도구 호출 순서를 정해 둔 가짜 모델, `tool_call`을 기록하는 확장, 저장소의 경로 차단.

### E7-0 — `mcp.json` 헤더 값의 `$`·`!`

| `mcp.json`의 값 | 서버가 받은 것 |
|---|---|
| `ab$$cd` | `ab$cd` |
| `$!x` | `!x` |
| `a${E7VAR}b` (E7VAR=VV) | `aVVb` |
| `a$E7VAR` | `aVV` (맨몸의 `$NAME`도 풀림) |
| `!echo hi` | `hi` (값 전체가 명령으로 실행) |
| `$!echo hi` | `!echo hi` |
| `$${E7VAR}` | `${E7VAR}` |
| `Bearer a$$b` | `Bearer a$b` |
| `Bearer a$b` (없는 변수 `b`) | **서버 연결 실패**: `Failed to resolve MCP server "my-srv" header "X-E" from environment variable: b` |
| `a$`, `a$1b`, `x!y` | 그대로 |

결론: `$$`, `$!`가 `models.json`과 똑같이 통한다. 토큰은 같은 이스케이프로 저장한다(`$`·`!`를 거절하지 않는다). 이스케이프하지 않은 `$`는 서버 연결 자체를 깨뜨리므로 이스케이프가 필수다.

### E7-1 — `PI_OFFLINE=1`

`pi mcp list`와 RPC 세션이 `PI_OFFLINE=1` 유무와 관계없이 똑같이 연결된다(initialize, tools/list, direct 도구 선언). 에이전트 서버의 Pi 환경은 바꾸지 않는다.

### E7-2 — `--tools`에 무엇이 들어가야 하나 (서버 `my-srv`, 둘째 서버 `other`)

| 경우 | 선언된 도구 |
|---|---|
| direct, `--tools read,grep,find,ls` | 기본 네 개뿐: **direct MCP 도구는 선언되지 않는다** |
| direct, + `mcp__my_srv__*` | + `mcp__my_srv__echo`, `…read_file`, `…slow` (접두에서 `-`는 `_`가 된다) |
| direct, + `mcp__my-srv__*` | 기본 네 개뿐(항목은 바뀐 이름이어야 한다) |
| direct, `toolExposure {slow: hidden}` + 항목 | echo, read_file (slow 숨김) |
| direct 서버 둘, `mcp__my_srv__*`만 | my_srv 도구만 — **`other`는 도구를 잃는다** |
| direct 둘, 항목 둘 | 두 서버 도구 모두 |
| codemode, 평문 / + 항목 | 기본 네 개뿐(`codemode` 도구 선언 없음). 시스템 프롬프트에 `mcp_servers` 구역 |
| codemode, + 항목 + `codemode` / + `codemode`만 | 기본 네 개 + `codemode` |
| `--no-extensions -e builtin:mcp`, direct + 항목 | direct 도구 선언됨 |
| `--no-extensions -e builtin:mcp -e builtin:codemode`, codemode + 항목 + `codemode` | 기본 네 개 + `codemode` |
| `--no-extensions -e builtin:mcp`만, codemode + 항목 + `codemode` | 기본 네 개뿐(codemode는 `-e builtin:codemode`가 필요) |
| direct my-srv + codemode other, 항목 둘 + `codemode` | 기본 네 개 + codemode + my_srv 도구 |
| `--no-mcp`, direct + 항목 | 기본 네 개뿐 |

결론: 계획의 `computeMcpTools`가 그대로 맞다 — 고른 서버와 손으로 적은 서버마다 `mcp__<바뀐 이름>__*`, codemode 서버가 있으면 `codemode`. `-e builtin:mcp`, `-e builtin:codemode`도 확인됐다. `codemode` 도구의 입력은 `{ code: string }`이다.

### E7-3 — direct 서버의 첫 요청 대기

| 서버 | 시작 때 `get_state` | 첫 `prompt` 응답 | 첫 요청의 도구 |
|---|---|---|---|
| initialize를 15초 늦춤 | 293 ms | 10.0 s | 기본 네 개(아직 연결 전), 두 번째 `prompt`는 바로 |
| 닫힌 포트 | 300 ms | 1.3 s | 기본 네 개 |
| 응답 없는 주소(라우팅되지 않는 주소; 시험 장비에서는 약 1.3초 만에 실패, 실제로 응답이 없으면 Pi의 10초 상한) | 284 ms | 1.3 s | 기본 네 개 |
| 응답 없는 주소, codemode | 285 ms | 4 ms(대기 없음) | 기본 네 개 + codemode |

결론: 시작은 늦어지지 않고, 첫 `prompt` 응답이 최대 약 10초(Pi 상한) 기다린다. 25초 기준 아래이므로 시간 제한을 바꾸지 않는다(요청 제한 30초 그대로).

### E7-4 — 경로 차단과 `path` 인자가 있는 MCP 도구

모델이 `mcp__my_srv__read_file({path:"/data/x"})`를 직접 부르고, codemode 스크립트에서 `tools.mcp__my_srv__read_file({path:"/data/y"})`도 불렀다. `tool_call`에 도구 이름 `mcp__my_srv__read_file`이 보였고(codemode 호출은 `parentToolCallId`가 붙음), **둘 다 경로 차단에 막혔다**("path outside allowed roots", MCP 서버는 호출을 받지 못함). 내장 `read /data/x`는 당연히 막힌다.

결론: 경로 차단은 이름이 `mcp__`로 시작하는 도구를 검사하지 않는다(R14 적용). 원격 서버가 실행하므로 `path`는 로컬 경로가 아니다.

### E7-5 — 대체 방식 SYSTEM.md와 MCP 안내

`SYSTEM.md = E7-REPLACE`일 때 시스템 프롬프트는 표식으로 시작하고 `<mcp_servers>` 구역(`- mcp__my_srv (codemode): E7 test server`)이 그대로 있다. direct 서버는 `SYSTEM.md` 유무와 상관없이 그 구역에 나오지 않는다. 결론: 안 지워지므로 추가 경고가 없다.

### E7-6 — codemode 스크립트가 닿는 곳

codemode 서버 `my-srv`(`toolExposure {slow: hidden}`), `--tools read,grep,find,ls,mcp__my_srv__*,codemode`, 평문 / `--exclude-tools bash,write,edit` / `--no-extensions -e builtin:mcp -e builtin:codemode` 세 가지 모두 같은 결과.

- `Object.keys(tools)` = `read, grep, find, ls, mcp__my_srv__echo, mcp__my_srv__read_file`.
- `tools.bash(...)`, `tools.write(...)`: `TypeError: tools.bash does not exist` — 호출이 일어나지 않는다. codemode는 `--tools` 집합과 숨기지 않은 MCP 도구에만 닿으므로 `allowShellWithoutContainer` 허용 목록이 유지된다. `--exclude-tools`는 필요 없다.
- 숨긴 `tools.mcp__my_srv__slow`: 존재하지 않고 서버도 호출을 받지 못한다 — 숨김은 codemode에도 통한다.
- `tools.mcp__my_srv__echo({text:"hi"})` → `echo:hi`. 안쪽의 `tools.read({path:"/data/z"})`는 경로 차단에 막힌다.

### E7-7 — `tool_search`가 `--tools` 밖의 내장 도구를 꺼낼 수 있나

`exposure: "deferred"`인 손으로 적은 형태의 서버 `my-srv`, `--tools read,grep,find,ls,mcp__my_srv__*,tool_search`. `tool_search`의 입력은 `{query, limit?}`.

- `bash`, `edit`, `shell command` 검색: "No matching tools found.", 선언된 도구 그대로.
- `write file` / `echo` 검색: `mcp__my_srv__read_file` / `mcp__my_srv__echo`만 불러오고 다음 호출부터 선언된다.
- 이어서 모델이 `bash`를 부르면 "Tool bash not found"(확장까지 `tool_call`이 가지 않음).

결론: `tool_search`는 deferred MCP 도구만 불러온다. `--tools` 밖의 내장 도구는 꺼내지 못하므로 `mcpTools`에 그대로 둔다(deferred 손으로 적은 서버용).

## 8. P8-E8 — `get_session_stats` (D-8)

가짜 OpenAI 호환 서버가 요청에 `stream_options.include_usage`가 있으면 마지막 조각에 `usage`(입력 1000 — 둘째 서버는 2500 —, 출력 50)를 보낸다. 모델 단가 `cost {input: 2, output: 10, cacheRead: 0, cacheWrite: 0}`(100만 토큰당).

1. 필드: `data = {sessionFile, sessionId, userMessages, assistantMessages, toolCalls, toolResults, totalMessages, tokens{input,output,cacheRead,cacheWrite,total}, cost, contextUsage{tokens, contextWindow, percent}}`. 턴 전: 모두 0, `contextUsage {0, 128000, 0}`. 1턴 뒤: 입력 1000, 출력 50, 비용 0.0025(= 1000×2/1e6 + 50×10/1e6), percent 0.8203125. 2턴 뒤: 입력 2000, 출력 100, 비용 0.005(누적). 지연: 턴 직후 0~1 ms, 프로세스를 띄운 직후 첫 요청이면 약 250 ms(우리 기동은 이미 `get_state`를 기다린다).
2. 같은 세션을 다시 띄우거나 `--fork`하면 새 프로세스는 **이어받은 누적값**(2000/100/0.005)으로 시작하고, 포크의 다음 턴은 그 위에 더한다(3000/150). 프로세스 시작 때 값을 기준으로 빼는 설계(R5)가 둘 다 처리한다.
3. 모델에 `cost`가 없으면 토큰은 세고 `cost`는 0. `compat.supportsUsageInStreaming: false`이면 Pi가 `stream_options`를 보내지 않아 토큰·비용이 0이고, `contextUsage`는 Pi의 자체 추정(1317 토큰 / 1.03%)으로 계속 나온다.
4. 요약(compaction)(컨텍스트 3000, `reserveTokens` 1000, `keepRecentTokens` 100): 2턴 끝에 자동 요약이 돌았고 요약 호출의 사용량이 누적에 들어갔다(2턴 뒤 3×2500 = 7500). 다음 답이 올 때까지 `contextUsage.tokens/percent`는 `null`이다. 메시지가 아주 짧으면 Pi가 "Nothing to compact"로 요약을 건너뛴다.
5. 다시 확인(요약 응답을 3초 늦추고, 어댑터가 하는 대로 `get_last_assistant_text` 직후 `get_session_stats`를 보냄): 2 ms에 답했고 **요약 호출이 이미 포함**(7500)되며 `contextUsage.percent`는 `null`이었다. 턴 뒤의 읽기는 끝난 요약을 본다 — 막힘 문제 없음.

결론: 통계 읽기는 싸고 항상 답하므로 계획의 기본 설계가 맞다(턴 안에서 읽고, `done` 이벤트에 `contextPct`를 싣고, 5초 시간 제한은 안전장치. **[바뀜 2026-11-28]** 지금 코드의 제한은 2초다: `src/agent-server/pi-adapter.ts`의 `_stats.ms`). `contextPct`는 요약 직후 `null`일 수 있으며, 그때는 에이전트 서버가 `null`을 보내고 meta의 값을 지워 오래된 값 대신 배지를 숨긴다.

## 9. 실험 색인

| 번호 | 단계 | 정한 것 |
|---|---|---|
| D-1 | (먼저) | `$`·`!` 이스케이프 필요, 저장 시 변환 |
| P1-E1 | P1 | 웹에서 만든 프로파일의 세 플래그 기본 false 가능, `-e builtin:mcp` 받아들여짐 |
| P3-E3 | P3 | 헤더 이스케이프, 모델 항목 기본값(128000/16384) |
| P4-E4 | P4 | 시작 때 `--model`이 이김, 관문 허용 목록 유지 |
| E5-1~3 | P5 | 대체 방식 경고, 빈 SYSTEM.md, 템플릿 RPC, 생각 수준 |
| P6-E6 | P6 | 복사한 스킬 동작, 머리말 규칙 근거 |
| E7-0~7 | P7 | 토큰 이스케이프, `PI_OFFLINE`, `mcpTools`, 대기 시간, 경로 차단 예외, 프롬프트 안내, codemode 범위, `tool_search` |
| P8-E8 | P8 | 통계 필드·지연, 누적값 기준 |
