// Real-Pi contract test for confirmation cards (ask_user; needs env PI_CLI, npm run test:pi). A fake model, never a real provider.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { piAdapter } from "../../src/agent-server/pi-adapter.ts";
import { SessionManager } from "../../src/agent-server/session-manager.ts";
import { paths } from "../../src/shared/paths.ts";
import type { AgentEvent } from "../../src/shared/types.ts";
import { startFakeModel } from "../fixtures/fake-model.mjs";

const T = { skip: !process.env.PI_CLI, timeout: 60000 };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Card = Extract<AgentEvent, { type: "card" }>;

// One session of a real-Pi SessionManager over the fake model; its process stays up between turns (one process for every send).
async function withSession(body: (x: { m: SessionManager; id: string; model: Awaited<ReturnType<typeof startFakeModel>> }) => Promise<void>) {
  const model = await startFakeModel();
  const root = mkdtempSync(path.join(tmpdir(), "ask-pi-"));
  const p = paths(path.join(root, "nfs"), path.join(root, "logs"));
  mkdirSync(path.join(p.profileDir("p"), "agent"), { recursive: true });
  writeFileSync(path.join(p.profileDir("p"), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.8.0", model: "internal/fake", tools: ["read", "grep", "find", "ls"] }));
  writeFileSync(path.join(p.profileDir("p"), "agent", "models.json"), JSON.stringify({ providers: { internal: { baseUrl: model.baseUrl, api: "openai-completions", apiKey: "dummy", models: [{ id: "fake" }] } } }));
  const m = new SessionManager({ nfsRoot: path.join(root, "nfs"), logRoot: path.join(root, "logs"), serverId: "s", addr: "s:1", maxActive: 5, extraPathRoots: [], localRunDir: path.join(root, "local"),
    adapters: { pi: piAdapter }, cliPathFor: () => process.env.PI_CLI ?? "", leaseTtlMs: 5000, renewMs: 500 });
  await m.start();
  try { await body({ m, id: (await m.create({ profile: "p", owner: "u1" })).id, model }); } finally { await m.stop(); await model.close(); rmSync(root, { recursive: true, force: true }); }
}
const toolNames = (body: any): string[] => (body?.tools ?? []).map((t: any) => t.function?.name ?? t.name);
const toolResults = (body: any): string => JSON.stringify((body?.messages ?? []).filter((x: any) => x.role === "tool").map((x: any) => x.content));
async function openCard(events: AgentEvent[]): Promise<Card & { state: "open" }> {
  for (let i = 0; i < 500; i++) {
    const c = events.find((e): e is Card & { state: "open" } => e.type === "card" && e.state === "open");
    if (c) return c;
    await sleep(20);
  }
  throw new Error("no card opened");
}

test("실제 Pi: ask_user는 카드를 밝힌 턴의 모델 요청에만 있다(한 프로세스에서 켬, 끔, 다시 켬)", T, async () => {
  await withSession(async ({ m, id, model }) => {
    const seen: boolean[] = [];
    for (const cards of [true, false, true]) {
      await m.send("p", id, "hi", cards ? { cards } : {});
      seen.push(toolNames(model.lastBody()).includes("ask_user"));
    }
    assert.deepEqual(seen, [true, false, true]);
    assert.ok(toolNames(model.lastBody()).includes("read")); // the profile's own tools stay
  });
});

test("실제 Pi: 새 프로세스의 첫 턴이 카드를 밝히지 않으면 첫 모델 요청부터 ask_user도 그 규칙도 없다", T, async () => {
  await withSession(async ({ m, id, model }) => {
    await m.send("p", id, "hi");
    assert.equal(model.calls(), 1);
    assert.ok(!toolNames(model.lastBody()).includes("ask_user"), String(toolNames(model.lastBody())));
    assert.ok(!JSON.stringify(model.lastBody()).includes("ask_user"), "ask_user appears in the request body");
  });
});

test("실제 Pi: 답이 도구 결과로 모델에 가고, 기록에는 호출과 결과가 짝으로 남는다", T, async () => {
  await withSession(async ({ m, id, model }) => {
    const args = { kind: "question", questions: [{ question: "어느 브랜치?", options: ["main", "release/2.4"] }] };
    model.queueToolCall("ask_user", args);
    const events: AgentEvent[] = [];
    const run = m.send("p", id, "go", { cards: true, onEvent: (e) => events.push(e) });
    const open = await openCard(events);
    assert.deepEqual(m.pendingCard("p", id), open);
    // A live history read while the card waits: the call is there, its result is not yet.
    const live = (await m.history("p", id, false, true)) as any[];
    const liveCall = live.flatMap((x) => (x.role === "assistant" && Array.isArray(x.content) ? x.content : [])).find((c: any) => c.type === "toolCall" && c.name === "ask_user");
    assert.ok(liveCall, JSON.stringify(live));
    assert.equal(live.some((x) => x.role === "toolResult" && x.toolCallId === liveCall.id), false);
    m.answerCard("p", id, { id: open.id, answers: [{ picked: [1], text: "" }] });
    await run;
    const text = '{"outcome":"answered","answers":[{"question":"어느 브랜치?","selected":["release/2.4"],"text":""}]}';
    assert.ok(toolResults(model.lastBody()).includes(JSON.stringify(text).slice(1, -1)), toolResults(model.lastBody()));
    const order = events.filter((e) => e.type !== "text").map((e) => (e.type === "card" ? `card:${e.state}` : e.type === "tool_start" || e.type === "tool_end" ? `${e.type}:${e.name}` : e.type));
    assert.deepEqual(order, ["tool_start:ask_user", "card:open", "card:answered", "tool_end:ask_user", "done"]);
    const msgs = (await m.history("p", id)) as any[];
    const call = msgs.flatMap((x) => (x.role === "assistant" && Array.isArray(x.content) ? x.content : [])).find((c: any) => c.type === "toolCall" && c.name === "ask_user");
    assert.deepEqual(call.arguments, args);
    const res = msgs.find((x) => x.role === "toolResult" && x.toolCallId === call.id);
    assert.deepEqual([res.toolName, res.isError, res.content.map((c: any) => c.text).join("")], ["ask_user", false, text]);
  });
});

test("실제 Pi: 틀린 호출은 서버의 글로 오류 결과가 되고 카드는 열리지 않는다", T, async () => {
  await withSession(async ({ m, id, model }) => {
    model.queueToolCall("ask_user", { kind: "poll", questions: [] });
    const events: AgentEvent[] = [];
    await m.send("p", id, "go", { cards: true, onEvent: (e) => events.push(e) });
    assert.ok(toolResults(model.lastBody()).includes('ask_user: kind must be \\"question\\" or \\"approval\\"'), toolResults(model.lastBody()));
    assert.equal(events.some((e) => e.type === "card"), false);
    assert.deepEqual(events.filter((e) => e.type === "tool_end").map((e: any) => [e.name, e.ok]), [["ask_user", false]]);
  });
});

test("실제 Pi: 기다리는 중에 중단하면 카드는 cancelled, 기록의 결과는 오류 cancelled, 다음 턴은 돈다", T, async () => {
  await withSession(async ({ m, id, model }) => {
    model.queueToolCall("ask_user", { kind: "approval", title: "파일 12개를 지웁니다" });
    const events: AgentEvent[] = [];
    const run = m.send("p", id, "go", { cards: true, onEvent: (e) => events.push(e) });
    const open = await openCard(events);
    await m.abort("p", id);
    await assert.rejects(run, { message: "run aborted" });
    assert.ok(events.some((e) => e.type === "card" && e.id === open.id && e.state === "cancelled"), JSON.stringify(events));
    assert.equal(m.pendingCard("p", id), undefined);
    const msgs = (await m.history("p", id)) as any[];
    const res = msgs.find((x) => x.role === "toolResult" && x.toolName === "ask_user");
    assert.deepEqual([res.isError, res.content.map((c: any) => c.text).join("")], [true, "cancelled"]);
    assert.equal((await m.send("p", id, "again", { cards: true })).text.length > 0, true);
  });
});
