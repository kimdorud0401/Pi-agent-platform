import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { readJson } from "../shared/json-file.ts";
import { readLease } from "../shared/lease.ts";
import type { paths } from "../shared/paths.ts";

const FRESH_MS = 30_000;

// The session's lease holder if there is one, else the least busy live server (ties by addr).
export async function pickServer(p: ReturnType<typeof paths>, profile: string, id: string | null, exclude: string[] = []): Promise<string | null> {
  if (id !== null) {
    const lease = await readLease(join(p.sessionDir(profile, id), "lease.json")).catch(() => null);
    if (lease && !exclude.includes(lease.addr)) return lease.addr;
  }
  let files: string[];
  try {
    files = await readdir(p.serversDir);
  } catch (e: any) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
  const now = Date.now();
  const all = await Promise.all(files.filter((f) => f.endsWith(".json")).map((f) => readJson<{ addr: string; active: number; updatedAt: string }>(join(p.serversDir, f)).catch(() => null)));
  const live = all.filter((s): s is NonNullable<typeof s> =>
    !!s && typeof s.addr === "string" && typeof s.active === "number" && now - Date.parse(s.updatedAt) <= FRESH_MS && !exclude.includes(s.addr));
  live.sort((a, b) => a.active - b.active || (a.addr < b.addr ? -1 : a.addr > b.addr ? 1 : 0));
  return live[0]?.addr ?? null;
}
