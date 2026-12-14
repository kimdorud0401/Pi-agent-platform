# 서브에이전트 확장 (관문용)

Pi 1.6.0의 `examples/extensions/subagent`(MIT, `@earendil-works/pi-coding-agent`)를 이 관문에 맞게 고친 것입니다. 설치는 `docs/guide-extensions.md` 8장, 위험은 `docs/subagent-cautions.md`를 봅니다.

## 이 관문에서 바꾼 것

| 파일 | 바꾼 것 | 이유 |
|---|---|---|
| `gateway-args.ts` (새 파일) | 자식 Pi 인자: `--no-extensions --no-mcp --no-approve`, 부모의 `--no-context-files`, `-e $AGENT_GUARD_PATH`. 관문 안(`AGENT_ALLOWED_ROOTS` 있음)에서 가드 경로가 없으면 오류. 도구는 "에이전트 `tools` ∩ 부모의 활성 내장 도구", 비면 `--no-tools` | 원본은 자식에 경로 차단을 싣지 않고, `tools`가 없는 에이전트에 bash를 포함한 기본 도구를 줌. 자식이 확장을 읽으면 서브에이전트를 또 부름 |
| `gateway-args.ts` | 자식 Pi는 부모가 받은 `--no-skills`와 `--skill` 경로(손으로 넣은 스킬, 스킬 보관함의 배정된 스킬, 프로파일 `settings.json`의 로컬 패키지 스킬)를 그대로 받음. 서버 계정의 홈에 있는 스킬은 자식에게도 실리지 않음 | 배정된 스킬은 프로파일로 복사되지 않으므로(ADR 0010) 자식이 `agent/skills`에서 찾을 수 없음 |
| `index.ts` | 위 인자를 붙임. 부모의 활성 내장 도구를 `DispatchDefaults.tools`로 넘김 | 위와 같음 |
| `index.ts` | 매개변수 `cwd`, `agentScope`, `confirmProjectAgents`를 없앰. 범위는 늘 `user`, 작업 폴더는 늘 세션 폴더 | 모델이 고른 폴더가 허용 범위를 벗어날 수 있음. 프로젝트 에이전트는 저장소가 정한 프롬프트이고, 그 확인 창에는 RPC로 답하는 쪽이 없어 턴이 멈춤 |
| `agents/*.md` | `model:` 줄을 지움 | 프로파일에 없는 모델이면 자식이 실패함. 없으면 부모 모델을 씀 |
| `agents/reviewer.md` | `git diff`를 먼저 돌리라는 지시를 "작업 글에 적힌 변경분 파일과 코드 폴더를 읽는다"로 바꾸고, 도구 줄에서 `bash`를 뺌 | 이 관문의 세션에는 git이 없음. PR 리뷰에서는 부모가 `code_pr`로 받은 경로를 작업 글에 넣어 줌(`docs/guide-code-review.md`) |

아래 "Tool Modes"의 `cwd`·`agentScope` 설명과 "Security Model"의 프로젝트 에이전트 설명은 원본 그대로라 이 판에는 맞지 않습니다.

---

# Subagent Example

Delegate tasks to specialized subagents with isolated context windows.

## Features

- **Isolated context**: Each subagent runs in a separate `pi` process
- **Streaming output**: See tool calls and progress as they happen
- **Parallel streaming**: All parallel tasks stream updates simultaneously
- **Markdown rendering**: Final output rendered with proper formatting (expanded view)
- **Usage display**: Shows turns, tokens, cost, and context usage inside each subagent result
- **Abort support**: Ctrl+C propagates to kill subagent processes

## Structure

```
subagent/
├── README.md            # This file
├── index.ts             # The extension (entry point)
├── agents.ts            # Agent discovery logic
├── agents/              # Sample agent definitions
│   ├── scout.md         # Fast recon, returns compressed context
│   ├── planner.md       # Creates implementation plans
│   ├── reviewer.md      # Code review
│   └── worker.md        # General-purpose (full capabilities)
└── prompts/             # Workflow presets (prompt templates)
    ├── implement.md     # scout -> planner -> worker
    ├── scout-and-plan.md    # scout -> planner (no implementation)
    └── implement-and-review.md  # worker -> reviewer -> worker
```

## Installation

From the repository root, symlink the files:

```bash
# Symlink the extension (must be in a subdirectory with index.ts)
mkdir -p ~/.pi/agent/extensions/subagent
ln -sf "$(pwd)/packages/coding-agent/examples/extensions/subagent/index.ts" ~/.pi/agent/extensions/subagent/index.ts
ln -sf "$(pwd)/packages/coding-agent/examples/extensions/subagent/agents.ts" ~/.pi/agent/extensions/subagent/agents.ts

# Symlink agents
mkdir -p ~/.pi/agent/agents
for f in packages/coding-agent/examples/extensions/subagent/agents/*.md; do
  ln -sf "$(pwd)/$f" ~/.pi/agent/agents/$(basename "$f")
done

# Symlink workflow prompts
mkdir -p ~/.pi/agent/prompts
for f in packages/coding-agent/examples/extensions/subagent/prompts/*.md; do
  ln -sf "$(pwd)/$f" ~/.pi/agent/prompts/$(basename "$f")
done
```

## Security Model

This tool executes a separate `pi` subprocess with a delegated system prompt and tool/model configuration.

**Project-local agents** (`.pi/agents/*.md`) are repo-controlled prompts that can instruct the model to read files, run bash commands, etc.

**Default behavior:** Only loads **user-level agents** from `~/.pi/agent/agents`.

To enable project-local agents, pass `agentScope: "both"` (or `"project"`). Only do this for repositories you trust.

When running interactively, the tool prompts for confirmation before running project-local agents unless the session trust context reports trusted and the agents come from that session project's `.pi/agents` directory. Agents loaded from another task `cwd` still require confirmation. Set `confirmProjectAgents: false` to disable confirmation.

## Usage

### Single agent
```
Use scout to find all authentication code
```

### Parallel execution
```
Run 2 scouts in parallel: one to find models, one to find providers
```

### Chained workflow
```
Use a chain: first have scout find the read tool, then have planner suggest improvements
```

### Workflow prompts
```
/implement add Redis caching to the session store
/scout-and-plan refactor auth to support OAuth
/implement-and-review add input validation to API endpoints
```

## Tool Modes

| Mode | Parameter | Description |
|------|-----------|-------------|
| Single | `{ agent, task }` | One agent, one task |
| Parallel | `{ tasks: [...] }` | Multiple agents run concurrently (max 8, 4 concurrent) |
| Chain | `{ chain: [...] }` | Sequential with `{previous}` placeholder |

## Output Display

**Collapsed view** (default):
- Status icon (✓/✗/⏳) and agent name
- Last 5-10 items (tool calls and text)
- Usage stats: `3 turns ↑input ↓output RcacheRead WcacheWrite $cost ctx:contextTokens model`

**Expanded view** (Ctrl+O):
- Full task text
- All tool calls with formatted arguments
- Final output rendered as Markdown
- Per-task usage (for chain/parallel)

**Parallel mode streaming**:
- Shows all tasks with live status (⏳ running, ✓ done, ✗ failed)
- Updates as each task makes progress
- Distinguishes pending, running, completed, failed, and aborted tasks
- Returns each completed task summary to the parent model with its own 50 KB limit
- Returns failure diagnostics from stderr/error messages when a child exits before producing output

**Tool call formatting** (mimics built-in tools):
- `$ command` for bash
- `read ~/path:1-10` for read
- `grep /pattern/ in ~/path` for grep
- etc.

## Agent Definitions

Agents are markdown files with YAML frontmatter:

```markdown
---
name: my-agent
description: What this agent does
tools: read, grep, find, ls
model: claude-haiku-4-5
---

System prompt for the agent goes here.
```

When `model` is omitted, the subagent inherits the dispatching session's active model and thinking level.

**Locations:**
- `~/.pi/agent/agents/*.md` - User-level (with `agentScope: "user"` or `"both"`)
- `.pi/agents/*.md` - Project-level (only with `agentScope: "project"` or `"both"`)

Project agents override user agents with the same name when `agentScope: "both"`.

## Sample Agents

| Agent | Purpose | Model | Tools |
|-------|---------|-------|-------|
| `scout` | Fast codebase recon | Haiku | read, grep, find, ls, bash |
| `planner` | Implementation plans | Sonnet | read, grep, find, ls |
| `reviewer` | Code review | Sonnet | read, grep, find, ls |
| `worker` | General-purpose | Sonnet | (all default) |

## Workflow Prompts

| Prompt | Flow |
|--------|------|
| `/implement <query>` | scout → planner → worker |
| `/scout-and-plan <query>` | scout → planner |
| `/implement-and-review <query>` | worker → reviewer → worker |

## Error Handling

- **Exit code != 0 or signal termination**: Tool returns an error with preserved stderr/output
- **Spawn errors**: Tool returns the spawn diagnostic
- **stopReason "error"**: LLM error is propagated with its error message
- **Abort**: Ctrl+C sends SIGTERM, escalates to SIGKILL after five seconds if needed, and preserves partial details/usage
- **Chain mode**: Stops at the first failing step and reports which step failed

## Limitations

- Output truncated to last 10 items in collapsed view (expand to see all)
- Single and chain output is capped at 50 KB/2,000 lines; full results remain in tool details
- Parallel output keeps a separate 50 KB budget per task, allowing up to roughly 400 KB across eight tasks
- Child usage is displayed in tool details but is not added to the calling session's usage totals
- Agents are snapshotted from each task's effective cwd when the tool invocation starts; relative task cwd values resolve from the session cwd
- Parallel mode limited to 8 tasks, 4 concurrent
