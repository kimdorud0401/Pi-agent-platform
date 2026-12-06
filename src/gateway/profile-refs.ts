import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { withLock } from "../shared/json-file.ts";
import type { paths } from "../shared/paths.ts";

type Paths = ReturnType<typeof paths>;

// Reads every profile.json once; unreadable or invalid JSON profiles are skipped (they cannot be rewritten anyway) and returned in `skipped`.
// Only a folder whose profile.json is missing (ENOENT) is not a profile: any other read error (EACCES, EIO on a share) is skipped, so a
// delete that checks `skipped` refuses rather than missing a user. Only profiles with at least one string value in the field are listed in `uses`.
export async function profilesUsing(p: Paths, field: "modelRefs" | "skills" | "mcpServers" | "extensions"): Promise<{ uses: { profile: string; values: string[] }[]; skipped: string[] }> {
  const uses: { profile: string; values: string[] }[] = [], skipped: string[] = [];
  const entries = await readdir(p.profilesRoot, { withFileTypes: true }).catch((e) => { if (e?.code !== "ENOENT") throw e; return []; });
  for (const profile of entries.filter((e) => e.isDirectory()).map((e) => e.name).sort()) {
    let text: string;
    try { text = await readFile(join(p.profileDir(profile), "profile.json"), "utf8"); } catch (e: any) { if (e?.code !== "ENOENT") skipped.push(profile); continue; }
    let pj: any;
    try { pj = JSON.parse(text); } catch { pj = undefined; }
    if (!pj || typeof pj !== "object" || Array.isArray(pj)) { skipped.push(profile); continue; }
    const values = Array.isArray(pj[field]) ? pj[field].filter((v: unknown): v is string => typeof v === "string") : [];
    if (values.length) uses.push({ profile, values });
  }
  return { uses, skipped };
}

// Applies fn to each profile in order; never throws: collects failures.
export async function fanOut(names: string[], fn: (profile: string) => Promise<void>): Promise<{ rewritten: string[]; failed: { profile: string; error: string }[] }> {
  const rewritten: string[] = [], failed: { profile: string; error: string }[] = [];
  for (const profile of names) {
    try { await fn(profile); rewritten.push(profile); } catch (e: any) { failed.push({ profile, error: String(e?.message ?? e).slice(0, 300) }); }
  }
  return { rewritten, failed };
}

// One lock per profile for profile.json, agent/settings.json, agent/models.json and agent/mcp.json: keyed by profile.json so no lock folder appears inside the agent/ that Pi reads.
// Take it once, at the outermost point of a route handler: withLock queues per key, so locking the same profile again inside never finishes.
// A profile deleted meanwhile answers 404 (as dirOf does) instead of getting its folder back from the lock's mkdir.
export async function profileLock<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  let entered = false;
  try { return await withLock(join(dir, "profile.json"), () => { entered = true; return fn(); }, { noMkdir: true }); } catch (e: any) {
    if (!entered && e?.code === "ENOENT") throw Object.assign(new Error(`profile "${basename(dir)}" not found`), { statusCode: 404 });
    throw e;
  }
}
