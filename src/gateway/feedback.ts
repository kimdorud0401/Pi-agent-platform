import { createHash } from "node:crypto";
import { readJson } from "../shared/json-file.ts";
import { join } from "node:path";
import type { SystemPrompt } from "../agent-server/system-prompt.ts";
import { readAudit } from "./audit.ts";
import { eachUsage } from "./usage.ts";

// Reasons of a "down" rating. Only add to this list: old lines keep their meaning (GLOSSARY.md 싫어요 이유).
export const REASONS = ["wrong", "no_source", "not_found", "misread", "slow", "other"] as const;
export type Reason = (typeof REASONS)[number];
// answerAt: the answer's own time in ms (its message's timestamp or the done event's at); only used to find the turn, never shown as a fact.
export type FeedbackBody = { rating: "up" | "down"; reasons?: Reason[]; comment?: string; question?: string; answer?: string; answerAt?: number };
export type FeedbackEntry = FeedbackBody & { at: string; subject: string; profile: string; id: string };

// What an answer came from. No model: the turn is not known (older lines, or a rating that names no turn).
export type Setting = { profile: string; model?: string; system?: string; platform?: number };
export type Group = Setting & { key: string; answers: number; up: number; down: number; reasons: Partial<Record<Reason | "none", number>>; firstAt?: string; lastAt?: string };
export type RatedEntry = FeedbackEntry & Omit<Setting, "profile"> & { group: string; superseded?: true };
type Turn = { from: number; to: number; at: string; setting: Setting };

const MAX_RATINGS = 50_000;
const MAX_GROUPS = 1000;
const keyOf = (s: Setting) => createHash("sha256").update(JSON.stringify([s.profile, s.model ?? null, s.system ?? null, s.platform ?? null])).digest("hex").slice(0, 16);
const text = (v: unknown) => (typeof v === "string" && v ? v : undefined);

// The ratings of a period with the setting each answer came from, and the totals per setting. Every line stays in the list; the totals
// count the last rating of one person for one answer. Answers are the finished turns of the period sent from a login screen.
export async function readFeedback(feedbackDir: string, usageDir: string, q: { from: string; to: string; limit: number; rating?: "up" | "down"; group?: string }) {
  const all = await readAudit<FeedbackEntry>(feedbackDir, { from: q.from, to: q.to, limit: MAX_RATINGS }); // newest first
  const rated = new Map<string, Turn[]>(); // the rated sessions' turns
  let since = q.from; // an answer may be older than the period its rating falls in
  for (const e of all.entries) {
    if (typeof e.answerAt !== "number") continue;
    rated.set(`${e.profile}/${e.id}`, []);
    const d = new Date(e.answerAt);
    if (!isNaN(d.getTime()) && d.toISOString() < since) since = d.toISOString().slice(0, 10);
  }
  const groups = new Map<string, Group>();
  let partial = all.truncated;
  const groupOf = (s: Setting) => {
    const key = keyOf(s);
    let g = groups.get(key);
    if (!g) {
      if (groups.size >= MAX_GROUPS) { partial = true; return { key, answers: 0, up: 0, down: 0, reasons: {}, ...s } as Group; }
      groups.set(key, (g = { key, ...s, answers: 0, up: 0, down: 0, reasons: {} }));
    }
    return g;
  };
  const cut = await eachUsage(usageDir, since, q.to, (l) => {
    const model = text(l.model), profile = text(l.profile);
    if (!model || !profile || l.failed) return;
    const system = text(l.system), setting: Setting = { profile, model, ...(system ? { system } : {}), ...(typeof l.platform === "number" ? { platform: l.platform } : {}) };
    const from = Date.parse(String(l.startedAt)), to = Date.parse(l.at);
    if (!isNaN(from) && !isNaN(to)) rated.get(`${profile}/${l.sessionId}`)?.push({ from, to, at: l.at, setting });
    if (!l.screen || l.at.slice(0, 10) < q.from) return;
    const g = groupOf(setting);
    g.answers++;
    if (!g.firstAt || l.at < g.firstAt) g.firstAt = l.at;
    if (!g.lastAt || l.at > g.lastAt) g.lastAt = l.at;
  });
  const last = new Set<string>();
  const entries: RatedEntry[] = all.entries.map((e, i) => {
    const t = typeof e.answerAt === "number" ? rated.get(`${e.profile}/${e.id}`)?.find((t) => t.from <= e.answerAt! && e.answerAt! <= t.to) : undefined;
    const setting = t?.setting ?? { profile: e.profile };
    const g = groupOf(setting);
    // Without a turn, the excerpts tell answers apart; a line without them stands alone.
    const answer = JSON.stringify([e.subject, e.profile, e.id, ...(t ? [t.at] : e.answer ? [e.question, e.answer] : ["line", i])]);
    const superseded = last.has(answer);
    last.add(answer);
    if (!superseded) {
      g[e.rating === "up" ? "up" : "down"]++;
      if (e.rating === "down") for (const r of e.reasons?.length ? e.reasons : (["none"] as const)) g.reasons[r] = (g.reasons[r] ?? 0) + 1;
    }
    const { profile: _, ...rest } = setting;
    return { ...e, ...rest, group: g.key, ...(superseded ? { superseded: true as const } : {}) };
  });
  const hits = entries.filter((e) => (!q.rating || e.rating === q.rating) && (!q.group || e.group === q.group));
  return {
    entries: hits.slice(0, q.limit), truncated: all.truncated || hits.length > q.limit,
    groups: [...groups.values()].sort((a, b) => b.up + b.down - (a.up + a.down) || b.answers - a.answers || (a.key < b.key ? -1 : 1)), groupsTruncated: partial || cut,
  };
}

export const HASH_RE = "^[0-9a-f]{12}$";
export const readSystemPrompt = (usageDir: string, hash: string) => readJson<SystemPrompt>(join(usageDir, "system-prompts", `${hash}.json`));
