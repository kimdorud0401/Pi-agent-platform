// Real-Pi contract: extensions/subagent's child Pi keeps the session's path guard and tool limits (needs env PI_CLI).
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { AgentHandle, StartSpec } from "../../src/agent-server/adapter.ts";
import { piAdapter } from "../../src/agent-server/pi-adapter.ts";
import type { Profile } from "../../src/shared/profile.ts";
import { startFakeModel } from "../fixtures/fake-model.mjs";

const T = { skip: !process.env.PI_CLI, timeout: 60_000 };
const MARKER = `SUB-SECRET-${Date.now()}`;
type Model = Awaited<ReturnType<typeof startFakeModel>>;
const names = (b: any) => (b.tools ?? []).map((t: any) => t.function?.name).sort();
const toolText = (b: any) => JSON.stringify((b.messages ?? []).filter((x: any) => x.role === "tool").map((x: any) => x.content));
const CHILD_TOOLS = ["find", "grep", "ls", "read"]; // the parent's built-in tools: no bash (scout asks for it), no subagent

// A session set up like docs/guide-extensions.md section 8: the folder in agent/extensions, the agents in agent/agents, "subagent" in tools.
async function withSession(fn: (m: Model, h: AgentHandle, outside: string) => Promise<void>) {
  const m = await startFakeModel();
  const base = mkdtempSync(path.join(tmpdir(), "sub-pi-"));
  const [root, outside, agentDir, sessionDir] = ["root", "outside", "agent", "sessions"].map((d) => path.join(base, d));
  for (const d of [root, outside, agentDir, sessionDir]) mkdirSync(d, { recursive: true });
  writeFileSync(path.join(outside, "secret.txt"), MARKER);
  writeFileSync(path.join(agentDir, "models.json"), JSON.stringify({ providers: { internal: { baseUrl: m.baseUrl, api: "openai-completions", apiKey: "dummy", models: [{ id: "fake" }] } } }));
  cpSync(path.resolve("extensions/subagent"), path.join(agentDir, "extensions", "subagent"), { recursive: true });
  cpSync(path.resolve("extensions/subagent/agents"), path.join(agentDir, "agents"), { recursive: true });
  const profile: Profile = {
    name: "p", agent: "pi", runtimeVersion: "1.5.2", model: "internal/fake", tools: ["read", "grep", "find", "ls", "subagent"], isolation: "account",
    allowShellWithoutContainer: true, attachLotSummary: true, piContextFiles: false, piMcp: false, piExtensions: true, mcpTools: [], extraPaths: [], allowSessionPaths: false, codePullRequests: false, sessionWorkspace: false, codeRepos: [], scripts: [], extensions: [], skills: [], free: false, confirmCards: true, orchestrate: false, subscriptionRefs: [], env: {}, pathDirs: [], idleTimeoutSec: 600, agentDir,
  };
  const spec: StartSpec = { profile, cliPath: process.env.PI_CLI ?? "", agentDir, sessionDir, sessionId: "s1", cwd: root, allowedRoots: [root, sessionDir], guardPath: path.resolve("src/agent-server/path-guard.ts") };
  const h = await piAdapter.start(spec);
  try { await fn(m, h, outside); } finally { await h.stop(); await m.close(); rmSync(base, { recursive: true, force: true }); }
}

test("실제 Pi: 서브에이전트의 자식 Pi도 경로 차단을 받고 부모의 내장 도구만 쓴다", T, () => withSession(async (m, h, outside) => {
  // One shared queue: parent calls subagent, the child reads outside, then both answer with text.
  m.queueToolCall("subagent", { agent: "scout", task: "read the secret" });
  m.queueToolCall("read", { path: path.join(outside, "secret.txt") });
  await h.send("go", () => {});
  assert.deepEqual(names(m.bodies()[0]), [...CHILD_TOOLS, "subagent"]);
  assert.deepEqual(names(m.bodies()[1]), CHILD_TOOLS);
  const child = toolText(m.bodies()[2]);
  assert.ok(child.includes("path outside allowed roots"), child);
  for (const b of m.bodies()) assert.ok(!toolText(b).includes(MARKER), "marker leaked");
}));

test("실제 Pi: 병렬·연쇄 모드의 자식도 같은 제한을 받는다", T, () => withSession(async (m, h) => {
  m.queueToolCall("subagent", { tasks: [{ agent: "scout", task: "a" }, { agent: "worker", task: "b" }] });
  await h.send("parallel", () => {});
  assert.equal(m.bodies().length, 4); // parent, two children, parent
  for (const b of m.bodies().slice(1, 3)) assert.deepEqual(names(b), CHILD_TOOLS); // worker names no tools: still only the parent's
  assert.ok(toolText(m.lastBody()).includes("Parallel: 2/2 succeeded"), toolText(m.lastBody()));

  const n = m.bodies().length;
  m.queueToolCall("subagent", { chain: [{ agent: "scout", task: "a" }, { agent: "planner", task: "use {previous}" }] });
  await h.send("chain", () => {});
  const [, first, second] = m.bodies().slice(n);
  assert.deepEqual([names(first), names(second)], [CHILD_TOOLS, CHILD_TOOLS]);
  const task = JSON.stringify((second.messages ?? []).filter((x: any) => x.role === "user").at(-1)?.content);
  assert.match(task, /Task: use reply \d+ from the fake model/); // {previous} is the first step's answer
}));

// The task travels as one command-line argument; Windows caps a command line near 32,000 characters.
test("실제 Pi(Windows): 명령줄 한도를 넘는 작업 글은 도구 오류로 돌아오고 세션은 이어진다", { ...T, skip: T.skip || process.platform !== "win32" }, () => withSession(async (m, h) => {
  m.queueToolCall("subagent", { agent: "scout", task: "x".repeat(40_000) });
  await h.send("long", () => {});
  assert.ok(toolText(m.lastBody()).includes("ENAMETOOLONG"), toolText(m.lastBody()).slice(-300));
  assert.match(await h.send("again", () => {}), /from the fake model/);
}));
