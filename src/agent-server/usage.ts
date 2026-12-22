import { appendFile, lstat, mkdir, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";

export type UsageLine = { at: string; profile: string; sessionId: string; subject: string; inputTokens: number; outputTokens: number; cost: number; contextPct: number | null;
  prompts?: string; // the platform's fixed prompt texts the turn ran on, with their versions (promptTag): "lot@1;material@1;tools@1"; absent when none
  model?: string; // provider/id that wrote the turn's last message
  system?: string; platform?: number; // chat turns: hash of the profile's system prompt (system-prompt.ts), PLATFORM_PROMPTS
  startedAt?: string; // chat turns: a message of this session stamped between startedAt and at belongs to this turn
  failed?: true; // the turn cost tokens but gave no answer
  screen?: true; // sent from a login screen, where a person can rate the answer
};

const NAME = /^(\d{4}-\d{2})-[A-Za-z0-9._-]{1,120}\.jsonl$/;
const made = new Set<string>();
const month = (ms: number) => new Date(ms).toISOString().slice(0, 7);

// Per-server monthly files: several agent servers append on NFS and one shared file could interleave lines. Throws; the caller logs and continues.
export async function appendUsage(usageDir: string, serverId: string, line: UsageLine): Promise<void> {
  const id = serverId.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120) || "agent";
  const write = async () => {
    if (!made.has(usageDir)) { await mkdir(usageDir, { recursive: true, mode: 0o750 }); made.add(usageDir); }
    await appendFile(join(usageDir, `${line.at.slice(0, 7)}-${id}.jsonl`), JSON.stringify(line) + "\n");
  };
  try { await write(); } catch (e: any) {
    if (e?.code !== "ENOENT" || !made.delete(usageDir)) throw e;
    await write(); // the folder was removed after our first write: create it again
  }
}

// Deletes monthly files whose month ended more than keepDays ago. Like the audit pruner, a clock far ahead also keeps keepDays before the newest file.
export async function pruneUsage(usageDir: string, now: number, keepDays = 400): Promise<string[]> {
  const names = await readdir(usageDir).catch((e) => { if (e?.code === "ENOENT") return [] as string[]; throw e; });
  const all = names.flatMap((n) => { const m = NAME.exec(n); return m ? [{ n, m: m[1] }] : []; });
  const newest = all.reduce((x, f) => (f.m > x ? f.m : x), "");
  if (!newest) return [];
  const newestEnd = Date.UTC(Number(newest.slice(0, 4)), Number(newest.slice(5, 7)), 0); // last day of the newest file's month
  const cutoff = [month(now - keepDays * 86_400_000), month(newestEnd - keepDays * 86_400_000)].sort()[0];
  const removed: string[] = [];
  for (const f of all) {
    if (f.m >= cutoff) continue;
    const file = join(usageDir, f.n);
    try {
      if (!(await lstat(file)).isFile()) continue;
      await unlink(file);
      removed.push(f.n);
    } catch (e: any) { if (e?.code !== "ENOENT") throw e; } // another agent server removed it first
  }
  return removed;
}
