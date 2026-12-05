// The subscription credential file, <authDir>/subscriptions.json. Only the gateway reads and writes it.
// A corrupt file is never read as empty and never overwritten: every read and write fails until an operator fixes it.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { withLock, writeJson } from "../shared/json-file.ts";
import type { paths } from "../shared/paths.ts";
import { headerSafe, nextRev, SUBSCRIPTION_PROVIDERS, type SubProviderId } from "../shared/subscription.ts";

export type SubEntry = { gen: number; rev: number; access?: string; refresh?: string; expires?: number; loggedInAt?: string; accountId?: string; expired?: true };
export type SubFile = Partial<Record<SubProviderId, SubEntry>>;
export const SUB_FILE_ERROR = "구독 로그인 파일을 읽을 수 없습니다";
export const LOCK_WAIT_MS = 20_000;

export const stateOf = (e: SubEntry | undefined): "none" | "ok" | "expired" => (e?.expired ? "expired" : e?.access ? "ok" : "none");

export type SubStore = {
  file: string;
  read(): Promise<SubFile | null>;
  update<T>(id: SubProviderId, fn: (cur: SubEntry | undefined) => Promise<{ write?: Omit<SubEntry, "rev">; result: T }>, waitMs?: number): Promise<T>;
};

const corrupt = () => Object.assign(new Error(SUB_FILE_ERROR), { statusCode: 503 });
const count = (v: unknown) => Number.isInteger(v) && (v as number) >= 0;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

// The whole file as written (unknown keys included), or null when it does not exist.
async function readRaw(file: string): Promise<Record<string, unknown> | null> {
  let text: string;
  try { text = await readFile(file, "utf8"); } catch (e: any) { if (e?.code === "ENOENT") return null; throw corrupt(); }
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw corrupt(); }
  if (!isObj(raw)) throw corrupt();
  for (const p of SUBSCRIPTION_PROVIDERS) {
    if (!(p.id in raw)) continue;
    const e = raw[p.id];
    if (!isObj(e) || !count(e.gen) || !count(e.rev) || !validEntry(p.id, e)) throw corrupt();
  }
  return raw;
}

// The three shapes an entry may have: logged out { gen, rev }, expired { gen, rev, expired: true }, logged in with every field.
// Anything else (a missing refresh, a missing accountId) is a corrupt file: refreshing it would erase a still-valid token.
const LOGGED_IN = new Set(["gen", "rev", "access", "refresh", "expires", "loggedInAt", "accountId"]);
function validEntry(id: SubProviderId, e: Record<string, unknown>): boolean {
  const keys = Object.keys(e);
  if (keys.length === 2) return true;
  if (keys.length === 3 && e.expired === true) return true;
  return keys.every((k) => LOGGED_IN.has(k))
    && headerSafe(e.access) && typeof e.refresh === "string" && typeof e.expires === "number" && Number.isFinite(e.expires)
    && (e.loggedInAt === undefined || typeof e.loggedInAt === "string")
    && (e.accountId !== undefined ? headerSafe(e.accountId) : id !== "openai-codex");
}

export function subscriptionStore(p: ReturnType<typeof paths>): SubStore {
  const file = join(p.authDir, "subscriptions.json");
  return {
    file,
    read: async () => (await readRaw(file)) as SubFile | null,
    update: (id, fn, waitMs) => withLock(file, async () => {
      const raw = await readRaw(file);
      const cur = raw?.[id] as SubEntry | undefined;
      const { write, result } = await fn(cur);
      if (write) await writeJson(file, { ...raw, [id]: { ...write, rev: nextRev(cur?.rev) } }, 0o600);
      return result;
    }, { waitMs: waitMs ?? LOCK_WAIT_MS }),
  };
}
