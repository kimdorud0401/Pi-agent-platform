import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export async function readJson<T>(file: string): Promise<T | null> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (e: any) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
  return JSON.parse(text) as T;
}

// The registries the admin screen writes (code-repos.json, review-repos.json) have library.json's size limit.
export const REGISTRY_MAX_BYTES = 1 << 20;
// A registry file read the way library.json is: a missing one is an empty list, one over the limit is refused unread.
export async function readRegistry(file: string, label: string): Promise<string> {
  const missing = (e: any) => { if (e?.code === "ENOENT") return null; throw e; };
  const st = await stat(file).catch(missing);
  if (st && st.size > REGISTRY_MAX_BYTES) throw new Error(`${label}: file is larger than 1 MiB`);
  return (st && (await readFile(file, "utf8").catch(missing))) ?? "[]";
}

export async function writeJson(file: string, value: unknown, mode?: number): Promise<void> {
  await writeText(file, JSON.stringify(value, null, 2), mode); // a stringify error rejects, as before
}

// Temp file in the same folder so rename is atomic; unique name because several servers share NFS. The rename replaces a link at `file`
// instead of writing through it. mode: the temp file is created with it, so the content is never readable by others for an instant.
export async function writeText(file: string, text: string, mode?: number): Promise<void> {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, text, mode === undefined ? undefined : { mode });
    // Windows refuses to replace a file that a reader has open at that instant (EPERM/EACCES/EBUSY); readers close within ms, so retry up to 10 times (11 attempts, at most 550 ms).
    for (let i = 0; ; i++) {
      try { await rename(tmp, file); break; } catch (e: any) {
        if (process.platform !== "win32" || i >= 10 || !["EPERM", "EACCES", "EBUSY"].includes(e?.code)) throw e;
        await new Promise((r) => setTimeout(r, 10 * (i + 1)));
      }
    }
  } catch (e) {
    await unlink(tmp).catch(() => {});
    throw e;
  }
}

// One read-modify-write of `file` at a time: chained inside this process, a lock folder (`<file>.lock`, mkdir is atomic on NFS) across servers.
// A lock older than staleMs is a crashed holder's and is removed; a holder that keeps it past waitMs makes the caller fail with 503.
// shortcut: two servers removing the same stale lock at one instant can both take it (needs a crash first); a wrong clock by more than
// staleMs frees a live lock. Move the store to a database if either matters.
const chains = new Map<string, Promise<unknown>>();
// noMkdir: the folder must already exist (ENOENT from the lock's mkdir then reaches the caller), so a deleted folder is not brought back.
export function withLock<T>(file: string, fn: () => Promise<T>, opts: { waitMs?: number; staleMs?: number; noMkdir?: boolean } = {}): Promise<T> {
  const waitMs = opts.waitMs ?? 5000, staleMs = opts.staleMs ?? 30_000, lock = `${file}.lock`;
  const run = async () => {
    if (!opts.noMkdir) await mkdir(dirname(file), { recursive: true });
    for (const t0 = Date.now(); ; ) {
      try { await mkdir(lock); break; } catch (e: any) {
        // Windows answers EPERM while the folder is being removed.
        if (e?.code !== "EEXIST" && !(process.platform === "win32" && e?.code === "EPERM")) throw e;
        const st = await stat(lock).catch(() => null);
        if (st && Date.now() - st.mtimeMs > staleMs) { await rmdir(lock).catch(() => {}); continue; }
        if (Date.now() - t0 > waitMs) throw Object.assign(new Error("store is busy, try again"), { statusCode: 503 });
        await new Promise((r) => setTimeout(r, 20 + Math.random() * 40));
      }
    }
    try { return await fn(); } finally { await rmdir(lock).catch(() => {}); }
  };
  const p = (chains.get(file) ?? Promise.resolve()).then(run, run);
  const tail = p.catch(() => {}).finally(() => { if (chains.get(file) === tail) chains.delete(file); });
  chains.set(file, tail);
  return p;
}
