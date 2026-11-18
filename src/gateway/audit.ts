import { appendFile, lstat, mkdir, open, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";

export type AuditEntry = { at: string; event: string; subject: string; method: string; route: string; status: number; target?: string; profile?: string; id?: string; lot?: string };

const NAME = /^(\d{4}-\d{2}-\d{2})-[A-Za-z0-9._-]{1,80}\.jsonl$/;
const READ_CAP = 16 * 1024 * 1024;
const cut = (s: string) => (s.length > 200 ? s.slice(0, 200) : s);
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

// Per-instance files: several gateways share NFS and one appended file could interleave lines.
export function createAudit(dir: string, instance: string, opts: { now?: () => number; log?: (msg: string) => void; maxBytesPerDay?: number } = {}) {
  const now = opts.now ?? Date.now, log = opts.log ?? (() => {}), max = opts.maxBytesPerDay ?? 64 * 1024 * 1024;
  const inst = instance.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80) || "gw";
  // shortcut: per-process byte counter bounds a login flood; upgrade to a size check if several gateways share a host name.
  const written = new Map<string, number>();
  let chain: Promise<unknown> = Promise.resolve(), made = false;
  return {
    record(e: Omit<AuditEntry, "at">): void {
      const t = now(), d = day(t);
      const clean: Record<string, unknown> = { at: new Date(t).toISOString() };
      for (const [k, v] of Object.entries(e)) if (v !== undefined) clean[k] = typeof v === "string" ? cut(v) : v;
      const line = JSON.stringify(clean) + "\n";
      const used = written.get(d) ?? 0;
      if (used === -1) return;
      const n = used + Buffer.byteLength(line);
      if (n > max) { log(`audit: daily limit reached, further lines for ${d} are dropped`); written.set(d, -1); return; }
      written.set(d, n);
      for (const k of written.keys()) if (k < d) written.delete(k);
      chain = chain.then(async () => {
        if (!made) { await mkdir(dir, { recursive: true }); made = true; }
        await appendFile(join(dir, `${d}-${inst}.jsonl`), line);
      }).catch((err) => log(`audit: write failed: ${err?.message ?? err}`));
    },
    flush: () => chain.then(() => {}),
  };
}

const files = async (dir: string) => (await readdir(dir).catch((e) => { if (e?.code === "ENOENT") return []; throw e; })).flatMap((n) => { const m = NAME.exec(n); return m ? [{ n, date: m[1] }] : []; });

export async function readAudit(dir: string, q: { from: string; to: string; subject?: string; limit: number }): Promise<{ entries: AuditEntry[]; truncated: boolean }> {
  const out: AuditEntry[] = [];
  let truncated = false;
  for (const f of await files(dir)) {
    if (f.date < q.from || f.date > q.to) continue;
    const file = join(dir, f.n);
    if (!(await lstat(file)).isFile()) continue;
    const fh = await open(file, "r");
    try {
      const size = (await fh.stat()).size, start = Math.max(0, size - READ_CAP);
      const buf = Buffer.alloc(size - start);
      await fh.read(buf, 0, buf.length, start);
      let text = buf.toString("utf8");
      if (start > 0) { truncated = true; text = text.slice(text.indexOf("\n") + 1); } // first line is partial
      for (const l of text.split("\n")) {
        if (!l) continue;
        let e: AuditEntry;
        try { e = JSON.parse(l); } catch { continue; }
        if (!e || typeof e.at !== "string") continue;
        if (q.subject !== undefined && e.subject !== q.subject && e.target !== q.subject) continue;
        out.push(e);
      }
    } finally { await fh.close(); }
  }
  out.reverse(); // equal timestamps: the later line is newer
  out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  if (out.length > q.limit) { out.length = q.limit; truncated = true; }
  return { entries: out, truncated };
}

export async function pruneAudit(dir: string, now: number, keepDays = 90): Promise<string[]> {
  const cutoff = day(now - keepDays * 86_400_000), removed: string[] = [];
  for (const f of await files(dir)) {
    if (f.date >= cutoff) continue;
    const file = join(dir, f.n);
    if (!(await lstat(file)).isFile()) continue;
    await unlink(file); removed.push(f.n);
  }
  return removed;
}
