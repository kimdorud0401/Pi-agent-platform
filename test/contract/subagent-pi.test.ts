// Real-Pi contract: extensions/subagent's child Pi keeps the session's path guard and tool limits (needs env PI_CLI).
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { StartSpec } from "../../src/agent-server/adapter.ts";
import { piAdapter } from "../../src/agent-server/pi-adapter.ts";
import type { Profile } from "../../src/shared/profile.ts";
import { startFakeModel } from "../fixtures/fake-model.mjs";

const T = { skip: !process.env.PI_CLI, timeout: 60_000 };
const MARKER = `SUB-SECRET-${Date.now()}`;

test("실제 Pi: 서브에이전트의 자식 Pi도 경로 차단을 받고 부모의 내장 도구만 쓴다", T, async () => {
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
    allowShellWithoutContainer: true, attachLotSummary: true, piContextFiles: false, piMcp: false, piExtensions: true, mcpTools: [], extraPaths: [], allowSessionPaths: false, sessionWorkspace: false, codeRepos: [], idleTimeoutSec: 600, agentDir,
  };
  const spec: StartSpec = { profile, cliPath: process.env.PI_CLI ?? "", agentDir, sessionDir, sessionId: "s1", cwd: root, allowedRoots: [root, sessionDir], guardPath: path.resolve("src/agent-server/path-guard.ts") };
  const h = await piAdapter.start(spec);
  try {
    // One shared queue: parent calls subagent, the child (scout: read, grep, find, ls, bash) reads outside, then both answer with text.
    m.queueToolCall("subagent", { agent: "scout", task: "read the secret" });
    m.queueToolCall("read", { path: path.join(outside, "secret.txt") });
    await h.send("go", () => {});
    const names = (b: any) => (b.tools ?? []).map((t: any) => t.function?.name).sort();
    assert.deepEqual(names(m.bodies()[0]), ["find", "grep", "ls", "read", "subagent"]);
    assert.deepEqual(names(m.bodies()[1]), ["find", "grep", "ls", "read"], "child: no bash (parent lacks it), no subagent");
    const toolText = (b: any) => JSON.stringify((b.messages ?? []).filter((x: any) => x.role === "tool").map((x: any) => x.content));
    const child = toolText(m.bodies()[2]);
    assert.ok(child.includes("path outside allowed roots"), child);
    for (const b of m.bodies()) assert.ok(!toolText(b).includes(MARKER), "marker leaked");
  } finally { await h.stop(); await m.close(); rmSync(base, { recursive: true, force: true }); }
});
