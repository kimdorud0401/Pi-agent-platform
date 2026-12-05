// Pi's OAuth objects and model catalogs, imported from an installed runtime folder, and a way to see the real HTTP statuses of a pi call.
// Nothing here logs. A pi error carries provider response bodies, so callPi drops the error object itself.
import { AsyncLocalStorage } from "node:async_hooks";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { paths } from "../shared/paths.ts";
import { headerSafe, subProvider, type SubProviderId } from "../shared/subscription.ts";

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

// Pi's OAuth token endpoints (constants in pi-ai's auth/oauth/*.js; the contract test pins them). Only these can reject a login.
export const TOKEN_URLS: ReadonlySet<string> = new Set(["https://platform.claude.com/v1/oauth/token", "https://auth.openai.com/oauth/token"]);
// One fetch made inside a pi call: written down before it is sent, the status added when a response comes.
export type PiCall = { token: boolean; status?: number };
export type PiResult<T> = { ok: true; value: T } | { ok: false; calls: PiCall[] };

const store = new AsyncLocalStorage<PiCall[]>();
let wrapped = false;
const urlOf = (input: Parameters<typeof fetch>[0]) => (typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
function wrapFetch() {
  if (wrapped) return;
  wrapped = true;
  const real = globalThis.fetch;
  globalThis.fetch = async (...args: Parameters<typeof fetch>) => {
    const list = store.getStore(); // only a request made inside a callPi is written down
    if (!list) return real(...args);
    const u = new URL(urlOf(args[0]));
    const call: PiCall = { token: TOKEN_URLS.has(`${u.origin}${u.pathname}`) };
    list.push(call);
    // Never followed: a 307/308 would resend a refresh token or code elsewhere, and another URL's 401 would read as the token endpoint's.
    const res = await real(args[0], { ...args[1], redirect: "manual" });
    call.status = res.status;
    if (res.status >= 300 && res.status < 400) throw new Error("redirect refused"); // pi fails; not a 400/401, so never a rejection
    return res;
  };
}

// Runs one pi call and keeps every fetch it made, in order (into `calls`, so a caller can count them meanwhile). Never throws; the error and its text are dropped.
export async function callPi<T>(fn: () => Promise<T>, calls: PiCall[] = []): Promise<PiResult<T>> {
  wrapFetch();
  try {
    return { ok: true, value: await store.run(calls, fn) };
  } catch {
    return { ok: false, calls: [...calls] };
  }
}

// rejected: the provider's token endpoint itself answered 400 or 401 to the last request. A network failure or any other endpoint is not a rejection.
export const rejected = (calls: PiCall[]): boolean => { const last = calls.at(-1); return !!last?.token && (last.status === 400 || last.status === 401); };

export function validCred(id: SubProviderId, c: unknown, now: number): c is PiCred {
  const o = c as Partial<PiCred> | null;
  if (typeof o !== "object" || o === null) return false;
  if (!headerSafe(o.access)) return false; // it goes into an Authorization header
  if (typeof o.expires !== "number" || !Number.isFinite(o.expires) || !(o.expires > now)) return false;
  if (typeof o.refresh !== "string" || o.refresh === "") return false; // a refresh keeps the old one first (subscription-tokens.ts)
  return o.accountId !== undefined ? headerSafe(o.accountId) : id !== "openai-codex";
}
