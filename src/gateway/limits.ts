import { lstat, mkdir, open, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { readJson, writeJson } from "../shared/json-file.ts";
import { assertName, validSubject } from "../shared/names.ts";
import type { paths } from "../shared/paths.ts";
import type { AdminHelpers } from "./admin.ts";
import { NAME, num, READ_CAP, type UsageRow } from "./usage.ts";

// Daily (UTC) limits in <NFS>/agent/auth/limits.json. tokens = input + output, cost = USD. A per-user entry replaces userDefault whole.
export type Limit = { tokens?: number; cost?: number };
export type Limits = { userDefault?: Limit; users?: Record<string, Limit>; profiles?: Record<string, Limit> };
type Paths = ReturnType<typeof paths>;

const limitSchema = {
  type: "object", additionalProperties: false, minProperties: 1,
  properties: { tokens: { type: "integer", minimum: 1, maximum: 1e12 }, cost: { type: "number", exclusiveMinimum: 0, maximum: 1e6 } },
} as const;
const mapSchema = { type: "object", maxProperties: 2000, propertyNames: { minLength: 1, maxLength: 200 }, additionalProperties: limitSchema } as const;
export const limitsSchema = { type: "object", additionalProperties: false, properties: { userDefault: limitSchema, users: mapSchema, profiles: mapSchema } } as const;

const fileOf = (p: Paths) => join(p.authDir, "limits.json");
const ownKey = (m: unknown, k: string): Limit | undefined =>
  m && typeof m === "object" && Object.hasOwn(m, k) ? (m as Record<string, Limit>)[k] : undefined; // "constructor" must not hit Object.prototype
const over = (l: Limit | undefined, r: UsageRow | undefined) =>
  !!l && !!r && ((typeof l.tokens === "number" && r.inputTokens + r.outputTokens >= l.tokens) || (typeof l.cost === "number" && r.cost >= l.cost));

type Sums = { subject: Map<string, UsageRow>; profile: Map<string, UsageRow> };
const add = (m: Map<string, UsageRow>, key: string, e: any) => {
  let r = m.get(key);
  if (!r) m.set(key, (r = { key, turns: 0, inputTokens: 0, outputTokens: 0, cost: 0 }));
  r.turns++; r.inputTokens += num(e.inputTokens); r.outputTokens += num(e.outputTokens); r.cost += num(e.cost);
};

// A soft cost guard, not a security boundary: any read error lets the message through and warns (at most once per ttl).
// onRead is a test seam: it sees every byte range read from a usage file.
export function createLimiter(p: Paths, opts: { now?: () => number; ttlMs?: number; log?: (m: string) => void; onRead?: (name: string, from: number, len: number) => unknown } = {}) {
  const now = opts.now ?? Date.now, ttl = opts.ttlMs ?? 60_000, log = opts.log ?? ((m: string) => console.warn(m));
  const file = fileOf(p);
  let lim: { key: string; v: Limits } | null = null;
  // Per month file: inode and the offset just past the last "\n" read. sums are today's totals over everything read so far.
  let files = new Map<string, { ino: number; offset: number }>();
  let sums: Sums = { subject: new Map(), profile: new Map() };
  let sumsDay = "";
  let used: { day: string; at: number; v: Promise<Sums> } | null = null;
  let inflight: { day: string; v: Promise<Sums> } | null = null;
  let warned = -Infinity;

  // Re-read only when mtime, size or inode changed (writeJson renames), like UserStore.load.
  const loadLimits = async (): Promise<Limits> => {
    const st = await stat(file).catch((e) => { if (e?.code === "ENOENT") return null; throw e; });
    if (!st) return {};
    const key = `${st.mtimeMs}:${st.size}:${st.ino}`;
    if (lim?.key === key) return lim.v;
    const raw = await readJson<unknown>(file);
    const v = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Limits) : {};
    lim = { key, v };
    return v;
  };
  const fresh = (): Sums => ({ subject: new Map(), profile: new Map() });
  const refresh = async (day: string): Promise<Sums> => {
    if (sumsDay !== day) { sums = fresh(); sumsDay = day; for (const n of files.keys()) if (!n.startsWith(day.slice(0, 7))) files.delete(n); }
    const names = (await readdir(p.usageDir).catch((e) => { if (e?.code === "ENOENT") return [] as string[]; throw e; })).filter((n) => NAME.exec(n)?.[1] === day.slice(0, 7));
    for (const n of names) {
      const f = join(p.usageDir, n);
      let fh;
      try {
        if (!(await lstat(f)).isFile()) continue;
        fh = await open(f, "r");
      } catch (e: any) { if (e?.code === "ENOENT") continue; throw e; } // pruned meanwhile
      try {
        const st = await fh.stat(), cur = files.get(n);
        if (cur && (cur.ino !== st.ino || st.size < cur.offset)) { files = new Map(); sums = fresh(); return refresh(day); } // replaced or truncated: start over, or this file's old lines would count twice
        let offset = cur?.offset ?? Math.max(0, st.size - READ_CAP), skipFirst = !cur && offset > 0; // first read: a capped tail whose first line is partial
        while (offset < st.size) {
          const buf = Buffer.alloc(Math.min(st.size - offset, READ_CAP));
          const len = (await fh.read(buf, 0, buf.length, offset)).bytesRead;
          await opts.onRead?.(n, offset, len);
          const nl = buf.subarray(0, len).lastIndexOf(10);
          if (nl < 0) break; // a half-written line: next time
          let text = buf.toString("utf8", 0, nl);
          if (skipFirst) { text = text.slice(text.indexOf("\n") + 1); skipFirst = false; }
          for (const l of text.split("\n")) {
            let e: any;
            try { e = JSON.parse(l); } catch { continue; }
            if (!e || typeof e.at !== "string" || e.at.slice(0, 10) !== day) continue;
            add(sums.subject, typeof e.subject === "string" && e.subject ? e.subject : "-", e);
            add(sums.profile, typeof e.profile === "string" && e.profile ? e.profile : "-", e);
          }
          offset += nl + 1;
          files.set(n, { ino: st.ino, offset }); // right after the adds, no await between: a later throw must not make these lines count twice
        }
      } finally { await fh.close(); }
    }
    return sums;
  };
  const usage = (): Promise<Sums> => {
    const day = new Date(now()).toISOString().slice(0, 10);
    if (used && used.day === day && now() - used.at < ttl) return used.v; // the promise itself, so a burst shares one read and a failure is kept for the ttl
    // a read slower than the ttl: never run a second one on the same offsets, and never hand another day the old day's sums
    if (inflight) return inflight.day === day ? inflight.v : inflight.v.catch(() => {}).then(usage);
    const v = refresh(day).finally(() => { inflight = null; });
    inflight = { day, v };
    v.catch(() => {});
    used = { day, at: now(), v };
    return v;
  };

  return {
    // Which limit this message would break, or null. Never throws.
    async check(subject: string, profile: string): Promise<"user" | "profile" | null> {
      try {
        const l = await loadLimits();
        const ul = ownKey(l.users, subject) ?? l.userDefault, pl = ownKey(l.profiles, profile);
        if (!ul && !pl) return null; // no limit applies: no usage read at all
        const u = await usage();
        if (over(ul, u.subject.get(subject))) return "user";
        if (over(pl, u.profile.get(profile))) return "profile";
        return null;
      } catch (e: any) {
        if (now() - warned >= ttl) { warned = now(); log(`usage limit check skipped (message allowed): ${e?.message ?? e}`); }
        return null;
      }
    },
  };
}

export function registerLimits(v1: FastifyInstance, p: Paths, h: AdminHelpers): void {
  const file = fileOf(p);
  v1.get("/admin/limits", h.opts(), async () =>
    (await readJson<Limits>(file).catch((e) => { if (e instanceof SyntaxError) throw h.fail(422, "limits.json is not valid JSON; fix it on NFS"); throw e; })) ?? {});
  // The whole document: what is left out is removed.
  v1.put<{ Body: Limits }>("/admin/limits", h.opts({ body: limitsSchema }), async (req) => {
    for (const s of Object.keys(req.body.users ?? {})) if (!validSubject(s)) throw h.fail(400, "invalid subject");
    for (const n of Object.keys(req.body.profiles ?? {})) assertName("profile", n);
    await mkdir(p.authDir, { recursive: true });
    await writeJson(file, req.body);
    return req.body;
  });
}
