import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { StartSpec } from "../../src/agent-server/adapter.ts";
import { AgentStartError, ModelError, _stats, piAdapter, piArgs, piEnv } from "../../src/agent-server/pi-adapter.ts";
import type { Profile } from "../../src/shared/profile.ts";
import type { AgentEvent } from "../../src/shared/types.ts";
import { startFakeModel } from "../fixtures/fake-model.mjs";

const FAKE_PI = path.resolve("test/fixtures/fake-pi.mjs");
const GUARD = path.resolve("src/agent-server/path-guard.ts");
const tmp = () => mkdtempSync(path.join(tmpdir(), "pi-adapter-"));

const profile = (agentDir: string, model = "internal/m"): Profile => ({
  name: "p", agent: "pi", runtimeVersion: "1.5.2", model, tools: ["read", "grep", "find", "ls"], isolation: "account",
  allowShellWithoutContainer: false, attachLotSummary: true, piContextFiles: true, piMcp: true, piExtensions: true, mcpTools: [], idleTimeoutSec: 600, agentDir,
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
    "--tools", "read,grep,find,ls", "--model", "internal/m", "--no-approve", "-e", spec.guardPath]);
  assert.deepEqual(piArgs(spec, ["--fork", "f"]).slice(-2), ["--fork", "f"]);
});

test("piArgs: 플래그 false면 --no-context-files/--no-extensions/--no-mcp, 순서 고정", () => {
  const spec = fakeSpec();
  spec.profile = { ...spec.profile, piContextFiles: false, piMcp: false, piExtensions: false, mcpTools: ["codemode"] };
  assert.deepEqual(piArgs(spec).slice(10), ["--no-approve", "--no-context-files", "--no-extensions", "--no-mcp", "-e", spec.guardPath]);
  assert.equal(piArgs(spec)[7], "read,grep,find,ls");
});

test("piArgs: 확장 끔 + MCP 켬이면 -e builtin:mcp, codemode가 있으면 -e builtin:codemode, --no-mcp 없음", () => {
  const spec = fakeSpec();
  spec.profile = { ...spec.profile, piExtensions: false, piMcp: true, mcpTools: ["codemode", "tool_search", "mcp__a__*"] };
  const a = piArgs(spec);
  assert.deepEqual(a.slice(10), ["--no-approve", "--no-extensions", "-e", "builtin:mcp", "-e", "builtin:codemode", "-e", "builtin:tool-search", "-e", spec.guardPath]);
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
  assert.deepEqual(piArgs(spec).slice(10), ["--no-approve", "--no-extensions", "-e", "builtin:mcp", "-e", "builtin:tool-search", "-e", spec.guardPath]);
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
  const allowed = new Set(["PI_CODING_AGENT_DIR", "PI_OFFLINE", "PI_SKIP_VERSION_CHECK", "PI_TELEMETRY", "PATH", "AGENT_ALLOWED_ROOTS", "SystemRoot", "USERPROFILE", "TEMP", "TMP"]);
  assert.deepEqual(Object.keys(env).filter((k) => !allowed.has(k)), []);
  assert.equal(piEnv({ ...spec, writeRoots: ["/w1", "/w2"] }).AGENT_WRITE_ROOTS, ["/w1", "/w2"].join(path.delimiter));
  assert.equal(piEnv({ ...spec, writeRoots: [] }).AGENT_WRITE_ROOTS, path.delimiter); // 빈 목록도 넘긴다(가드가 모두 거부)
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
    assert.deepEqual(ev.filter((e) => e.type.startsWith("tool_")), [{ type: "tool_start", name: "read" }, { type: "tool_end", name: "read", ok: true }]);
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

test("start는 get_state 실패 시 거부", async () => {
  await assert.rejects(piAdapter.start(fakeSpec({ sessionId: "failstate" })), (e: any) => e instanceof AgentStartError && e.statusCode === 502 && e.message === "agent failed to start" && /bad model/.test(e.internalDetail));
});

test("start·fork는 cliPath가 없으면 502 AgentStartError, 경로는 메시지에 없음", async () => {
  const missing = path.join(tmp(), "no", "cli.js");
  const ok = (e: any) => e instanceof AgentStartError && e.statusCode === 502 && e.message === "agent failed to start" && e.internalDetail.length > 0;
  await assert.rejects(piAdapter.start(mkSpec(missing)), ok);
  await assert.rejects(piAdapter.fork({ ...mkSpec(missing), sourceFile: "x" }), ok);
});

test("프로세스가 요청 중 죽으면 send 거부, onExit 호출", async () => {
  const h = await piAdapter.start(fakeSpec());
  const exited = new Promise<void>((r) => h.onExit(r));
  await assert.rejects(h.send("__crash__", () => {}));
  await exited;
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

test("fork는 복사본 폴더에 새 파일을 만들고 원본을 바꾸지 않음", async () => {
  const base = fakeSpec();
  const h = await piAdapter.start(base);
  await h.send("one", () => {});
  await h.stop();
  const baseFile = path.join(base.sessionDir, jsonl(base.sessionDir)[0]);
  const before = sha(baseFile);
  const copyDir = path.join(base.cwd, "copy");
  await piAdapter.fork({ ...base, sessionDir: copyDir, sessionId: "c1", sourceFile: baseFile });
  assert.equal(sha(baseFile), before);
  assert.equal(jsonl(base.sessionDir).length, 1);
  assert.equal(jsonl(copyDir).length, 1);
  assert.ok(jsonl(copyDir)[0].endsWith("_c1.jsonl"));
});

test("fork는 get_state 실패 시 거부", async () => {
  await assert.rejects(piAdapter.fork({ ...fakeSpec({ sessionId: "failstate" }), sourceFile: "nope" }), (e: any) => e instanceof AgentStartError && /bad model/.test(e.internalDetail));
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

test("실제 Pi: fork한 복사본을 같은 ID로 다시 열면 원본 이력이 들어 있음", { skip, timeout: 30000 }, async () => {
  const m = await startFakeModel();
  const spec = await realSpec(m);
  try {
    const a = await piAdapter.start(spec);
    await a.send("hello", () => {});
    await a.stop();
    const baseFile = path.join(spec.sessionDir, jsonl(spec.sessionDir)[0]);
    const copy = { ...spec, sessionDir: path.join(spec.cwd, "copy"), sessionId: "copy-1" };
    await piAdapter.fork({ ...copy, sourceFile: baseFile });
    assert.equal(jsonl(copy.sessionDir).length, 1);
    const c = await piAdapter.start(copy);
    try { assert.equal((await c.history()).length, 2); } finally { await c.stop(); }
  } finally { await m.close(); }
});

test("실제 Pi: 세 플래그를 끈 프로파일로 대화하고 fork한 복사본에 이력이 있음", { skip, timeout: 30000 }, async () => {
  const m = await startFakeModel();
  const base = await realSpec(m);
  const spec = { ...base, profile: { ...base.profile, piContextFiles: false, piMcp: false, piExtensions: false } };
  try {
    const a = await piAdapter.start(spec);
    assert.ok((await a.send("hello", () => {})).length > 0);
    await a.stop();
    const baseFile = path.join(spec.sessionDir, jsonl(spec.sessionDir)[0]);
    const copy = { ...spec, sessionDir: path.join(spec.cwd, "copy"), sessionId: "copy-2" };
    await piAdapter.fork({ ...copy, sourceFile: baseFile });
    assert.equal(jsonl(copy.sessionDir).length, 1);
    const c = await piAdapter.start(copy);
    try { assert.equal((await c.history()).length, 2); } finally { await c.stop(); }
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
    assert.deepEqual(await h.usage!(), { inputTokens: 100, outputTokens: 10, cost: 0.001, contextPct: 12.3 });
    assert.deepEqual(await h.usage!(), { inputTokens: 0, outputTokens: 0, cost: 0, contextPct: 12.3 }); // nothing since the last call
    await h.send("two", () => {});
    await h.send("three", () => {});
    assert.equal((await h.usage!())!.inputTokens, 200);
  } finally { await h.stop(); }
  h = await piAdapter.start(spec); // respawn: the 3 inherited turns are in the start baseline
  try {
    await h.send("four", () => {});
    assert.deepEqual(await h.usage!(), { inputTokens: 100, outputTokens: 10, cost: 0.001, contextPct: 12.3 });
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
  const want = { inputTokens: 10, outputTokens: 10, cost: 0.00012 }; // fake-model reports 10/10 per answer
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
    assert.deepEqual(await h.usage!(), { inputTokens: 100, outputTokens: 10, cost: 0.001, contextPct: 12.3 });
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
    assert.ok(Date.now() - t0 < 5000);
  } finally { _stats.ms = old; await h.stop(); }
});
