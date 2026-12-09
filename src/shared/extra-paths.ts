import fs from "node:fs";
import path from "node:path";
import { paths } from "./paths.ts";

export type ExtraPath = { path: string; write?: boolean };
export const MAX_EXTRA_PATHS = 8;

// Folders an extra path may never touch; the install folder holds the guard every session loads.
// The wiki output roots are inside agent/ unless LOT_WIKI_ROOT / LIBRARY_WIKI_ROOT moved them: a workspace or library source on them could rewrite or re-read the wikis.
// scriptRoot: SCRIPT_ROOT (scripts run on the host; a session that could read or write them would escape its isolation).
// localRunDir: the server's own run folder; the gateway has none.
export const extraForbidden = (nfsRoot: string, logRoot: string, localRunDir?: string, scriptRoot?: string): string[] => {
  const p = paths(nfsRoot, logRoot);
  return [path.join(nfsRoot, "agent"), logRoot, ...(localRunDir ? [localRunDir] : []), path.resolve(import.meta.dirname, "../.."), p.lotsRoot, p.libraryRoot, ...(scriptRoot ? [scriptRoot] : [])];
};

// The files the agent server (LOCAL_RUN_DIR) and the log structurer (WIKI_RUN_DIR) drop in their run folders, which hold
// copies of auth.json and models.json; the gateway's source view never reads a folder that holds one (or lies in one).
export const RUN_DIR_MARKERS = { agent: ".agent-run-dir", wiki: ".lot-wiki-run-dir" } as const;

export const fold = (p: string) => (process.platform === "win32" ? p.toLowerCase() : p);

// Real path via the native realpath everywhere (the JS one keeps win32 8.3 short names); a path that does not exist yet
// resolves its deepest existing ancestor and re-appends the tail.
export const resolveReal = (target: string): string => {
  let current = path.resolve(target);
  const tail: string[] = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(current), ...tail.reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.join(current, ...tail.reverse());
      tail.push(path.basename(current));
      current = parent;
    }
  }
};
const resolveRealAsync = async (target: string): Promise<string> => {
  let current = path.resolve(target);
  const tail: string[] = [];
  for (;;) {
    try {
      return path.join(await fs.promises.realpath(current), ...tail.reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.join(current, ...tail.reverse());
      tail.push(path.basename(current));
      current = parent;
    }
  }
};

export const inside = (child: string, parent: string): boolean => {
  const rel = path.relative(fold(parent), fold(child));
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel));
};
// Equal, or one holds the other. Both sides must already be real paths (resolveReal) where links matter.
export const overlap = (a: string, b: string): boolean => inside(a, b) || inside(b, a);
const overlaps = (real: string, forbiddenReal: string[]) => forbiddenReal.some((f) => overlap(real, f));
// The real paths (links followed, as resolveExtraPaths does) of a and b are equal or one holds the other; a missing path compares by its existing ancestor.
export const overlapsReal = async (a: string, b: string): Promise<boolean> => overlaps(await resolveRealAsync(a), [await resolveRealAsync(b)]);

// SCRIPT_ROOT as the agent server, gateway and log structurer all read it: unset is <NFS_ROOT>/agent/run_script, a set value must be absolute.
// Whether the folder exists is the agent server's check alone (scripts.ts): it lives on the agent server hosts.
export function scriptRootPath(raw: string | undefined, nfsRoot: string): string {
  if (raw === undefined || raw === "") return path.join(nfsRoot, "agent", "run_script");
  if (!path.isAbsolute(raw)) throw new Error(`SCRIPT_ROOT: "${raw}" is not an absolute path`);
  return raw;
}

export function extraPathsShape(v: unknown): string | null {
  if (!Array.isArray(v)) return "must be an array";
  if (v.length > MAX_EXTRA_PATHS) return `must have at most ${MAX_EXTRA_PATHS} items`;
  for (const it of v) {
    if (typeof it !== "object" || it === null || Array.isArray(it)) return "items must be objects";
    if (Object.keys(it).some((k) => k !== "path" && k !== "write")) return "items may only have path and write";
    if (it.write !== undefined && typeof it.write !== "boolean") return "write must be a boolean";
    const p = it.path;
    if (typeof p !== "string" || p.length > 1024 || !path.isAbsolute(p) || p.includes("\0") || p.includes(path.delimiter)) {
      return "path must be an absolute path of at most 1024 characters without NUL or the path list separator";
    }
  }
  return null;
}

export function mergeExtraPaths(a: ExtraPath[], b: ExtraPath[]): ExtraPath[] {
  const out = new Map<string, ExtraPath>();
  for (const it of [...a, ...b]) {
    const key = fold(path.resolve(it.path));
    const prev = out.get(key);
    out.set(key, prev ? { ...prev, ...(it.write || prev.write ? { write: true } : {}) } : it);
  }
  return [...out.values()];
}

export function parseExtraRoots(raw: string | undefined, forbidden: string[], name = "EXTRA_PATH_ROOTS"): string[] {
  const roots = (raw ?? "").split(path.delimiter).filter(Boolean);
  for (const r of roots) {
    if (!path.isAbsolute(r)) throw new Error(`${name}: "${r}" is not an absolute path`);
    const real = resolveReal(r);
    // A symlinked root may lead to a folder whose name holds the separator; the guard would split it into two roots.
    if (real.includes(path.delimiter) || real.includes("\0")) throw new Error(`${name}: "${r}" resolves to a path containing the path list separator`);
    if (overlaps(real, forbidden.map(resolveReal))) throw new Error(`${name}: "${r}" overlaps a folder that must stay private`);
  }
  return roots;
}

// RUN_PATH_ROOTS: the range run paths (profile pathDirs) come from. It must stay clear of the private folders and of every range a
// session or the library can be given (EXTRA_PATH_ROOTS, LIBRARY_ROOTS, SCRIPT_ROOT), so no session is ever given write access to a run path.
export function parseRunPathRoots(raw: string | undefined, forbidden: string[], ranges: string[]): string[] {
  const roots = parseExtraRoots(raw, forbidden, "RUN_PATH_ROOTS");
  const others = ranges.map(resolveReal);
  for (const r of roots) {
    if (others.some((o) => overlap(resolveReal(r), o))) throw new Error(`RUN_PATH_ROOTS: "${r}" overlaps EXTRA_PATH_ROOTS, LIBRARY_ROOTS or SCRIPT_ROOT`);
  }
  return roots;
}

// anyRoot (LIBRARY_ANY_SOURCE): drops only the "inside a root" rule; every other check stays.
export async function resolveExtraPaths(items: ExtraPath[], roots: string[], forbidden: string[], anyRoot = false): Promise<ExtraPath[]> {
  const fail = (why: string): never => { throw Object.assign(new Error(why), { statusCode: 422 }); };
  if (roots.length === 0 && !anyRoot) fail("extra paths are not enabled on this server");
  const bad = extraPathsShape(items);
  if (bad) fail(`extra paths: ${bad}`);
  const realRoots = await Promise.all(roots.map(resolveRealAsync));
  const realForbidden = await Promise.all(forbidden.map(resolveRealAsync));
  // One message for every unusable path, so a rejection does not reveal which server folders exist.
  const unusable = (p: string) => fail(`extra path "${p}" is not an existing directory inside an allowed root`);
  const out: ExtraPath[] = [];
  for (const it of items) {
    let real: string;
    try {
      real = await fs.promises.realpath(it.path);
      if (!(await fs.promises.stat(real)).isDirectory()) throw new Error();
    } catch {
      return unusable(it.path);
    }
    // The guard splits its root lists on the separator, so a real path holding it would turn into two roots.
    // Paths go into the system prompt line by line, so a control character (a newline in a folder name) would inject a line.
    if (real.includes(path.delimiter) || /[\x00-\x1f\x7f]/.test(real)) unusable(it.path);
    if ((!anyRoot && !realRoots.some((r) => inside(real, r))) || overlaps(real, realForbidden)) unusable(it.path);
    out.push({ ...it, path: real });
  }
  return out;
}
