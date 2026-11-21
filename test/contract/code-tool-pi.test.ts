// Real-Pi contract test for the code_at session tool (needs env PI_CLI).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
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
    allowShellWithoutContainer: false, attachLotSummary: true, piContextFiles: true, piMcp: true, piExtensions: true, mcpTools: [], extraPaths: [], allowSessionPaths: false, sessionWorkspace: false, idleTimeoutSec: 600, agentDir,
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
});

test("실제 Pi: handle이 끝나지 않는 중에 abort하면 send가 aborted로 끝나고 다음 send가 동작", T, async () => {
  const m = await startFakeModel();
  const base = mkdtempSync(path.join(tmpdir(), "ca-pi-"));
  const root = path.join(base, "root"), agentDir = path.join(base, "agent"), sessionDir = path.join(base, "sessions");
  for (const d of [root, agentDir, sessionDir]) mkdirSync(d, { recursive: true });
  writeFileSync(path.join(agentDir, "models.json"), JSON.stringify({ providers: { internal: { baseUrl: m.baseUrl, api: "openai-completions", apiKey: "dummy", models: [{ id: "fake" }] } } }));
  const profile: Profile = {
    name: "p", agent: "pi", runtimeVersion: "1", model: "internal/fake", tools: ["read"], isolation: "account",
    allowShellWithoutContainer: false, attachLotSummary: true, piContextFiles: true, piMcp: true, piExtensions: true, mcpTools: [], extraPaths: [], allowSessionPaths: false, sessionWorkspace: false, idleTimeoutSec: 600, agentDir,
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
