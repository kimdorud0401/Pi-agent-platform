// Real-Pi contract test for the delegate tool (needs env PI_CLI, or tools/pi-runtime via npm run test:pi). Fake models only; nothing leaves 127.0.0.1.
import "../fixtures/subscription/offline.mjs";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { StartSpec } from "../../src/agent-server/adapter.ts";
import { piAdapter } from "../../src/agent-server/pi-adapter.ts";
import { SessionManager } from "../../src/agent-server/session-manager.ts";
import { createRelay } from "../../src/agent-server/subscription-relay.ts";
import { loadCatalog } from "../../src/gateway/subscription-pi.ts";
import { paths } from "../../src/shared/paths.ts";
import { encodeHandoff, LOGIN_REQUIRED, SUB_USER_TEXT } from "../../src/shared/subscription.ts";
import { startFakeModel } from "../fixtures/fake-model.mjs";
import { startFakeProvider } from "../fixtures/subscription/fake-provider.mjs";

const cli = process.env.PI_CLI;
const T = { skip: !cli, timeout: 120_000 };
const ORCH = { maxParallel: 4, maxChildren: 20, taskTimeoutSec: 300 };
const root = mkdtempSync(path.join(tmpdir(), "orch-pi-"));
const guardLog = path.join(root, "guard.log");
process.env.GUARD_LOG = guardLog;
after(() => {
  const blocked = existsSync(guardLog) ? readFileSync(guardLog, "utf8") : "";
  rmSync(root, { recursive: true, force: true });
  assert.equal(blocked, "", "a connection left 127.0.0.1");
});

function mkManager(dir: string, profile: object, models: object, extra: object = {}, onStart?: (s: StartSpec) => void) {
  const nfs = path.join(dir, "nfs"), logs = path.join(dir, "logs");
  const p = paths(nfs, logs);
  mkdirSync(path.join(p.profileDir("p"), "agent"), { recursive: true });
  writeFileSync(path.join(p.profileDir("p"), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.5.2", free: true, orchestrate: true, ...profile }));
  writeFileSync(path.join(p.profileDir("p"), "agent", "models.json"), JSON.stringify(models));
  const specs: StartSpec[] = [];
  const m = new SessionManager({
    nfsRoot: nfs, logRoot: logs, serverId: "s", addr: "s:1", maxActive: 10, extraPathRoots: [], localRunDir: path.join(dir, "local"), allowFreeProfiles: true, orchestration: ORCH,
    adapters: { pi: { start: async (s) => { specs.push(s); onStart?.(s); return piAdapter.start(s); } } }, cliPathFor: () => cli ?? "", leaseTtlMs: 5000, renewMs: 500, ...extra,
  });
  return { m, specs };
}

test("실제 Pi: 자유 프로파일 세션에 delegate가 보이고, 태스크 둘이 자식 세션 둘이 되어 답이 도구 결과로 돌아오며, 자식에게는 delegate가 없다", T, async () => {
  const model = await startFakeModel();
  const { m } = mkManager(path.join(root, "a"), { model: "internal/fake" }, { providers: { internal: { baseUrl: model.baseUrl, api: "openai-completions", apiKey: "dummy", models: [{ id: "fake" }] } } });
  await m.start();
  try {
    const s = await m.create({ profile: "p", owner: "u1" });
    // The parent's first model call asks for delegate; every later call (children, then the parent with the tool result) gets plain text.
    model.queueToolCall("delegate", { tasks: [{ title: "하나", prompt: "TASK-ONE do it" }, { title: "둘", prompt: "TASK-TWO do it" }] });
    const answer = await m.send("p", s.id, "split the work");
    const bodies = model.bodies() as any[];
    const names = (b: any) => (b.tools ?? []).map((t: any) => t.function?.name ?? t.name) as string[];
    assert.ok(names(bodies[0]).includes("delegate"), String(names(bodies[0])));
    const children = (await m.list("p")).filter((x) => x.parent === s.id);
    assert.deepEqual(children.map((c) => c.task).sort(), ["둘", "하나"]);
    for (const k of ["TASK-ONE", "TASK-TWO"]) {
      const b = bodies.find((x) => JSON.stringify(x.messages).includes(k) && !JSON.stringify(x.messages).includes("split the work"));
      assert.ok(b, `${k} reached the model as a child's prompt`);
      assert.ok(!names(b).includes("delegate"), `a child has no delegate: ${names(b)}`);
    }
    const last = bodies.at(-1);
    const toolResult = JSON.stringify((last.messages ?? []).filter((x: any) => x.role === "tool").map((x: any) => x.content));
    for (const c of children) assert.ok(toolResult.includes(c.id), toolResult);
    assert.equal((toolResult.match(/\\"state\\":\\"done\\"/g) ?? []).length, 2, toolResult); // the tool result is JSON without indentation
    assert.match(answer.text, /from the fake model/);
    assert.deepEqual((await m.tasks("p", s.id)).map((t) => t.state), ["done", "done"]);
  } finally { await m.stop(); await model.close(); }
});

test("실제 Pi: 부모 세션을 멈추면(세션 중단) 도는 자식 둘도 멈추고 stopped로 남는다", T, async () => {
  const model = await startFakeModel();
  let parentId = "";
  // A child's start puts the model in hang mode before that child's first call, so both children hang and the parent waits on them.
  const { m } = mkManager(path.join(root, "c"), { model: "internal/fake" }, { providers: { internal: { baseUrl: model.baseUrl, api: "openai-completions", apiKey: "dummy", models: [{ id: "fake" }] } } }, {},
    (s) => { if (s.sessionId !== parentId) model.setMode("hang"); });
  await m.start();
  try {
    const s = await m.create({ profile: "p", owner: "u1" });
    parentId = s.id;
    model.queueToolCall("delegate", { tasks: [{ title: "a", prompt: "TASK-A" }, { title: "b", prompt: "TASK-B" }] });
    const run = m.send("p", s.id, "split");
    run.catch(() => {});
    for (const end = Date.now() + 30_000; model.calls() < 3; await new Promise((r) => setTimeout(r, 50))) if (Date.now() > end) throw new Error("the children never called the model");
    await m.abort("p", s.id);
    await assert.rejects(run, { message: "run aborted" });
    for (const end = Date.now() + 15_000; !(await m.tasks("p", s.id)).every((t) => t.state === "stopped"); await new Promise((r) => setTimeout(r, 50))) {
      if (Date.now() > end) assert.fail(JSON.stringify(await m.tasks("p", s.id)));
    }
    for (const t of await m.tasks("p", s.id)) assert.equal(m.running("p", t.session!), false);
  } finally { await m.stop(); await model.close(); }
});

test("실제 Pi(구독 모델): 자식은 서버가 쥔 토큰으로 중계기를 지나고, 토큰이 없으면 로그인 안내로 failed", T, async () => {
  const fake = await startFakeProvider();
  const relay = createRelay({ upstreams: { anthropic: `${fake.url}/api.anthropic.com/v1/messages?beta=true`, "openai-codex": `${fake.url}/chatgpt.com/backend-api/codex/responses` } });
  const runtimeDir = cli!.slice(0, cli!.indexOf("node_modules"));
  const anth = (await loadCatalog(runtimeDir, "anthropic"))![0]!;
  const { m, specs } = mkManager(path.join(root, "b"), { model: `anthropic/${anth.id}`, subscriptionRefs: [`anthropic/${anth.id}`] }, { providers: { anthropic: { models: [{ id: anth.id }] } } }, { relay });
  try {
    await m.start();
    const s = await m.create({ profile: "p", owner: "u1" });
    await m.history("p", s.id); // starts the parent's process: its spec carries the delegate handle
    const delegate = specs.find((x) => x.sessionId === s.id)!.delegate!.handle;
    const run = async () => JSON.parse(await delegate({ tasks: [{ title: "t", prompt: "ping" }] }, new AbortController().signal)).tasks[0];
    // No hand-off reached this server yet: the child is told to log in, like any session.
    const off = await run();
    assert.deepEqual([off.state, off.text], ["failed", SUB_USER_TEXT[LOGIN_REQUIRED]]);
    // A user message of the parent hands the token over (the gateway sends it with every message); the child's own turn has no hand-off of its own.
    const REAL = "sk-ant-oat01-REAL-SECRET-ORCH";
    relay.accept(encodeHandoff({ anthropic: { rev: 1, access: REAL, expires: Date.now() + 3_600_000 } })!);
    const on = await run();
    assert.deepEqual([on.state, on.text], ["done", "pong"]);
    assert.equal(fake.seen.filter((x) => x.url.includes("/v1/messages")).at(-1)?.headers.authorization, `Bearer ${REAL}`);
  } finally {
    await m.stop();
    await relay.close();
    fake.close();
  }
});
