// Pi's OAuth objects and model catalogs, imported from an installed runtime folder, and a way to see the real HTTP statuses of a pi call.
// Nothing here logs. A pi error carries provider response bodies, so callPi drops the error object itself.
import { AsyncLocalStorage } from "node:async_hooks";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { paths } from "../shared/paths.ts";
import { subProvider, type SubProviderId } from "../shared/subscription.ts";

export type PiCred = { access: string; refresh: string; expires: number; accountId?: string };
export type PiInteraction = { signal: AbortSignal; prompt(p: { type: string }): Promise<string>; notify(n: { type: string; url?: string; userCode?: string; verificationUri?: string }): void };
export type PiOAuth = { login(i: PiInteraction): Promise<PiCred>; refresh(c: PiCred, signal: AbortSignal): Promise<PiCred> };
export type CatalogModel = { id: string; name: string; reasoning: boolean; contextWindow: number };

const PI_CLI = "node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js";
const PI_AI = "node_modules/@earendil-works/pi-ai";

const numeric = (v: string): number[] | null => {
  const m = /^\d+(?:\.\d+)*/.exec(v);
  return m ? m[0].split(".").map(Number) : null;
};

// 1.10 is higher than 1.5. A name that does not start with a number (a custom folder) is lower than every numbered version.
export function compareVersions(a: string, b: string): number {
  const x = numeric(a), y = numeric(b);
  if (!x || !y) return x ? 1 : y ? -1 : a < b ? -1 : a > b ? 1 : 0;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

// Folders under runtime/pi/ that hold Pi's cli.js, lowest first.
export async function installedRuntimes(p: ReturnType<typeof paths>): Promise<string[]> {
  const dir = p.runtime("pi", "");
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return []; }
  const ok = await Promise.all(entries.filter((e) => e.isDirectory()).map((e) =>
    stat(join(dir, e.name, PI_CLI)).then((s) => (s.isFile() ? e.name : null), () => null)));
  return ok.filter((n): n is string => n !== null).sort(compareVersions);
}

// One import per runtime folder and file. A failure is not remembered: the runtime may be installed later.
const imports = new Map<string, Promise<any>>();
function load(runtimeDir: string, file: string): Promise<any> {
  const key = `${runtimeDir}\0${file}`;
  let m = imports.get(key);
  if (!m) {
    m = import(pathToFileURL(join(runtimeDir, PI_AI, file)).href);
    imports.set(key, m);
    m.catch(() => imports.delete(key));
  }
  return m;
}

export async function loadOAuth(runtimeDir: string, id: SubProviderId): Promise<PiOAuth | null> {
  const p = subProvider(id)!;
  try {
    const make = (await load(runtimeDir, p.providerFile))[p.providerExport];
    const oauth = typeof make === "function" ? make()?.auth?.oauth : undefined;
    return typeof oauth?.login === "function" && typeof oauth?.refresh === "function" ? oauth : null;
  } catch { return null; }
}

export async function loadCatalog(runtimeDir: string, id: SubProviderId): Promise<CatalogModel[] | null> {
  const p = subProvider(id)!;
  try {
    const cat = (await load(runtimeDir, p.modelsFile))[p.modelsExport];
    if (typeof cat !== "object" || cat === null) return null;
    return Object.entries<any>(cat).map(([key, m]) => ({ id: key, name: String(m?.name ?? key), reasoning: m?.reasoning === true, contextWindow: Number(m?.contextWindow) }));
  } catch { return null; }
}

export type PiResult<T> = { ok: true; value: T } | { ok: false; statuses: number[] };

const calls = new AsyncLocalStorage<number[]>();
let wrapped = false;
function wrapFetch() {
  if (wrapped) return;
  wrapped = true;
  const real = globalThis.fetch;
  globalThis.fetch = async (...args: Parameters<typeof fetch>) => {
    const res = await real(...args);
    calls.getStore()?.push(res.status); // only a request made inside a callPi is written down
    return res;
  };
}

// Runs one pi call and keeps the status of every HTTP response it got, in order. Never throws; the error and its text are dropped.
export async function callPi<T>(fn: () => Promise<T>): Promise<PiResult<T>> {
  wrapFetch();
  const statuses: number[] = [];
  try {
    return { ok: true, value: await calls.run(statuses, fn) };
  } catch {
    return { ok: false, statuses: [...statuses] };
  }
}

export function validCred(id: SubProviderId, c: unknown, now: number): c is PiCred {
  const o = c as Partial<PiCred> | null;
  if (typeof o !== "object" || o === null) return false;
  if (typeof o.access !== "string" || o.access === "") return false;
  if (typeof o.expires !== "number" || !Number.isFinite(o.expires) || !(o.expires > now)) return false;
  if (typeof o.refresh !== "string") return false;
  return id !== "openai-codex" || (typeof o.accountId === "string" && o.accountId !== "");
}
