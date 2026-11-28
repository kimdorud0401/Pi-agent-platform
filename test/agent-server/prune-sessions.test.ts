import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { piAdapter } from "../../src/agent-server/pi-adapter.ts";
import { SessionManager } from "../../src/agent-server/session-manager.ts";
import { acquireLease } from "../../src/shared/lease.ts";
import { paths } from "../../src/shared/paths.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const FAKE_PI = path.resolve(import.meta.dirname, "../fixtures/fake-pi.mjs");
const DAY = 86_400_000;
const managers: SessionManager[] = [];
const dirs: string[] = [];
after(async () => {
  await Promise.all(managers.map((m) => m.stop().catch(() => {})));
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

async function setup() {
  const root = mkdtempSync(path.join(tmpdir(), "prune-sessions-"));
  dirs.push(root);
  const nfsRoot = path.join(root, "nfs"), logRoot = path.join(root, "logs");
  const p = paths(nfsRoot, logRoot);
  mkdirSync(path.join(p.profileDir("p1"), "agent"), { recursive: true });
  writeFileSync(path.join(p.profileDir("p1"), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.5.2", model: "internal/fake", idleTimeoutSec: 600 }));
  const m = new SessionManager({ scriptRoot: "/no-scripts", nfsRoot, logRoot, serverId: "s1", addr: "s1:1", maxActive: 50, extraPathRoots: [], localRunDir: path.join(root, "local"), adapters: { pi: piAdapter }, cliPathFor: () => FAKE_PI, leaseTtlMs: 3000, renewMs: 300 });
  managers.push(m);
  await m.start();
  // lastUsedAt null: folder without meta.json; "": meta without lastUsedAt
  const mk = (id: string, lastUsedAt: string | null) => {
    const dir = p.sessionDir("p1", id);
    mkdirSync(dir, { recursive: true });
    if (lastUsedAt !== null) writeFileSync(path.join(dir, "meta.json"), JSON.stringify({ id, profile: "p1", owner: "u", filesDir: "pi", createdAt: "2020-01-01T00:00:00.000Z", ...(lastUsedAt ? { lastUsedAt } : {}) }));
    return dir;
  };
  return { m, mk };
}

test("오래된 것만 지우고, meta 없음·lastUsedAt 없음은 둔다", async () => {
  const { m, mk } = await setup();
  const now = Date.now();
  const old = mk("old", new Date(now - 100 * DAY).toISOString()), fresh = mk("fresh", new Date(now - 1 * DAY).toISOString());
  const noMeta = mk("nometa", null), noUsed = mk("noused", "");
  assert.equal(await m.pruneSessions(90, now), 1);
  assert.equal(existsSync(old), false);
  for (const d of [fresh, noMeta, noUsed]) assert.equal(existsSync(d), true);
});

test("앞선 시계는 전부 지우지 못한다", async () => {
  const { m, mk } = await setup();
  const now = Date.now();
  const a = mk("a", new Date(now - 5 * DAY).toISOString()), b = mk("b", new Date(now - 1 * DAY).toISOString());
  assert.equal(await m.pruneSessions(90, now + 365 * DAY), 0); // clock a year ahead: cutoff = newest - 90 days
  assert.equal(existsSync(a) && existsSync(b), true);
});

test("쓰는 중인 세션과 다른 서버가 쥔 세션은 건너뛴다", async () => {
  const { m, mk } = await setup();
  const now = Date.now(), at = new Date(now - 200 * DAY).toISOString();
  const fresh = mk("fresh", new Date(now).toISOString()), busy = mk("busy", at), other = mk("other", at), gone = mk("gone", at);
  assert.equal(await acquireLease(path.join(other, "lease.json"), "s2", "s2:1", 60_000), true);
  const turn = m.send("p1", "busy", "__slowtext__"); // held while the turn runs
  await sleep(300);
  assert.equal(await m.pruneSessions(90, now), 1);
  assert.equal(existsSync(gone), false);
  assert.equal(existsSync(other) && existsSync(busy) && existsSync(fresh), true);
  await turn.catch(() => {});
});
