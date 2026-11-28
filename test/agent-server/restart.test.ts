import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { piAdapter } from "../../src/agent-server/pi-adapter.ts";
import { SessionManager } from "../../src/agent-server/session-manager.ts";
import { paths } from "../../src/shared/paths.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const FAKE_PI = path.resolve(import.meta.dirname, "../fixtures/fake-pi.mjs");
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const managers: SessionManager[] = [];
const dirs: string[] = [];
after(async () => {
  await Promise.all(managers.map((m) => m.stop().catch(() => {})));
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

async function setup() {
  const root = mkdtempSync(path.join(tmpdir(), "restart-test-"));
  dirs.push(root);
  const nfsRoot = path.join(root, "nfs"), logRoot = path.join(root, "logs");
  const p = paths(nfsRoot, logRoot);
  for (const n of ["p1", "p2"]) {
    mkdirSync(path.join(p.profileDir(n), "agent"), { recursive: true });
    writeFileSync(path.join(p.profileDir(n), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.5.2", model: "internal/fake", idleTimeoutSec: 600 }));
  }
  const pids: number[] = [], bySession = new Map<string, number>();
  const adapter = { start: async (s: any) => { const h = await piAdapter.start(s); pids.push((h as any).pid); bySession.set(s.sessionId, (h as any).pid); return h; } };
  const m = new SessionManager({ scriptRoot: "/no-scripts", nfsRoot, logRoot, serverId: "s1", addr: "s1:1", maxActive: 50, extraPathRoots: [], localRunDir: path.join(root, "local"), adapters: { pi: adapter }, cliPathFor: () => FAKE_PI, leaseTtlMs: 3000, renewMs: 300 });
  managers.push(m);
  await m.start();
  return { m, pids, bySession };
}

test("유휴 프로세스만 내리고, 턴 중은 busy, 다른 프로파일은 그대로", async () => {
  const { m, pids, bySession } = await setup();
  const [a, b, c] = await Promise.all([m.create({ profile: "p1", owner: "u" }), m.create({ profile: "p1", owner: "u" }), m.create({ profile: "p2", owner: "u" })]);
  await Promise.all([m.send("p1", a.id, "hi"), m.send("p1", b.id, "hi"), m.send("p2", c.id, "hi")]);
  assert.equal(m.activeCount, 3);
  const slow = m.send("p1", b.id, "__slowtext__"); // b is mid-turn
  await sleep(300);
  assert.deepEqual(m.restartProfile("p1"), { restarted: 1, busy: 1 });
  assert.deepEqual(m.restartProfile("nope"), { restarted: 0, busy: 0 });
  // A request racing the drop waits for it and gets a fresh process.
  const old = bySession.get(a.id)!, before = pids.length;
  assert.equal((await m.send("p1", a.id, "again")).text, "echo: again");
  assert.equal(pids.length, before + 1);
  assert.equal(alive(old), false); // a's old process is gone
  assert.equal(alive(bySession.get(c.id)!), true); // other profile untouched
  assert.equal((await slow).text, "echo: __slowtext__"); // the busy turn was not cut
});
