import { readFile } from "node:fs/promises";
import path from "node:path";
import { inside, resolveExtraPaths } from "./extra-paths.ts";
import { assertName } from "./names.ts";
import { paths } from "./paths.ts";

export type RawCategory = { name: string; source?: string; description?: string; wiki?: boolean; guide?: string; profiles?: string[] };
export type Category = {
  name: string; description: string; wiki: boolean; guide?: string; profiles: string[]; // [] = every profile
  builtin: boolean;       // true only for "lot"
  sourceRoot: string;     // lot: LOG_ROOT
  outRoot: string;        // lot: <nfs>/agent/lots; others: <nfs>/agent/library/<name>
};
export const MAX_CATEGORIES = 50, MAX_DESCRIPTION = 200, MAX_GUIDE = 4000;
const LOT_DESCRIPTION = "생산 lot 로그";
const KEYS = new Set(["name", "source", "description", "wiki", "guide", "profiles"]);

// Errors name the item and the rule only: a path value could reveal the server layout to an admin screen.
export function parseLibrary(text: string): RawCategory[] {
  const bad = (why: string): never => { throw new Error(`library.json: ${why}`); };
  let v: unknown;
  try { v = JSON.parse(text); } catch { return bad("not valid JSON"); }
  if (!Array.isArray(v)) return bad("must be an array");
  if (v.length > MAX_CATEGORIES) return bad(`at most ${MAX_CATEGORIES} categories`);
  const seen = new Set<string>();
  const out = v.map((it, i): RawCategory => {
    if (typeof it !== "object" || it === null || Array.isArray(it)) return bad(`item ${i} must be an object`);
    const o = it as Record<string, unknown>;
    if (typeof o.name !== "string") return bad(`item ${i}: name must be a string`);
    const name = o.name, at = `item ${i} (${name.length <= 64 ? name : "?"})`;
    try { assertName("category", name); } catch (e: any) { return bad(`item ${i}: ${e.message}`); }
    if (name === "code") return bad(`${at}: "code" is a reserved name`);
    if (seen.has(name)) return bad(`${at}: duplicate name`);
    seen.add(name);
    if (Object.keys(o).some((k) => !KEYS.has(k))) return bad(`${at}: unknown key`);
    const lot = name === "lot";
    if (lot && (o.source !== undefined || o.profiles !== undefined)) return bad(`${at}: the lot entry may only set description, wiki and guide`);
    if (!lot) {
      const s = o.source;
      if (typeof s !== "string" || s.length > 1024 || !path.isAbsolute(s) || s.includes("\0") || s.includes(path.delimiter)) {
        return bad(`${at}: source must be an absolute path of at most 1024 characters without NUL or the path list separator`);
      }
      if (o.description === undefined) return bad(`${at}: description is required`);
    }
    const d = o.description;
    if (d !== undefined && (typeof d !== "string" || !d || d.length > MAX_DESCRIPTION || /[\r\n\v\f]/.test(d))) return bad(`${at}: description must be one line of 1 to ${MAX_DESCRIPTION} characters`);
    if (o.wiki !== undefined && typeof o.wiki !== "boolean") return bad(`${at}: wiki must be a boolean`);
    const g = o.guide;
    if (g !== undefined && (typeof g !== "string" || g.length > MAX_GUIDE)) return bad(`${at}: guide must be a string of at most ${MAX_GUIDE} characters`);
    // The built-in lot has its own guide, so only other categories need one when the wiki is on.
    if (!lot && o.wiki === true && !g) return bad(`${at}: guide is required when wiki is true`);
    if (o.profiles !== undefined && (!Array.isArray(o.profiles) || o.profiles.some((p) => typeof p !== "string"))) return bad(`${at}: profiles must be an array of strings`);
    return o as RawCategory;
  });
  const key = (p: string) => (process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p));
  out.forEach((a, i) => out.forEach((b, j) => {
    if (i < j && a.source && b.source && (inside(key(a.source), key(b.source)) || inside(key(b.source), key(a.source)))) bad(`items ${i} (${a.name}) and ${j} (${b.name}): sources must not contain one another`);
  }));
  return out;
}

export type LibraryConfig = { nfsRoot: string; logRoot: string; roots: string[]; forbidden: string[]; log: (m: string) => void };
export type Library = {
  categories(): Promise<Category[]>;           // builtin lot first; re-reads the file; keeps the last good content on a bad read (logs once per change)
  sources(): Promise<string[]>;                // sourceRoot of every non-builtin category in the file (shape-valid), for the extra-path forbidden set
};

export function createLibrary(cfg: LibraryConfig): Library {
  const p = paths(cfg.nfsRoot, cfg.logRoot);
  let lastGood: RawCategory[] = [];
  const logged = new Map<string, string>(); // key -> last message, so an unchanged problem is logged once
  const logOnce = (key: string, msg: string) => { if (logged.get(key) !== msg) { logged.set(key, msg); cfg.log(msg); } };

  const read = async (): Promise<RawCategory[]> => {
    try {
      const text = await readFile(p.libraryFile, "utf8").catch((e) => { if (e?.code === "ENOENT") return "[]"; throw e; });
      lastGood = parseLibrary(text);
      logged.delete("file");
    } catch (e: any) { logOnce("file", `library file unreadable, keeping last good: ${e.message}`); }
    return lastGood;
  };

  return {
    async categories() {
      const raw = await read();
      const o = raw.find((c) => c.name === "lot");
      const out: Category[] = [{ name: "lot", description: o?.description ?? LOT_DESCRIPTION, wiki: o?.wiki ?? true, guide: o?.guide, profiles: [], builtin: true, sourceRoot: cfg.logRoot, outRoot: p.lotsRoot }];
      for (const c of raw) {
        if (c.name === "lot" || cfg.roots.length === 0) continue;
        try {
          const [r] = await resolveExtraPaths([{ path: c.source! }], cfg.roots, cfg.forbidden);
          logged.delete(`cat:${c.name}`);
          out.push({ name: c.name, description: c.description!, wiki: c.wiki ?? false, guide: c.guide, profiles: c.profiles ?? [], builtin: false, sourceRoot: r.path, outRoot: path.join(p.libraryRoot, c.name) });
        } catch { logOnce(`cat:${c.name}`, `library category "${c.name}" left out: its source is not an existing folder inside the library roots, or overlaps a private folder`); }
      }
      return out;
    },
    sources: async () => (await read()).filter((c) => c.name !== "lot").map((c) => c.source!),
  };
}

export const visibleTo = (c: Category, profile: string) => c.profiles.length === 0 || c.profiles.includes(profile);
