// Real-Pi contract test for the code_at session tool (needs env PI_CLI).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createCodeRepos } from "../../src/agent-server/code-repos.ts";
import { SessionManager } from "../../src/agent-server/session-manager.ts";
import { paths } from "../../src/shared/paths.ts";
import type { StartSpec } from "../../src/agent-server/adapter.ts";
import { CODE_TOOL_PATH, piAdapter } from "../../src/agent-server/pi-adapter.ts";
import type { Profile } from "../../src/shared/profile.ts";
import type { AgentEvent } from "../../src/shared/types.ts";
import { startFakeModel } from "../fixtures/fake-model.mjs";

const skip = !process.env.PI_CLI;
const GUARD = path.resolve("src/agent-server/path-guard.ts");

// One code_at call through real Pi: the tool-result text the model got, the tool names it was offered, and the tool_end events.
async function run(handle: (a: { repo?: unknown }) => Promise<string>) {
  const m = await startFakeModel();
  const base = mkdtempSync(path.join(tmpdir(), "ca-pi-"));
  const root = path.join(base, "root"), agentDir = path.join(base, "agent"), sessionDir = path.join(base, "sessions");
  for (const d of [root, agentDir, sessionDir]) mkdirSync(d, { recursive: true });
  writeFileSync(path.join(agentDir, "models.json"), JSON.stringify({ providers: { internal: { baseUrl: m.baseUrl, api: "openai-completions", apiKey: "dummy", models: [{ id: "fake" }] } } }));
  const profile: Profile = {
    name: "p", agent: "pi", runtimeVersion: "1", model: "internal/fake", tools: ["read"], isolation: "account",
    allowShellWithoutContainer: false, attachLotSummary: true, piContextFiles: true, piMcp: true, piExtensions: true, mcpTools: [], extraPaths: [], allowSessionPaths: false, codePullRequests: false, sessionWorkspace: false, codeRepos: [], scripts: [], extensions: [], skills: [], free: false, confirmCards: true, orchestrate: false, subscriptionRefs: [], env: {}, pathDirs: [], idleTimeoutSec: 600, agentDir,
  };
  const spec: StartSpec = { profile, cliPath: process.env.PI_CLI ?? "", agentDir, sessionDir, sessionId: "s1", cwd: root, allowedRoots: [root, sessionDir], guardPath: GUARD, codeAt: { toolPath: CODE_TOOL_PATH, handle } };
  const h = await piAdapter.start(spec);
  try {
    m.queueToolCall("code_at", { repo: "r1" });
    const events: AgentEvent[] = [];
    await h.send("go", (e) => events.push(e));
    const body = m.lastBody();
    const result = JSON.stringify((body.messages ?? []).filter((x: any) => x.role === "tool").map((x: any) => x.content));
    const names = (body.tools ?? []).map((t: any) => t.function?.name ?? t.name);
    return { result, names, ends: events.filter((e) => e.type === "tool_end") };
  } finally { await h.stop(); await m.close(); }
}

const T = { skip, timeout: 30000 };

test("실제 Pi: code_at은 handle의 결과를 도구 결과로 돌려주고 모델에게 보임", T, async () => {
  const r = await run(async (a) => "RESULT-" + a.repo);
  assert.ok(r.result.includes("RESULT-r1"), r.result);
  assert.ok(r.names.includes("code_at"), String(r.names));
});

test("실제 Pi: handle이 던진 오류는 도구 결과에 보이고 tool_end는 ok:false", T, async () => {
  const r = await run(async () => { throw new Error("unknown repository"); });
  assert.ok(r.result.includes("unknown repository"), r.result);
  assert.ok(r.ends.length === 1 && r.ends.every((e: any) => e.name === "code_at" && e.ok === false), JSON.stringify(r.ends));
  assert.match((r.ends[0] as any).error ?? "", /unknown repository/); // real Pi's tool_execution_end carries the text in result.content
});

test("실제 Pi: handle이 끝나지 않는 중에 abort하면 send가 aborted로 끝나고 다음 send가 동작", T, async () => {
  const m = await startFakeModel();
  const base = mkdtempSync(path.join(tmpdir(), "ca-pi-"));
  const root = path.join(base, "root"), agentDir = path.join(base, "agent"), sessionDir = path.join(base, "sessions");
  for (const d of [root, agentDir, sessionDir]) mkdirSync(d, { recursive: true });
  writeFileSync(path.join(agentDir, "models.json"), JSON.stringify({ providers: { internal: { baseUrl: m.baseUrl, api: "openai-completions", apiKey: "dummy", models: [{ id: "fake" }] } } }));
  const profile: Profile = {
    name: "p", agent: "pi", runtimeVersion: "1", model: "internal/fake", tools: ["read"], isolation: "account",
    allowShellWithoutContainer: false, attachLotSummary: true, piContextFiles: true, piMcp: true, piExtensions: true, mcpTools: [], extraPaths: [], allowSessionPaths: false, codePullRequests: false, sessionWorkspace: false, codeRepos: [], scripts: [], extensions: [], skills: [], free: false, confirmCards: true, orchestrate: false, subscriptionRefs: [], env: {}, pathDirs: [], idleTimeoutSec: 600, agentDir,
  };
  let called!: () => void;
  const pending = new Promise<void>((r) => (called = r));
  const spec: StartSpec = { profile, cliPath: process.env.PI_CLI ?? "", agentDir, sessionDir, sessionId: "s1", cwd: root, allowedRoots: [root, sessionDir], guardPath: GUARD, codeAt: { toolPath: CODE_TOOL_PATH, handle: () => { called(); return new Promise<string>(() => {}); } } };
  const h = await piAdapter.start(spec);
  try {
    m.queueToolCall("code_at", { repo: "r1" });
    const t0 = Date.now();
    const first = h.send("go", () => {});
    const outcome = first.then(() => "resolved", (e) => String(e?.message));
    await pending;
    await h.abort();
    const res = await outcome;
    console.log("real Pi after abort:", res, `${Date.now() - t0} ms`);
    assert.match(res, /aborted/);
    assert.ok(Date.now() - t0 < 8000);
    m.queueToolCall("__text__", {});
    await h.send("again", () => {});
  } finally { await h.stop(); await m.close(); }
});

// Real Pi through SessionManager with the real CodeRepos over a temp git origin: queued tool calls run in order inside one send.
async function viaManager(codeRepos: string[], calls: (d: { at: string; git: string }) => { tool: string; args: object }[], symlink = false) {
  const model = await startFakeModel();
  const root = mkdtempSync(path.join(tmpdir(), "ca-sm-"));
  const p = paths(path.join(root, "nfs"), path.join(root, "logs"));
  mkdirSync(path.join(p.profileDir("p"), "agent"), { recursive: true });
  writeFileSync(path.join(p.profileDir("p"), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.5.0", model: "internal/fake", tools: ["read", "grep", "find", "ls"], codeRepos }));
  writeFileSync(path.join(p.profileDir("p"), "agent", "models.json"), JSON.stringify({ providers: { internal: { baseUrl: model.baseUrl, api: "openai-completions", apiKey: "dummy", models: [{ id: "fake" }] } } }));
  const origin = path.join(root, "origin");
  mkdirSync(origin);
  const g = (args: string[], input?: string) => execFileSync("git", args, { cwd: origin, input, encoding: "utf8" }).trim();
  g(["init", "-b", "release"]); g(["config", "user.name", "t"]); g(["config", "user.email", "t@example.com"]); g(["config", "core.autocrlf", "false"]);
  writeFileSync(path.join(origin, "a.txt"), "v3");
  g(["add", "."]);
  // A committed symlink to repo.git; update-index needs no real link, so it runs on Windows too.
  if (symlink) g(["update-index", "--add", "--cacheinfo", `120000,${g(["hash-object", "-w", "--stdin"], "../../repo.git")},link`]);
  g(["commit", "-m", "c1"]);
  const file = path.join(root, "repos.json");
  writeFileSync(file, JSON.stringify([{ name: "r1", url: origin, branch: "release" }]));
  const repos = createCodeRepos({ file, root: p.codeRoot, fetchSec: 60, keepDays: 7, timeoutSec: 60, now: Date.now, log: () => {} });
  const m = new SessionManager({ nfsRoot: path.join(root, "nfs"), logRoot: path.join(root, "logs"), serverId: "s", addr: "s:1", maxActive: 5, extraPathRoots: [], localRunDir: path.join(root, "local"),
    adapters: { pi: piAdapter }, cliPathFor: () => process.env.PI_CLI ?? "", leaseTtlMs: 5000, renewMs: 500, codeRepos: repos });
  await m.start();
  try {
    const s = await m.create({ profile: "p", owner: "u1" });
    const at = path.join(repos.atDir("r1"), g(["rev-parse", "HEAD"]));
    model.queueToolCall("code_at", { repo: "r1" });
    for (const c of calls({ at, git: path.join(path.dirname(repos.atDir("r1")), "repo.git") })) model.queueToolCall(c.tool, c.args);
    await m.send("p", s.id, "go");
    const body = model.lastBody();
    return { result: JSON.stringify((body.messages ?? []).filter((x: any) => x.role === "tool").map((x: any) => x.content)), names: (body.tools ?? []).map((t: any) => t.function?.name ?? t.name) as string[] };
  } finally { await m.stop(); await model.close(); rmSync(root, { recursive: true, force: true }); }
}

test("실제 Pi(SessionManager): code_at으로 받은 폴더의 파일을 read할 수 있다", T, async () => {
  const r = await viaManager(["r1"], ({ at }) => [{ tool: "read", args: { path: path.join(at, "a.txt") } }]);
  assert.ok(r.result.includes("v3"), r.result);
  assert.ok(r.names.includes("code_at"), String(r.names));
});

test("실제 Pi(SessionManager): repo.git은 read할 수 없다", T, async () => {
  const r = await viaManager(["r1"], ({ git }) => [{ tool: "read", args: { path: path.join(git, "HEAD") } }]);
  assert.ok(r.result.includes("path outside allowed roots"), r.result);
  assert.ok(!r.result.includes("ref: refs/heads"), r.result);
});

test("실제 Pi(SessionManager): 저장소에 커밋된 심볼릭 링크는 파일로 풀려 repo.git 내용을 읽을 수 없다", T, async () => {
  const r = await viaManager(["r1"], ({ at }) => [{ tool: "read", args: { path: path.join(at, "link", "HEAD") } }], true);
  assert.ok(!r.result.includes("ref: refs/heads"), r.result);
  const ls = await viaManager(["r1"], ({ at }) => [{ tool: "ls", args: { path: at } }], true);
  assert.ok(ls.result.includes('a.txt\\nlink"'), ls.result); // plain "link", not "link/"
});

test("실제 Pi(SessionManager): codeRepos가 빈 프로파일에는 code_at이 선언되지 않는다", T, async () => {
  const r = await viaManager([], () => []);
  assert.ok(!r.names.includes("code_at"), String(r.names));
});

test("실제 Pi: code_pr이 돌려준 changes.diff 경로를 read로 읽을 수 있다", T, async () => {
  const m = await startFakeModel();
  const base = mkdtempSync(path.join(tmpdir(), "cp-pi-"));
  const root = path.join(base, "root"), agentDir = path.join(base, "agent"), sessionDir = path.join(base, "sessions"), pr = path.join(base, "pr");
  for (const d of [root, agentDir, sessionDir, pr]) mkdirSync(d, { recursive: true });
  writeFileSync(path.join(pr, "changes.diff"), "--- a/f.txt\n+++ b/f.txt\n@@ -1 +1 @@\n-old\n+new\n");
  writeFileSync(path.join(agentDir, "models.json"), JSON.stringify({ providers: { internal: { baseUrl: m.baseUrl, api: "openai-completions", apiKey: "dummy", models: [{ id: "fake" }] } } }));
  const profile: Profile = {
    name: "p", agent: "pi", runtimeVersion: "1", model: "internal/fake", tools: ["read"], isolation: "account",
    allowShellWithoutContainer: false, attachLotSummary: true, piContextFiles: true, piMcp: true, piExtensions: true, mcpTools: [], extraPaths: [], allowSessionPaths: false, codePullRequests: true, sessionWorkspace: false, codeRepos: [], scripts: [], extensions: [], skills: [], free: false, confirmCards: true, orchestrate: false, subscriptionRefs: [], env: {}, pathDirs: [], idleTimeoutSec: 600, agentDir,
  };
  const diff = path.join(pr, "changes.diff");
  const spec: StartSpec = { profile, cliPath: process.env.PI_CLI ?? "", agentDir, sessionDir, sessionId: "s1", cwd: root, allowedRoots: [root, sessionDir, pr], guardPath: GUARD,
    codeAt: { toolPath: CODE_TOOL_PATH, handle: async () => "", handlePr: async (a) => `변경분 ${diff} #${a.number}` } };
  const h = await piAdapter.start(spec);
  try {
    m.queueToolCall("code_pr", { repo: "r1", number: 7 });
    m.queueToolCall("read", { path: diff });
    await h.send("go", () => {});
    const body = m.lastBody();
    const result = JSON.stringify((body.messages ?? []).filter((x: any) => x.role === "tool").map((x: any) => x.content));
    const names = (body.tools ?? []).map((t: any) => t.function?.name ?? t.name);
    assert.ok(result.includes("+++ b/f.txt"), result);
    assert.ok(names.includes("code_pr"), String(names));
  } finally { await h.stop(); await m.close(); }
});
