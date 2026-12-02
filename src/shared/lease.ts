import { randomUUID } from "node:crypto";
import { access, link, readdir, unlink, writeFile } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { readJson, writeJson } from "./json-file.ts";

export type Lease = { owner: string; addr: string; expiresAt: number };

// The lease lives in generation files `<file>.<gen>` (gen = 1, 2, ...). The highest one is current.
// The exclusive link in createGeneration plus a re-list for the highest number elect one winner per number.
// A winner of n removes every generation <= n-2, so the two highest are never removed (n-1 may still be read). A lower number can
// reappear (a stalled acquirer, or a renew/release writing a pruned number) but is never the highest, so never current.
// shortcut: a reappeared low file stays until the next acquisition prunes it.
// shortcut: a highest generation corrupt for an external reason (disk/NFS fault) blocks acquisition
// until an operator removes it.
// shortcut: tmp files orphaned by a crash stay in the session folder and go away with it.

const PRUNE_MAX = 100;
const gen = (file: string, n: number) => `${file}.${n}`;
const expired = (l: Lease, t: number) => t >= l.expiresAt;
const valid = (l: any): l is Lease =>
  !!l && typeof l.owner === "string" && typeof l.addr === "string" && typeof l.expiresAt === "number";

// Atomic exclusive create: full content in a tmp file, then link (EEXIST if the number is taken).
export async function createGeneration(file: string, n: number, l: Lease): Promise<boolean> {
  const tmp = `${file}.tmp.${randomUUID()}`;
  try {
    await writeFile(tmp, JSON.stringify(l, null, 2));
    await link(tmp, gen(file, n));
    return true;
  } catch (e) {
    if ((e as { code?: string }).code === "EEXIST") return false;
    throw e;
  } finally {
    await unlink(tmp).catch(() => {});
  }
}

async function gens(file: string): Promise<number[]> {
  const re = new RegExp(`^${basename(file).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.(\\d+)$`);
  let names: string[];
  try {
    names = await readdir(dirname(file));
  } catch (e) {
    if ((e as { code?: string }).code === "ENOENT") return [];
    throw e;
  }
  return names.map((x) => Number(re.exec(x)?.[1] ?? 0)).filter(Boolean);
}
const highestGen = async (file: string) => Math.max(0, ...(await gens(file)));

type Current = { gen: number; lease: Lease | null | "corrupt" }; // null = no generation file

async function current(file: string): Promise<Current> {
  // The highest file can vanish between the listing and the read: two newer generations appeared and pruned it. Re-list.
  for (let i = 0; i < 5; i++) {
    const n = await highestGen(file);
    if (n === 0) return { gen: 0, lease: null };
    try {
      const l = await readJson<unknown>(gen(file, n));
      if (l === null) continue;
      return { gen: n, lease: valid(l) ? l : "corrupt" };
    } catch (e) {
      // Only unparsable content is corrupt. A read error (an NFS blip) is thrown: it says nothing about who holds the lease, and callers retry.
      if (e instanceof SyntaxError) return { gen: n, lease: "corrupt" };
      throw e;
    }
  }
  throw new Error(`lease generation files keep vanishing: ${file}`);
}

// After a successful create, a higher generation means we lost the race: report failure. The winner prunes right away, before the
// time guard below, so a slow sweep cannot push the first renew past expiry. Pruning is best-effort (Windows refuses an open file).
// Also give up if acquiring took >= ttl/3: with renew every ttl/3 the first renew must land before expiry.
async function created(file: string, n: number, l: Lease, t: number, ttlMs: number, now: () => number): Promise<boolean> {
  if (!(await createGeneration(file, n, l))) return false;
  // A winner of n read n-1 as the highest, and only a winner of n+1 or more prunes n-1 (and then we lose anyway). So a missing n-1 means n
  // was pruned and reused, and a stale directory listing may hide the higher files that would say so.
  if (n > 1) try { await access(gen(file, n - 1)); } catch (e) { if ((e as { code?: string }).code === "ENOENT") return false; throw e; }
  const g = await gens(file);
  if (Math.max(0, ...g) !== n) return false;
  // At most PRUNE_MAX per win, oldest first: the first win on a folder with thousands of old files must not stall the renew. The rest goes on later wins.
  await Promise.all(g.filter((x) => x <= n - 2).sort((a, b) => a - b).slice(0, PRUNE_MAX).map((x) => unlink(gen(file, x)).catch(() => {})));
  if (now() - t < ttlMs / 3) return true;
  await writeJson(gen(file, n), { ...l, expiresAt: 0 });
  return false;
}

export async function acquireLease(
  file: string,
  owner: string,
  addr: string,
  ttlMs = 30_000,
  now: () => number = Date.now,
): Promise<boolean> {
  // Take the time before reading: a stale read can then only look expired if the clock really passed it.
  const t = now();
  const next: Lease = { owner, addr, expiresAt: t + ttlMs };
  const cur = await current(file);
  if (cur.lease === null) return created(file, 1, next, t, ttlMs, now);
  if (cur.lease === "corrupt") return false;
  if (expired(cur.lease, t)) return created(file, cur.gen + 1, next, t, ttlMs, now);
  if (cur.lease.owner !== owner) return false;
  return renewLease(file, owner, ttlMs, now);
}

export async function renewLease(
  file: string,
  owner: string,
  ttlMs = 30_000,
  now: () => number = Date.now,
): Promise<boolean> {
  const cur = await current(file);
  const t = now();
  if (!cur.lease || cur.lease === "corrupt" || cur.lease.owner !== owner || expired(cur.lease, t)) return false;
  const own = gen(file, cur.gen);
  await writeJson(own, { ...cur.lease, expiresAt: t + ttlMs });
  // Both checks: n+1 is pruned once n+3 exists (only the listing sees that), and an NFS client can serve a stale listing while a lookup of
  // one name still reaches the server (only the n+1 lookup sees that). Only ENOENT means "not there"; any other error throws so renew does not succeed.
  const next = await access(gen(file, cur.gen + 1)).then(() => true, (e) => {
    if ((e as { code?: string }).code === "ENOENT") return false;
    throw e;
  });
  const successor = next || (await highestGen(file)) > cur.gen;
  // If we stalled past the old expiry while writing, someone may have taken over: give the lease up.
  if (successor || now() >= cur.lease.expiresAt) {
    if (!successor) await writeJson(own, { ...cur.lease, expiresAt: 0 });
    return false;
  }
  return true;
}

// Contract: callers stop renewing before they release; renew and release for one owner must not overlap.
export async function releaseLease(file: string, owner: string): Promise<void> {
  const cur = await current(file);
  if (!cur.lease || cur.lease === "corrupt" || cur.lease.owner !== owner) return;
  await writeJson(gen(file, cur.gen), { ...cur.lease, expiresAt: 0 });
}

export async function readLease(file: string, now: () => number = Date.now): Promise<Lease | null> {
  const cur = await current(file);
  return cur.lease && cur.lease !== "corrupt" && !expired(cur.lease, now()) ? cur.lease : null;
}
