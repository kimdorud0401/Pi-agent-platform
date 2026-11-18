import { join } from "node:path";
import { readJson } from "../shared/json-file.ts";
import type { paths } from "../shared/paths.ts";
import { listProfiles } from "../shared/profile.ts";

type Paths = ReturnType<typeof paths>;

// Reads every profile.json once; unreadable or invalid JSON profiles are skipped (they cannot be rewritten anyway) and returned in `skipped`.
// Only profiles with at least one string value in the field are listed in `uses`.
export async function profilesUsing(p: Paths, field: "modelRefs" | "skills" | "mcpServers"): Promise<{ uses: { profile: string; values: string[] }[]; skipped: string[] }> {
  const uses: { profile: string; values: string[] }[] = [], skipped: string[] = [];
  for (const profile of await listProfiles(p)) {
    const pj = await readJson<any>(join(p.profileDir(profile), "profile.json")).catch(() => undefined);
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
