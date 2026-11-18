# 관리 화면 · Pi 1.5 기능 구현 계획 (improve1 잔여 항목)

> 기준: `main` 652bde0. 요구사항: `docs/improve1.md`(B-9, C-9, C-11, D-0..D-9). 설계 요약과 판정(rulings)은 `docs/superpowers/specs/2026-11-18-admin-pi15-design.md`, 실험 결과는 `docs/superpowers/specs/2026-11-18-pi15-experiments.md`.
> 이 계획은 작성 당시의 것이다. 구현 중 바뀐 점은 끝의 "구현 중 바뀐 점"에 모았다. 단계(P1~P8)마다 실제 Pi 1.5.2 실험 → 구현 → 검토·수정 → 브라우저와 실제 Pi 확인 → main 병합 순으로 진행했다.

- `<PI_DOCS>`: 설치한 `@earendil-works/pi-coding-agent` 1.5.2 패키지의 `docs/` 폴더.
- `<PI_SPIKE>`: 실험용으로 Pi 1.5.2를 npm으로 따로 설치한 임시 폴더(CLI: `node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js`). 실험 때 `<NFS_ROOT>/agent/runtime/pi/1.5.2`에 연결(junction·심볼릭 링크)해 쓰고, 지울 때는 링크만 끊는다(안쪽 파일을 지우지 않는다).
- 실험용 가짜 모델 서버: 요청 본문과 헤더를 기록하는 일회용 스크립트(저장소 밖, D-1에서 사용). 저장소의 `test/fixtures/fake-model.mjs`도 같은 용도로 쓴다.

## 0. Read this first (applies to every phase)

### 0.1 Phase order

| Phase | Content | Depends on |
|---|---|---|
| P1 | B-9, C-9, D-3 rest (`api`), D-2 flags, D-9 gate | — |
| P2 | C-11 audit log | — |
| P3 | D-4 model server registry + profile model selection | P1 (gate) |
| P4 | D-4 chat model switch | P3 (several models per profile) |
| P5 | D-7 settings.json form (incl. thinking level), prompt mode, prompt templates | P1 (gate) |
| P6 | D-6 skill library | P1, P5 (replace-mode experiment result) |
| P7 | D-5 MCP | P1 (flags), P5 (experiment), P6 (same fan-out pattern) |
| P8 | D-8 usage | — (P3 `cost` makes cost non-zero) |

The suggested order holds. P2 and P8 have no dependency and may be moved if a reviewer is busy.

### 0.2 Facts found in the code and Pi docs that shape the design

1. `--no-extensions` "disables discovered, configured, **and built-in** extensions; explicit `-e` paths still load" (`cli.md`). Built-in MCP and codemode are built-in extensions (`builtin:mcp`, `builtin:codemode`, `builtin:tool-search`, `settings.md` line 164). So `piExtensions:false` + `piMcp:true` needs `-e builtin:mcp` (and `-e builtin:codemode` for codemode exposure). The path guard is loaded with `-e <path>` and keeps loading.
2. `--tools` with plain names never declares an MCP tool directly: "An MCP tool that no entry names or matches is never declared directly, whatever its exposure" (`cli.md` MCP tools). Once an entry starts with `mcp__`, `--tools` also filters MCP tools. Our `--tools read,grep,find,ls` therefore hides every direct MCP tool; D-5 needs extra `--tools` entries. `validateProfile`'s `TOOL_NAME_RE` rejects `mcp__x__*`, so they go in a separate field (`mcpTools`).
3. `mcp.md` documents `${NAME}` and whole-value `!command` for `headers`, but **not** the `$$` / `$!` escapes that `models.json` has. `piLiteral` for `mcp.json` is unverified (experiment E7-0).
4. Gateway Fastify `bodyLimit` is 1,100,000 bytes (`src/gateway/http.ts` `buildGateway`). A 2 MB skill upload is about 2.8 MB as base64 JSON: the upload route needs its own route-level `bodyLimit`.
5. Built-in provider IDs are not listed in the docs (only display names in `providers.md`). The IDs are the `KnownProvider` union in `<PI_SPIKE>/node_modules/@earendil-works/pi-ai/dist/types.d.ts` line 26 (43 names, listed in P3).
6. `buildGateway` does not know its port or host; the audit instance name must come in through `GatewayConfig`.
7. The agent-server message route (`src/agent-server/http.ts`) does not read `x-caller-subject`, although the gateway sends it on every request (`rawRequest` in `src/gateway/ops.ts`). D-8 threads it through `send`.
8. RPC `get_session_stats` returns **session-cumulative** totals (`rpc-commands.md`). Usage lines need per-turn deltas.
9. `runtimeVersion` is a free string and all gateway test fixtures use `"1"` (`test/gateway/env.ts`). Tests of gated routes need a `"1.5.2"` fixture profile.
10. `src/gateway/mcp.ts` + `test/gateway/mcp.test.ts` already exist (the gateway's own MCP endpoint). D-5 files are named `mcp-registry.ts` / `mcp-registry.test.ts`.
11. The agent dir is copied to `LOCAL_RUN_DIR` at every Pi process start (`SessionManager.specFor`). A running process keeps the old models.json / mcp.json / skills / settings until it respawns (idle timeout, default 600 s). Every "save" screen says: "실행 중인 세션에는 다음 시작 때 반영됩니다".
12. New web profiles always get a `SYSTEM.md`, even an empty one (`POST /v1/admin/profiles`). Whether an empty or non-empty `SYSTEM.md` drops the skills list / MCP notes from the prompt decides warnings in P6/P7 (experiment E5-1).
13. There is no React test harness (`test/web/*` tests only plain `.ts` modules). UI logic that needs a test goes into a plain `.ts` helper; the rest is checked in the browser. `test/web/no-external.test.ts` scans the built bundle for `http`, `https`, `ws` or `wss` + `://` followed by at least one character other than whitespace, a quote, a backtick, `)`, `<`, `>` or a backslash (only w3.org / React help URLs are allowed). A placeholder or example with scheme + `://` + host therefore fails the test, while `startsWith("http://")` and a regex such as `^https?://` pass (nothing URL-like follows). Write examples the way the existing form does: "모델서버 주소:포트/v1 (http 또는 https)".
14. `test/fixtures/fake-pi.mjs` handles `get_state`, `get_messages`, `get_last_assistant_text`, `abort`, `prompt`. Its `default:` branch answers `success: false, error: "unknown command <type>"`, so optional RPC calls (the P8 baseline) degrade cleanly in old tests; commands that new tests rely on need new cases.

### 0.3 "Uses" — one rule for registries (P3, P6, P7)

`profile.json` records what a profile selected. These fields are the single source for fan-out rewrites, 409-on-delete and "used by" columns:

| Field | Type | Written by | Meaning |
|---|---|---|---|
| `modelRefs` | `string[]` of `server/modelId` | P3 | registry models copied into this profile's `models.json` |
| `skills` | `string[]` of library skill names | P6 | library skills copied into `agent/skills/<name>/` |
| `mcpServers` | `string[]` of registry names | P7 | registry servers written into `agent/mcp.json` |
| `mcpTools` | `string[]` | P7 (computed) | extra `--tools` entries for MCP |
| `piContextFiles`, `piMcp`, `piExtensions` | boolean, missing = true | P1 | D-2 flags |

Shared helper (gateway, new file `src/gateway/profile-refs.ts`, created in P3 and reused):

```ts
// Reads every profile.json once; unreadable or invalid JSON profiles are skipped (they cannot be rewritten anyway) and returned in `skipped`.
export async function profilesUsing(p: Paths, field: "modelRefs" | "skills" | "mcpServers"): Promise<{ uses: { profile: string; values: string[] }[]; skipped: string[] }>;
// Applies fn to each profile in order; never throws: collects failures.
export async function fanOut(names: string[], fn: (profile: string) => Promise<void>): Promise<{ rewritten: string[]; failed: { profile: string; error: string }[] }>;
```

The raw editor must not change these: `PUT /v1/admin/profiles/:name` with `profileJson` answers 400 (`modelRefs, skills, mcpServers and mcpTools are changed on their own screens`) when any of `modelRefs`, `skills`, `mcpServers`, `mcpTools` differs from the stored profile.json (compare `JSON.stringify(x ?? null)`). Otherwise "used by", `prevRefs` and the managed files drift apart. The dedicated routes write profile.json themselves. Implemented in P1-T1 next to `gateProfileJson` (helper `keepDerived(oldPj, newPj)`). A copy (`from`) copies the fields and the managed files together, so it stays consistent.

Fan-out is not atomic. Order is always: (1) validate everything, (2) write the registry file, (3) rewrite profiles one by one. A partial failure answers **200** with `{ ok: true, rewritten: [...], failed: [{profile, error}] }`; the UI shows `failed` as an alert with "다시 저장하면 재시도합니다" (saving the registry entry again re-runs the fan-out, which is idempotent). Registry files use the existing `readJson` / `writeJson` (atomic rename; same lost-update `shortcut:` as `keys.json`).

### 0.4 Conventions to follow

- Routes: registered in `registerAdmin` (`src/gateway/admin.ts`) with `opts(schema)` (admin-only `preValidation`), `fail(status, msg)`, `target(req, name)` / `req.audit = { target }` after validation. New feature groups go in their own file exporting `registerX(v1, cfg, p, h)` called from `registerAdmin`, where `h` is the small helper bag `{ opts, fail, dirOf, agentFile, writeText, gate }` (export these from `admin.ts` instead of duplicating) — `admin.ts` is already 355 lines.
- Files under a profile's `agent/` are read/written only through `agentFile(dir, name)` (refuses symlinks, 422). For new sub-folders (`skills/`, `prompts/`) lstat the folder too.
- Secrets never leave the server: return `hasKey` / header names only.
- Web: one file per tab in `web/src/admin/`, tab added to `VIEWS` in `web/src/App.tsx`, inline confirm pattern `<span className="confirm">…<button className="danger sm">예</button><button className="sm">아니오</button></span>`, errors through `errText`.
- Per phase finish: `npx tsc --noEmit`, `npx tsc --noEmit -p web`, `npm.cmd --prefix web run build`, `npm.cmd test` (about 39 skips), then review, real run (`start.bat` + browser), docs (`docs/runbook.md`, `docs/ops-manual.html` — sections named per phase), ff-merge.
- Task brief format for implementers: Changes / Tests / Finish.
- Experiments: write results to the experiments record (`docs/superpowers/specs/2026-11-18-pi15-experiments.md`, one heading per experiment id) and copy the conclusion into the runbook section the phase updates.

### 0.5 Rulings that need a change or a clarification (details in the phases)

| # | Ruling | Problem | Proposed adjustment |
|---|---|---|---|
| R1 | D-2 "false → `--no-mcp` / `--no-extensions`" | `--no-extensions` also removes built-in MCP/codemode | `piArgs` adds `-e builtin:mcp` (and `-e builtin:codemode`) when `piExtensions:false` and `piMcp:true`. Truth table in P1. |
| R2 | D-5 "profile selects servers → writes mcp.json" | plain `--tools` hides direct MCP tools | new validated `profile.json` field `mcpTools`, appended to `--tools` when `piMcp` is true. Dropped only if E7-2 shows tools are visible without it. |
| R3 | D-5 "fixed token header (piLiteral-escaped)" | `$$`/`$!` not documented for mcp.json | E7-0 decides: if escapes do not work, tokens containing `$` or a leading `!` are rejected with 400 instead of escaped. |
| R4 | D-8 file `<NFS>/agent/usage/<YYYY-MM>.jsonl` | several agent servers appending to one NFS file can interleave/lose lines (the reason C-11 uses per-instance files) | `<YYYY-MM>-<serverId>.jsonl` (serverId sanitized like `servers/<id>.json`); the reader merges. |
| R5 | D-8 fields `inputTokens, outputTokens, cost` | Pi reports session-cumulative totals; forks inherit them | lines hold **per-turn deltas** against a baseline taken at process start. |
| R6 | D-6 "2 MB total" | gateway body limit 1.1 MB | route-level `bodyLimit: 4_194_304` on the upload route only. |
| R7 | D-9 "runtimeVersion < 1.5" | free-form version strings | `runtimeAtLeast15`: parse leading `major.minor`; unparsable strings (custom folder names) count as supported; `"1"` = 1.0 = not supported. |
| R8 | D-4 "built-in provider names rejected — take the list from Pi docs" | docs have no ID list | list from pi-ai `KnownProvider`; also reserve `internal` and `azure-openai-responses`; runbook 8 (Pi update) says to re-check the list. |
| R9 | D-4 thinking level + D-7 `defaultThinkingLevel` | same key in two phases | implemented once, in P5 (settings form). P3 only stores the model's `reasoning` flag. |
| R10 | C-11 "never log bodies" vs "logins (failure, lockouts)" | a failed login's subject exists only in the body | the validated login `id` (passes `validSubject`, ≤128 chars) is logged as `target` for failures; passwords and keys never. |
| R11 | C-11 "all non-GET /v1/admin/*" | `GET /v1/admin/keys/:id/key` reveals a secret but is a GET | proposed addition: also record that one GET. Not implemented unless approved. |
| R12 | D-4 defaults | registry models have no legacy value to keep | omitted `contextWindow`/`maxTokens` are not written, so Pi's 128000/16384 apply; the legacy `internal` form keeps 64000/4096 (D-3). |
| R13 | D-7 replace mode | the web writes an empty `SYSTEM.md` for every new profile | only if E5-1 shows an empty file wipes Pi's default prompt: do not write an empty `SYSTEM.md`, delete it when saved empty. |
| R14 | D-5 path guard | the guard checks any tool's `path` argument | only if E7-4 shows MCP calls are blocked: exempt tool names starting with `mcp__`. |

Grouping: must change now — R1, R2, R4, R5, R6, R8, R10. Decided by an experiment — R3, R13, R14. Proposal only — R11. Clarifications — R7, R9, R12.

---

## P1 — B-9, C-9, D-3 rest, D-2 flags, D-9 gate

Branch `p1-small-items`.

### P1-E1 (experiment first, before T3 is merged) — flags off

Goal: chat, skills and `--fork` work with `--no-context-files --no-mcp --no-extensions`, and the path guard still blocks.

Procedure (real Pi 1.5.2, recorder model server, a scratch NFS root):
1. Profile `e1` with `agent/skills/hello/SKILL.md` (name `hello`, description "Say hello. Use when greeted."), `agent/AGENTS.md` containing the marker `E1-AGENTS-MARKER`, `SYSTEM.md` absent, tools `read,grep,find,ls`.
2. Run Pi by hand with exactly the args `piArgs` will produce (see T3 table) for four cases: (a) no extra flags, (b) all three `--no-*`, (c) `--no-extensions -e builtin:mcp` without `--no-mcp`, (d) case (b) plus `--fork <file from a>` with a new `--session-id`.
3. For each: send `get_state`, one `prompt`, read the recorded request. Record: start ok; system prompt contains `hello` skill line (a/b/c); contains `E1-AGENTS-MARKER` (a only); a `read` of a path outside `AGENT_ALLOWED_ROOTS` is blocked with "path outside allowed roots" (all); `/skill:hello` through `prompt` works (b); fork (d) creates the new `.jsonl` and `get_messages` shows the source history; with (c) `get_state` succeeds (flag accepted).
4. Also record: does Pi 1.5.2 accept `--no-mcp` together with `--no-extensions` (no error).

Results that change the design:
- Skills missing or guard not loaded under `--no-extensions` → new ruling: web-created profiles keep `piExtensions: true`; the toggle stays but with a stronger warning. Stop and report.
- `-e builtin:mcp` rejected → P7 must run MCP profiles with `piExtensions: true`; record and continue P1 without the `-e builtin:*` rows.
- Fork fails with flags → `adapter.fork` passes no D-2 flags (fork only copies the file); record.

### P1-T1 (server) — C-9 key edit, D-3 `api`, D-9 gate helper

Files: `src/gateway/keys.ts`, `src/gateway/http.ts`, `src/gateway/admin.ts`, `src/shared/profile.ts`, tests `test/gateway/keys.test.ts`, `test/gateway/admin.test.ts`, `test/shared/profile.test.ts`.

Changes
1. `KeyStore.update`:
   ```ts
   async update(id: string, patch: { profiles?: string[]; admin?: boolean; canWriteBaseSession?: boolean; expiresAt?: string | null }): Promise<(Omit<KeyRecord, "hash" | "enc"> & { stored: boolean }) | null>
   ```
   `null` when the id is unknown. `expiresAt: null` removes the expiry; a string must parse (`400 invalid expiresAt`) — a past date **is allowed** here (it is how an admin expires a key at once; `issue` keeps rejecting past dates). Only the four fields change; `hash`, `enc`, `subject`, `createdAt` never. Same read-modify-write + `shortcut:` comment as `revoke`.
2. Route `PUT /v1/admin/keys/:id` (in `http.ts` next to the other key routes, `preValidation: adminOnly`). Body schema: `{ profiles?: string[] (items str, maxItems 200), admin?: boolean, canWriteBaseSession?: boolean, expiresAt?: string(1..200) | null }`, `additionalProperties:false`, `minProperties: 1`. 404 `key not found`. Sets `req.audit = { target: id }` only after the id matched. Response: the list-shaped record (no hash, no enc).
3. D-3: `modelSchema.properties.api = { enum: ["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"] }`, `ModelInput.api?`. `writeModel` writes `api: m.api ?? (typeof old?.api === "string" ? old.api : "openai-completions")`. Defaults 64000/4096 unchanged. No UI field (the legacy form stays as is).
4. D-9 helper in `src/shared/profile.ts`:
   ```ts
   // Leading "major.minor" of runtimeVersion; a string without it (custom folder name) counts as supported. "1" is 1.0.
   export function runtimeAtLeast15(version: unknown): boolean
   ```
   Non-string or empty → `false`. `^(\d+)(?:\.(\d+))?` matches → `major > 1 || (major === 1 && (minor ?? 0) >= 5)`. No leading digits (e.g. `"dev"`) → `true`.
5. Gate helper in `admin.ts` (exported for later phases):
   ```ts
   const PI15 = "이 기능은 Pi 1.5 이상 프로파일에서만 쓸 수 있습니다";
   // 422 when the profile's runtime is below 1.5.
   export const gate = (profileJson: any) => { if (!runtimeAtLeast15(profileJson?.runtimeVersion)) throw fail(422, PI15); };
   // For whole-profile.json writes: 422 when a below-1.5 profile carries any 1.5-only value.
   export const gateProfileJson = (pj: any) => { /* !runtimeAtLeast15 && (piContextFiles===false || piMcp===false || piExtensions===false || non-empty modelRefs|skills|mcpServers|mcpTools) → fail(422, PI15) */ };
   ```
   `export const keepDerived = (oldPj: any, newPj: any) => { /* 400 when modelRefs | skills | mcpServers | mcpTools differ (0.3) */ };` — called in `PUT /v1/admin/profiles/:name` when `profileJson` is sent (read the stored file first; when the stored JSON is unreadable, skip the check).
   Call `gateProfileJson` in `PUT /v1/admin/profiles/:name` (after `validateProfile`, before any write) and in `POST /v1/admin/profiles` (fresh path). This also refuses a later downgrade of `runtimeVersion` while 1.5-only values are present.

Tests
- keys: "update는 권한·만료만 바꾸고 키는 그대로 검증됨" (verify() returns new profiles/admin; hash unchanged); "update: 없는 id는 null, 잘못된 expiresAt 400, null이면 만료 제거, 과거 날짜면 즉시 만료(verify null)".
- admin/http: "키 고치기: 200 후 목록에 반영, 없는 id 404, 빈 본문 400, 비관리자 403, 응답에 hash·enc 없음".
- admin: "모델 설정 변경: api를 보내지 않으면 기존 api 유지, 보내면 바뀜, 새 provider는 openai-completions" (extend the existing "기존 internal provider의 다른 필드 보존" test: seed `api: "anthropic-messages"`, PUT without api → stays).
- profile: "runtimeAtLeast15": `"1.5.2"`, `"1.5"`, `"2.0.0"`, `"1.10.0"`, `"dev"` → true; `"1"`, `"1.4.9"`, `"0.99.0"`, `""`, `undefined`, `15` (number) → false.
- admin: "profile.json 직접 편집으로 modelRefs·skills·mcpServers·mcpTools를 바꾸면 400, 다른 필드만 바꾸면 저장".
- admin: "1.5 미만 프로파일에 piMcp:false 저장은 422, 1.5.2는 저장됨; 1.5 기능 값이 있는 프로파일을 1.4로 내리면 422".

### P1-T2 (UI) — B-9 confirm, C-9 edit row

Files: `web/src/admin/Users.tsx`, `web/src/admin/Keys.tsx`.

Changes
1. Users: new state `ask: "" | "admin:<subject>" | "disable:<subject>"`. Ticking 관리자 (unchecked → checked) or 정지 (unchecked → checked) sets `ask` instead of calling `patch`; the cell then shows the inline confirm: "{subject}에게 관리자 권한을 줄까요? 모든 프로파일·사용자·키를 관리할 수 있게 됩니다." / "{subject}을(를) 정지할까요? 로그인과 이 사용자의 키가 바로 막힙니다." with 예 / 아니오. Unticking either one stays immediate. The checkbox keeps showing the stored value while asking.
2. Keys: an 고치기 button per row opens an edit row under it (same shape as the Users key sub-table: `<tr><td colSpan={8}>`): `ProfilePicker` (known profiles), 관리자 checkbox, 기준 세션 checkbox, 만료 date input + "만료 없음" checkbox, 저장 / 취소. 저장 sends only changed fields to `PUT /v1/admin/keys/:id`; date → end of that local day ISO (reuse the `issue` conversion; extract `endOfDayIso(dateStr)` and `dayStr` into `web/src/admin/time.ts`). Granting 관리자 here goes through the same inline confirm text as Users.

Tests: `test/web/time.test.ts` (new) — `endOfDayIso("2026-12-31")` is 23:59:59.999 local; `dayStr`. Browser check: grant admin asks, revoke does not; key edit changes profiles and expiry, list refreshes, an expired badge appears after setting yesterday.

### P1-T3 (shared + agent server) — D-2 flags in `validateProfile` and `piArgs`

Files: `src/shared/profile.ts`, `src/agent-server/pi-adapter.ts`, tests `test/shared/profile.test.ts`, `test/agent-server/pi-adapter.test.ts`. Scope: Changes 1–2 and the profile / pi-adapter tests below.

### P1-T4 (gateway + UI) — D-2 defaults for web-made profiles, toggles

Files: `src/gateway/admin.ts`, `web/src/admin/Profiles.tsx`, new `web/src/admin/gate.ts`, tests `test/gateway/admin.test.ts`, new `test/web/gate.test.ts`. Scope: Changes 3–4 and the admin / web tests below. Depends on T3 and on T1's gate helpers.

Shared description for T3 and T4

Changes
1. `Profile` gains `piContextFiles: boolean; piMcp: boolean; piExtensions: boolean; mcpTools: string[]`. `validateProfile`: each flag, when present, must be boolean (422 `piMcp must be a boolean`); result `raw.x ?? true`. `mcpTools` (used from P7; validated now so the arg builder is final): optional array, ≤ 64 entries, each matching `^(codemode|tool_search|mcp__[A-Za-z0-9_]{1,64}__\*)$`; default `[]`. Also validate shape only (array of non-empty strings ≤ 200 chars, ≤ 200 entries) of `modelRefs`, `skills`, `mcpServers` when present; they are not put on `Profile`.
2. `piArgs(spec, extra)` — final form (P4 adds `spec.model`):

   | Condition | Args added (in this order, after `--no-approve`) |
   |---|---|
   | always | `--tools <profile.tools + (piMcp ? mcpTools : [])>` joined by `,` (replaces today's `--tools`) |
   | `piContextFiles === false` | `--no-context-files` |
   | `piExtensions === false` | `--no-extensions` |
   | `piExtensions === false && piMcp` | `-e builtin:mcp` |
   | `piExtensions === false && piMcp && mcpTools.includes("codemode")` | `-e builtin:codemode` |
   | `piExtensions === false && piMcp && mcpTools.includes("tool_search")` | `-e builtin:tool-search` |
   | `piMcp === false` | `--no-mcp` |
   | always | `-e <guardPath>`, then `...extra` |

   With all three true and `mcpTools` empty the output is byte-identical to today's (the existing "piArgs" test must pass unchanged).
3. Gateway: `POST /v1/admin/profiles` (fresh) adds `piContextFiles:false, piMcp:false, piExtensions:false` to `profileJson` when `runtimeAtLeast15(runtimeVersion)`; a copy keeps the source's values.
4. UI (`Profiles.tsx`, inside the 도구·실행 설정 form, saved by the same button through the existing merge-into-latest-profile.json path): three checkboxes, disabled with `title` = the PI15 text when the runtime is below 1.5 (helper `web/src/admin/gate.ts` `atLeast15(v: string): boolean`, same rule as the server):
   - "폴더의 지시문 파일 읽기 (AGENTS.md·CLAUDE.md)" — warning when on: "작업 폴더와 모든 상위 폴더의 AGENTS.md·CLAUDE.md가 프롬프트에 들어갑니다. 끄면 프로파일 agent 폴더의 AGENTS.md도 읽지 않습니다."
   - "MCP 사용" — read-only from P7 on (set by the MCP selection); in P1 an editable checkbox with warning "agent/mcp.json에 적힌 서버에 연결합니다. 도구 허용 목록은 MCP 도구를 막지 않습니다."
   - "확장 자동 로드 (agent/extensions, settings.json의 extensions·packages)" — warning when on: "확장은 에이전트 서버에서 코드로 실행됩니다."
   `ToolsForm` gains `ctx, mcp, ext: boolean` (`toolsOf`: `o.piX !== false`).

Tests
- profile: "D-2 플래그: 없으면 true, false 유지, 불리언이 아니면 422"; "mcpTools: 형식에 안 맞으면 422 (예: `bash`, `mcp__a__b`, `mcp__a b__*`)".
- pi-adapter: "piArgs: 플래그 false면 --no-context-files/--no-extensions/--no-mcp, 순서 고정"; "piArgs: 확장 끔 + MCP 켬이면 -e builtin:mcp, codemode가 있으면 -e builtin:codemode, --no-mcp 없음"; "piArgs: piMcp가 false면 mcpTools는 --tools에 들어가지 않음". Add one real-Pi test (skip without `PI_CLI`): "실제 Pi: 세 플래그를 끈 프로파일로 대화하고 fork한 복사본에 이력이 있음".
- admin: "새 프로파일(1.5.2)은 세 플래그가 false, 복사본은 원본 값".
- web: `test/web/gate.test.ts` — same table as `runtimeAtLeast15`.

### P1 Interfaces

- `KeyStore.update(id, patch)`; `PUT /v1/admin/keys/:id`.
- `runtimeAtLeast15(version)` (`src/shared/profile.ts`), `gate(profileJson)`, `gateProfileJson(pj)`, `PI15` (`src/gateway/admin.ts`), `atLeast15` (`web/src/admin/gate.ts`).
- `Profile.piContextFiles | piMcp | piExtensions | mcpTools`; `piArgs` table above.
- `endOfDayIso`, `dayStr` in `web/src/admin/time.ts`.

### P1 Docs
- runbook 3 (프로파일 폴더 예시): the three flags, default by origin (NFS-made = true, web-made = false), what each `--no-*` does, that `piExtensions:false` keeps the path guard. runbook 11 (웹 화면): key edit, confirm on admin/정지.
- ops-manual `s7-4` (첫 프로파일), `s7-6` (키), `s11-4`, `s13-1` (보안 점검표: "웹에서 만든 프로파일은 폴더 자동 로드가 꺼져 있음"), `s13-4` (new route).

---

## P2 — C-11 audit log

Branch `p2-audit`.

### P2-T1 (server) — audit writer, reader, prune, route

Files: new `src/gateway/audit.ts`; `src/gateway/http.ts`, `src/gateway/main.ts`, `src/gateway/admin.ts`, `src/shared/paths.ts`; tests new `test/gateway/audit.test.ts`, additions to `test/gateway/auth.test.ts`.

Data
- `paths()` gains `auditDir: join(root, "audit")`.
- File: `<NFS>/agent/audit/<YYYY-MM-DD>-<instance>.jsonl`, date in **UTC**, `instance` = `GatewayConfig.instance` with every char outside `[A-Za-z0-9._-]` replaced by `_`, max 80 chars. `main.ts` passes `${os.hostname()}-${port}`; default (tests) `"gw"`.
- One JSON object per line, ≤ 2,000 bytes (longer `target` strings are cut to 200 chars):
  ```json
  {"at":"2026-11-18T05:01:02.345Z","event":"admin","subject":"admin","method":"PUT","route":"/v1/admin/users/:subject","status":200,"target":"e12345"}
  ```
  `event`: `"admin"` (admin mutation) | `"login"` | `"login_failed"` | `"lockout"` | `"password_change"` | `"password_change_failed"`. `route` is the route template (`req.routeOptions.url`), never `req.url`. Optional `target`, `profile`, `id`, `lot` come from `req.audit` (already only validated values). Never the body, a key, a password, a cookie or the Authorization header.

Signatures
```ts
export type AuditEntry = { at: string; event: string; subject: string; method: string; route: string; status: number; target?: string; profile?: string; id?: string; lot?: string };
export function createAudit(dir: string, instance: string, opts?: { now?: () => number; log?: (msg: string) => void; maxBytesPerDay?: number /* default 64 MiB */ }): { record(e: Omit<AuditEntry, "at">): void; flush(): Promise<void> };
export async function readAudit(dir: string, q: { from: string; to: string; subject?: string; limit: number }): Promise<{ entries: AuditEntry[]; truncated: boolean }>;
export async function pruneAudit(dir: string, now: number, keepDays?: number /* 90 */): Promise<string[]>; // names removed
```
- `record` appends through one promise chain (order kept; `mkdir -p` once; `appendFile`). A failed append calls `log` and is dropped — a request never fails because of the audit file. After `maxBytesPerDay` bytes written by this process for one UTC day, further lines that day are dropped and `log` is called once (`shortcut:` comment: per-process counter, bounds a login-flood; upgrade to a size check if several gateways share a host name).
- `readAudit`: file names must match `^(\d{4}-\d{2}-\d{2})-[A-Za-z0-9._-]{1,80}\.jsonl$`, date within `[from, to]`; `lstat().isFile()` only; each file read at most its last 16 MiB (drop the first partial line; sets `truncated`); unparsable lines skipped; filter `subject` = exact match on `subject` **or** `target`; sort by `at` descending; cut to `limit` (sets `truncated` when more matched).
- `pruneAudit`: removes regular files matching the name pattern whose date is older than `keepDays` before `now` (UTC days). Nothing else in the folder is touched.

Hooking (`http.ts`)
- `GatewayConfig` gains `instance?: string` and `_audit?: ReturnType<typeof createAudit>` (test seam). `buildGateway` creates the audit once.
- In `logLine` (app-level, already called once per request for every route incl. `/auth/*`), after the stdout line, call `audit.record` when one of:
  - `req.caller` is set, method is not GET/HEAD, and the route template starts with `/v1/admin/` → `event:"admin"` (any status: refused attempts by non-admins are recorded with 403). Unauthenticated requests (401) are **not** recorded (no subject, flood).
  - `req.auditEvent` is set (new decorated field `auditEvent: string | null`) → that event.
- `/auth/password-login`: set `req.audit = { target: id }` right after `validSubject(id)` passes (not before). Events: success 204 → `login`; wrong password 401 → `login_failed`; the attempt that makes the count reach `MAX_FAILS` → `lockout` (in addition to being a failed attempt: one line, event `lockout`); an already-locked 429 → no line; disabled account 403 → `login_failed`. `attempt(id)` returns the new count so the handler can tell.
- `/auth/key-login`: success → `login` with `subject`; a wrong key (401) → `login_failed` with subject `"-"` and no target (the key is never logged; the daily byte cap bounds a flood); a disabled account (403) → `login_failed` with the subject.
- `/auth/password`: 204 → `password_change`; 401 → `password_change_failed`; reaching the limit → `lockout`. Subject = caller.
- For `/auth/*` lines `subject` is the session subject when known (`req.audit.subject`), else `"-"`, and `target` the attempted id.
- `app.addHook("onClose", () => audit.flush())`.
- Route `GET /v1/admin/audit` (in `registerAdmin`): querystring schema `{ from?: "YYYY-MM-DD", to?: "YYYY-MM-DD", subject?: string(1..128), limit?: integer 1..1000 }`, `additionalProperties:false`; defaults `to` = today (UTC), `from` = `to` − 6 days, `limit` 200; `from > to` or a span over 92 days → 400. Returns `readAudit` result.
- `main.ts`: after `listen`, `pruneAudit(p.auditDir, Date.now()).catch(log)` and a `setInterval(..., 24 h).unref()`.

Tests (`audit.test.ts` unless noted)
- "관리 변경은 한 줄씩 기록되고 본문·키·비밀번호가 없음": PUT user, POST key, PUT password → 3 lines; file text contains neither the issued key, nor the password, nor `"profiles"` body content; `route` is the template.
- "GET과 인증 안 된 요청은 기록하지 않음, 비관리자의 관리 변경 시도는 403으로 기록".
- (auth.test.ts) "키 로그인: 성공 login, 틀린 키는 subject '-'의 login_failed이고 키 원문은 파일에 없음".
- (auth.test.ts) "비밀번호 로그인: 성공 login, 실패 login_failed(target=아이디), 5번째 실패 lockout, 잠긴 뒤 요청은 기록 없음"; "본인 비밀번호 변경은 password_change, 틀리면 password_change_failed".
- "조회: 기간·subject·limit, 최신순, 여러 인스턴스 파일 병합, 깨진 줄 무시": write two instance files by hand.
- "조회 검증: from>to·93일·limit 1001은 400, 비관리자 403".
- "정리: 90일 넘은 파일만 지우고 이름이 다른 파일·폴더는 그대로".
- "하루 한도를 넘으면 더 쓰지 않고 한 번만 알림" (`maxBytesPerDay: 300`).
- "기록 실패는 요청을 실패시키지 않음" (`auditDir` is a file → request still 200, `log` called).

### P2-T2 (UI) — tab "감사 로그"

Files: new `web/src/admin/Audit.tsx`; `web/src/App.tsx` (`VIEWS.audit = "감사 로그"`).

Form row: 시작일 / 종료일 (date inputs, default last 7 days), 사용자 (text, matches subject or target), 건수 (select 100/200/500/1000), 조회. Table columns: 시각 (`fmt`, raw in `title`), 사용자, 동작 (Korean label by `event` + `method route`), 대상 (`target` / `profile` / `id`), 결과 (status; badge `err` for ≥ 400). `truncated` → note "더 있습니다 — 기간을 줄이거나 사용자를 지정하세요". Labels: admin "관리 변경", login "로그인", login_failed "로그인 실패", lockout "로그인 잠금", password_change "비밀번호 변경", password_change_failed "비밀번호 변경 실패".

Browser check: change a user, fail a login 5 times, see the lines; filter by subject.

### P2 Interfaces
- `createAudit`, `readAudit`, `pruneAudit`, `AuditEntry`; `GatewayConfig.instance`; `req.auditEvent`; `GET /v1/admin/audit` → `{ entries: AuditEntry[], truncated: boolean }`; `paths().auditDir`.

### P2 Docs
- runbook 1 (NFS 폴더: `agent/audit/`, gateway account read/write, agent account no access), runbook 11; ops-manual `s3-2`/`s13-3` (tree), `s11-3` (로그 읽기: what is recorded, 90 days, per-instance files, UTC dates), `s13-4`, `s13-6` (file format), `s11-6` (backup includes audit).

### P2 Risks
- Login failures for many different ids each write one line (bounded by the 64 MiB/day cap).
- Lockout counting is per gateway process, so `lockout` lines are per instance.

---

## P3 — D-4 model server registry + profile model selection

Branch `p3-model-servers`.

### P3-T1 (server) — registry store and routes

Files: new `src/gateway/model-servers.ts` (store + `registerModelServers`), new `src/gateway/pi-providers.ts`, new `src/gateway/profile-refs.ts` (0.3), new `src/gateway/probe.ts`, `src/gateway/admin.ts` (export helpers, call `registerModelServers`); tests new `test/gateway/model-servers.test.ts`.

Data file `<NFS>/agent/auth/model-servers.json` (`join(p.authDir, "model-servers.json")`; same folder and permissions as `keys.json`):
```json
{ "servers": {
  "vllm-a": {
    "baseUrl": "http://llm.example.internal:8000/v1",
    "api": "openai-completions",
    "apiKey": "ab$$cd",
    "headers": { "X-Org": "team$$1" },
    "compat": { "supportsUsageInStreaming": true },
    "models": [
      { "id": "qwen3-32b", "name": "Qwen3 32B", "contextWindow": 32000, "maxTokens": 4096, "reasoning": false, "input": ["text"], "samplingParams": { "temperature": 0.2 }, "cost": { "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0 } }
    ],
    "updatedAt": "2026-11-18T00:00:00.000Z"
  }
} }
```
`apiKey` and every `headers` value are stored in `piLiteral` form; `apiKey` is `"none"` when no key was given (same as `writeModel`). A missing file means no servers; a file without a `servers` object throws (fail closed, like `KeyStore.load`).

Validation (ajv schema + code), all 400 unless noted
- name (URL param and POST body): `^[a-z0-9][a-z0-9_-]{0,31}$`; not in `PI_BUILTIN_PROVIDERS`; not `internal`. Names are immutable (no rename).
- `PI_BUILTIN_PROVIDERS` (`pi-providers.ts`, from pi-ai 1.5.2 `KnownProvider`): `amazon-bedrock, ant-ling, anthropic, google, google-vertex, openai, azure, openai-codex, radius, typesafe, nvidia, deepseek, github-copilot, xai, groq, cerebras, openrouter, vercel-ai-gateway, zai, zai-coding-cn, mistral, minimax, minimax-cn, moonshotai, moonshotai-cn, huggingface, fireworks, together, baseten, opencode, opencode-go, kimi-coding, meta, cloudflare-workers-ai, cloudflare-ai-gateway, qwen-token-plan, qwen-token-plan-cn, qwen-token-plan-individual, qwen-token-plan-individual-cn, xiaomi, xiaomi-token-plan-cn, xiaomi-token-plan-ams, xiaomi-token-plan-sgp`, plus the former id `azure-openai-responses`. Comment in the file: the source path and "re-check when the Pi runtime is updated".
- `baseUrl`: string 1..500, `^https?://`, must parse with `new URL`.
- `api`: enum of the four (default `openai-completions` on create).
- `apiKey`: 0..500 chars, `^[\x21-\x7e]*$` (same rule as `modelSchema`). Absent or `""` on update = keep the stored value byte for byte.
- `headers`: object, at most 20 entries after the merge; name `^[A-Za-z0-9-]{1,64}$`, not `authorization` (case-insensitive; the key field covers it); value string 1..500 of `^[\x20-\x7e]+$` → stored as `piLiteral(value)`; value `null` deletes that header; headers not mentioned are kept.
- `compat`: object or `null` (removes it); `JSON.stringify` length ≤ 4,000; stored as given.
- `models`: array ≤ 200, replaces the stored list. Per model: `id` 1..200 `^[\x21-\x7e]+$`, unique within the server; `name` ≤ 200; `contextWindow` integer 1024..10,000,000; `maxTokens` integer 1..1,000,000; `reasoning` boolean; `input` subset of `["text","image"]` that includes `"text"`; `samplingParams` object, stringified ≤ 2,000; `cost` object with numbers ≥ 0: `input` and `output` required, `cacheRead` and `cacheWrite` default 0 (Pi requires all four, so all four are written). Other model fields (a hand-edited file may carry `thinkingLevelMap`, `compat`, …) are accepted when the name matches `^[A-Za-z][A-Za-z0-9]{0,40}$` and stored as sent; one model stringified ≤ 8,000. The GET returns every stored field and the UI sends unknown ones back untouched.

Routes (all `opts()` admin-only; audit `target` = server name)

| Route | Body | Result |
|---|---|---|
| `GET /v1/admin/model-servers` | — | `[{ name, baseUrl, api, hasKey, keyNeedsReview, headerNames: string[], compat?, models: RegModel[], updatedAt, usedBy: [{ profile, models: string[] }] }]` sorted by name. Never `apiKey` or header values. `keyNeedsReview` as in `readModel` (stored value not decodable by `fromPiLiteral`; only possible after a hand edit). |
| `POST /v1/admin/model-servers` | `{ name, baseUrl, api?, apiKey?, headers?, compat?, models? }` | 201 `{ name }`; 409 `server "<n>" already exists`. |
| `PUT /v1/admin/model-servers/:name` | `{ baseUrl?, api?, apiKey?, headers?, compat?, models? }`, `minProperties: 1` | 200 `{ ok: true, rewritten: string[], failed: [{ profile, error }] }`; 404 unknown; 409 `{ error: "model in use", usedBy: [{ profile, models }] }` when `models` drops an id that some profile's `modelRefs` contains (nothing written). After the registry write: `fanOut` over the profiles whose `modelRefs` name this server → `syncProfileModels` (T2). |
| `DELETE /v1/admin/model-servers/:name` | — | 204; 404; 409 `{ error: "server in use", usedBy }`. |
| `POST /v1/admin/model-servers/fetch-models` | `{ name?, baseUrl?, apiKey?, api? }` | 200 `{ ok, status: number or null, ms, models?: string[], error? }`. |

`fetch-models` (this is the registry's connection test; the legacy `POST /v1/admin/profiles/:name/model-test` stays for "프로파일 전용 설정")
- `baseUrl` = body value, else the stored one for `name`; 400 when neither. Key = body `apiKey` if given; else the stored key, **only** when the request origin equals the stored server's origin (same rule as `model-test`). Move `sameOrigin`, the key scrubber and `readHead` out of `admin.ts` into `src/gateway/probe.ts` and use them from both routes. A stored key is decoded with `fromPiLiteral`; not ok → `{ ok: false, status: null, ms: 0, error: REVIEW_REASON }` and nothing is sent.
- Request: `GET <baseUrl without trailing slashes>/models`; auth header by `api`: `openai-*` → `authorization: Bearer <key>`; `anthropic-messages` → `x-api-key: <key>` and `anthropic-version: 2023-06-01`; `google-generative-ai` → `x-goog-api-key: <key>`. Stored extra headers (decoded) are sent only under the same-origin rule. `AbortSignal.timeout(10_000)`, `redirect: "error"`.
- Response: read at most 1 MiB. `ok` = HTTP 2xx **and** a parsable list. Ids from `data[].id` (OpenAI, Anthropic) or `models[].name` (Google); keep strings of 1..200 chars, the first 500, sorted. Errors: scrubbed text (raw, JSON-escaped and URL-encoded key variants masked before truncating), first 300 chars; `timeout` for a timeout.

Store API consumed by T2 and later phases
```ts
export type RegModel = { id: string; name?: string; contextWindow?: number; maxTokens?: number; reasoning?: boolean; input?: ("text" | "image")[]; samplingParams?: object; cost?: { input: number; output: number; cacheRead: number; cacheWrite: number }; [k: string]: unknown };
export type RegServer = { baseUrl: string; api: string; apiKey: string; headers?: Record<string, string>; compat?: object; models: RegModel[]; updatedAt: string };
export async function loadModelServers(p: Paths): Promise<Record<string, RegServer>>;
```

Tests (`model-servers.test.ts`; use a profile fixture with `runtimeVersion: "1.5.2"`)
- "서버 등록·조회: 키와 헤더 값은 응답에 없고 hasKey·headerNames만, 파일에는 $가 $$로 저장".
- "이름 검증: 내장 제공자(openai, anthropic)·internal·대문자·슬래시는 400, 중복 409".
- "수정: apiKey를 비우면 저장된 값 그대로, headers는 보낸 것만 바뀌고 null이면 삭제".
- "쓰이는 모델을 빼거나 쓰이는 서버를 지우면 409와 usedBy, 파일 불변".
- "모델 목록 불러오기: 저장된 키로 Bearer 전송, 다른 origin에는 저장된 키를 보내지 않음, 응답에 키 가림, 리다이렉트·시간 초과는 ok:false, 500개로 자름" (local `http.createServer` recorder, as the existing model-test test does).
- "비관리자는 모든 model-servers 라우트 403".

### P3-T2 (server) — profile model selection

Files: `src/gateway/model-servers.ts` (`syncProfileModels`), `src/gateway/admin.ts` (route, GET detail), new `src/shared/models.ts`; tests `test/gateway/model-servers.test.ts`, new `test/shared/models.test.ts`.

Shared helper (also used by the agent server in P4)
```ts
// "provider/modelId" for every model entry in <agentDir>/models.json (a provider without a models array contributes none). Missing or invalid file → [].
export async function listModelRefs(agentDir: string): Promise<string[]>;
// The first "/" splits provider from id (model ids may contain "/"). null when either part is empty.
export function splitRef(ref: string): { provider: string; id: string } | null;
```

`syncProfileModels` — the only writer of managed providers
```ts
// Rewrites <dir>/agent/models.json so it holds exactly the registry providers named by refs (each with only the chosen models) and keeps every provider it does not manage.
export async function syncProfileModels(dir: string, servers: Record<string, RegServer>, refs: string[], prevRefs: string[]): Promise<void>;
```
Algorithm: read models.json through `agentFile` (symlink → 422). `managedBefore` = provider names of `prevRefs`. Start from the existing `providers` minus `managedBefore`. For each server name in `refs`: if a provider of that name is still present (hand-made, not managed) → `fail(409, 'models.json already has a provider named "<n>" that the registry does not manage')`. Then `providers[name] = { baseUrl, api, apiKey, headers?, compat?, models: <the registry models whose id is chosen, registry order> }`. Other top-level keys of models.json are kept. Write with `writeJson`.

Routes
- `PUT /v1/admin/profiles/:name/models`, body `{ refs: string[] (≤ 50, unique, each "server/id"), default: string }`. Steps: `dirOf`; read profile.json (invalid → 422, as the legacy model route does); `gate(pj)` when `refs.length > 0`; every ref must exist in the registry (400 `unknown model "<ref>"`); `default` must be in `refs`, or be an unmanaged `provider/id` already in models.json (legacy `internal/...`), else 400; `validateProfile(name, { ...pj, model: default, modelRefs: refs }, dir)`; `syncProfileModels(dir, servers, refs, pj.modelRefs ?? [])`; then write profile.json. (models.json first: a profile.json naming a model that is not yet in models.json breaks process start, while the reverse order only leaves an unused model.) Response `{ ok: true }`.
- `GET /v1/admin/profiles/:name` gains `modelRefs: string[]` and `models: [{ ref: string, managed: boolean }]` (from `listModelRefs`; `managed` = the provider is one of the `modelRefs` servers). The existing `model` object (legacy editor) is filled only when the default model's provider is unmanaged; otherwise `model: null`.
- Legacy `PUT /v1/admin/profiles/:name/model` and `model-test`: unchanged; they keep working next to managed providers (`internal` is a reserved registry name, so there is no collision).

Tests
- "모델 선택 저장: models.json에 고른 서버·모델만, 키는 이스케이프된 그대로 복사, profile.json의 model·modelRefs 갱신, internal 직접 입력은 보존".
- "선택을 바꾸면 빠진 서버의 provider가 사라지고 손으로 넣은 다른 provider는 남음".
- "없는 ref, 목록에 없는 default는 400; 1.5 미만 프로파일은 422; 같은 이름의 직접 입력 provider가 있으면 409 — 모두 파일 불변".
- "서버 주소·키를 바꾸면 그 서버를 쓰는 모든 프로파일의 models.json이 다시 쓰이고 rewritten에 나옴; 한 프로파일의 models.json이 심볼릭 링크면 failed에 나오고 나머지는 성공" (symlink part skipped where the existing symlink test skips).
- shared: "listModelRefs: 여러 provider, models 없는 provider, 깨진 JSON은 빈 배열"; "splitRef: a/b/c → provider a, id b/c; 슬래시 없음은 null".

### P3-T3 (UI) — tab "모델 서버" and the profile model section

Files: new `web/src/admin/ModelServers.tsx`; `web/src/App.tsx` (`VIEWS.models = "모델 서버"`); `web/src/admin/Profiles.tsx`; new `web/src/admin/model-form.ts` (pure helpers), new `web/src/admin/unsaved.ts`; test new `test/web/model-form.test.ts`.

모델 서버 tab
- List (left) + editor (right), the same `split` layout as Profiles. Fields: 이름 (create only), 주소, API 종류 (select of four), 키 (password input; placeholder "저장됨 (비우면 그대로)" or "없으면 비워 둠"; client check `keyProblem`), 추가 헤더 (rows of name + value; a stored header shows its name, "저장됨" and 삭제), 호환 설정 (textarea, JSON object, under "고급"), 모델 표 (모델 ID, 표시 이름, 컨텍스트 크기 — placeholder "비우면 Pi 기본 128000", 최대 출력 토큰 — "비우면 Pi 기본 16384", 생각 지원, 이미지 입력, 샘플링 값(JSON), 단가 입력/출력 — USD per 1M tokens), 행 추가/삭제.
- "모델 목록 불러오기" → `fetch-models` with the form's current 주소/API and the typed key (or `name`, so the stored key is used). Shows 연결됨/실패 like the C-8 line, then a checklist of the returned ids that are not in the table yet; ticking adds rows.
- 저장 → POST or PUT. `failed.length > 0` → alert listing the profiles and "다시 저장하면 재시도합니다". 409 → "프로파일 A, B가 쓰고 있습니다. 프로파일에서 먼저 빼세요." A 사용 중 column from `usedBy`.
- Unsaved-changes guard: move `unsaved` / `leaveOk` from `Profiles.tsx` into `web/src/admin/unsaved.ts` (`setUnsaved(tab: string, dirty: boolean)`, `leaveOk(): boolean`); `App.setView` asks whenever the current tab is dirty.
- Note under the form: "저장하면 이 서버를 쓰는 프로파일의 models.json을 다시 씁니다. 실행 중인 세션에는 다음 시작 때 반영됩니다."

Profile editor model section
- New form "사용할 모델": per registry server a group of checkboxes (its models) and a "기본" radio per ticked model; 저장 → `PUT …/models`. Disabled with the PI15 title below 1.5. A fourth dirty flag joins the existing `dJson/dSys/dModel/dTools`.
- Entries of `models` with `managed: false` are listed as "프로파일 전용 설정" (not removable here) and can be picked as 기본.
- The existing form (주소 / 모델 ID / 키 / 컨텍스트 / 최대 출력 + 연결 시험) moves into `<details>` titled "프로파일 전용 설정 (직접 입력)", open by default when `modelRefs` is empty.
- `NewProfile`: unchanged (creates with the legacy form). Add the line "모델 서버 탭에 등록한 서버는 만든 뒤 ‘사용할 모델’에서 고릅니다."

Pure helpers and tests (`model-form.ts`): `toServerBody(form, stored)` (only changed fields; an empty key is omitted; numeric strings become integers; blank numbers are omitted), `parseJsonObject(text)` (Korean error text), `refsOf(selection)`. Tests: "빈 숫자 칸은 보내지 않음", "키를 비우면 apiKey 없음", "JSON이 객체가 아니면 오류".

Browser check: register a server pointing at the local fake model, fetch models, choose two models in a profile, chat with the default; change the server key and see the profile's models.json change; try to delete a used server.

### P3 Interfaces
- `loadModelServers(p)`, `RegServer`, `RegModel`, `syncProfileModels(dir, servers, refs, prevRefs)`, `PI_BUILTIN_PROVIDERS`, `profilesUsing`, `fanOut`, `src/gateway/probe.ts` (`sameOrigin(a, b)`, `scrubber(keys: string[]): (s: string) => string`, `readHead(res, max)`).
- `listModelRefs(agentDir)`, `splitRef(ref)` in `src/shared/models.ts`.
- Routes: `GET|POST /v1/admin/model-servers`, `PUT|DELETE /v1/admin/model-servers/:name`, `POST /v1/admin/model-servers/fetch-models`, `PUT /v1/admin/profiles/:name/models`; profile detail gains `modelRefs`, `models`.
- `web/src/admin/unsaved.ts`.

### P3 Docs
- runbook 3 (models.json is generated for managed providers: do not hand-edit those; `internal` stays hand-made/legacy), runbook 8 (Pi update: re-check the built-in provider list), runbook 11; ops-manual `s2-6`, `s7-4` (register a server, then choose models), `s11-4`, `s13-3` (`auth/model-servers.json`), `s13-4`, `s13-6`.

### P3 Risks
- Fan-out is not atomic (0.3). A gateway that dies between the registry write and the profile rewrites leaves profiles on the old key until the server is saved again; nothing on screen shows it. Accepted, documented.
- Two admins editing the registry at once can lose one update (same `shortcut:` as keys.json).
- Running sessions keep the old key until they respawn (0.2 #11).

---

## P4 — D-4 chat model switch

Branch `p4-model-switch`.

### P4-E4 (experiment first) — which model wins on respawn

Procedure (real Pi, recorder model server, one provider `e4` with models `m1`, `m2` in models.json):
1. Start with `--model e4/m1 --session-id s --session-dir d`; prompt once (the recorder sees `model: m1`).
2. RPC `{"type":"set_model","provider":"e4","modelId":"m2"}`: check `success` and `data.id === "m2"`; prompt (recorder sees `m2`); read `get_state.data.model`.
3. Stop. Start again with `--model e4/m1` and the same session: read `get_state.data.model`, prompt, note which model the recorder sees. Count `model_change` entries in the `.jsonl` after each start.
4. Start again with `--model e4/m2`: same checks.
5. `set_model` with a provider/model that is **not** in models.json (for example `openai/gpt-4o`) and with a nonexistent id: success or error?
6. `set_model` while a turn is streaming (prompt, then set_model at once): error, or applied to the next turn?

The design below always passes the session's chosen model as `--model`, so it works for either outcome; the result only decides the extra step:
- Outcome A (`--model` wins at start): nothing more.
- Outcome B (the session's recorded model wins): in `launch`, after `getState`, compare `data.model.provider/id` with the wanted ref and send `set_model` when they differ.
- Step 5 succeeding confirms that the allow-list check must live in the gateway (it does, T2).
- Step 6 erroring is fine: T1 only calls `set_model` between turns.
- A `model_change` line appended on every respawn: record it (harmless growth).

### P4-T1 (agent server) — meta.model, set_model, internal route

Files: `src/shared/types.ts`, `src/agent-server/adapter.ts`, `src/agent-server/pi-adapter.ts`, `src/agent-server/session-runner.ts`, `src/agent-server/session-manager.ts`, `src/agent-server/http.ts`, `test/fixtures/fake-pi.mjs`; tests in `test/agent-server/{pi-adapter,session-runner,session-manager,http}.test.ts`.

Changes
1. `SessionMeta.model?: string` — the session's chosen `provider/id`; absent = profile default.
2. `StartSpec.model?: string`; `piArgs` uses `spec.model ?? spec.profile.model` for `--model`.
3. `SessionManager.makeSpec`: `model = meta.model && (await listModelRefs(profile.agentDir)).includes(meta.model) ? meta.model : undefined`. A chosen model that was removed from the profile falls back to the default; meta is left alone. `doCopy`: the copy's meta takes `model` from the source meta.
4. `AgentHandle.setModel?(provider: string, modelId: string): Promise<void>` — optional, so test doubles still compile. `PiHandle.setModel`: `request({ type: "set_model", provider, modelId })`; `!success` → `Object.assign(new Error("model switch failed"), { statusCode: 502 })`, Pi's own text only in `internalDetail`.
5. `SessionRunner.setModel(provider, modelId): Promise<void>` = `enqueue(async () => { await this.handle?.setModel?.(provider, modelId); })` — runs between turns and never starts a process.
6. `SessionManager.setModel(profile, id, model: string): Promise<SessionMeta>` through `use(profile, id, false, …)`: `splitRef(model)` (null → 400); `await this.runnerOf(h).setModel(provider, id)`; then read-modify-write meta `{ ...cur, model }` and return it. The RPC goes first: when it fails, meta is unchanged. No allow-list check here (the gateway owns it; the internal API is token-protected) apart from the start-time check in step 3.
   Meta writes are serialized per session: add `private patchMeta(h: Held, patch: Partial<SessionMeta>): Promise<SessionMeta | null>` that chains on a per-`Held` promise (`h.metaQ`) and does the read-modify-write. `send`'s `lastUsedAt` write (and P8's `contextPct`) and `setModel` both go through it, so a model choice cannot be lost to a concurrent post-turn write.
7. Internal route `PUT /internal/sessions/:profile/:id/model`, body `{ model: string 1..264 }`, `additionalProperties: false` → 200 meta. Add `setModel` to the `Manager` pick type in `http.ts`.
8. fake-pi: `case "set_model"` remembers `{ provider, modelId }` and answers `data: { id: modelId, provider }`; it fails when `modelId === "__bad__"`. `get_state` data gains `model: { provider, id }`, initially parsed from the `--model` argument.

Tests
- pi-adapter: "piArgs는 spec.model이 있으면 그것을 --model로"; "setModel은 set_model을 보내고 실패하면 502".
- session-runner: "setModel은 진행 중인 send 뒤에 실행되고 프로세스가 없으면 아무것도 띄우지 않음" (the adapter's start count stays 0).
- session-manager: "setModel: meta에 기록되고 다음 시작의 --model이 됨" (fake-pi `get_state` after a respawn reports it); "프로파일 models.json에서 빠진 모델은 기본 모델로 시작"; "복사본은 원본의 model을 물려받음"; "set_model 실패 시 meta 불변"; "턴이 끝나는 순간의 setModel도 meta에 남음(lastUsedAt 쓰기와 겹쳐도 유실 없음)".
- http: "PUT …/model: 200과 meta, 본문 오류 400, 없는 세션 404".
- real Pi (skipped without `PI_CLI`): "실제 Pi: set_model 뒤 프로세스를 멈췄다 다시 띄워도 고른 모델로 요청이 감" (two-model fake model server; asserts the `model` field of the recorded request).

### P4-T2 (gateway) — route, allowed list, profile list

Files: `src/gateway/ops.ts`, `src/gateway/http.ts`; tests `test/gateway/http.test.ts`, `test/gateway/ops.test.ts`.

Changes
1. `Ops.setModel(ctx, a: SessionRef & { model: string }): Promise<OpResult>`: `loadSession(ctx, profile, id, canWrite)`; `allowed = await listModelRefs(join(p.profileDir(profile), "agent"))`; not included → `fail(400, "model not allowed for this profile")`; `dispatch(profile, id, subject, "PUT", sUrl(profile, id, "/model"), { model })` → `toResult`.
2. Route `PUT /v1/sessions/:profile/:id/model`, body schema `schemas.model = { type: "object", additionalProperties: false, required: ["model"], properties: { model: { type: "string", minLength: 3, maxLength: 264 } } }`.
3. `Ops.listProfiles` items gain `models: string[]` (`listModelRefs`, the profile's default first, without duplicates) — refs only, visible to every user of the profile.
4. D-9: for a profile whose runtime is below 1.5 (`runtimeAtLeast15(profile.runtimeVersion)` false), `models` holds only the default model and `setModel` answers 422 with the PI15 text (move `PI15` to `src/shared/profile.ts` so `ops.ts` and `admin.ts` share it).
5. Not exposed through the gateway's own MCP endpoint or the messenger bridge.

Tests
- "모델 바꾸기: 허용 목록의 모델은 200이고 세션 meta에 남음, 목록 밖(내장 제공자 이름 포함)은 400, 남의 세션 403, 기준 세션은 canWriteBaseSession 필요".
- "/v1/profiles에 models 목록(기본 모델이 첫째), 키·주소는 없음; 1.5 미만 프로파일은 기본 모델 하나뿐이고 모델 바꾸기는 422".
- "모델을 바꾼 뒤 메시지를 보내면 fake-pi가 그 모델로 시작" (`mkEnv` with one agent).

### P4-T3 (UI) — chat model selector

Files: `web/src/App.tsx` (keep `models` per profile from `/v1/profiles`), `web/src/Chat.tsx`, `web/src/Sessions.tsx` (`SessionMeta.model?`).

- `Chat` gets `models: string[]`. When `models.length > 1` and `canSend`, the chat header shows `<select aria-label="모델">` (label = the part after the first `/`, full ref in `title`); value = `session.model` when it is in `models`, else `models[0]`. Change → `PUT …/model`; disabled while `busy`; on error show `errText` and revert. The chosen value lives in Chat state; the next session-list load brings `meta.model`.
- One model or `!canSend`: no selector.

Browser check: two models; switch mid-conversation and send; with `idleTimeoutSec: 20` on the test profile wait for the idle stop, send again → still the chosen model (fake model log).

### P4 Interfaces
- `SessionMeta.model`, `StartSpec.model`, `AgentHandle.setModel?`, `SessionRunner.setModel`, `SessionManager.setModel`.
- `PUT /internal/sessions/:profile/:id/model` `{ model }` → meta; `PUT /v1/sessions/:profile/:id/model` `{ model }` → meta; `/v1/profiles` items `{ name, agent, model, models }`.

### P4 Docs
- runbook 6 (curl: switch model), runbook 11; ops-manual `s7-7`, `s13-4`, `s13-6` (meta.json `model`).

### P4 Risks
- A session whose chosen model was removed falls back to the default without a message (the selector then shows the default).
- Thinking level is per profile (P5), not per model: switching to a model without reasoning relies on Pi clamping the level.

---

## P5 — D-7 settings.json form, prompt mode, prompt templates

Branch `p5-pi-settings`.

### P5-E5 (experiments first)

E5-1 — what a `SYSTEM.md` removes. Real Pi, recorder model server, profile with one skill `hello` (as in P1-E1), tools `read,grep,find,ls`. Four runs, one prompt each, save the recorded system message:
(a) no SYSTEM.md, no APPEND_SYSTEM.md; (b) `SYSTEM.md` = `E5-REPLACE`; (c) **empty** `SYSTEM.md` (0 bytes — what the web creates today); (d) only `APPEND_SYSTEM.md` = `E5-APPEND`.
Record per run: is Pi's default prompt text present; is the skills list (`hello` + its description) present; is the marker present; are tool descriptions/date/cwd present.

Results that change the design:
- (b) drops the skills list → the prompt section, the P6 skills section and the P7 MCP section show: "대체 방식에서는 스킬 목록(·MCP 안내)이 프롬프트에 들어가지 않습니다. ‘덧붙이기’를 쓰세요." when mode is replace and the profile has skills / codemode MCP servers. No server change.
- (c) empty file wipes the default prompt (or the skills list) → behaviour change, needs a ruling (R13): `POST /v1/admin/profiles` does not write `SYSTEM.md` when `systemPrompt` is empty or whitespace, and saving an empty prompt in replace mode deletes the file. If (c) behaves like (a), nothing changes.

E5-2 — a prompt template through RPC. Put `agent/prompts/hi.md` (`---\ndescription: Say hi\n---\nSay hi to $1.`), start in rpc mode, send `{"type":"prompt","message":"/hi Bob"}`. Record: `data.disposition`, whether a normal turn follows (`message_update` … `agent_settled`), the user text the recorder sees ("Say hi to Bob."), and `get_commands` output. Also with `--no-extensions` (P1 flags) and with an unknown `/nope`.
- A normal turn follows → as planned.
- `disposition: "handled"` and no turn → `PiHandle.send` would answer an empty text: stop, report; templates then need server-side expansion (not planned).

E5-3 — `defaultThinkingLevel` in `settings.json` with a `reasoning: true` model: the recorded request carries the reasoning field for `high` and none for `off`; with a `reasoning: false` model nothing is sent. Confirms that no `--thinking` argument is needed.

### P5-T1 (server) — settings.json routes

Files: new `src/gateway/pi-settings.ts` (`registerPiSettings`), `src/gateway/admin.ts`; tests new `test/gateway/pi-settings.test.ts`.

One writer for the whole codebase (P3's thinking level uses it too — ruling R9)
```ts
// Reads <dir>/agent/settings.json (symlink → 422, invalid JSON → 422 "settings.json is not valid JSON; fix it on NFS"), applies patch (null deletes a key; nested objects merge one level; an emptied nested object is removed), keeps every other key, writes atomically. A missing file starts from {}.
export async function mergeSettings(dir: string, patch: Record<string, unknown>, agentFile: AgentFile): Promise<void>;
```

Routes
- `GET /v1/admin/profiles/:name/settings` → `{ reserveTokens, keepRecentTokens, maxRetries, httpIdleTimeoutMs, defaultThinkingLevel, httpProxy, otherKeys: string[] }` — each value or `null` when unset (read from `compaction.reserveTokens`, `compaction.keepRecentTokens`, `retry.maxRetries`, top-level `httpIdleTimeoutMs`, `defaultThinkingLevel`, `httpProxy`); a stored `httpIdleTimeoutMs: "disabled"` is returned as `0`. `otherKeys` = the other top-level key names present (so the UI can warn about `extensions`, `packages`, `skills`).
- `PUT /v1/admin/profiles/:name/settings`, body (flat, `additionalProperties: false`, `minProperties: 1`, every field may be `null` = remove = Pi default):

  | Field | Rule | Pi default |
  |---|---|---|
  | `reserveTokens` | integer 0..1,000,000 | 16384 |
  | `keepRecentTokens` | integer 0..1,000,000 | 20000 |
  | `maxRetries` | integer 0..20 | 3 |
  | `httpIdleTimeoutMs` | 0 (disabled) or integer 10,000..3,600,000 | 300000 |
  | `defaultThinkingLevel` | `off, minimal, low, medium, high, xhigh, max` | medium |
  | `httpProxy` | string ≤ 500, `^https?://`, parses with `new URL`, no control characters | none |

  `gate(pj)`; then `mergeSettings(dir, { compaction: { reserveTokens, keepRecentTokens }, retry: { maxRetries }, httpIdleTimeoutMs, defaultThinkingLevel, httpProxy })` with only the sent fields. Response `{ ok: true }`.

Tests
- "설정 저장: 보낸 키만 바뀌고 settings.json의 다른 키(extensions 등)와 compaction의 다른 값은 보존".
- "null이면 키 삭제, 비워진 compaction 객체는 제거".
- "검증: 음수·범위 밖·잘못된 수준·scheme 없는 프록시는 400, 1.5 미만 422, 깨진 settings.json 422(파일 불변), 심볼릭 링크 422".
- "GET: 없는 파일이면 모두 null, otherKeys에 extensions".

### P5-T2 (server) — prompt mode and prompt templates

Files: `src/gateway/admin.ts` (profile GET/PUT), new `src/gateway/prompts.ts` (`registerPrompts`); tests `test/gateway/admin.test.ts`, new `test/gateway/prompts.test.ts`.

Prompt mode (which file exists is the stored state; no new profile.json field)
- `GET /v1/admin/profiles/:name` gains `promptMode: "replace" | "append" | "both"`. S = `SYSTEM.md` exists, A = `APPEND_SYSTEM.md` exists. S and A → `"both"`, `systemPrompt` = SYSTEM.md, plus `appendPrompt` = APPEND_SYSTEM.md. Only A → `"append"`, `systemPrompt` = its text. Otherwise `"replace"`, `systemPrompt` = SYSTEM.md or `""`.
- `PUT /v1/admin/profiles/:name` body gains `promptMode?: "replace" | "append"`.
  - Without `promptMode`: `systemPrompt` is written to the file of the current mode (`both` → SYSTEM.md). Existing callers behave as before.
  - With `promptMode`: `gate(pj)` when `"append"`; current mode `both` → 409 `SYSTEM.md and APPEND_SYSTEM.md both exist; remove one on NFS`. Text = `systemPrompt` if sent, else the current text. Write the target file first, then unlink the other file (a failure in between leaves `both`, which is visible and safe). Both paths go through `agentFile` (symlink → 422). `MAX_PROMPT` applies.
- R13 (only if E5-1 (c) requires it): empty text in replace mode deletes `SYSTEM.md`; profile creation skips the empty file.

Prompt templates — files `<profile>/agent/prompts/<name>.md`
- Name: `^[a-z0-9][a-z0-9-]{0,63}$`, and not a Pi command name: reject every name listed in `<PI_DOCS>/slash-commands.md` (copy the list into a constant with the source noted) plus `skill` and `mcp`.
- Content: UTF-8 string, 1..100,000 bytes. At most 100 templates per profile (the 101st → 409). Template argument syntax (`$1`, `${1:-x}`, `$@`) is Pi's own and is stored as typed — no `piLiteral`.
- The `prompts` folder and each file are lstat-checked: a symlink → 422. Only direct `.md` children are listed.
- Routes (all `gate(pj)` for writes):
  - `GET /v1/admin/profiles/:name/prompts` → `[{ name, description, bytes }]` sorted; `description` = front-matter `description`, else the first non-empty body line, cut to 200 chars.
  - `GET /v1/admin/profiles/:name/prompts/:prompt` → `{ name, content }`; 404.
  - `PUT /v1/admin/profiles/:name/prompts/:prompt`, body `{ content }` → `{ ok: true }` (creates the folder).
  - `DELETE /v1/admin/profiles/:name/prompts/:prompt` → 204; 404.
- Audit `target` = `<profile>` (the template name is in the route template only; add `id: <prompt>` to `req.audit`).

Tests
- admin: "프롬프트 방식: append로 저장하면 APPEND_SYSTEM.md만 남고 SYSTEM.md는 지워짐, 다시 replace면 반대; promptMode 없이 저장하면 현재 방식의 파일에 씀"; "두 파일이 모두 있으면 GET은 both, promptMode를 보낸 PUT은 409".
- prompts: "템플릿 저장·목록·읽기·삭제, description은 머리말 또는 첫 줄"; "이름 검증: 대문자·슬래시·예약어(skill, mcp)는 400"; "101번째는 409, 100,001바이트는 400, 1.5 미만 422"; "prompts 폴더나 파일이 심볼릭 링크면 422".

### P5-T3 (UI) — profile editor sections

Files: `web/src/admin/Profiles.tsx` (split the new sections into `web/src/admin/ProfileSettings.tsx` and `web/src/admin/ProfilePrompts.tsx`; `Profiles.tsx` is 271 lines already), new `web/src/admin/settings-form.ts` + `test/web/settings-form.test.ts`.

- "Pi 설정" form (own save button, own dirty flag): six fields with the Pi default as placeholder and a "기본값" (blank = null) state; 생각 수준 select is enabled when any of the profile's models has `reasoning: true` (profile detail `models` items gain `reasoning: boolean`, read from models.json; otherwise title "생각을 지원하는 모델에서만"); 응답 대기 시간 has a "끄기" checkbox (0). Client-side warning (not blocking) when `reserveTokens + keepRecentTokens >= contextWindow` of the default model: "컨텍스트 크기보다 커서 요약이 매 턴 일어납니다". Warning when `otherKeys` contains `extensions`, `packages` or `skills`: "settings.json에 extensions/packages가 있습니다(NFS에서 넣은 값). ‘확장 자동 로드’가 꺼져 있으면 무시됩니다." Disabled below 1.5.
- 시스템 프롬프트: radio "대체 (SYSTEM.md — Pi 기본 프롬프트를 바꿈)" / "덧붙이기 (APPEND_SYSTEM.md — 기본 프롬프트 뒤에 붙임)"; the textarea and save button stay; `both` → both texts read-only with "NFS에서 두 파일 중 하나를 정리하세요". The E5-1 warning text when it applies.
- "프롬프트 템플릿": list (`/name` + description), 새 템플릿, edit textarea, 삭제 with inline confirm. Hint: "채팅에서 /이름 으로 부릅니다. $1, $@ 로 인자를 받습니다."
- `settings-form.ts`: `toSettingsBody(form, loaded)` (blank → null only when it was set before; unchanged fields omitted), `compactionWarning(form, contextWindow)`. Tests: "바뀐 칸만 보냄", "빈 칸은 null", "경고 조건".

Browser check: set 32000-context values, save, see `settings.json`; switch prompt mode both ways; add a template and call `/name` in chat.

### P5 Interfaces
- `mergeSettings(dir, patch, agentFile)`; `GET|PUT /v1/admin/profiles/:name/settings`; profile detail `promptMode`, `appendPrompt`; profile PUT `promptMode`; `GET /v1/admin/profiles/:name/prompts`, `GET|PUT|DELETE …/prompts/:prompt`.
- E5-1 result flag used by P6/P7 UI: constant `REPLACE_DROPS_SKILLS` in `web/src/admin/gate.ts` (true/false per the experiment).

### P5 Docs
- runbook 3 (settings.json keys the screen writes; SYSTEM.md vs APPEND_SYSTEM.md; prompts folder), runbook 13 네트워크 (`httpProxy` for container profiles); ops-manual `s7-4`, `s8-3`, `s11-4`, `s13-4`, experiment results in `s13-8` or the runbook 3 notes.

### P5 Risks
- `httpIdleTimeoutMs` larger than the request timeout (600 s default, `timeoutSec` ≤ 3600) has no effect; the form says so.
- Settings apply at the next process start (0.2 #11).

---

## P6 — D-6 skill library

Branch `p6-skills`.

### P6-T1 (server) — library store and routes

Files: new `src/gateway/skills.ts` (`registerSkills`, `parseSkillMd`, `checkSkillFiles`, `syncProfileSkills`), `src/shared/paths.ts` (`skillLibrary: join(root, "skill-library")`), `src/gateway/admin.ts`; tests new `test/gateway/skills.test.ts`.

Library layout: `<NFS>/agent/skill-library/<name>/SKILL.md` + supporting files. Entries starting with `.` are work folders and are never listed.

Upload body `{ files: [{ path: string, content: string /* base64 */ }] }` — route option `bodyLimit: 4_194_304` (R6).

`checkSkillFiles(name, files)` — all failures 400 with a Korean reason naming the file
- 1..50 files; decoded total ≤ 2,097,152 bytes; each file ≤ 1,048,576 bytes; `content` matches `^[A-Za-z0-9+/]*={0,2}$` and has length % 4 === 0.
- `path`: 1..200 chars; `/` separators only (a `\`, a `:` or a leading `/` → reject); 1..6 segments; each segment `^[A-Za-z0-9._-]{1,100}$`, not `.` or `..`, not ending in `.`, not a Windows device name (`^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$`, case-insensitive).
- No two paths equal when lower-cased; no path that is also a folder prefix of another.
- Exactly one root `SKILL.md` (that spelling).

`parseSkillMd(text): { ok: true; name: string; description: string } | { ok: false; reason: string }`
- Strip a BOM, CRLF → LF. Must start with `---\n` and have a closing `---` line. Inside, top-level `key: value` lines only (indented lines and other keys are ignored). A value in matching single or double quotes is unquoted. A value that is empty or starts with `|` or `>` → `{ ok: false, reason: "name·description은 한 줄로 쓰세요" }` — `shortcut:` no YAML parser; upgrade when multi-line descriptions are needed.
- `name`: `^[a-z0-9]+(-[a-z0-9]+)*$`, ≤ 64, and equal to the route's `:name` (Pi does not require it; we do, so library folder = command name).
- `description`: 1..1024 chars.

Write procedure (replace on update): write into `<lib>/.incoming-<uuid>/`; if `<lib>/<name>` exists rename it to `.old-<uuid>`; rename incoming → `<name>`; remove `.old-*`. On failure remove incoming and rename the old one back. At the start of each upload, remove `.incoming-*` / `.old-*` folders older than one hour. Library cap: 200 skills (201st → 409).

Routes (admin; audit `target` = skill name)

| Route | Result |
|---|---|
| `GET /v1/admin/skills` | `[{ name, description, files: number, bytes, updatedAt, valid: boolean, error?, usedBy: string[] }]` — `valid: false` for a hand-placed folder that fails `parseSkillMd` or contains a symlink. |
| `GET /v1/admin/skills/:name` | `{ name, description, files: [{ path, bytes }], skillMd: string }` (`skillMd` cut at 100,000 bytes); 404. |
| `PUT /v1/admin/skills/:name` | 200 `{ ok: true, created: boolean, rewritten: string[], failed: [{ profile, error }] }`; after the swap, `fanOut` over `profilesUsing(p, "skills")` that list this name → re-copy. |
| `DELETE /v1/admin/skills/:name` | 204; 404; 409 `{ error: "skill in use", usedBy }`. |
| `PUT /v1/admin/profiles/:name/skills` | body `{ skills: string[] (≤ 50, unique) }` → `{ ok: true }`. `gate(pj)` when non-empty; each must exist and be valid (400 `unknown skill "<n>"`). |

`syncProfileSkills(dir, p, next: string[], prev: string[])`: `agent/skills` lstat (symlink → 422), mkdir. For each name in `prev` not in `next`: remove `agent/skills/<name>`. For each name in `next`: walk the library folder with lstat — a symlink or a non-regular file → 422 naming it; remove `agent/skills/<name>`; `cp` recursively. A folder in `agent/skills` that is in neither list is left alone. If a name in `next` exists in `agent/skills` but was not in `prev` (hand-placed) → 409 `agent/skills/<n> already exists and is not from the library`. Then profile.json `skills: next` is written (after the copies).

`GET /v1/admin/profiles/:name` gains `skills: string[]` and `localSkills: string[]` (folders in `agent/skills` not in `skills`).

Tests
- "업로드: 파일이 보관함에 생기고 목록에 name·description·파일 수, 다시 올리면 통째로 교체(없어진 파일은 사라짐)".
- "경로 검증: `../x`, 절대 경로, 역슬래시, `a//b`, 대소문자만 다른 중복, 깊이 7, SKILL.md 없음 → 400, 보관함 불변".
- "크기 검증: 51개·한 파일 1MiB 초과·합계 2MiB 초과·잘못된 base64 → 400; 본문 4MiB 초과는 413".
- "SKILL.md 머리말: name 없음·description 없음·name이 폴더와 다름·연속 하이픈·description 1025자·여러 줄 값 → 400".
- "프로파일에 스킬 선택: agent/skills/<name>에 복사, 선택 해제하면 그 폴더만 삭제, 손으로 둔 다른 폴더는 그대로, 같은 이름의 손으로 둔 폴더가 있으면 409".
- "보관함 스킬을 갱신하면 쓰는 프로파일의 사본이 바뀌고 rewritten에 나옴; 쓰이는 스킬 삭제는 409".
- "1.5 미만 프로파일 422, 비관리자 403".
- `parseSkillMd` unit cases: quoted values, CRLF, BOM, missing closing line.

### P6-T2 (UI) — tab "스킬" and the profile skills section

Files: new `web/src/admin/Skills.tsx`, new `web/src/admin/skill-files.ts` + `test/web/skill-files.test.ts`; `web/src/App.tsx` (`VIEWS.skills = "스킬"`); `web/src/admin/Profiles.tsx`.

- 스킬 tab: table (이름, 설명, 파일 수, 크기, 갱신, 사용 프로파일, 오류 배지), 보기 (file list + SKILL.md text), 삭제 (inline confirm; 409 → lists the profiles). Upload: `<input type="file" webkitdirectory multiple>` ("스킬 폴더 선택") — the folder name is the skill name; a second plain multi-file input as fallback ("파일 선택"; then a name field). Client pre-check with the same limits, then `PUT`.
- `skill-files.ts`: `toSkillPayload(files: { relPath: string; bytes: Uint8Array }[]): { name: string; files: { path: string; content: string }[] } | { error: string }` — strips the common top folder, normalises `\` to `/`, base64-encodes in chunks (no spread of a 1 MiB array), applies the count/size/path rules. Tests: "최상위 폴더 이름이 스킬 이름", "한도 초과는 오류", "base64 왕복".
- Profile editor "스킬" section: checkboxes of valid library skills, 저장 → `PUT …/skills`; `localSkills` listed as "프로파일 전용". Notes: "스킬에 든 스크립트는 셸 도구가 있는 프로파일에서만 실행됩니다." and, when `REPLACE_DROPS_SKILLS` and the prompt mode is replace, the P5 warning. Disabled below 1.5.

Browser check: upload a folder, select it in a profile, ask the agent something the description matches and see a `read` of `SKILL.md`; type `/skill:<name>`.

### P6-T3 (optional — cut first if the phase runs long) — command list in chat

No RPC (`get_commands` needs a running Pi process; reading the profile folder is cheaper).
- `GET /v1/profiles/:profile/commands` (any caller with the profile; `profileOk`) → `[{ name, description, kind: "skill" | "prompt" }]`, at most 100: `skill:<folder>` for each `agent/skills/*/SKILL.md` that parses, `<file>` for each `agent/prompts/*.md`. Add `Ops.listCommands`.
- `Chat.tsx`: a `<details>` "명령" above the composer listing them; clicking inserts `/name ` into the textarea.
- Test: "명령 목록: 스킬과 템플릿, 권한 없는 프로파일 403".

### P6 Interfaces
- `parseSkillMd`, `checkSkillFiles`, `syncProfileSkills(dir, p, next, prev)`; `paths().skillLibrary`; routes above; profile.json `skills`; profile detail `skills`, `localSkills`.

### P6 Docs
- runbook 1 (folder `agent/skill-library/`: gateway account read/write; agent account needs no access because skills are copied into profiles), runbook 3 (skills come from the library; hand-placed folders stay), runbook 11; ops-manual `s3-2`, `s13-3`, `s7-4`, `s11-4`, `s13-1` (skills can carry scripts; they run only with shell tools), `s13-4`.

### P6 Risks
- The copy into a profile is not atomic (remove + copy): a Pi process starting in that instant could copy a half-written skill. Low rate, admin only; `shortcut:` comment.
- No virus/secret scanning of uploads; admins only.

---

## P7 — D-5 MCP

Branch `p7-mcp`.

### P7-E7 (experiments first — all results go into the experiments record and runbook 12/13)

Test server: a throwaway script, built on the repo's `@modelcontextprotocol/sdk` (streamable HTTP, `127.0.0.1`, random port). Tools: `echo(text)`, `read_file(path)` (returns `remote:<path>`, never touches disk), `slow(ms)`. It logs every request's headers and can delay `initialize` by `INIT_DELAY_MS`. Real Pi 1.5.2 + the recorder model server (to see the declared tools and the system prompt) + a scripted fake model reply that calls a tool.

| Id | Question | Procedure | Result that changes the design |
|---|---|---|---|
| E7-0 | Do `$$` / `$!` work in `mcp.json` header values? | headers `X-A: "ab$$cd"`, `X-B: "$!x"`, `X-C: "a${E7VAR}b"` (env set), `X-D: "!echo hi"`; read what the server received. | Escapes not honoured → R3: reject tokens containing `$` or starting with `!` (400) and store raw; no `piLiteral` for MCP. |
| E7-1 | Does MCP connect with `PI_OFFLINE=1`? | `pi mcp list` and an rpc session, with and without the variable. | Blocked → `piEnv` leaves `PI_OFFLINE` out when `profile.piMcp && profile.mcpTools.length > 0`; then measure `get_state` latency on a machine without internet — over 5 s: stop and ask for a ruling. |
| E7-2 | What must `--tools` contain for the model to reach MCP tools? | exposure `direct` and `codemode` × `--tools` = plain list / + `mcp__srv__*` / + `codemode` × with and without `--no-extensions -e builtin:mcp [-e builtin:codemode]`. Record the tool names in the recorded request, whether codemode appears, whether `toolExposure: { slow: "hidden" }` hides it, the tool-name prefix for a server called `my-srv`, and whether a second server without its own `mcp__` entry loses its tools once another server's entry is present. | Decides `computeMcpTools` (default below). If plain `--tools` already declares direct tools, `mcpTools` only carries `codemode`. |
| E7-3 | First-request wait with a `direct` server that is slow or down | `INIT_DELAY_MS=15000`, then a refused port, then a black-hole address; time from the `prompt` request to its response and to the first event; also `get_state` at start. | `prompt` response later than 25 s → raise that one request's timeout in `PiHandle.send` to 60 s. Start (`get_state`) delayed → record; no change unless over 30 s. |
| E7-4 | Path guard vs MCP tools with a `path` argument | model calls `read_file({ path: "/data/x" })` directly and from a codemode script; log `event.toolName` in a copy of the guard. | Blocked ("path outside allowed roots") → exempt tool names starting with `mcp__` in `path-guard.ts` (T2). Not blocked → no change. |
| E7-5 | Does replace-mode `SYSTEM.md` drop the `mcp_servers` prompt section (codemode servers)? | recorded system message with and without SYSTEM.md. | Dropped → the P5 warning also covers codemode MCP servers. |

Container profiles (network `CONTAINER_NETWORK`, MCP URL reachability) cannot be tried on the Windows box: not verified; the screens carry a note.

### P7-T1 (server) — registry, profile selection

Files: new `src/gateway/mcp-registry.ts` (`registerMcpRegistry`, `loadMcpServers`, `syncProfileMcp`, `computeMcpTools`), `src/gateway/admin.ts`; tests new `test/gateway/mcp-registry.test.ts`.

Data file `<NFS>/agent/auth/mcp-servers.json`
```json
{ "servers": {
  "docs": { "url": "http://mcp.example.internal:9000/mcp", "tokenHeader": "Authorization", "token": "Bearer ab$$cd", "description": "제품 문서 검색", "exposure": "direct", "hiddenTools": ["delete_*"], "timeoutSec": 60, "updatedAt": "2026-11-18T00:00:00.000Z" }
} }
```
`token` is the complete header value in `piLiteral` form (or raw, per E7-0). When `tokenHeader` is `Authorization` (any case) and the typed token has no space, `Bearer ` is put in front.

Validation (400)
- name: `^[a-z0-9][a-z0-9-]{0,31}$` (no `_`: Pi treats names that differ only in `-`/`_` as the same server). Immutable.
- `url`: 1..500, `^https?://`, parses. HTTP (streamable) only — no `command`, no `oauth`.
- `tokenHeader`: `^[A-Za-z0-9-]{1,64}$`, default `Authorization`. `token`: 0..2,000 chars of `^[\x20-\x7e]*$`; absent or `""` on update keeps the stored value; `null` removes it.
- `description`: ≤ 300 chars, one line, no control characters.
- `exposure`: `direct` | `codemode` (default `direct`).
- `hiddenTools`: ≤ 100 entries, each `^[A-Za-z0-9_.*-]{1,100}$`.
- `timeoutSec`: integer 1..600, optional.

Routes (admin)

| Route | Result |
|---|---|
| `GET /v1/admin/mcp-servers` | `[{ name, url, tokenHeader, hasToken, description, exposure, hiddenTools, timeoutSec?, updatedAt, usedBy: string[] }]` |
| `POST /v1/admin/mcp-servers` | 201 `{ name }`; 409 duplicate |
| `PUT /v1/admin/mcp-servers/:name` | 200 `{ ok, rewritten, failed }` (fan-out → `syncProfileMcp` for profiles whose `mcpServers` include it) |
| `DELETE /v1/admin/mcp-servers/:name` | 204; 409 `{ error: "server in use", usedBy }` |
| `POST /v1/admin/mcp-servers/tools` | body `{ name?, url?, token?, tokenHeader? }` → `{ ok, ms, tools?: [{ name, description }], error? }` — connects with the SDK client (`Client` + `StreamableHTTPClientTransport`), `listTools`, closes. 10 s overall timeout, a `fetch` that sets `redirect: "error"`, stored token only to the stored origin, error text scrubbed and cut to 300 chars, at most 500 tools. First check that SDK 1.32.2's transport accepts a custom `fetch`; if it does not, cut this route (hidden tools are then typed by hand). |
| `PUT /v1/admin/profiles/:name/mcp` | body `{ servers: string[] (≤ 20, unique) }` → `{ ok: true }` |

`syncProfileMcp(dir, servers, next, prev)` — writes `<dir>/agent/mcp.json`
- Read through `agentFile` (symlink → 422; invalid JSON → 422). Keep top-level keys and every `mcpServers` entry whose name is not in `prev` (hand-made: "프로파일 전용"); a name in `next` that collides with such an entry → 409.
- Managed entry: `{ url, headers?: { [tokenHeader]: token }, description?, exposure, toolExposure?: { "<tool>": "hidden", … }, timeout?: timeoutSec }`.
- No managed and no hand-made entries left → delete `mcp.json`.

`computeMcpTools(selected: { name: string; exposure: string }[]): string[]` — default pending E7-2: `mcp__<name with every char outside [A-Za-z0-9_] replaced by _>__*` for **every** selected server (once one `mcp__` entry is present, `--tools` filters all MCP tools, so codemode servers need theirs too), plus `codemode` when any selected server has `codemode` exposure. Hand-made entries (`localMcp`) get their `mcp__<name>__*` entry too, so selecting a registry server does not silently filter out a hand-made server's tools (E7-2 checks this filtering). Sorted, unique. Final signature: `computeMcpTools(selected: { name: string; exposure: string }[], localNames: string[]): string[]`.

Profile save (`PUT …/mcp`): `gate(pj)` when non-empty; every name must be in the registry; `syncProfileMcp`; then profile.json: `mcpServers: next`, `mcpTools: computeMcpTools(...)`, `piMcp: next.length > 0 ? true : (hand-made entries remain ? pj.piMcp : false)`; `validateProfile` before any write. The fan-out after a registry change recomputes `mcpTools` too (exposure may have changed).

`GET /v1/admin/profiles/:name` gains `mcpServers: string[]` and `localMcp: string[]` (hand-made entry names; values never returned).

Tests
- "등록·조회: 토큰은 응답에 없고 hasToken만, Authorization이면 Bearer가 붙고 $는 이스케이프(또는 E7-0 결과대로 400)".
- "검증: 밑줄 이름·command 필드·sse URL 아님·exposure 값·hiddenTools 형식 → 400".
- "프로파일에 선택: mcp.json에 url·headers·exposure·toolExposure(hidden), profile.json에 mcpServers·mcpTools·piMcp:true; 손으로 넣은 서버는 보존".
- "선택을 모두 빼면 piMcp:false이고 mcp.json 삭제(손으로 넣은 서버가 있으면 파일·piMcp 유지)".
- "computeMcpTools: direct 둘 → mcp__a__*, mcp__b_c__*; codemode가 있으면 codemode 추가".
- "서버 수정은 쓰는 프로파일의 mcp.json·mcpTools를 다시 씀; 쓰이는 서버 삭제 409".
- "1.5 미만 422, 비관리자 403".
- "도구 불러오기: 로컬 MCP 시험 서버의 도구 이름, 리다이렉트·시간 초과는 ok:false, 토큰 가림" (test server from the SDK inside the test).

### P7-T2 (agent server) — only what the experiments require

Files: `src/agent-server/path-guard.ts`, `src/agent-server/pi-adapter.ts`; tests `test/agent-server/path-guard.test.ts`, `test/agent-server/pi-adapter.test.ts`, `test/contract/path-guard-pi.test.ts`.

- `piArgs` already handles `mcpTools`, `-e builtin:mcp`, `-e builtin:codemode` (P1-T3). Adjust only if E7-2 contradicts the table.
- E7-4 blocked → in the guard, first line of the handler: `if (typeof event.toolName === "string" && event.toolName.startsWith("mcp__")) return undefined; // MCP tools run on the remote server; their path arguments are not local paths`. Tests: "mcp__ 도구의 path 인자는 검사하지 않음", "이름이 mcp__로 시작하지 않는 도구는 그대로 검사". Real-Pi contract test (skip without `PI_CLI`): "실제 Pi: MCP 도구의 path 인자는 통과하고 read의 허용 밖 경로는 여전히 차단".
- E7-1 blocked → `piEnv` change as in the table, test "piEnv: MCP를 쓰는 프로파일은 PI_OFFLINE 없음".
- E7-3 slow → `prompt` request timeout 60 s, test with fake-pi delaying the prompt response 35 s is too slow for the suite: unit-test the constant only.

### P7-T3 (UI) — tab "MCP" and the profile MCP section

Files: new `web/src/admin/McpServers.tsx`; `web/src/App.tsx` (`VIEWS.mcp = "MCP"`); `web/src/admin/Profiles.tsx`.

- MCP tab: list + editor: 이름, 주소 (streamable HTTP), 토큰 헤더 (default Authorization), 토큰 (password; "저장됨 (비우면 그대로)"), 설명 (한 문장 — 모델에게 보이는 안내), 노출 방식 radio: "직접 (direct) — 일반 도구처럼 보임, 도구 수가 적을 때" / "코드 (codemode) — 모델이 자바스크립트로 호출, 사내 모델에는 어려울 수 있음", 숨길 도구 (chips; "도구 불러오기" fills a checklist), 시간 제한(초). Notes: "stdio(명령 실행)·OAuth 서버는 등록할 수 없습니다." "컨테이너 격리 프로파일은 이 주소가 컨테이너 네트워크에서 열려 있어야 합니다." "직접 노출 서버가 응답하지 않으면 첫 질문이 최대 10초 늦어집니다."
- Profile "MCP 서버" section: checkboxes, 저장 → `PUT …/mcp`; `localMcp` listed as "프로파일 전용 (NFS)". The P1 "MCP 사용" checkbox becomes read-only here (derived), with the text "MCP 서버를 고르면 켜집니다". Disabled below 1.5. E7-5 warning when it applies.

Browser check with the test MCP server: register, load tools, hide one, select in a profile, ask the agent to call `echo`; the hidden tool is not offered; unselect → `--no-mcp` again (check the process arguments in the agent server log or with a profile.json read).

### P7 Interfaces
- `loadMcpServers(p)`, `syncProfileMcp(dir, servers, next, prev)`, `computeMcpTools(selected)`; routes above; profile.json `mcpServers`, `mcpTools`, `piMcp`; profile detail `mcpServers`, `localMcp`.

### P7 Docs
- runbook 12 is the gateway's own MCP endpoint — add a new chapter "17. 에이전트가 쓰는 MCP 서버" (registry, exposure, hidden tools, token storage, what `--tools` receives, the six experiment results, limits: HTTP only, no OAuth, containers need the network opened — link to 13 네트워크); ops-manual new `s7-10` or a section after `s8`, `s13-1` (MCP tools are outside the tool allow-list; hand-made stdio entries in mcp.json execute commands and stay NFS-only), `s13-3` (`auth/mcp-servers.json`), `s13-4`, `s13-6`.

### P7 Risks
- The tool allow-list rule (`allowShellWithoutContainer`) does not cover MCP tools; what an MCP server can do is the registering admin's decision. Stated on the screen and in `s13-1`.
- codemode runs model-written JavaScript in Pi's QuickJS sandbox (no Node APIs, file system or network per `codemode.md`); accepted.
- A hand-made `mcp.json` with stdio servers becomes active as soon as an admin selects any registry server for that profile (`piMcp` turns true). The profile section lists `localMcp` so this is visible; the save asks for confirmation when `localMcp` is non-empty.

---

## P8 — D-8 usage

Branch `p8-usage`.

### P8-E8 (experiment first)

Real Pi + fake model server that reports `usage` in the stream (and a run with `compat.supportsUsageInStreaming: false`):
1. `get_session_stats` before any turn, after turn 1, after turn 2: field names and values (`tokens.input/output/cacheRead/cacheWrite`, `cost`, `contextUsage.percent` — may `contextUsage` be null?), and the call's latency.
2. After `--fork` of that session: do the stats of the new session include the inherited turns? (The baseline design does not depend on it; record.)
3. With `cost` set on the model (P3): `cost` non-zero. Without usage from the server: tokens 0, estimated `contextUsage` still present?
4. After a forced compaction (small `contextWindow`, `reserveTokens`): totals include the summary call.

Changes of design: `get_session_stats` missing or over 2 s → usage lines are written without blocking the turn result (drop `contextPct` from the `done` event; the chat reads it from meta on the next list load).

### P8-T1 (agent server) — stats, usage file, subject

Files: `src/agent-server/adapter.ts`, `src/agent-server/pi-adapter.ts`, `src/agent-server/session-runner.ts`, `src/agent-server/session-manager.ts`, `src/agent-server/http.ts`, new `src/agent-server/usage.ts`, `src/shared/paths.ts` (`usageDir: join(root, "usage")`), `src/shared/types.ts`, `test/fixtures/fake-pi.mjs`; tests in `test/agent-server/*`.

Changes
1. `export type TurnUsage = { inputTokens: number; outputTokens: number; cost: number; contextPct: number | null }` (`adapter.ts`). `AgentHandle.usage?(): Promise<TurnUsage | null>` — optional.
2. `PiHandle`: private `base: { input: number; output: number; cost: number } | null`. `piAdapter.start` takes the baseline right after `launch` (`get_session_stats`, 5 s timeout; failure → `base = null`, usage disabled for this process — never a start failure). `usage()`: `get_session_stats` (5 s); `null` when disabled or failed; `input = tokens.input + tokens.cacheRead + tokens.cacheWrite`; result = each total minus `base`, floored at 0; then `base` = the new totals; `contextPct` = `contextUsage.percent` rounded to one decimal, or null. (R5: deltas; a fork's inherited totals are in the baseline.)
3. `SessionRunner`: `SendResult` gains `usage?: TurnUsage`. In `execute`, after `exchange` settles — success **or** a `ModelError`/`ResponseFormatError` (tokens were spent) — and only when not timed out, not crashed and the handle is still the current one: `usage = await h.usage?.().catch(() => null)`. On success it is put on the result; on failure it is handed to `opts.onUsage`. `SendOptions` gains `subject?: string` and `onUsage?: (u: TurnUsage) => void`; the runner calls `onUsage` in both cases (errors swallowed).
4. `usage.ts`:
   ```ts
   export type UsageLine = { at: string; profile: string; sessionId: string; subject: string; inputTokens: number; outputTokens: number; cost: number; contextPct: number | null };
   // Appends one line to <usageDir>/<YYYY-MM>-<serverId with ":" → "_">.jsonl (UTC month). mkdir -p once. Throws on failure; the caller logs and continues.
   export async function appendUsage(usageDir: string, serverId: string, line: UsageLine): Promise<void>;
   ```
5. `SessionManager.send`: passes `onUsage: (u) => appendUsage(...).catch((e) => this.cfg.log?.("usage write failed: " + e.message))` with `subject = opts.subject ?? "-"`, and adds `contextPct` to the existing `lastUsedAt` meta write when it is a number. `SessionMeta.contextPct?: number`.
6. `http.ts` message route: read the subject like create/copy do, but optional: header present → decoded (bad encoding → 400), absent → `"-"`. Pass `subject` to `manager.send`. The final `done` event gains `contextPct` when `r.usage?.contextPct` is a number.
7. fake-pi: `case "get_session_stats"` → totals that grow by a fixed amount per prompt (input +100, output +10, cost +0.001, `contextUsage: { percent: 12.34 }`); env `FAKE_NO_STATS=1` makes it fail.

Tests
- pi-adapter: "usage는 직전 호출 이후의 증가분, 시작 시 누적값은 빼고 계산"; "get_session_stats가 실패하면 usage는 null이고 send는 정상".
- session-runner: "send 결과에 usage, 모델 오류로 끝난 턴도 onUsage 호출, 시간 초과·프로세스 종료는 호출 없음"; "usage 메서드가 없는 핸들은 그대로 동작".
- session-manager: "턴이 끝나면 usage/<월>-<서버>.jsonl에 한 줄(프로파일·세션·사용자·토큰·비용·%), meta.json에 contextPct"; "usage 폴더에 쓸 수 없어도 응답은 성공하고 경고만".
- http: "x-caller-subject가 사용량 줄의 subject가 됨, 없으면 '-'"; "done 이벤트에 contextPct".

### P8-T2 (gateway) — aggregation route

Files: new `src/gateway/usage.ts` (`readUsage`, route in `registerAdmin`); tests new `test/gateway/usage.test.ts`.

```ts
export type UsageRow = { key: string; turns: number; inputTokens: number; outputTokens: number; cost: number };
export async function readUsage(dir: string, q: { from: string; to: string; groupBy: "profile" | "subject" }): Promise<{ rows: UsageRow[]; total: Omit<UsageRow, "key">; truncated: boolean }>;
```
- Files named `^(\d{4}-\d{2})-[A-Za-z0-9._-]{1,120}\.jsonl$` whose month overlaps `[from, to]`; regular files only; at most the last 64 MiB of each (sets `truncated`); lines filtered by `at` date (UTC) within the range; bad lines skipped; numbers that are not finite count as 0. More than 5,000 distinct keys → the rest go into the key `"(기타)"` and `truncated` is set. Rows sorted by `cost` desc, then `inputTokens` desc. `cost` rounded to 6 decimals in the output.
- `GET /v1/admin/usage?from&to&groupBy` — `from`/`to` `YYYY-MM-DD` (default: the last 30 days, UTC), `groupBy` default `profile`; `from > to` or a span over 366 days → 400.

Tests: "합계: 프로파일별·사용자별, 기간 밖 줄 제외, 여러 서버 파일 병합, 깨진 줄 무시"; "검증: 잘못된 날짜·groupBy·367일 → 400, 비관리자 403"; "폴더가 없으면 빈 결과".

### P8-T3 (UI) — tab "사용량", chat context %

Files: new `web/src/admin/Usage.tsx`; `web/src/App.tsx` (`VIEWS.usage = "사용량"`); `web/src/Chat.tsx`, `web/src/Sessions.tsx` (`SessionMeta.contextPct?`).

- 사용량 tab: 시작일/종료일, 기준 (프로파일 / 사용자), 조회; table 이름, 턴 수, 입력 토큰, 출력 토큰, 비용(USD); a 합계 row; `truncated` note. Notes: "토큰 수는 모델 서버가 스트리밍 응답에 사용량을 넣어 줄 때만 집계됩니다." "비용은 모델 서버 탭에서 단가를 넣은 모델만 계산됩니다." A plain table — no chart.
- Chat header: badge "컨텍스트 N%" from `session.contextPct`, updated from the `done` event's `contextPct`; class `err` at ≥ 80 with title "곧 이전 대화가 요약됩니다"; hidden when unknown.

Browser check: two users chat on two profiles; the tab shows both groupings; the chat badge moves after each answer.

### P8 Interfaces
- `TurnUsage`, `AgentHandle.usage?`, `SendOptions.subject|onUsage`, `SendResult.usage`, `appendUsage`, `UsageLine`, `SessionMeta.contextPct`, `paths().usageDir`, `done` event `contextPct`.
- `GET /v1/admin/usage` → `{ rows, total, truncated }`.

### P8 Docs
- runbook 1 (folder `agent/usage/`: agent account writes, gateway account reads, sessions cannot read it — it is outside every `allowedRoots`/container mount), runbook 9/11; ops-manual `s3-2`, `s13-3`, `s11-1` (daily check), `s11-5` (growth: about 200 bytes per turn, monthly files, no automatic pruning), `s13-4`, `s13-6`.

### P8 Risks
- No retention rule was given for usage files: they are kept forever (monthly files can be archived by hand). Ask if pruning is wanted.
- A turn that ends by timeout or crash is not recorded (the process is gone or busy); its tokens show up in the next turn's delta only if the same process survives.
- `inputTokens` includes cache-read and cache-write tokens.

---

## Experiments index

| Id | Phase | Decides |
|---|---|---|
| P1-E1 | P1 | whether web-created profiles may default the three flags to false; `-e builtin:mcp` accepted |
| P4-E4 | P4 | `set_model` after start needed or not; gateway-side allow list confirmed |
| E5-1 | P5 | replace-mode warnings; R13 (empty SYSTEM.md) |
| E5-2 | P5 | prompt templates usable through RPC |
| E5-3 | P5 | thinking level via settings.json |
| E7-0..E7-5 | P7 | token escaping, PI_OFFLINE, `mcpTools` content, prompt timeout, guard exemption, prompt notes |
| P8-E8 | P8 | stats fields, latency, blocking or not |

An experiment result that contradicts a ruling is written as a new ruling line in the design doc (section 3) before the task that depends on it starts.

## Not planned (say so in the phase report)

- Renaming registry entries (model servers, skills, MCP servers).
- Model server choice in the new-profile form (chosen after creation).
- OAuth / stdio MCP servers; MCP in container profiles is documented, not verified.
- Usage retention/pruning; audit of GET requests (R11).
- A locking scheme for registry files (same lost-update shortcut as keys.json/users.json).
- Phone-width check of the admin tab bar, which grows to 12 tabs (채팅, 사용자, 인증키, 프로파일 관리, 모델 서버, 스킬, MCP, 세션, 현황, 서버, 사용량, 감사 로그): check wrapping in the browser run of each phase that adds a tab.

## 구현 중 바뀐 점 (구현 결과 기준)

- 사용량 보관(D-8): "Usage retention/pruning"은 계획에서 뺐으나 판정으로 **400일 보관**을 넣었다. 에이전트 서버가 기동 때와 하루마다 400일 지난 월 파일을 지운다(`pruneUsage`).
- R11: 인증키 원문 보기(`GET /v1/admin/keys/:id/key`)도 감사 로그에 남긴다(event `key_reveal`, target = 키 id, 키는 기록하지 않음).
- 새 프로파일 양식에서의 모델 서버 선택: "Not planned"였으나 구현했다(등록 서버가 있으면 "모델 서버에서 고르기" / "직접 입력").
- `piMcp`는 완전한 도출값이 되었다: 등록 MCP 서버를 하나 이상 골랐거나 `piMcpLocal`(손으로 적은 MCP 서버도 사용)이 켜져 있을 때만 true. `piMcp`·`piMcpLocal` 모두 profile.json 직접 편집으로는 바꿀 수 없다(400).
- `tool_search`: 실험(E7-7)으로 내장 도구를 꺼내지 못함을 확인해 `mcpTools`에 그대로 두었다(deferred 손으로 적은 서버용).
- 경로 차단: `mcp__`로 시작하는 도구는 검사하지 않는다(E7-4, R14 적용).
- 등록부(모델 서버·MCP·스킬)·키·사용자 파일의 읽고-쓰기는 잠금이 없다(알려진 한계, `docs/improve1.md`).
