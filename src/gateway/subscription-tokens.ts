// The hand-off value the gateway sends with a message, and the refresh behind it. No timer: a refresh is tried when a send needs a
// token with less than 75 minutes left. A refresh is not tied to the request that started it and catches its own failures.
import type { Handoff, HandoffItem, SubProviderId } from "../shared/subscription.ts";
import { callPi, validCred, type PiOAuth } from "./subscription-pi.ts";
import { LOCK_WAIT_MS, SUB_FILE_ERROR, type SubEntry, type SubStore } from "./subscription-store.ts";

export const REFRESH_BEFORE_MS = 75 * 60_000, REFRESH_TIMEOUT_MS = 15_000;
export type SubTokens = { handoff(ids: SubProviderId[]): Promise<Handoff> };

type Item = HandoffItem | undefined; // undefined: no key, nothing to tell the agent server this time

export function createSubTokens(d: { store: SubStore; oauth(id: SubProviderId): Promise<PiOAuth | null>; log(m: string): void; now?: () => number; refreshTimeoutMs?: number; lockWaitMs?: number }): SubTokens {
  const now = d.now ?? Date.now;
  const inflight = new Map<SubProviderId, Promise<Item>>();
  const value = (e: SubEntry): HandoffItem => ({ rev: e.rev, access: e.access, expires: e.expires, ...(e.accountId ? { accountId: e.accountId } : {}) });
  const live = (e: SubEntry | undefined): Item => (e?.access && typeof e.expires === "number" && e.expires > now() ? value(e) : undefined);
  const fresh = (e: SubEntry) => typeof e.expires === "number" && e.expires - now() >= REFRESH_BEFORE_MS;
  const failed = (id: SubProviderId, code: string) => d.log(`subscription refresh failed provider=${id} code=${code}`);
  const read = async (id: SubProviderId): Promise<{ e: SubEntry | undefined } | null> => {
    try { return { e: (await d.store.read())?.[id] }; } catch { d.log(`subscription hand-off skipped provider=${id} code=file`); return null; }
  };

  // Under the file lock: read again, and call pi only if the entry is still stale. Another gateway may have refreshed meanwhile.
  const refresh = async (id: SubProviderId, seen: SubEntry): Promise<Item> => {
    let kind: "kept" | "rejected" | "failed" = "kept", cur: SubEntry | undefined = seen;
    try {
      kind = await d.store.update(id, async (c) => {
        cur = c;
        if (!c?.access || fresh(c)) return { result: "kept" as const };
        const oauth = await d.oauth(id);
        if (!oauth) return { result: "failed" as const };
        const old = { access: c.access, refresh: c.refresh ?? "", expires: c.expires ?? 0, ...(c.accountId ? { accountId: c.accountId } : {}) };
        const r = await callPi(() => oauth.refresh(old, AbortSignal.timeout(d.refreshTimeoutMs ?? REFRESH_TIMEOUT_MS)));
        if (!r.ok) {
          const last = r.statuses.at(-1);
          return last === 400 || last === 401 ? { result: "rejected" as const, write: { gen: c.gen, expired: true as const } } : { result: "failed" as const };
        }
        const v = r.value as Partial<typeof old> | null;
        const next = { ...v, refresh: typeof v?.refresh === "string" && v.refresh !== "" ? v.refresh : old.refresh, accountId: v?.accountId ?? old.accountId };
        if (!validCred(id, next, now())) return { result: "failed" as const };
        return { result: "kept" as const, write: { gen: c.gen, access: next.access, refresh: next.refresh, expires: next.expires, ...(next.accountId ? { accountId: next.accountId } : {}), ...(c.loggedInAt ? { loggedInAt: c.loggedInAt } : {}) } };
      }, d.lockWaitMs ?? LOCK_WAIT_MS);
    } catch (e: any) {
      if (e?.message === SUB_FILE_ERROR) { d.log(`subscription hand-off skipped provider=${id} code=file`); return undefined; }
      failed(id, "busy");
      return live(cur);
    }
    if (kind === "failed") { failed(id, "failed"); return live(cur); }
    if (kind === "rejected") failed(id, "rejected");
    const after = await read(id); // what was written (or kept), with the rev the store gave it
    if (!after) return undefined;
    return after.e?.access ? value(after.e) : { rev: after.e?.rev ?? 0 };
  };

  const item = async (id: SubProviderId): Promise<Item> => {
    const r = await read(id);
    if (!r) return undefined;
    if (!r.e?.access) return { rev: r.e?.rev ?? 0 };
    if (fresh(r.e)) return value(r.e);
    let p = inflight.get(id);
    if (!p) {
      p = refresh(id, r.e).catch(() => undefined).finally(() => inflight.delete(id));
      inflight.set(id, p);
    }
    return p;
  };

  return {
    async handoff(ids) {
      const out: Handoff = {};
      await Promise.all(ids.map(async (id) => { const v = await item(id).catch(() => undefined); if (v) out[id] = v; }));
      return out;
    },
  };
}
