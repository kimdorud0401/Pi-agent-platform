import { appendFile, lstat, mkdir, open, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";

export type AuditEntry = { at: string; event: string; subject: string; method: string; route: string; status: number; target?: string; command?: string; profile?: string; id?: string; lot?: string; extraWrite?: string[]; free?: "1"; code?: string };

const NAME = /^(\d{4}-\d{2}-\d{2})-[A-Za-z0-9._-]{1,80}\.jsonl$/;
const READ_CAP = 16 * 1024 * 1024;
const cut = (s: string) => (s.length > 200 ? s.slice(0, 200) : s);
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const gone = (e: any) => { if (e?.code !== "ENOENT") throw e; }; // another gateway removed it first
// Events an unauthenticated request can cause: only these are capped, so a flood cannot silence admin lines.
const FLOODABLE = new Set(["login_failed", "lockout"]);

// Per-instance files: several gateways share NFS and one appended file could interleave lines.
export function createAudit<E extends object = AuditEntry>(dir: string, instance: string, opts: { now?: () => number; log?: (msg: string) => void; maxBytesPerDay?: number } = {}) {
  const now = opts.now ?? Date.now, log = opts.log ?? (() => {}), max = opts.maxBytesPerDay ?? 64 * 1024 * 1024;
  const inst = instance.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80) || "gw";
  // shortcut: per-process byte counter bounds a login flood; upgrade to a size check if several gateways share a host name.
  const written = new Map<string, number>();
  let chain: Promise<unknown> = Promise.resolve(), made = false, lastWarn = -Infinity;
  // Settles when the line is on disk (rejects when the write failed); null when the line was dropped by the flood cap.
  const put = (e: Omit<E, "at">): Promise<void> | null => {
      const t = now(), d = day(t);
      const clean: Record<string, unknown> = { at: new Date(t).toISOString() };
      for (const [k, v] of Object.entries(e)) if (v !== undefined) clean[k] = typeof v === "string" ? cut(v) : Array.isArray(v) ? v.map((x) => (typeof x === "string" ? cut(x) : x)) : v;
      const line = JSON.stringify(clean) + "\n";
      if (FLOODABLE.has((e as { event?: string }).event ?? "")) {
        const used = written.get(d) ?? 0;
        if (used === -1) return null;
        const n = used + Buffer.byteLength(line);
        if (n > max) { log(`audit: daily limit for login failures reached, further such lines for ${d} are dropped`); written.set(d, -1); return null; }
        written.set(d, n);
        for (const k of written.keys()) if (k < d) written.delete(k);
      }
      const w = chain.then(async () => {
        if (!made) { await mkdir(dir, { recursive: true }); made = true; }
        await appendFile(join(dir, `${d}-${inst}.jsonl`), line);
      });
      chain = w.catch((err) => { if (t - lastWarn >= 60_000) { lastWarn = t; log(`audit: write failed: ${err?.message ?? err}`); } });
      return w;
  };
  return {
    // Never fails the request it describes: a write error is only logged.
    record(e: Omit<E, "at">): void { put(e)?.catch(() => {}); },
    // For a line that is the request's whole purpose (feedback): rejects when it was not written.
    async write(e: Omit<E, "at">): Promise<void> { await put(e); },
    flush: () => chain.then(() => {}),
  };
}

const files = async (dir: string) => (await readdir(dir).catch((e) => { if (e?.code === "ENOENT") return []; throw e; })).flatMap((n) => { const m = NAME.exec(n); return m ? [{ n, date: m[1] }] : []; });

// Newest files first; the result is trimmed to `limit` after every file, so memory is O(limit + one file), not O(all lines).
export async function readAudit<E extends { at: string } = AuditEntry>(dir: string, q: { from: string; to: string; subject?: string; limit: number; readCap?: number; filter?: (e: E) => boolean }): Promise<{ entries: E[]; truncated: boolean }> {
  const cap = q.readCap ?? READ_CAP;
  let out: E[] = [];
  let truncated = false;
  const list = (await files(dir)).filter((f) => f.date >= q.from && f.date <= q.to).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.n < b.n ? -1 : 1));
  for (const f of list) {
    const file = join(dir, f.n);
    let text: string;
    try {
      if (!(await lstat(file)).isFile()) continue;
      const fh = await open(file, "r");
      try {
        const size = (await fh.stat()).size, start = Math.max(0, size - cap);
        const buf = Buffer.alloc(size - start);
        await fh.read(buf, 0, buf.length, start);
        text = buf.toString("utf8");
        if (start > 0) { truncated = true; text = text.slice(text.indexOf("\n") + 1); } // first line is partial
      } finally { await fh.close(); }
    } catch (e) { gone(e); continue; }
    const lines = text.split("\n");
    for (let i = lines.length - 1; i >= 0; i--) { // later line = newer on equal timestamps
      if (!lines[i]) continue;
      let e: E;
      try { e = JSON.parse(lines[i]); } catch { continue; }
      if (!e || typeof e.at !== "string") continue;
      const x = e as { subject?: string; target?: string };
      if (q.subject !== undefined && x.subject !== q.subject && x.target !== q.subject) continue;
      if (q.filter && !q.filter(e)) continue;
      out.push(e);
    }
    out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
    if (out.length > q.limit) { out = out.slice(0, q.limit); truncated = true; }
  }
  return { entries: out, truncated };
}

export async function pruneAudit(dir: string, now: number, keepDays = 90): Promise<string[]> {
  const all = await files(dir), removed: string[] = [];
  // A clock far ahead of the files must not delete everyone's history: also keep keepDays before the newest file.
  const newest = all.reduce((m, f) => (f.date > m ? f.date : m), "");
  const cutoff = newest ? [day(now - keepDays * 86_400_000), day(Date.parse(`${newest}T00:00:00Z`) - keepDays * 86_400_000)].sort()[0] : "";
  for (const f of all) {
    if (f.date >= cutoff) continue;
    const file = join(dir, f.n);
    try {
      if (!(await lstat(file)).isFile()) continue;
      await unlink(file); removed.push(f.n);
    } catch (e) { gone(e); }
  }
  return removed;
}
