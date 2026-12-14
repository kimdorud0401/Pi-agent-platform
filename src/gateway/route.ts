import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { readJson } from "../shared/json-file.ts";
import { readLease } from "../shared/lease.ts";
import type { paths } from "../shared/paths.ts";

const FRESH_MS = 30_000;
export const STALE_MAX_MS = 24 * 3600_000; // older files are leftovers, not outages

// Every registered agent server file (servers/<id>.json, rewritten by each agent server), fresh or not.
// draining: the server is being stopped and takes no new sessions; clockSkewMs: its clock minus the storage clock.
export type ServerInfo = { addr: string; active: number; updatedAt: string; draining?: boolean; clockSkewMs?: number; skillLibraryError?: string };
export async function listServers(p: ReturnType<typeof paths>): Promise<ServerInfo[]> {
  let files: string[];
  try {
    files = await readdir(p.serversDir);
  } catch (e: any) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
  const all = await Promise.all(files.filter((f) => f.endsWith(".json")).map((f) => readJson<ServerInfo>(join(p.serversDir, f)).catch(() => null)));
  return all.filter((s): s is NonNullable<typeof s> => !!s && typeof s.addr === "string" && typeof s.active === "number");
}

// Registered agent servers whose file is fresh.
export async function liveServers(p: ReturnType<typeof paths>): Promise<ServerInfo[]> {
  const now = Date.now();
  return (await listServers(p)).filter((s) => now - Date.parse(s.updatedAt) <= FRESH_MS);
}

// The session's lease holder if it is a live registered server (a draining one too: it finishes what it holds), else the least busy
// live server that is not draining (ties by addr).
export async function pickServer(p: ReturnType<typeof paths>, profile: string, id: string | null, exclude: string[] = []): Promise<string | null> {
  const live = await liveServers(p);
  if (id !== null) {
    const lease = await readLease(join(p.sessionDir(profile, id), "lease.json")).catch(() => null);
    if (lease && !exclude.includes(lease.addr) && live.some((s) => s.addr === lease.addr)) return lease.addr;
  }
  const candidates = live.filter((s) => !exclude.includes(s.addr) && s.draining !== true);
  candidates.sort((a, b) => a.active - b.active || (a.addr < b.addr ? -1 : a.addr > b.addr ? 1 : 0));
  return candidates[0]?.addr ?? null;
}
