import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readLease } from "../../src/shared/lease.ts";
import { LeaseHolder, type LeaseHolderOpts } from "../../src/shared/lease-holder.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean) { for (let i = 0; !cond() && i < 200; i++) await sleep(10); assert.ok(cond(), "timed out"); }

// A real lease file in a temp folder and a clock the test moves by hand (`step` > 0 ticks it on every read).
async function setup(over: Partial<LeaseHolderOpts> = {}) {
  const dir = await mkdtemp(join(tmpdir(), "lease-holder-test-"));
  const clk = { t: 0, step: 0 };
  const now = () => { const v = clk.t; clk.t += clk.step; return v; };
  const holder = new LeaseHolder({ owner: "A", ttlMs: 3000, renewMs: 20, now, ...over }); // margin = 1000
  const file = join(dir, "lease.json");
  const owner = async () => (await readLease(file, () => 0))?.owner ?? null; // the clock is at 0 in these tests
  return { holder, file, clk, owner, done: async () => { holder.stop(); await rm(dir, { recursive: true, force: true }); } };
}

test("last-OK starts from the time before acquire", async () => {
  const { holder, file, clk, done } = await setup({ ttlMs: 30_000 }); // margin 5000
  try {
    clk.step = 100; // acquire reads the clock several times: t0 = 0, later reads are larger
    const l = await holder.acquire(file, "a:1", () => {});
    assert.ok(l);
    clk.step = 0;
    clk.t = 24_950;
    assert.equal(l.fresh(), true);
    clk.t = 25_050; // fresh only if the start were taken after the acquire call
    assert.equal(l.fresh(), false);
  } finally { await done(); }
});

test("someone else's lease: acquire returns null", async () => {
  const a = await setup(), b = new LeaseHolder({ owner: "B", ttlMs: 3000, renewMs: 20, now: () => 0 });
  try {
    assert.ok(await a.holder.acquire(a.file, "a:1", () => {}));
    assert.equal(await b.acquire(a.file, "b:1", () => {}), null);
  } finally { await a.done(); }
});

test("a false renew calls onLost once and release then does nothing", async () => {
  let lostCalls = 0, renews = 0;
  const { holder, file, owner, done } = await setup({ renew: async () => { renews++; return false; } });
  try {
    const l = await holder.acquire(file, "a:1", () => lostCalls++);
    holder.start();
    await until(() => lostCalls > 0);
    await sleep(100); // more ticks must not call again or renew again
    assert.equal(lostCalls, 1);
    assert.equal(renews, 1);
    assert.equal(l!.lost, true);
    assert.equal(l!.fresh(), false);
    await l!.release();
    assert.equal(await owner(), "A"); // never released
  } finally { await done(); }
});

test("a throwing renew is no loss; the fence declares loss at ttl - margin", async () => {
  let lostCalls = 0, renews = 0;
  const { holder, file, clk, done } = await setup({ renew: async () => { renews++; throw new Error("nfs blip"); } });
  try {
    const l = await holder.acquire(file, "a:1", () => lostCalls++);
    holder.start();
    clk.t = 1999;
    await until(() => renews >= 3); // retried every tick
    assert.equal(lostCalls, 0);
    assert.equal(l!.lost, false);
    clk.t = 2000; // ttl 3000 - margin 1000
    await until(() => lostCalls > 0);
    await sleep(100);
    assert.equal(lostCalls, 1);
    assert.equal(l!.lost, true);
  } finally { await done(); }
});

test("fresh() turns false at ttl - margin", async () => {
  const { holder, file, clk, done } = await setup();
  try {
    const l = await holder.acquire(file, "a:1", () => {});
    clk.t = 1999;
    assert.equal(l!.fresh(), true);
    clk.t = 2000;
    assert.equal(l!.fresh(), false);
  } finally { await done(); }
});

test("a successful renew moves last-OK to the time before the call", async () => {
  let renews = 0;
  const { holder, file, clk, done } = await setup({ renew: async () => { renews++; return true; } });
  try {
    const l = await holder.acquire(file, "a:1", () => {});
    holder.start();
    clk.t = 1500;
    await until(() => renews >= 1);
    await sleep(30);
    clk.t = 3400; // 1900 after the renew: fresh; 3400 after the acquire: not
    assert.equal(l!.fresh(), true);
  } finally { await done(); }
});

test("release waits for a renew in flight and does not overlap it", async () => {
  let calls = 0, ends = 0;
  let gate!: () => void;
  const { holder, file, owner, done } = await setup({ renew: () => { calls++; return new Promise<boolean>((r) => { gate = () => { ends++; r(true); }; }); } });
  try {
    const l = await holder.acquire(file, "a:1", () => {});
    holder.start();
    await until(() => calls === 1);
    let released = false;
    const p = l!.release().then(() => { released = true; });
    await sleep(100);
    assert.equal(released, false);
    assert.equal(await owner(), "A"); // still held while the renew runs
    gate();
    await p;
    assert.equal(ends, 1);
    assert.equal(await owner(), null);
    assert.equal(calls, 1); // no second renew after the release began
  } finally { await done(); }
});

test("a renew hung longer than ttl: release does not release", async () => {
  const { holder, file, owner, done } = await setup({ ttlMs: 300, renew: () => new Promise<boolean>(() => {}) });
  try {
    const l = await holder.acquire(file, "a:1", () => {});
    holder.start();
    await sleep(60);
    const t = Date.now();
    await l!.release();
    assert.ok(Date.now() - t >= 250, "waited about one ttl");
    assert.equal(await owner(), "A"); // it just expires
  } finally { await done(); }
});

test("stopRenewing stops renew calls and keeps the lease", async () => {
  let renews = 0;
  const { holder, file, owner, done } = await setup({ renew: async () => { renews++; return true; } });
  try {
    const l = await holder.acquire(file, "a:1", () => {});
    holder.start();
    await until(() => renews >= 2);
    assert.equal(await l!.stopRenewing(), true);
    const n = renews;
    await sleep(100);
    assert.equal(renews, n);
    assert.equal(l!.fresh(), false);
    assert.equal(await owner(), "A");
  } finally { await done(); }
});

test("a lost lease: release does not wait for the hung renew", async () => {
  let lostCalls = 0, renews = 0;
  const { holder, file, clk, owner, done } = await setup({ renew: () => { renews++; return new Promise<boolean>(() => {}); } });
  try {
    const l = await holder.acquire(file, "a:1", () => lostCalls++);
    holder.start();
    await until(() => renews === 1);
    clk.t = 2000; // the fence trips while the renew hangs
    await until(() => lostCalls === 1);
    const t = Date.now();
    await l!.release();
    assert.ok(Date.now() - t < 1000, "did not wait for ttl");
    assert.equal(await owner(), "A");
  } finally { await done(); }
});

test("release waits for a renew in flight and that renew answers false: lost once, never released", async () => {
  let lostCalls = 0, answer!: (v: boolean) => void;
  const { holder, file, owner, done } = await setup({ renew: () => new Promise<boolean>((r) => { answer = r; }) });
  try {
    const l = await holder.acquire(file, "a:1", () => lostCalls++);
    holder.start();
    await until(() => !!answer);
    const p = l!.release();
    await sleep(50);
    answer(false);
    await p;
    assert.equal(lostCalls, 1);
    assert.equal(l!.lost, true);
    assert.equal(await owner(), "A"); // the re-check after the wait kept release from expiring it
  } finally { await done(); }
});
