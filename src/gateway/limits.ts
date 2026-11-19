import { mkdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { readJson, writeJson } from "../shared/json-file.ts";
import { assertName, validSubject } from "../shared/names.ts";
import type { paths } from "../shared/paths.ts";
import type { AdminHelpers } from "./admin.ts";
import { readUsage, type UsageRow } from "./usage.ts";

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

// A soft cost guard, not a security boundary: any read error lets the message through and warns (at most once per ttl).
export function createLimiter(p: Paths, opts: { now?: () => number; ttlMs?: number; log?: (m: string) => void } = {}) {
  const now = opts.now ?? Date.now, ttl = opts.ttlMs ?? 60_000, log = opts.log ?? ((m: string) => console.warn(m));
  const file = fileOf(p);
  let lim: { key: string; v: Limits } | null = null;
  let used: { day: string; at: number; v: Promise<{ subject: Map<string, UsageRow>; profile: Map<string, UsageRow> }> } | null = null;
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
  // shortcut: every 60 s this reads the month files' tails whole (up to 64 MiB each), upgrade to incremental reads by offset when files get big.
  const usage = () => {
    const day = new Date(now()).toISOString().slice(0, 10);
    if (used && used.day === day && now() - used.at < ttl) return used.v; // the promise itself, so a burst shares one read and a failure is kept for the ttl
    const rows = (groupBy: "subject" | "profile") => readUsage(p.usageDir, { from: day, to: day, groupBy }).then((r) => new Map(r.rows.map((x) => [x.key, x])));
    const v = Promise.all([rows("subject"), rows("profile")]).then(([subject, profile]) => ({ subject, profile }));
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
