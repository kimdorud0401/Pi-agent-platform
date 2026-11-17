import { link, rename, unlink, writeFile } from "node:fs/promises";
import { readJson, writeJson } from "./json-file.ts";

export type Lease = { owner: string; addr: string; expiresAt: number };

const isErr = (e: unknown, code: string) => (e as { code?: string }).code === code;

// A lease is expired once `now()` reaches `expiresAt`.
const expired = (lease: Lease, t: number) => lease.expiresAt <= t;

// Exclusive create: at most one caller succeeds on a free path.
async function createExclusive(file: string, lease: Lease): Promise<boolean> {
  try {
    await writeFile(file, JSON.stringify(lease, null, 2), { flag: "wx" });
    return true;
  } catch (e) {
    if (isErr(e, "EEXIST")) return false;
    throw e;
  }
}

// Take over an expired lease. The rename is the only step that can succeed for one caller;
// the stale copy is checked afterwards because another server may have re-created the lease
// between our read and our rename. A wrongly moved lease is put back without overwriting.
async function takeOver(file: string, expected: Lease, owner: string, next: Lease): Promise<boolean> {
  const stale = `${file}.stale.${owner}`;
  try {
    await rename(file, stale);
  } catch (e) {
    if (isErr(e, "ENOENT")) return false;
    throw e;
  }
  const moved = await readJson<Lease>(stale).catch(() => null);
  if (!moved || moved.owner !== expected.owner || moved.expiresAt !== expected.expiresAt) {
    await link(stale, file).catch(() => {});
    await unlink(stale).catch(() => {});
    return false;
  }
  await unlink(stale).catch(() => {});
  return createExclusive(file, next);
}

export async function acquireLease(
  file: string,
  owner: string,
  addr: string,
  ttlMs = 30_000,
  now: () => number = Date.now,
): Promise<boolean> {
  const next = (): Lease => ({ owner, addr, expiresAt: now() + ttlMs });
  if (await createExclusive(file, next())) return true;

  // A corrupt or half-written file means another server is writing it: treat as held.
  let cur: Lease | null;
  try {
    cur = await readJson<Lease>(file);
  } catch {
    return false;
  }
  if (!cur) return createExclusive(file, next()); // released in the meantime

  const t = now();
  if (!expired(cur, t)) {
    if (cur.owner !== owner) return false;
    await writeJson(file, next());
    return true;
  }
  return takeOver(file, cur, owner, next());
}

export async function renewLease(
  file: string,
  owner: string,
  ttlMs = 30_000,
  now: () => number = Date.now,
): Promise<boolean> {
  let cur: Lease | null;
  try {
    cur = await readJson<Lease>(file);
  } catch {
    return false;
  }
  const t = now();
  if (!cur || cur.owner !== owner || expired(cur, t)) return false;
  await writeJson(file, { ...cur, expiresAt: t + ttlMs });
  return true;
}

export async function releaseLease(file: string, owner: string): Promise<void> {
  let cur: Lease | null;
  try {
    cur = await readJson<Lease>(file);
  } catch {
    return;
  }
  if (cur?.owner !== owner) return;
  await unlink(file).catch((e) => {
    if (!isErr(e, "ENOENT")) throw e;
  });
}

export async function readLease(file: string, now: () => number = Date.now): Promise<Lease | null> {
  let cur: Lease | null;
  try {
    cur = await readJson<Lease>(file);
  } catch {
    return null;
  }
  return cur && !expired(cur, now()) ? cur : null;
}
