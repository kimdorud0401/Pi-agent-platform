import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { buildAgentServer } from "../../src/agent-server/http.ts";
import { piAdapter } from "../../src/agent-server/pi-adapter.ts";
import { SessionManager } from "../../src/agent-server/session-manager.ts";
import { paths } from "../../src/shared/paths.ts";

const FAKE_PI = path.resolve(import.meta.dirname, "../fixtures/fake-pi.mjs");
const TOKEN = "t";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const root = mkdtempSync(path.join(tmpdir(), "running-test-"));
const p = paths(path.join(root, "nfs"), path.join(root, "logs"));
mkdirSync(path.join(p.profileDir("p1"), "agent"), { recursive: true });
writeFileSync(path.join(p.profileDir("p1"), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1", model: "internal/fake" }));
// Resolves when the hanging turn reaches the agent: each send reads meta before it queues, so two sends may queue in either order.
let hangReached!: () => void;
const hangAtAgent = new Promise<void>((r) => (hangReached = r));
const adapter = { start: async (s: any) => {
  const h = await piAdapter.start(s), send = h.send.bind(h);
  h.send = (msg, cb) => { if (msg === "__hang__") hangReached(); return send(msg, cb); };
  return h;
} };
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
