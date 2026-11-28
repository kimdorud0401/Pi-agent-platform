import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { buildAgentServer } from "../../src/agent-server/http.ts";
import { piAdapter } from "../../src/agent-server/pi-adapter.ts";
import { NotFoundError, SessionManager } from "../../src/agent-server/session-manager.ts";
import { paths } from "../../src/shared/paths.ts";

const FAKE_PI = path.resolve(import.meta.dirname, "../fixtures/fake-pi.mjs");
const TOKEN = "t";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const root = mkdtempSync(path.join(tmpdir(), "running-test-"));
const p = paths(path.join(root, "nfs"), path.join(root, "logs"));
mkdirSync(path.join(p.profileDir("p1"), "agent"), { recursive: true });
writeFileSync(path.join(p.profileDir("p1"), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1", model: "internal/fake" }));
// Resolves when the hanging turn reaches the agent.
let hangReached!: () => void;
const hangAtAgent = new Promise<void>((r) => (hangReached = r));
// Test hooks: every message that reaches the agent, a callback per message, and a hook awaited before a process starts.
const sent: string[] = [];
let onSent: ((msg: string) => void) | undefined;
let beforeStart: (() => Promise<void>) | undefined;
const adapter = { start: async (s: any) => {
  await beforeStart?.();
  const h = await piAdapter.start(s), send = h.send.bind(h);
  h.send = (msg, cb) => { sent.push(msg); onSent?.(msg); if (msg === "__hang__") hangReached(); return send(msg, cb); };
  return h;
} };
const signal = () => { let fire!: () => void; const p = new Promise<void>((r) => (fire = r)); return { p, fire }; };
const nextMacrotask = () => new Promise<void>((r) => setImmediate(r));
// Wraps m.get (the meta read of a send) for one test: hook(n) runs before the n-th read.
async function withMetaRead<T>(hook: (n: number) => Promise<void>, body: () => Promise<T>): Promise<T> {
  const orig = m.get.bind(m);
  let n = 0;
  m.get = async (pr: string, i: string) => { await hook(++n); return orig(pr, i); };
  try { return await body(); } finally { m.get = orig; }
}
const m = new SessionManager({
  nfsRoot: path.join(root, "nfs"), logRoot: path.join(root, "logs"), serverId: "s1", addr: "s1:1", maxActive: 5, extraPathRoots: [], localRunDir: path.join(root, "local"),
  adapters: { pi: adapter }, cliPathFor: () => FAKE_PI, leaseTtlMs: 3000, renewMs: 300,
});
const app = buildAgentServer(m, TOKEN);
after(async () => { await app.close(); await m.stop(); rmSync(root, { recursive: true, force: true }); });
const get = async (id: string) => (await app.inject({ method: "GET", url: `/internal/sessions/p1/${id}`, headers: { "x-internal-token": TOKEN } })).json();

test("running: 턴 동안만 true, 프로세스가 살아 있어도 끝나면 false, 줄 선 전송까지 센다", async () => {
  await m.start();
  const { id } = await m.create({ profile: "p1", owner: "u" });
  assert.equal((await get(id)).running, false);
  assert.equal(m.activeCount, 0); // asking takes no lease and starts no process
  await m.send("p1", id, "hi");
  assert.equal(m.activeCount, 1); // the process stays up after the turn
  assert.equal(m.running("p1", id), false);
  assert.equal((await get(id)).running, false);

  const hang = m.send("p1", id, "__hang__");
  await hangAtAgent;
  const queued = m.send("p1", id, "next"); // waits behind the hanging turn
  await sleep(200);
  assert.equal(m.running("p1", id), true);
  const s = await get(id);
  assert.equal(s.running, true);
  assert.equal(s.id, id); // still the meta fields
  await m.abort("p1", id);
  await hang.catch(() => {});
  assert.equal(m.running("p1", id), true); // the queued send still counts
  await queued;
  assert.equal(m.running("p1", id), false);
  await m.send("p1", "missing", "x").catch(() => {}); // a failed send leaves no count behind
  assert.equal(m.running("p1", "missing"), false);
});

test("순서: 첫 메시지의 세션 정보 읽기가 늦어도 받은 순서대로 에이전트에 닿는다", async () => {
  const { id } = await m.create({ profile: "p1", owner: "u" });
  await m.send("p1", id, "warm"); // the process is up and the session held
  sent.length = 0;
  const firstReading = signal(), secondRead = signal(), secondAtAgent = signal(), firstLetGo = signal();
  onSent = (msg) => { if (msg === "second") secondAtAgent.fire(); };
  try {
    const rs = await withMetaRead(async (n) => {
      if (n === 2) secondRead.fire();
      if (n !== 1) return;
      firstReading.fire();
      // A send that reads before it queues reads the second meta at once: then hold the first until the second reached the agent.
      // A send that queues first never reads the second meta while the first is current, so the first goes on.
      if (await Promise.race([secondRead.p.then(() => true), firstLetGo.p.then(() => false)])) await secondAtAgent.p;
    }, async () => {
      const a = m.send("p1", id, "first");
      await firstReading.p;
      const b = m.send("p1", id, "second");
      await nextMacrotask();
      firstLetGo.fire();
      return Promise.all([a, b]);
    });
    assert.deepEqual(sent, ["first", "second"]);
    assert.deepEqual(rs.map((r) => r.text), ["echo: first", "echo: second"]);
  } finally { onSent = undefined; }
});

test("순서: 줄 선 뒤 읽기에서 난 404는 그 메시지에만 가고, 뒤에 줄 선 메시지는 돈다", async () => {
  const { id } = await m.create({ profile: "p1", owner: "u" });
  await m.send("p1", id, "warm");
  const firstReading = signal(), go = signal();
  await withMetaRead(async (n) => {
    if (n !== 1) return;
    firstReading.fire();
    await go.p;
    throw new NotFoundError(`session "${id}" not found`);
  }, async () => {
    const a = m.send("p1", id, "first");
    a.catch(() => {});
    await firstReading.p;
    const b = m.send("p1", id, "second");
    await nextMacrotask();
    go.fire();
    await assert.rejects(a, (e: any) => e.statusCode === 404);
    assert.equal((await b).text, "echo: second");
  });
  assert.equal(m.running("p1", id), false);
});

test("순서: 줄 선 뒤 읽은 프로파일이 나쁘면 422, 고친 뒤 메시지는 그대로 돈다", async () => {
  const { id } = await m.create({ profile: "p1", owner: "u" });
  await m.send("p1", id, "warm");
  const file = path.join(p.profileDir("p1"), "profile.json"), good = readFileSync(file, "utf8");
  writeFileSync(file, "{bad");
  try {
    await assert.rejects(m.send("p1", id, "x"), (e: any) => e.statusCode === 422);
  } finally { writeFileSync(file, good); }
  assert.equal((await m.send("p1", id, "y")).text, "echo: y");
});
