// Real-Pi contract tests for the path guard (needs env PI_CLI).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { StartSpec } from "../../src/agent-server/adapter.ts";
import { piAdapter } from "../../src/agent-server/pi-adapter.ts";
import { SessionManager } from "../../src/agent-server/session-manager.ts";
import type { Category } from "../../src/shared/library.ts";
import { paths } from "../../src/shared/paths.ts";
import type { Profile } from "../../src/shared/profile.ts";
import { startFakeModel } from "../fixtures/fake-model.mjs";
import { startMcpTest } from "../fixtures/mcp-test-server.mjs";
import { computeMcpTools, planProfileMcp, writeProfileMcp } from "../../src/gateway/mcp-registry.ts";

const skip = !process.env.PI_CLI;
const GUARD = path.resolve("src/agent-server/path-guard.ts");
const REASON = "path outside allowed roots";
const MARKER = `SECRET-MARKER-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const INSIDE_TEXT = `inside-content-${Math.random().toString(36).slice(2)}`;

// Runs one tool call through real Pi and returns the tool-result text the model received next.
async function run(tool: string, args: (d: { root: string; outside: string }) => object, over: Partial<StartSpec> = {}): Promise<string> {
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
    allowShellWithoutContainer: false, attachLotSummary: true, piContextFiles: true, piMcp: true, piExtensions: true, mcpTools: [], extraPaths: [], allowSessionPaths: false, codePullRequests: false, sessionWorkspace: false, codeRepos: [], scripts: [], extensions: [], skills: [], free: false, confirmCards: true, orchestrate: false, subscriptionRefs: [], env: {}, pathDirs: [], idleTimeoutSec: 600, agentDir,
  };
  const spec: StartSpec = { profile: { ...profile, free: over.unconfined === true }, cliPath: process.env.PI_CLI ?? "", agentDir, sessionDir, sessionId: "s1", cwd: root, allowedRoots: [root, sessionDir], guardPath: GUARD, ...over };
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

test("실제 Pi: unconfined(자유 프로파일)면 허용 밖 read와 ls도 성공 — 경로 차단이 실리지 않음", T, async () => {
  const out = await run("read", ({ outside }) => ({ path: path.join(outside, "secret.txt") }), { unconfined: true });
  assert.ok(out.includes(MARKER), out);
  assert.ok(!out.includes(REASON));
  const ls = await run("ls", ({ outside }) => ({ path: outside }), { unconfined: true });
  assert.ok(ls.includes("secret.txt"), ls);
});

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

// Real Pi started through SessionManager (account isolation): every session reads all lots' output and raw logs, nothing else.
type Call = { tool: string; args: object };
async function viaManager(lot: string | undefined, target: (d: { p: ReturnType<typeof paths>; other: string; otherDir: string; root: string }) => string | Call, cats?: (root: string, p: ReturnType<typeof paths>) => Category[]): Promise<string> {
  const model = await startFakeModel();
  const root = mkdtempSync(path.join(tmpdir(), "pg-sm-"));
  const p = paths(path.join(root, "nfs"), path.join(root, "logs"));
  mkdirSync(path.join(p.profileDir("p"), "agent"), { recursive: true });
  writeFileSync(path.join(p.profileDir("p"), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1", model: "internal/fake", tools: ["read", "grep", "find", "ls"] }));
  writeFileSync(path.join(p.profileDir("p"), "agent", "models.json"), JSON.stringify({ providers: { internal: { baseUrl: model.baseUrl, api: "openai-completions", apiKey: "dummy", models: [{ id: "fake" }] } } }));
  mkdirSync(p.lotOut("L1"), { recursive: true });
  mkdirSync(p.lotLogs("L1"), { recursive: true });
  mkdirSync(p.authDir, { recursive: true });
  writeFileSync(path.join(p.lotOut("L1"), "summary.md"), INSIDE_TEXT);
  writeFileSync(path.join(p.lotLogs("L1"), "x.log"), INSIDE_TEXT);
  writeFileSync(path.join(p.authDir, "keys.json"), MARKER);
  const m = new SessionManager({ nfsRoot: path.join(root, "nfs"), logRoot: path.join(root, "logs"), serverId: "s", addr: "s:1", maxActive: 5, extraPathRoots: [], localRunDir: path.join(root, "local"),
    adapters: { pi: piAdapter }, cliPathFor: () => process.env.PI_CLI ?? "", leaseTtlMs: 5000, renewMs: 500,
    ...(cats ? { library: { categories: async () => cats(root, p), sources: async () => [] } } : {}) });
  await m.start();
  try {
    const other = await m.create({ profile: "p", owner: "u0" });
    writeFileSync(path.join(p.sessionDir("p", other.id), "pi", "o.txt"), MARKER);
    const s = await m.create({ profile: "p", owner: "u1", ...(lot ? { lot } : {}) });
    const otherDir = path.join(p.sessionDir("p", other.id), "pi");
    const t = target({ p, other: path.join(otherDir, "o.txt"), otherDir, root });
    if (typeof t === "string") model.queueToolCall("read", { path: t }); else model.queueToolCall(t.tool, t.args);
    await m.send("p", s.id, "go");
    return JSON.stringify((model.lastBody().messages ?? []).filter((x: any) => x.role === "tool").map((x: any) => x.content));
  } finally { await m.stop(); await model.close(); rmSync(root, { recursive: true, force: true }); }
}

for (const lot of [undefined, "L2"]) {
  const who = lot ? "lot L2 세션" : "lot 없는 세션";
  test(`실제 Pi(account): ${who}은 다른 lot의 산출물을 읽음`, T, async () => {
    const out = await viaManager(lot, ({ p }) => path.join(p.lotOut("L1"), "summary.md"));
    assert.ok(out.includes(INSIDE_TEXT) && !out.includes(REASON), out);
  });
  test(`실제 Pi(account): ${who}은 다른 lot의 원본 로그를 읽음`, T, async () => {
    const out = await viaManager(lot, ({ p }) => path.join(p.lotLogs("L1"), "x.log"));
    assert.ok(out.includes(INSIDE_TEXT) && !out.includes(REASON), out);
  });
  test(`실제 Pi(account): ${who}은 다른 세션 폴더를 못 읽음`, T, async () => blocked(await viaManager(lot, ({ other }) => other)));
  test(`실제 Pi(account): ${who}은 auth/를 못 읽음`, T, async () => blocked(await viaManager(lot, ({ p }) => path.join(p.authDir, "keys.json"))));
}

// Library categories: the profile "p" reads the visible ones (source and wiki) and not the ones limited to another profile.
const libCats = (root: string, p: ReturnType<typeof paths>): Category[] => {
  const mk = (name: string, profiles: string[]): Category => {
    const sourceRoot = path.join(root, "src-" + name), outRoot = path.join(p.libraryRoot, name);
    mkdirSync(path.join(sourceRoot, "item"), { recursive: true });
    mkdirSync(path.join(outRoot, "item", "wiki"), { recursive: true });
    writeFileSync(path.join(sourceRoot, "item", "raw.txt"), INSIDE_TEXT);
    writeFileSync(path.join(outRoot, "item", "wiki", "index.md"), INSIDE_TEXT);
    return { name, description: "d", wiki: true, profiles, builtin: false, sourceRoot, outRoot };
  };
  return [mk("sc", []), mk("secret", ["other"])];
};
const libFile = (d: { root: string }, name: string, sub: string[]) => path.join(d.root, ...sub.map((s) => s.replace("<name>", name)));
for (const [what, sub] of [["원본 파일", ["src-<name>", "item", "raw.txt"]], ["위키 파일", ["nfs", "agent", "library", "<name>", "item", "wiki", "index.md"]]] as const) {
  test(`실제 Pi: 볼 수 있는 라이브러리 카테고리의 ${what}을 읽음`, T, async () => {
    const out = await viaManager(undefined, (d) => libFile(d, "sc", [...sub]), libCats);
    assert.ok(out.includes(INSIDE_TEXT) && !out.includes(REASON), out);
  });
  test(`실제 Pi: 제한된 라이브러리 카테고리의 ${what}은 허용 밖`, T, async () =>
    blocked(await viaManager(undefined, (d) => libFile(d, "secret", [...sub]), libCats)));
}

// A symlink planted in LOG_ROOT/<lot> (copied in by another system) that points at another session folder.
for (const [tool, args] of [["grep", (d: string) => ({ path: d, pattern: MARKER })], ["find", (d: string) => ({ path: d, pattern: "*" })], ["ls", (d: string) => ({ path: d })]] as const) {
  test(`실제 Pi: LOG_ROOT 안의 심볼릭 링크를 따라 다른 세션 폴더를 ${tool}로 볼 수 없음`, { ...T, skip: skip || process.platform === "win32" }, async () => {
    const out = await viaManager(undefined, ({ p, otherDir }) => {
      symlinkSync(path.dirname(otherDir), path.join(p.lotLogs("L1"), "link"), "dir");
      return { tool, args: args(p.lotLogs("L1")) };
    });
    assert.ok(!/Tool \w+ not found/.test(out), `${tool} was not offered, so nothing was proven: ${out}`);
    assert.ok(!out.includes(MARKER), `${tool} leaked through a symlink: ${out}`);
  });
}

// D-5 / E7-4: a profile written like PUT /v1/admin/profiles/:name/mcp (built-in extensions off, MCP on), started through SessionManager.
test("실제 Pi: MCP 도구의 path 인자는 통과하고 read의 허용 밖 경로는 여전히 차단", T, async () => {
  const model = await startFakeModel();
  const srv = await startMcpTest();
  const root = mkdtempSync(path.join(tmpdir(), "pg-mcp-"));
  const p = paths(path.join(root, "nfs"), path.join(root, "logs"));
  const dir = p.profileDir("p");
  mkdirSync(path.join(dir, "agent"), { recursive: true });
  mkdirSync(p.authDir, { recursive: true });
  writeFileSync(path.join(p.authDir, "keys.json"), MARKER);
  writeFileSync(path.join(dir, "agent", "models.json"), JSON.stringify({ providers: { internal: { baseUrl: model.baseUrl, api: "openai-completions", apiKey: "dummy", models: [{ id: "fake" }] } } }));
  const servers = { "my-srv": { url: srv.url, tokenHeader: "Authorization", token: "Bearer t$$1", description: "E7 test", hiddenTools: ["slow"], timeoutSec: 30, exposure: "direct" as const, updatedAt: "" } };
  await writeProfileMcp(dir, await planProfileMcp(dir, servers, ["my-srv"], []));
  writeFileSync(path.join(dir, "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.5.2", model: "internal/fake", piContextFiles: false, piExtensions: false, piMcp: true, mcpServers: ["my-srv"], mcpTools: computeMcpTools([{ name: "my-srv", exposure: "direct" }]) }));
  const m = new SessionManager({ nfsRoot: path.join(root, "nfs"), logRoot: path.join(root, "logs"), serverId: "s", addr: "s:1", maxActive: 5, extraPathRoots: [], localRunDir: path.join(root, "local"),
    adapters: { pi: piAdapter }, cliPathFor: () => process.env.PI_CLI ?? "", leaseTtlMs: 5000, renewMs: 500 });
  await m.start();
  const toolOut = () => JSON.stringify((model.lastBody().messages ?? []).filter((x: any) => x.role === "tool").map((x: any) => x.content));
  try {
    const s = await m.create({ profile: "p", owner: "u1" });
    const keys = path.join(p.authDir, "keys.json");
    model.queueToolCall("mcp__my_srv__read_file", { path: keys });
    await m.send("p", s.id, "go");
    // The full managed entry (headers, description, toolExposure, timeout) is accepted: declared tools without the hidden one.
    const declared = (model.bodies()[0].tools ?? []).map((t: any) => t.function?.name).filter((n: string) => n.startsWith("mcp__"));
    assert.deepEqual(declared.sort(), ["mcp__my_srv__echo", "mcp__my_srv__read_file"]);
    assert.ok(toolOut().includes("remote:") && !toolOut().includes(REASON), toolOut());
    assert.deepEqual(srv.calls.map((c: any) => c.name), ["read_file"]);
    assert.equal(srv.log.find((x: any) => x.rpc === "initialize")?.headers.authorization, "Bearer t$1");
    model.queueToolCall("read", { path: keys });
    await m.send("p", s.id, "again");
    blocked(toolOut());
  } finally { await m.stop(); await model.close(); await srv.close(); rmSync(root, { recursive: true, force: true }); }
});
