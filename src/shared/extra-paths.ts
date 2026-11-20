import fs from "node:fs";
import path from "node:path";

export type ExtraPath = { path: string; write?: boolean };
export const MAX_EXTRA_PATHS = 8;

const fold = (p: string) => (process.platform === "win32" ? p.toLowerCase() : p);

// Real path; a path that does not exist yet resolves its deepest existing ancestor and re-appends the tail.
const resolveReal = (target: string): string => {
  let current = path.resolve(target);
  const tail: string[] = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync(current), ...tail.reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.join(current, ...tail.reverse());
      tail.push(path.basename(current));
      current = parent;
    }
  }
};

const inside = (child: string, parent: string): boolean => {
  const rel = path.relative(fold(parent), fold(child));
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel));
};
const overlapsForbidden = (real: string, forbidden: string[]) =>
  forbidden.some((f) => { const fr = resolveReal(f); return inside(real, fr) || inside(fr, real); });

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

export function parseExtraRoots(raw: string | undefined, forbidden: string[]): string[] {
  const roots = (raw ?? "").split(path.delimiter).filter(Boolean);
  for (const r of roots) {
    if (!path.isAbsolute(r)) throw new Error(`EXTRA_PATH_ROOTS: "${r}" is not an absolute path`);
    if (overlapsForbidden(resolveReal(r), forbidden)) throw new Error(`EXTRA_PATH_ROOTS: "${r}" overlaps a folder that must stay private`);
  }
  return roots;
}

export async function resolveExtraPaths(items: ExtraPath[], roots: string[], forbidden: string[]): Promise<ExtraPath[]> {
  const fail = (why: string): never => { throw Object.assign(new Error(why), { statusCode: 422 }); };
  if (roots.length === 0) fail("extra paths are not enabled on this server");
  const realRoots = roots.map(resolveReal);
  const out: ExtraPath[] = [];
  for (const it of items) {
    let real: string;
    try {
      real = await fs.promises.realpath(it.path);
      if (!(await fs.promises.stat(real)).isDirectory()) throw new Error();
    } catch {
      return fail(`extra path "${it.path}" is not an existing directory`);
    }
    if (!realRoots.some((r) => inside(real, r))) fail(`extra path "${it.path}" is not inside an allowed root`);
    if (overlapsForbidden(real, forbidden)) fail(`extra path "${it.path}" is not allowed`);
    out.push({ ...it, path: real });
  }
  return out;
}
