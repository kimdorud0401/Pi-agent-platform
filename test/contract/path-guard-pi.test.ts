// Real-Pi contract tests for the path guard (needs env PI_CLI).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { StartSpec } from "../../src/agent-server/adapter.ts";
import { piAdapter } from "../../src/agent-server/pi-adapter.ts";
import type { Profile } from "../../src/shared/profile.ts";
import { startFakeModel } from "../fixtures/fake-model.mjs";

const skip = !process.env.PI_CLI;
const GUARD = path.resolve("src/agent-server/path-guard.ts");
const REASON = "path outside allowed roots";
const MARKER = `SECRET-MARKER-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const INSIDE_TEXT = `inside-content-${Math.random().toString(36).slice(2)}`;

// Runs one tool call through real Pi and returns the tool-result text the model received next.
async function run(tool: string, args: (d: { root: string; outside: string }) => object): Promise<string> {
  const m = await startFakeModel();
  const base = mkdtempSync(path.join(tmpdir(), "pg-pi-"));
  const root = path.join(base, "root");
  const outside = path.join(base, "outside");
  const agentDir = path.join(base, "agent");
  const sessionDir = path.join(base, "sessions");
  for (const d of [root, outside, agentDir, sessionDir]) mkdirSync(d, { recursive: true });
  writeFileSync(path.join(outside, "secret.txt"), MARKER);
  writeFileSync(path.join(root, "inside.txt"), INSIDE_TEXT);
  writeFileSync(path.join(agentDir, "models.json"), JSON.stringify({ providers: { internal: { baseUrl: m.baseUrl, api: "openai-completions", apiKey: "dummy", models: [{ id: "fake" }] } } }));
  const profile: Profile = {
    name: "p", agent: "pi", runtimeVersion: "1", model: "internal/fake", tools: ["read", "grep", "find", "ls"], isolation: "account",
    allowShellWithoutContainer: false, attachLotSummary: true, idleTimeoutSec: 600, agentDir,
  };
  const spec: StartSpec = { profile, cliPath: process.env.PI_CLI ?? "", agentDir, sessionDir, sessionId: "s1", cwd: root, allowedRoots: [root, sessionDir], guardPath: GUARD };
  const h = await piAdapter.start(spec);
  try {
    m.queueToolCall(tool, args({ root, outside }));
    await h.send("go", () => {});
    // Only tool-role messages: the marker also sits in the assistant's own tool-call arguments.
    const toolMsgs = (m.lastBody().messages ?? []).filter((x: any) => x.role === "tool");
    assert.ok(toolMsgs.length > 0, "model received a tool result");
    return JSON.stringify(toolMsgs.map((x: any) => x.content));
  } finally { await h.stop(); await m.close(); }
}

const blocked = (out: string) => { assert.ok(out.includes(REASON), out); assert.ok(!out.includes(MARKER), "marker leaked"); };
const T = { skip, timeout: 30000 };

test("실제 Pi: 허용 밖 절대경로 read는 차단", T, async () =>
  blocked(await run("read", ({ outside }) => ({ path: path.join(outside, "secret.txt") }))));

test("실제 Pi: 허용 안 파일 read는 성공", T, async () => {
  const out = await run("read", ({ root }) => ({ path: path.join(root, "inside.txt") }));
  assert.ok(out.includes(INSIDE_TEXT), out);
  assert.ok(!out.includes(REASON));
});

test("실제 Pi: ~/ 경로 read는 차단", T, async () => {
  const out = await run("read", () => ({ path: "~/anything.txt" }));
  assert.ok(out.includes(REASON), out);
});

test("실제 Pi: @ 접두 절대경로 read는 차단", T, async () =>
  blocked(await run("read", ({ outside }) => ({ path: "@" + path.join(outside, "secret.txt") }))));

test("실제 Pi: 허용 밖 폴더 grep은 차단", T, async () =>
  blocked(await run("grep", ({ outside }) => ({ path: outside, pattern: MARKER }))));

test("실제 Pi: 허용 밖 폴더 find는 차단", T, async () =>
  blocked(await run("find", ({ outside }) => ({ path: outside, pattern: "*" }))));

test("실제 Pi: 허용 밖 폴더 ls는 차단", T, async () =>
  blocked(await run("ls", ({ outside }) => ({ path: outside }))));

test("실제 Pi: path 없는 ls는 cwd에서 성공", T, async () => {
  const out = await run("ls", () => ({}));
  assert.ok(out.includes("inside.txt"), out);
  assert.ok(!out.includes(REASON));
});

test("실제 Pi: 허용 안의 없는 파일 read는 가드 사유로 차단", T, async () => {
  const out = await run("read", ({ root }) => ({ path: path.join(root, "missing.txt") }));
  assert.ok(out.includes(REASON), out);
});
