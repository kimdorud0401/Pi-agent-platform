import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { StartSpec } from "../../src/agent-server/adapter.ts";
import { AgentStartError, ModelError, _stats, piAdapter, piArgs, piEnv } from "../../src/agent-server/pi-adapter.ts";
import { confinementArgs } from "../../extensions/subagent/gateway-args.ts";
import type { Profile } from "../../src/shared/profile.ts";
import type { AgentEvent } from "../../src/shared/types.ts";
import { startFakeModel } from "../fixtures/fake-model.mjs";

const FAKE_PI = path.resolve("test/fixtures/fake-pi.mjs");
const GUARD = path.resolve("src/agent-server/path-guard.ts");
const tmp = () => mkdtempSync(path.join(tmpdir(), "pi-adapter-"));

const profile = (agentDir: string, model = "internal/m"): Profile => ({
  name: "p", agent: "pi", runtimeVersion: "1.5.2", model, tools: ["read", "grep", "find", "ls"], isolation: "account",
  allowShellWithoutContainer: false, attachLotSummary: true, piContextFiles: true, piMcp: true, piExtensions: true, mcpTools: [], extraPaths: [], allowSessionPaths: false, codePullRequests: false, sessionWorkspace: false, codeRepos: [], scripts: [], extensions: [], skills: [], free: false, confirmCards: true, orchestrate: false, subscriptionRefs: [], env: {}, pathDirs: [], idleTimeoutSec: 600, agentDir,
});
const mkSpec = (cliPath: string, over: Partial<StartSpec> = {}): StartSpec => {
  const root = tmp();
  const agentDir = path.join(root, "agent");
  const sessionDir = path.join(root, "sessions");
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(sessionDir, { recursive: true });
  return { profile: profile(agentDir), cliPath, agentDir, sessionDir, sessionId: "s1", cwd: root, allowedRoots: [root, sessionDir], guardPath: GUARD, ...over };
};
const fakeSpec = (over: Partial<StartSpec> = {}) => mkSpec(FAKE_PI, over);
const jsonl = (dir: string) => readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
const sha = (f: string) => createHash("sha256").update(readFileSync(f)).digest("hex");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("piArgs", () => {
  const spec = fakeSpec();
  assert.deepEqual(piArgs(spec), ["--mode", "rpc", "--session-dir", spec.sessionDir, "--session-id", "s1",
    "--tools", "read,grep,find,ls", "--model", "internal/m", "--no-approve", "-e", spec.guardPath, "--no-skills"]);
  assert.deepEqual(piArgs(spec, ["--fork", "f"]).slice(-2), ["--fork", "f"]);
});

test("unconfined: --tools *, 가드 -e 없음, 가드 환경변수 없음; 확장 도구 -e는 남음", () => {
  const spec = fakeSpec({ unconfined: true, fileWriteRoots: ["/w"], codeAt: { toolPath: "/code-tool.ts", handle: async () => "" }, runScript: { toolPath: "/script-tool.ts", handle: async () => "" } });
  spec.profile = { ...spec.profile, free: true, tools: ["read"] };
  const a = piArgs(spec);
  assert.equal(a[a.indexOf("--tools") + 1], "*");
  assert.ok(!a.includes(spec.guardPath));
  assert.deepEqual(a.slice(a.indexOf("--no-approve") + 1), ["-e", "/code-tool.ts", "-e", "/script-tool.ts", "--no-skills"]);
  const env = piEnv(spec);
  for (const k of ["AGENT_ALLOWED_ROOTS", "AGENT_GUARD_PATH", "AGENT_SHELL_CHECK", "AGENT_FILE_WRITE_ROOTS", "AGENT_WRITE_ROOTS"]) assert.equal(env[k], undefined, k);
  assert.equal(env.PI_CODING_AGENT_DIR, spec.agentDir);
  // A child Pi of extensions/subagent gets no guard from this env (and does not refuse to start); a confined parent's child does.
  assert.deepEqual(confinementArgs(a, env), ["--no-extensions", "--no-mcp", "--no-approve", "--no-skills"]);
  assert.deepEqual(confinementArgs(piArgs(fakeSpec()), piEnv(fakeSpec())).slice(-3), ["-e", GUARD, "--no-skills"]);
  // A wiki run (writeRoots) is never unconfined.
  assert.throws(() => piEnv({ ...spec, writeRoots: ["/w"] }), /unconfined session cannot have write roots/);
});

test("free 프로파일이어도 unconfined가 없는 spec(위키 실행 등)은 가드와 그 루트를 그대로 받음", () => {
  const spec = fakeSpec({ writeRoots: ["/w"] });
  spec.profile = { ...spec.profile, free: true };
  const a = piArgs(spec);
  assert.equal(a[a.indexOf("--tools") + 1], "read,grep,find,ls");
  assert.deepEqual(a.slice(-3), ["-e", spec.guardPath, "--no-skills"]);
  const env = piEnv(spec);
  assert.equal(env.AGENT_ALLOWED_ROOTS, spec.allowedRoots.join(path.delimiter));
  assert.equal(env.AGENT_GUARD_PATH, spec.guardPath);
  assert.equal(env.AGENT_SHELL_CHECK, "1");
  assert.equal(env.AGENT_WRITE_ROOTS, "/w");
});

test("piArgs: 보관함 확장은 경로 차단 뒤에 -e 로 붙는다(자유 프로파일도), 없으면 그대로", () => {
  const spec = { ...fakeSpec(), extensions: ["/lib/a/a.ts", "/lib/b/node_modules/b"] };
  assert.deepEqual(piArgs(spec).slice(-7), ["-e", spec.guardPath, "-e", "/lib/a/a.ts", "-e", "/lib/b/node_modules/b", "--no-skills"]);
  assert.deepEqual(piArgs({ ...spec, unconfined: true }).slice(-5), ["-e", "/lib/a/a.ts", "-e", "/lib/b/node_modules/b", "--no-skills"]);
  assert.deepEqual(piArgs(spec, ["--fork", "f"]).slice(-2), ["--fork", "f"]);
  const s = fakeSpec();
  assert.deepEqual(piArgs({ ...s, profile: { ...s.profile, extensions: ["a"] } }), piArgs(s)); // only the spec's paths count: a wiki run copies the profile
});

test("piArgs: spec.skills는 --skill로 하나씩, 확장의 -e 뒤에", () => {
  const spec = fakeSpec();
  const a = piArgs({ ...spec, extensions: ["/e/x.ts"], skills: ["/lib/a", "/lib/b"] });
  assert.deepEqual(a.slice(-7), ["-e", "/e/x.ts", "--no-skills", "--skill", "/lib/a", "--skill", "/lib/b"]);
  assert.ok(!piArgs(spec).includes("--skill"));
});

test("piArgs: Pi 1.5 이상은 늘 --no-skills, 그 아래는 --no-skills도 --skill도 없다", () => {
  const spec = fakeSpec();
  assert.ok(piArgs(spec).includes("--no-skills")); // spec.skills가 없어도
  assert.ok(piArgs({ ...spec, unconfined: true }).includes("--no-skills")); // 자유 프로파일
  const old = piArgs({ ...spec, profile: { ...spec.profile, runtimeVersion: "1.4.0" }, skills: ["/lib/a"] });
  assert.ok(!old.includes("--no-skills") && !old.includes("--skill"));
});

test("piArgs: 플래그 false면 --no-context-files/--no-extensions/--no-mcp, 순서 고정", () => {
  const spec = fakeSpec();
  spec.profile = { ...spec.profile, piContextFiles: false, piMcp: false, piExtensions: false, mcpTools: ["codemode"] };
  assert.deepEqual(piArgs(spec).slice(10), ["--no-approve", "--no-context-files", "--no-extensions", "--no-mcp", "-e", spec.guardPath, "--no-skills"]);
  assert.equal(piArgs(spec)[7], "read,grep,find,ls");
});

test("piArgs: 확장 끔 + MCP 켬이면 -e builtin:mcp, codemode가 있으면 -e builtin:codemode, --no-mcp 없음", () => {
  const spec = fakeSpec();
  spec.profile = { ...spec.profile, piExtensions: false, piMcp: true, mcpTools: ["codemode", "tool_search", "mcp__a__*"] };
  const a = piArgs(spec);
  assert.deepEqual(a.slice(10), ["--no-approve", "--no-extensions", "-e", "builtin:mcp", "-e", "builtin:codemode", "-e", "builtin:tool-search", "-e", spec.guardPath, "--no-skills"]);
  assert.ok(!a.includes("--no-mcp"));
  assert.equal(a[a.indexOf("--tools") + 1], "read,grep,find,ls,codemode,tool_search,mcp__a__*");
  spec.profile = { ...spec.profile, mcpTools: [] };
  assert.ok(!piArgs(spec).includes("builtin:codemode"));
});

test("piArgs: piMcp가 false면 mcpTools는 --tools에 들어가지 않음", () => {
  const spec = fakeSpec();
  spec.profile = { ...spec.profile, piMcp: false, mcpTools: ["codemode"] };
  const a = piArgs(spec);
  assert.equal(a[a.indexOf("--tools") + 1], "read,grep,find,ls");
  assert.ok(a.includes("--no-mcp"));
});

test("piArgs: tool_search만 있으면 builtin:mcp와 builtin:tool-search, codemode 없음", () => {
  const spec = fakeSpec();
  spec.profile = { ...spec.profile, piExtensions: false, piMcp: true, mcpTools: ["tool_search"] };
  assert.deepEqual(piArgs(spec).slice(10), ["--no-approve", "--no-extensions", "-e", "builtin:mcp", "-e", "builtin:tool-search", "-e", spec.guardPath, "--no-skills"]);
});

test("piArgs: 1.5 미만 런타임이면 손으로 적은 D-2 플래그도 Pi에 넘기지 않음", () => {
  const spec = fakeSpec();
  spec.profile = { ...spec.profile, runtimeVersion: "1.4.0", piContextFiles: false, piMcp: false, piExtensions: false };
  assert.deepEqual(piArgs(spec).slice(10), ["--no-approve", "-e", spec.guardPath]);
});

test("piEnv는 서버 환경변수를 물려주지 않음", () => {
  process.env.SECRET_X = "1";
  const spec = fakeSpec();
  const env = piEnv(spec);
  assert.equal("SECRET_X" in env, false);
  assert.equal(env.PI_OFFLINE, "1");
  assert.equal(env.PI_CODING_AGENT_DIR, spec.agentDir);
  assert.equal(env.PI_TELEMETRY, "0");
  assert.equal(env.PI_SKIP_VERSION_CHECK, "1");
  assert.equal(env.AGENT_ALLOWED_ROOTS, spec.allowedRoots.join(path.delimiter));
  assert.equal(env.AGENT_GUARD_PATH, spec.guardPath); // extensions/subagent가 자식 Pi에 같은 가드를 싣는다
  const allowed = new Set(["PI_CODING_AGENT_DIR", "PI_OFFLINE", "PI_SKIP_VERSION_CHECK", "PI_TELEMETRY", "PATH", "AGENT_ALLOWED_ROOTS", "AGENT_GUARD_PATH", "AGENT_SHELL_CHECK", "SystemRoot", "USERPROFILE", "TEMP", "TMP"]);
  assert.deepEqual(Object.keys(env).filter((k) => !allowed.has(k)), []);
  assert.equal(piEnv({ ...spec, writeRoots: ["/w1", "/w2"] }).AGENT_WRITE_ROOTS, ["/w1", "/w2"].join(path.delimiter));
  assert.equal(piEnv({ ...spec, writeRoots: [] }).AGENT_WRITE_ROOTS, path.delimiter); // 빈 목록도 넘긴다(가드가 모두 거부)
  assert.equal(piEnv({ ...spec, fileWriteRoots: ["/s"] }).AGENT_FILE_WRITE_ROOTS, "/s");
  assert.equal(piEnv(spec).AGENT_FILE_WRITE_ROOTS, undefined);
});

test("piEnv: profile env and secrets added, run paths first on PATH in order, server variables untouched", () => {
  const spec = fakeSpec({ secretEnv: { GH_TOKEN: "ghp-made-up" }, pathDirs: ["/r1", "/r2"] });
  spec.profile = { ...spec.profile, env: { HTTP_PROXY: "http://p:3128", GH_TOKEN: "plain-loses" } };
  const env = piEnv(spec), plain = piEnv({ ...spec, secretEnv: undefined, pathDirs: undefined, profile: { ...spec.profile, env: {} } });
  assert.equal(env.HTTP_PROXY, "http://p:3128");
  assert.equal(env.GH_TOKEN, "ghp-made-up"); // a secret wins over a hand-edited plain variable of the same name
  assert.equal(env.PATH, ["/r1", "/r2", process.env.PATH].join(path.delimiter));
  for (const k of Object.keys(plain)) if (k !== "PATH") assert.equal(env[k], plain[k], k);
  assert.equal(plain.PATH, process.env.PATH); // no run paths: PATH as before
});

test("fake Pi receives the env a session spec gives it", async () => {
  const spec = fakeSpec({ secretEnv: { GH_TOKEN: "ghp-made-up" }, pathDirs: [path.resolve("/run-path-x")] });
  spec.profile = { ...spec.profile, env: { HTTP_PROXY: "http://p:3128" } };
  const h = await piAdapter.start(spec);
  try {
    const got = JSON.parse((await h.send("__env__GH_TOKEN,HTTP_PROXY,PATH,SECRET_NOT_SET", () => {})).slice(5));
    assert.equal(got.GH_TOKEN, "ghp-made-up");
    assert.equal(got.HTTP_PROXY, "http://p:3128");
    assert.equal(got.PATH.split(path.delimiter)[0], path.resolve("/run-path-x"));
    assert.equal(got.SECRET_NOT_SET, null);
  } finally { await h.stop(); }
});

test("send는 글 조각을 흘리고 최종 답을 돌려줌", async () => {
  const h = await piAdapter.start(fakeSpec());
  try {
    const ev: AgentEvent[] = [];
    const text = await h.send("hi", (e) => ev.push(e));
    assert.equal(ev.filter((e) => e.type === "text").length, 2);
    assert.equal(ev.at(-1)?.type, "done");
    assert.equal(text, "echo: hi");
    assert.deepEqual(ev.at(-1), { type: "done", text });
  } finally { await h.stop(); }
});

test("tool 이벤트가 변환되고 onEvent 예외는 실행을 멈추지 않음", async () => {
  const h = await piAdapter.start(fakeSpec());
  try {
    const ev: AgentEvent[] = [];
    const text = await h.send("__tool__", (e) => { ev.push(e); throw new Error("listener boom"); });
    assert.ok(text.length > 0);
    assert.deepEqual(ev.filter((e) => e.type.startsWith("tool_")), [{ type: "tool_start", name: "read", args: {} }, { type: "tool_end", name: "read", ok: true }]);
  } finally { await h.stop(); }
});

test("실패한 도구의 tool_end에는 결과 글이 error로 실린다", async () => {
  const h = await piAdapter.start(fakeSpec());
  try {
    const ev: AgentEvent[] = [];
    await h.send("__toolfail__", (e) => ev.push(e));
    assert.deepEqual(ev.find((e) => e.type === "tool_end"), { type: "tool_end", name: "read", ok: false, error: "ENOENT: no such file" });
  } finally { await h.stop(); }
});

test("연속 send 두 번이 모두 처리됨", async () => {
  const h = await piAdapter.start(fakeSpec());
  try {
    assert.equal(await h.send("a", () => {}), "echo: a");
    assert.equal(await h.send("b", () => {}), "echo: b");
    assert.equal((await h.history()).length, 4);
  } finally { await h.stop(); }
});

test("prompt 거부는 예외", async () => {
  const h = await piAdapter.start(fakeSpec());
  try {
    const ev: AgentEvent[] = [];
    await assert.rejects(h.send("__reject__", (e) => ev.push(e)), /prompt rejected/);
    assert.equal(ev.at(-1)?.type, "error");
    assert.equal(await h.send("ok", () => {}), "echo: ok"); // still usable
  } finally { await h.stop(); }
});

test("handled prompt는 settled를 기다리지 않고 빈 답", async () => {
  const h = await piAdapter.start(fakeSpec());
  try { assert.equal(await h.send("__handled__", () => {}), ""); } finally { await h.stop(); }
});

test("type response 이벤트는 무시", async () => {
  const h = await piAdapter.start(fakeSpec());
  try {
    const ev: AgentEvent[] = [];
    // fake-pi sends a stray response carrying text_delta/error fields mid-run; none of it may surface.
    assert.equal(await h.send("__late__", (e) => ev.push(e)), "echo: __late__");
    assert.equal(ev.filter((e) => e.type === "text").length, 2);
    assert.equal(ev.some((e) => e.type === "error"), false);
  } finally { await h.stop(); }
});

test("send 50번 후에도 요청별 exit 리스너가 남지 않음", async () => {
  const h: any = await piAdapter.start(fakeSpec());
  try {
    const before = h._exitListenerCount;
    assert.equal(typeof before, "number");
    for (let i = 0; i < 50; i++) await h.send(`m${i}`, () => {});
    await h.abort();
    assert.equal(h._exitListenerCount, before);
    assert.equal(h.exitWaiters.size, 0); // each send registers its exit waiter here, not on the process
  } finally { await h.stop(); }
});

test("settled 직후 abort는 기다리거나 죽이지 않음", { timeout: 8000 }, async () => {
  const h = await piAdapter.start(fakeSpec());
  try {
    const p = h.send("__slowtext__", () => {});
    await sleep(500); // settled has arrived; get_last_assistant_text is still pending
    const t0 = Date.now();
    await h.abort();
    assert.ok(Date.now() - t0 < 3000);
    assert.equal(await p, "echo: __slowtext__");
    assert.equal(await h.send("alive", () => {}), "echo: alive");
  } finally { await h.stop(); }
});

test("마지막 assistant가 stopReason error면 ModelError(502), 이전 답을 돌려주지 않음", async () => {
  const h = await piAdapter.start(fakeSpec());
  try {
    await h.send("first", () => {});
    const ev: AgentEvent[] = [];
    await assert.rejects(h.send("__modelerror__", (e) => ev.push(e)), (e: any) => e instanceof ModelError && e.statusCode === 502);
    assert.equal(ev.at(-1)?.type, "error");
    assert.equal(ev.some((e) => e.type === "done"), false);
  } finally { await h.stop(); }
});

test("마지막 assistant가 글 없이 끝나면 Pi가 이전 답을 주어도 ModelError", async () => {
  const h = await piAdapter.start(fakeSpec());
  try {
    await h.send("first", () => {});
    await assert.rejects(h.send("__emptylength__", () => {}), (e: any) => e instanceof ModelError && e.message === "model returned no answer" && (e as any).piDetail.emptyText === true);
  } finally { await h.stop(); }
});

test("start는 get_state 실패 시 거부", async () => {
  await assert.rejects(piAdapter.start(fakeSpec({ sessionId: "failstate" })), (e: any) => e instanceof AgentStartError && e.statusCode === 502 && e.message === "agent failed to start" && /bad model/.test(e.internalDetail));
});

test("start는 cliPath가 없으면 502 AgentStartError, 경로는 메시지에 없음", async () => {
  const missing = path.join(tmp(), "no", "cli.js");
  const ok = (e: any) => e instanceof AgentStartError && e.statusCode === 502 && e.message === "agent failed to start" && e.internalDetail.length > 0;
  await assert.rejects(piAdapter.start(mkSpec(missing)), ok);
});

test("프로세스가 요청 중 죽으면 send 거부, onExit 호출", async () => {
  const h = await piAdapter.start(fakeSpec());
  const exited = new Promise<void>((r) => h.onExit(r));
  await assert.rejects(h.send("__crash__", () => {}));
  await exited;
  assert.equal(h.exitDetail, "exit code 1"); // the server log gets it with the 502
});

test("abort는 settled를 받으면 프로세스를 살려 둠", async () => {
  const h = await piAdapter.start(fakeSpec());
  try {
    const p = h.send("__hang__", () => {}).catch((e) => e);
    await sleep(200);
    await h.abort();
    assert.ok((await p) instanceof ModelError); // aborted run has no answer
    assert.equal(await h.send("after", () => {}), "echo: after");
  } finally { await h.stop(); }
});

test("abort 후 settled가 안 오면 프로세스를 종료", { timeout: 20000 }, async () => {
  const h = await piAdapter.start(fakeSpec({ sessionId: "ignoreabort" }));
  const exited = new Promise<void>((r) => h.onExit(r));
  const p = h.send("__hang__", () => {}).catch((e) => e);
  await sleep(200);
  const t0 = Date.now();
  await h.abort(); // default 10 s wait, then kill
  await exited;
  assert.ok(Date.now() - t0 < 15000);
  assert.ok((await p) instanceof Error);
});

// ---- real Pi (needs PI_CLI) ----
const skip = !process.env.PI_CLI;
async function realSpec(model: Awaited<ReturnType<typeof startFakeModel>>, over: Partial<StartSpec> = {}) {
  const spec = mkSpec(process.env.PI_CLI ?? "", over);
  writeFileSync(path.join(spec.agentDir, "models.json"), JSON.stringify({ providers: { internal: { baseUrl: model.baseUrl, api: "openai-completions", apiKey: "dummy", models: [{ id: "fake" }] } } }));
  spec.profile = profile(spec.agentDir, "internal/fake");
  return spec;
}

test("실제 Pi: 대화 두 번 후 이력 4건, 모델에 전달된 도구가 profile.tools와 같음", { skip, timeout: 30000 }, async () => {
  const m = await startFakeModel();
  const spec = await realSpec(m);
  const h = await piAdapter.start(spec);
  try {
    assert.ok((await h.send("hello", () => {})).length > 0);
    assert.ok((await h.send("again", () => {})).length > 0);
    assert.equal((await h.history()).length, 4);
    const names = (m.lastBody().tools ?? []).map((t: any) => t.function?.name).sort();
    assert.deepEqual(names, [...spec.profile.tools].sort());
  } finally { await h.stop(); await m.close(); }
});

test("실제 Pi: 멈췄다 같은 인자로 다시 띄우면 이력이 그대로이고 파일은 1개", { skip, timeout: 30000 }, async () => {
  const m = await startFakeModel();
  const spec = await realSpec(m);
  try {
    const a = await piAdapter.start(spec);
    await a.send("hello", () => {});
    await a.stop();
    const b = await piAdapter.start(spec);
    try {
      assert.equal((await b.history()).length, 2);
      await b.send("more", () => {});
      assert.equal((await b.history()).length, 4);
    } finally { await b.stop(); }
    assert.equal(jsonl(spec.sessionDir).length, 1);
  } finally { await m.close(); }
});

test("실제 Pi: 실행 중 강제 종료 후 다시 띄워 대화 가능", { skip, timeout: 30000 }, async () => {
  const m = await startFakeModel();
  const spec = await realSpec(m);
  try {
    m.setMode("hang");
    const a = await piAdapter.start(spec);
    const exited = new Promise<void>((r) => a.onExit(r));
    const p = a.send("stuck", () => {}).catch((e) => e);
    await sleep(1500);
    process.kill((a as any).pid);
    await exited;
    assert.ok((await p) instanceof Error);
    m.setMode("ok");
    const b = await piAdapter.start(spec);
    try { assert.ok((await b.send("back", () => {})).length > 0); } finally { await b.stop(); }
  } finally { await m.close(); }
});

test("실제 Pi: 세 플래그를 끈 프로파일로 대화함", { skip, timeout: 30000 }, async () => {
  const m = await startFakeModel();
  const base = await realSpec(m);
  const spec = { ...base, profile: { ...base.profile, piContextFiles: false, piMcp: false, piExtensions: false } };
  try {
    const a = await piAdapter.start(spec);
    assert.ok((await a.send("hello", () => {})).length > 0);
    await a.stop();
  } finally { await m.close(); }
});

test("실제 Pi: 모델 서버가 500이면 send가 ModelError, 이전 답을 돌려주지 않음", { skip, timeout: 30000 }, async () => {
  const m = await startFakeModel();
  const spec = await realSpec(m);
  const h = await piAdapter.start(spec);
  try {
    await h.send("fine", () => {});
    m.setMode("fail");
    await assert.rejects(h.send("boom", () => {}), (e: any) => e instanceof ModelError && e.statusCode === 502);
  } finally { await h.stop(); await m.close(); }
});

// Pi 1.8.0 answers get_last_assistant_text with the previous reply when the last one has no text and did not stop normally (1.5.2 was not re-checked).
test("실제 Pi: 글 없이 길이 한도로 끝난 답은 ModelError, 이전 답을 돌려주지 않음", { skip, timeout: 30000 }, async () => {
  const m = await startFakeModel();
  const spec = await realSpec(m);
  const h = await piAdapter.start(spec);
  try {
    await h.send("fine", () => {});
    for (const mode of ["emptyLength", "thinkingLength"]) {
      m.setMode(mode as any);
      await assert.rejects(h.send("cut", () => {}), (e: any) => e instanceof ModelError && e.message === "model returned no answer", mode);
    }
  } finally { await h.stop(); await m.close(); }
});

test("실제 Pi: 세션 파일이 <세션 폴더>/<시각>_<id>.jsonl 로 생김", { skip, timeout: 30000 }, async () => {
  const m = await startFakeModel();
  const spec = await realSpec(m);
  const h = await piAdapter.start(spec);
  try {
    await h.send("hello", () => {});
    const files = jsonl(spec.sessionDir);
    assert.equal(files.length, 1);
    assert.match(files[0], /^.+_s1\.jsonl$/);
  } finally { await h.stop(); await m.close(); }
});

test("piArgs는 spec.model이 있으면 그것을 --model로", () => {
  const a = piArgs(fakeSpec({ model: "internal/m2" }));
  assert.equal(a[a.indexOf("--model") + 1], "internal/m2");
  const b = piArgs(fakeSpec());
  assert.equal(b[b.indexOf("--model") + 1], "internal/m");
});

test("setModel은 set_model을 보내고 실패하면 502", async () => {
  const h = await piAdapter.start(fakeSpec());
  try {
    await h.setModel!("internal", "m2");
    assert.equal(await h.send("__model__", () => {}), "model: internal/m2");
    await assert.rejects(h.setModel!("internal", "__bad__"), (e: any) => e.statusCode === 502 && e.message === "model switch failed" && /Model not found/.test(e.internalDetail));
    assert.equal(await h.send("__model__", () => {}), "model: internal/m2");
  } finally { await h.stop(); }
});

test("usage는 직전 호출 이후의 증가분, 시작 시 누적값은 빼고 계산", async () => {
  const spec = fakeSpec();
  let h = await piAdapter.start(spec);
  try {
    await h.send("one", () => {});
    assert.deepEqual(await h.usage!(), { inputTokens: 100, outputTokens: 10, cost: 0.001, contextPct: 12.3, model: "internal/m" });
    assert.deepEqual(await h.usage!(), { inputTokens: 0, outputTokens: 0, cost: 0, contextPct: 12.3, model: "internal/m" }); // nothing since the last call
    await h.send("two", () => {});
    await h.send("three", () => {});
    assert.equal((await h.usage!())!.inputTokens, 200);
  } finally { await h.stop(); }
  h = await piAdapter.start(spec); // respawn: the 3 inherited turns are in the start baseline
  try {
    await h.send("four", () => {});
    assert.deepEqual(await h.usage!(), { inputTokens: 100, outputTokens: 10, cost: 0.001, contextPct: 12.3, model: "internal/m" });
  } finally { await h.stop(); }
});

test("get_session_stats가 실패하면 usage는 null이고 send는 정상", async () => {
  const h = await piAdapter.start(fakeSpec({ sessionId: "s-nostats" }));
  try {
    assert.equal(await h.send("hi", () => {}), "echo: hi");
    assert.equal(await h.usage!(), null);
  } finally { await h.stop(); }
});

test("실제 Pi: usage는 턴별 증가분(모델 서버가 준 토큰·cost 단가), 다시 띄워도 이전 턴을 다시 세지 않음", { skip, timeout: 40000 }, async () => {
  const m = await startFakeModel();
  const spec = await realSpec(m);
  writeFileSync(path.join(spec.agentDir, "models.json"), JSON.stringify({ providers: { internal: { baseUrl: m.baseUrl, api: "openai-completions", apiKey: "dummy", models: [{ id: "fake", cost: { input: 2, output: 10, cacheRead: 0, cacheWrite: 0 } }] } } }));
  const want = { inputTokens: 10, outputTokens: 10, cost: 0.00012, model: "internal/fake" }; // fake-model reports 10/10 per answer
  let h = await piAdapter.start(spec);
  try {
    for (const msg of ["hello", "again"]) {
      await h.send(msg, () => {});
      const u = await h.usage!();
      assert.deepEqual({ ...u, contextPct: undefined }, { ...want, contextPct: undefined });
      assert.equal(typeof u!.contextPct, "number");
    }
  } finally { await h.stop(); }
  h = await piAdapter.start(spec);
  try {
    await h.send("third", () => {});
    assert.deepEqual({ ...(await h.usage!()), contextPct: undefined }, { ...want, contextPct: undefined });
  } finally { await h.stop(); await m.close(); }
});

test("M1: 시작 때 기준값을 못 읽으면 첫 턴 뒤에 기준을 잡고 다음 턴부터 기록, 경고는 한 번", async () => {
  const warnings: string[] = [];
  const h = await piAdapter.start(fakeSpec({ sessionId: "s-statsfailfirst", log: (w) => warnings.push(w) }));
  try {
    await h.send("one", () => {});
    assert.equal(await h.usage!(), null); // baseline taken now
    await h.send("two", () => {});
    assert.deepEqual(await h.usage!(), { inputTokens: 100, outputTokens: 10, cost: 0.001, contextPct: 12.3, model: "internal/m" });
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /no stats baseline/);
  } finally { await h.stop(); }
});

test("M9: get_session_stats가 답하지 않으면 시작과 usage가 제한 시간만큼만 늦고 send는 정상", async () => {
  const old = _stats.ms;
  _stats.ms = 200;
  const t0 = Date.now();
  const h = await piAdapter.start(fakeSpec({ sessionId: "s-slowstats" }));
  try {
    assert.equal(await h.send("hi", () => {}), "echo: hi");
    assert.equal(await h.usage!(), null);
    assert.ok(Date.now() - t0 < 3000, `${Date.now() - t0} ms`); // two 200 ms waits plus the start; the default 2 s limit would take over 4 s
  } finally { _stats.ms = old; await h.stop(); }
});

test("piEnv: 컨테이너가 아닐 때만 AGENT_SHELL_CHECK", () => {
  const spec = fakeSpec();
  assert.equal(piEnv(spec).AGENT_SHELL_CHECK, "1");
  assert.equal("AGENT_SHELL_CHECK" in piEnv({ ...spec, container: { config: {}, log: () => {} } as any }), false);
});

test("piEnv: a root containing the path separator is refused", () => {
  const spec = fakeSpec();
  const bad = `/a${path.delimiter}b`;
  assert.throws(() => piEnv({ ...spec, allowedRoots: [bad] }), /path separator/);
  assert.throws(() => piEnv({ ...spec, writeRoots: [bad] }), /path separator/);
  assert.throws(() => piEnv({ ...spec, fileWriteRoots: [bad] }), /path separator/);
});

test("piArgs: codeAt이 있으면 --tools 끝에 code_at과 -e toolPath, 없으면 그대로", () => {
  const spec = fakeSpec({ codeAt: { toolPath: "/x/code-tool.ts", handle: async () => "" } });
  const a = piArgs(spec);
  assert.equal(a[a.indexOf("--tools") + 1], "read,grep,find,ls,code_at");
  assert.deepEqual(a.slice(-5), ["-e", spec.guardPath, "-e", "/x/code-tool.ts", "--no-skills"]);
  assert.ok(!piArgs(fakeSpec()).includes("code_at"));
});

const REQ = (placeholder: string, over: object = {}) => "__ui__" + JSON.stringify({ method: "input", title: "agent-server:code_at", placeholder, ...over });
// Waits for fake-pi to record the adapter's extension_ui_response lines in its cwd.
async function uiResponses(cwd: string, n = 1): Promise<any[]> {
  const f = path.join(cwd, "ui-responses.jsonl");
  for (let i = 0; i < 100; i++) {
    try { const l = readFileSync(f, "utf8").split("\n").filter(Boolean).map((x) => JSON.parse(x)); if (l.length >= n) return l; } catch {}
    await sleep(20);
  }
  return [];
}

test("code_at 요청은 handle로 답하고 extension_ui_response를 씀", async () => {
  const calls: any[] = [];
  const spec = fakeSpec({ codeAt: { toolPath: "x", handle: async (a) => { calls.push(a); return "folder-text"; } } });
  const h = await piAdapter.start(spec);
  await h.send(REQ('{"repo":"r1"}'), () => {});
  const [r] = await uiResponses(spec.cwd);
  assert.deepEqual(calls, [{ repo: "r1" }]);
  assert.deepEqual(r, { type: "extension_ui_response", id: "u1", value: '{"ok":true,"text":"folder-text"}' });
  await h.stop();
});

test("code_at: handle이 던지면 ok:false, JSON이 아니면 bad request", async () => {
  const spec = fakeSpec({ codeAt: { toolPath: "x", handle: async () => { throw new Error("unknown repository"); } } });
  const h = await piAdapter.start(spec);
  await h.send(REQ('{"repo":"r1"}'), () => {});
  await h.send(REQ("not json"), () => {});
  const r = await uiResponses(spec.cwd, 2);
  assert.deepEqual(r.map((x) => x.value), ['{"ok":false,"error":"unknown repository"}', '{"ok":false,"error":"bad request"}']);
  await h.stop();
});

test("code_at: 다른 title/method나 codeAt 없는 spec은 아무것도 쓰지 않음", async () => {
  const spec = fakeSpec({ codeAt: { toolPath: "x", handle: async () => "no" } });
  const h = await piAdapter.start(spec);
  await h.send(REQ("{}", { title: "other" }), () => {});
  await h.send(REQ("{}", { method: "confirm" }), () => {});
  const plain = fakeSpec();
  const h2 = await piAdapter.start(plain);
  await h2.send(REQ('{"repo":"r1"}'), () => {});
  await sleep(300);
  assert.equal(existsSync(path.join(spec.cwd, "ui-responses.jsonl")), false);
  assert.equal(existsSync(path.join(plain.cwd, "ui-responses.jsonl")), false);
  await h.stop(); await h2.stop();
});

test("code_at: abort와 프로세스 종료는 진행 중인 handle의 signal을 중단함", async () => {
  let sig: AbortSignal | undefined;
  const spec = fakeSpec({ codeAt: { toolPath: "x", handle: (_a, s) => { sig = s; return new Promise(() => {}); } } });
  const h = await piAdapter.start(spec);
  await h.send(REQ('{"repo":"r1"}'), () => {});
  while (!sig) await sleep(10);
  assert.equal(sig.aborted, false);
  await h.abort();
  assert.equal(sig.aborted, true);
  sig = undefined;
  await h.send(REQ('{"repo":"r1"}'), () => {});
  while (!sig) await sleep(10);
  const s2: AbortSignal = sig;
  await h.stop();
  assert.equal(s2.aborted, true);
});

test("code_at: abort는 signal을 무시하는 handle에도 cancelled를 한 번 쓰고 곧 돌아옴, 늦은 결과는 버림", async () => {
  let done!: (s: string) => void, called = false;
  const spec = fakeSpec({ codeAt: { toolPath: "x", handle: () => { called = true; return new Promise<string>((r) => (done = r)); } } });
  const h: any = await piAdapter.start(spec);
  await h.send(REQ('{"repo":"r1"}'), () => {});
  while (!called) await sleep(10);
  assert.equal(h.codeCalls.size, 1);
  const t0 = Date.now();
  await h.abort();
  assert.ok(Date.now() - t0 < 3000);
  assert.equal(h.codeCalls.size, 0);
  done("late");
  await sleep(200);
  const r = await uiResponses(spec.cwd);
  assert.deepEqual(r.map((x) => [x.id, x.value]), [["u1", '{"ok":false,"error":"cancelled"}']]);
  await h.stop();
});

test("code_at: Error가 아닌 거절이나 문자열이 아닌 결과는 고정 문구", async () => {
  let n = 0;
  const spec = fakeSpec({ codeAt: { toolPath: "x", handle: async () => { if (n++ === 0) throw "secret path /x"; return 5 as any; } } });
  const h = await piAdapter.start(spec);
  await h.send(REQ('{"repo":"r1"}'), () => {});
  await h.send(REQ('{"repo":"r1"}'), () => {});
  const r = await uiResponses(spec.cwd, 2);
  assert.deepEqual(r.map((x) => x.value), Array(2).fill('{"ok":false,"error":"repository not available"}'));
  await h.stop();
});

test("code_pr: Error가 아닌 거절이나 문자열이 아닌 결과는 pull request not available", async () => {
  let n = 0;
  const spec = fakeSpec({ codeAt: { toolPath: "x", handle: async () => "at", handlePr: async () => { if (n++ === 0) throw "secret path /x"; return 5 as any; } } });
  const h = await piAdapter.start(spec);
  await h.send(REQ('{"repo":"r1","number":3}', { title: "agent-server:code_pr" }), () => {});
  await h.send(REQ('{"repo":"r1","number":3}', { title: "agent-server:code_pr" }), () => {});
  const r = await uiResponses(spec.cwd, 2);
  assert.deepEqual(r.map((x) => x.value), Array(2).fill('{"ok":false,"error":"pull request not available"}'));
  await h.stop();
});

test("code_pr: handlePr가 있을 때만 --tools에 code_pr과 환경 AGENT_CODE_PR=1", () => {
  const withPr = fakeSpec({ codeAt: { toolPath: "/x/code-tool.ts", handle: async () => "", handlePr: async () => "" } });
  const a = piArgs(withPr);
  assert.equal(a[a.indexOf("--tools") + 1], "read,grep,find,ls,code_at,code_pr");
  assert.equal(piEnv(withPr).AGENT_CODE_PR, "1");
  const plain = fakeSpec({ codeAt: { toolPath: "/x/code-tool.ts", handle: async () => "" } });
  assert.ok(!piArgs(plain).includes("code_pr"));
  assert.equal("AGENT_CODE_PR" in piEnv(plain), false);
  assert.equal("AGENT_CODE_PR" in piEnv(fakeSpec()), false);
});

test("code_pr 요청은 handlePr로 가고, handlePr가 없으면 unknown repository", async () => {
  const calls: any[] = [];
  const spec = fakeSpec({ codeAt: { toolPath: "x", handle: async () => "at", handlePr: async (a) => { calls.push(a); return "pr-text"; } } });
  const h = await piAdapter.start(spec);
  await h.send(REQ('{"repo":"r1","number":3}', { title: "agent-server:code_pr" }), () => {});
  await h.send(REQ('{"repo":"r1"}'), () => {});
  const r = await uiResponses(spec.cwd, 2);
  assert.deepEqual(calls, [{ repo: "r1", number: 3 }]);
  assert.deepEqual(r.map((x) => x.value), ['{"ok":true,"text":"pr-text"}', '{"ok":true,"text":"at"}']);
  await h.stop();
  const noPr = fakeSpec({ codeAt: { toolPath: "x", handle: async () => "at" } });
  const h2 = await piAdapter.start(noPr);
  await h2.send(REQ('{"repo":"r1","number":3}', { title: "agent-server:code_pr" }), () => {});
  assert.deepEqual((await uiResponses(noPr.cwd)).map((x) => x.value), ['{"ok":false,"error":"unknown repository"}']);
  await h2.stop();
});

test("run_script: runScript가 있으면 --tools에 run_script와 -e toolPath, 없으면 없다", () => {
  const spec = fakeSpec({ runScript: { toolPath: "/x/script-tool.ts", handle: async () => "" } });
  const a = piArgs(spec);
  assert.equal(a[a.indexOf("--tools") + 1], "read,grep,find,ls,run_script");
  assert.deepEqual(a.slice(-5), ["-e", spec.guardPath, "-e", "/x/script-tool.ts", "--no-skills"]);
  const both = piArgs(fakeSpec({ codeAt: { toolPath: "/x/code-tool.ts", handle: async () => "" }, runScript: { toolPath: "/x/script-tool.ts", handle: async () => "" } }));
  assert.equal(both[both.indexOf("--tools") + 1], "read,grep,find,ls,code_at,run_script");
  assert.ok(!piArgs(fakeSpec()).includes("run_script"));
});

test("run_script 요청은 runScript.handle로 가고, code_at 요청은 codeAt 없이는 답하지 않는다", async () => {
  const calls: any[] = [];
  let n = 0;
  const spec = fakeSpec({ runScript: { toolPath: "x", handle: async (a) => { calls.push(a); if (n++ === 1) throw "secret /path"; return "script-out"; } } });
  const h = await piAdapter.start(spec);
  const RS = (ph: string) => REQ(ph, { title: "agent-server:run_script" });
  await h.send(RS('{"bundle":"b1","file":"a.sh","args":["x"]}'), () => {});
  await h.send(RS('{"bundle":"b1","file":"a.sh"}'), () => {});
  await h.send(REQ('{"repo":"r1"}'), () => {});
  await sleep(300);
  const r = await uiResponses(spec.cwd, 2);
  assert.deepEqual(calls[0], { bundle: "b1", file: "a.sh", args: ["x"] });
  assert.deepEqual(r.map((x) => x.value), ['{"ok":true,"text":"script-out"}', '{"ok":false,"error":"script not available"}']);
  await h.stop();
});

test("구독 오류: 중계기의 401 낱말이 한국어 안내로 바뀌고, 다른 모델 오류는 그대로", async () => {
  const h = await piAdapter.start(fakeSpec());
  try {
    await assert.rejects(h.send("__sublogin__", () => {}), { message: "구독 로그인이 필요합니다. 관리자에게 알려 주세요." });
    await assert.rejects(h.send("__subexpired__", () => {}), { message: "구독 로그인 토큰이 만료됐습니다. 다시 보내 주세요." });
    await assert.rejects(h.send("__modelerror__", () => {}), { message: "model returned no answer" });
    assert.deepEqual(await h.models!(), []);
  } finally { await h.stop(); }
});

test("F6: only a process with subscription models gets NO_PROXY for the loopback relay; without them the environment is as before", () => {
  const spec = fakeSpec();
  const plain = piEnv(spec);
  assert.equal("NO_PROXY" in plain || "no_proxy" in plain, false);
  const sub = piEnv({ ...spec, profile: { ...spec.profile, subscriptionRefs: ["anthropic/claude-a"] } });
  assert.deepEqual(sub, { ...plain, NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1" });
});

test("delegate: delegate가 있으면 -e toolPath(자유 세션이라 --tools는 *), 없으면 인자가 그대로", () => {
  const spec = fakeSpec({ unconfined: true, delegate: { toolPath: "/x/delegate-tool.ts", handle: async () => "" } });
  const a = piArgs(spec);
  assert.equal(a[a.indexOf("--tools") + 1], "*");
  assert.deepEqual(a.slice(-3), ["-e", "/x/delegate-tool.ts", "--no-skills"]);
  const { delegate: _d, ...plain } = spec;
  assert.deepEqual(piArgs(plain), [...a.slice(0, -3), "--no-skills"]);
  assert.deepEqual(piEnv(spec), piEnv(plain));
});

test("delegate 요청은 delegate.handle로 가고, delegate가 없으면 답하지 않는다", async () => {
  const calls: any[] = [];
  const spec = fakeSpec({ delegate: { toolPath: "x", handle: async (a) => { calls.push(a); return "delegated"; } } });
  const h = await piAdapter.start(spec);
  await h.send(REQ('{"tasks":[{"title":"t","prompt":"p"}]}', { title: "agent-server:delegate" }), () => {});
  const r = await uiResponses(spec.cwd, 1);
  assert.deepEqual(calls, [{ tasks: [{ title: "t", prompt: "p" }] }]);
  assert.deepEqual(r.map((x) => x.value), ['{"ok":true,"text":"delegated"}']);
  await h.stop();
  const none = fakeSpec();
  const h2 = await piAdapter.start(none);
  await h2.send(REQ('{"tasks":[]}', { title: "agent-server:delegate" }), () => {});
  await sleep(300);
  assert.equal(existsSync(path.join(none.cwd, "ui-responses.jsonl")), false);
  await h2.stop();
});

test("ask_user: askUser가 있으면 --tools 끝에 ask_user와 -e toolPath(자유 세션은 *), 없으면 그대로", () => {
  const askUser = { toolPath: "/x/ask-tool.ts", handle: async () => "", offered: () => true };
  const a = piArgs(fakeSpec({ askUser }));
  assert.equal(a[a.indexOf("--tools") + 1], "read,grep,find,ls,ask_user");
  assert.deepEqual(a.slice(-5), ["-e", GUARD, "-e", "/x/ask-tool.ts", "--no-skills"]);
  const free = piArgs(fakeSpec({ unconfined: true, askUser }));
  assert.equal(free[free.indexOf("--tools") + 1], "*");
  assert.deepEqual(free.slice(-3), ["-e", "/x/ask-tool.ts", "--no-skills"]);
  assert.ok(!piArgs(fakeSpec()).includes("ask_user"));
});

test("ask_user: 카드 요청은 handle로 가고 handle이 낸 card 사건은 send의 사건으로, 답은 extension_ui_response로", async () => {
  const calls: any[] = [];
  const card: AgentEvent = { type: "card", id: "c1", state: "approved" };
  const spec = fakeSpec({ askUser: { toolPath: "x", offered: () => true, handle: async (a, _s, emit) => { calls.push(a); emit(card); return '{"outcome":"approved"}'; } } });
  const h = await piAdapter.start(spec);
  try {
    const events: AgentEvent[] = [];
    await h.send(REQ('{"kind":"approval","title":"t"}', { title: "agent-server:ask_user" }), (e) => events.push(e));
    assert.deepEqual(calls, [{ kind: "approval", title: "t" }]);
    assert.deepEqual(events.filter((e) => e.type === "card"), [card]);
    assert.ok(events.findIndex((e) => e.type === "card") < events.findIndex((e) => e.type === "done"));
    const [r] = await uiResponses(spec.cwd);
    assert.deepEqual(r, { type: "extension_ui_response", id: "u1", value: '{"ok":true,"text":"{\\"outcome\\":\\"approved\\"}"}' });
  } finally { await h.stop(); }
});

test("ask_user: 턴 물음은 offered가 참이면 on, 아니면 off; handle의 오류는 그 글, Error가 아니면 고정 문구", async () => {
  let offered = true, n = 0;
  const spec = fakeSpec({ askUser: { toolPath: "x", offered: () => offered, handle: async () => { if (n++ === 0) throw new Error("ask_user: kind must be \"question\" or \"approval\""); throw "secret"; } } });
  const h = await piAdapter.start(spec);
  try {
    const TURN = REQ("{}", { title: "agent-server:ask_user_turn" }), ASK = REQ("{}", { title: "agent-server:ask_user" });
    await h.send(TURN, () => {});
    offered = false;
    await h.send(TURN, () => {});
    await h.send(ASK, () => {});
    await h.send(ASK, () => {});
    const r = await uiResponses(spec.cwd, 4);
    assert.deepEqual(r.map((x) => x.value), ['{"ok":true,"text":"on"}', '{"ok":true,"text":"off"}',
      JSON.stringify({ ok: false, error: 'ask_user: kind must be "question" or "approval"' }), '{"ok":false,"error":"confirmation card not available"}']);
  } finally { await h.stop(); }
  // Without askUser neither title is answered.
  const plain = fakeSpec();
  const h2 = await piAdapter.start(plain);
  await h2.send(REQ("{}", { title: "agent-server:ask_user_turn" }), () => {});
  await sleep(300);
  assert.equal(existsSync(path.join(plain.cwd, "ui-responses.jsonl")), false);
  await h2.stop();
});

test("ask_user: abort는 기다리는 카드의 signal을 끊고 Pi에 cancelled를 답함", async () => {
  let sig: AbortSignal | undefined;
  const spec = fakeSpec({ askUser: { toolPath: "x", offered: () => true, handle: (_a, s) => { sig = s; return new Promise(() => {}); } } });
  const h = await piAdapter.start(spec);
  try {
    await h.send(REQ('{"kind":"question"}', { title: "agent-server:ask_user" }), () => {});
    while (!sig) await sleep(10);
    await h.abort();
    assert.equal(sig.aborted, true);
    assert.deepEqual((await uiResponses(spec.cwd)).map((x) => x.value), ['{"ok":false,"error":"cancelled"}']);
  } finally { await h.stop(); }
});

test("ask_user: Pi가 중단 전에 보냈지만 중단이 시작된 뒤에 읽힌 카드 요청은 카드를 열지 않고 cancelled", async () => {
  let asked = 0;
  const spec = fakeSpec({ askUser: { toolPath: "x", offered: () => true, handle: (_a, _s, emit) => { asked++; emit({ type: "card", id: "c1", state: "open" } as AgentEvent); return new Promise(() => {}); } } });
  const h = await piAdapter.start(spec);
  try {
    const events: AgentEvent[] = [];
    const run = h.send("__uiabort__" + JSON.stringify({ method: "input", title: "agent-server:ask_user", placeholder: '{"kind":"question"}' }), (e) => events.push(e));
    await h.abort(); // fake Pi reads the prompt first (written in order), then emits the request on reading abort
    await assert.rejects(run, { message: "run aborted" });
    assert.deepEqual((await uiResponses(spec.cwd)).map((x) => x.value), ['{"ok":false,"error":"cancelled"}']);
    assert.equal(asked, 0);
    assert.deepEqual(events.filter((e) => e.type === "card"), []);
  } finally { await h.stop(); }
});
