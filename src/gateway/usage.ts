import { lstat, open, readdir } from "node:fs/promises";
import { join } from "node:path";

// Reads the agent servers' usage files (<YYYY-MM>-<serverId>.jsonl, written by src/agent-server/usage.ts).
export type UsageRow = { key: string; turns: number; inputTokens: number; outputTokens: number; cost: number };

export const NAME = /^(\d{4}-\d{2})-[A-Za-z0-9._-]{1,120}\.jsonl$/;
export const READ_CAP = 64 * 1024 * 1024;
const MAX_KEYS = 5000;
const OTHER = "(기타)";
export const num =(x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : 0);

// Every line of the UTC days from..to, file by file; true when a file was larger than cap (only its tail is read).
export async function eachUsage(dir: string, from: string, to: string, fn: (line: any) => void, cap = READ_CAP): Promise<boolean> {
  const names = await readdir(dir).catch((e) => { if (e?.code === "ENOENT") return [] as string[]; throw e; });
  let truncated = false;
  for (const n of names) {
    const m = NAME.exec(n);
    if (!m || m[1] < from.slice(0, 7) || m[1] > to.slice(0, 7)) continue;
    const file = join(dir, n);
    let text: string;
    try {
      if (!(await lstat(file)).isFile()) continue;
      const fh = await open(file, "r");
      try {
        const size = (await fh.stat()).size, start = Math.max(0, size - cap);
        // shortcut: whole tail in memory (up to 64 MiB + decoded copies per file and request); stream with readline if files get that big.
        const buf = Buffer.alloc(size - start);
        await fh.read(buf, 0, buf.length, start);
        text = buf.toString("utf8");
        if (start > 0) { truncated = true; text = text.slice(text.indexOf("\n") + 1); } // first line is partial
      } finally { await fh.close(); }
    } catch (e: any) { if (e?.code === "ENOENT") continue; throw e; } // pruned meanwhile
    for (const l of text.split("\n")) {
      if (!l) continue;
      let e: any;
      try { e = JSON.parse(l); } catch { continue; }
      if (!e || typeof e.at !== "string") continue;
      const d = e.at.slice(0, 10);
      if (d < from || d > to) continue;
      fn(e);
    }
  }
  return truncated;
}

export async function readUsage(dir: string, q: { from: string; to: string; groupBy: "profile" | "subject" | "day"; readCap?: number }): Promise<{ rows: UsageRow[]; total: Omit<UsageRow, "key">; truncated: boolean }> {
  const rows = new Map<string, UsageRow>();
  let full = false;
  const cut = await eachUsage(dir, q.from, q.to, (e) => {
    let key = q.groupBy === "day" ? e.at.slice(0, 10) : typeof e[q.groupBy] === "string" && e[q.groupBy] ? e[q.groupBy] : "-";
    let r = rows.get(key);
    if (!r && rows.size >= MAX_KEYS) { full = true; key = OTHER; r = rows.get(key); }
    if (!r) rows.set(key, (r = { key, turns: 0, inputTokens: 0, outputTokens: 0, cost: 0 }));
    r.turns++;
    r.inputTokens += num(e.inputTokens);
    r.outputTokens += num(e.outputTokens);
    r.cost += num(e.cost);
  }, q.readCap);
  const truncated = cut || full;
  const round = (c: number) => Math.round(c * 1e6) / 1e6;
  const list = [...rows.values()].sort((a, b) => (q.groupBy === "day" ? (a.key < b.key ? -1 : 1) : b.cost - a.cost || b.inputTokens - a.inputTokens));
  const total = list.reduce((t, r) => ({ turns: t.turns + r.turns, inputTokens: t.inputTokens + r.inputTokens, outputTokens: t.outputTokens + r.outputTokens, cost: t.cost + r.cost }), { turns: 0, inputTokens: 0, outputTokens: 0, cost: 0 });
  return { rows: list.map((r) => ({ ...r, cost: round(r.cost) })), total: { ...total, cost: round(total.cost) }, truncated };
}
