import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { inside, overlapsReal, resolveExtraPaths } from "./extra-paths.ts";
import { assertName, DEVICE_RE } from "./names.ts";
import { paths } from "./paths.ts";

export type RawCategory = { name: string; source?: string; description?: string; wiki?: boolean; guide?: string; profiles?: string[]; wikiProfile?: string; wikiMaxConcurrent?: number };
export type Category = {
  name: string; description: string; wiki: boolean; guide?: string; profiles: string[]; // [] = every profile
  wikiProfile?: string; wikiMaxConcurrent?: number; // unset: WIKI_PROFILE / no category cap
  builtin: boolean;       // true only for "lot"
  sourceRoot: string;     // lot: LOG_ROOT
  outRoot: string;        // lot: paths().lotsRoot; others: <paths().libraryRoot>/<name> (default <nfs>/agent/lots and <nfs>/agent/library)
};
export const MAX_CATEGORIES = 50, MAX_DESCRIPTION = 200, MAX_GUIDE = 4000;
const LOT_DESCRIPTION = "생산 lot 로그";
export const MAX_BYTES = 1 << 20;
const MAX_PROFILES = 50, MAX_WIKI_CONCURRENT = 100;
// Controls (and NEL, LS, PS) would break a line of the system prompt; the guide is free text, so it may keep tab, LF and CR.
const badChar = (t: string, allowWs: boolean) => [...t].some((ch) => { const c = ch.codePointAt(0)!; return (c < 32 && !(allowWs && (c === 9 || c === 10 || c === 13))) || c === 127 || (!allowWs && (c === 0x85 || c === 0x2028 || c === 0x2029)); });
// Only the keys that are set, so a category without them stays exactly as it was.
const wikiOpts = (c?: RawCategory) => ({ ...(c?.wikiProfile !== undefined && { wikiProfile: c.wikiProfile }), ...(c?.wikiMaxConcurrent !== undefined && { wikiMaxConcurrent: c.wikiMaxConcurrent }) });
const KEYS =new Set(["name", "source", "description", "wiki", "guide", "profiles", "wikiProfile", "wikiMaxConcurrent"]);

// Errors name the item and the rule only: a path value could reveal the server layout to an admin screen.
export function parseLibrary(text: string): RawCategory[] {
  const bad = (why: string): never => { throw new Error(`library.json: ${why}`); };
  if (Buffer.byteLength(text) > MAX_BYTES) return bad("file is larger than 1 MiB");
  // Hand-edited files on Windows often start with a BOM.
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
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
    // Names are one folder each on a case-insensitive share, so they compare folded; only exactly "lot" is the built-in.
    const lower = name.toLowerCase();
    if (lower === "code" || (lower === "lot" && name !== "lot")) return bad(`${at}: reserved name`);
    if (DEVICE_RE.test(name) || name.endsWith(".")) return bad(`${at}: name is not usable as a folder name`);
    if (seen.has(lower)) return bad(`${at}: duplicate name`);
    seen.add(lower);
    if (Object.keys(o).some((k) => !KEYS.has(k))) return bad(`${at}: unknown key`);
    const lot = name === "lot";
    if (lot && (o.source !== undefined || o.profiles !== undefined)) return bad(`${at}: the lot entry may only set description, wiki, guide, wikiProfile and wikiMaxConcurrent`);
    if (!lot) {
      const s = o.source;
      if (typeof s !== "string" || s.length > 1024 || !path.isAbsolute(s) || s.includes("\0") || s.includes(path.delimiter)) {
        return bad(`${at}: source must be an absolute path of at most 1024 characters without NUL or the path list separator`);
      }
      if (o.description === undefined) return bad(`${at}: description is required`);
    }
    const d = o.description;
    if (d !== undefined && (typeof d !== "string" || !d.trim() || d.length > MAX_DESCRIPTION || badChar(d, false))) return bad(`${at}: description must be one line of 1 to ${MAX_DESCRIPTION} characters without control characters`);
    if (o.wiki !== undefined && typeof o.wiki !== "boolean") return bad(`${at}: wiki must be a boolean`);
    const g = o.guide;
    if (g !== undefined && (typeof g !== "string" || g.length > MAX_GUIDE)) return bad(`${at}: guide must be a string of at most ${MAX_GUIDE} characters`);
    if (typeof g === "string" && badChar(g, true)) return bad(`${at}: guide must not contain control characters`);
    // A wiki without a guide runs on the default guide of its kind (wikiPrompt); a lot guide, once written, must still not be blank.
    if (lot && g !== undefined && !(g as string).trim()) return bad(`${at}: guide must not be empty`);
    const pr = o.profiles;
    if (pr !== undefined) {
      if (!Array.isArray(pr) || pr.length > MAX_PROFILES || pr.some((p) => typeof p !== "string")) return bad(`${at}: profiles must be an array of at most ${MAX_PROFILES} strings`);
      for (const p of pr as string[]) try { assertName("profile", p); } catch { return bad(`${at}: profiles holds an invalid profile name`); }
      if (new Set(pr).size !== pr.length) return bad(`${at}: profiles holds a duplicate`);
    }
    const wp = o.wikiProfile, wm = o.wikiMaxConcurrent;
    if (wp !== undefined) { if (typeof wp !== "string") return bad(`${at}: wikiProfile must be a string`); try { assertName("profile", wp); } catch { return bad(`${at}: wikiProfile is not a valid profile name`); } }
    if (wm !== undefined && (!Number.isInteger(wm) || (wm as number) < 1 || (wm as number) > MAX_WIKI_CONCURRENT)) return bad(`${at}: wikiMaxConcurrent must be an integer from 1 to ${MAX_WIKI_CONCURRENT}`);
    return o as RawCategory;
  });
  const key = (p: string) => (process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p));
  out.forEach((a, i) => out.forEach((b, j) => {
    if (i < j && a.source && b.source && (inside(key(a.source), key(b.source)) || inside(key(b.source), key(a.source)))) bad(`items ${i} (${a.name}) and ${j} (${b.name}): sources must not contain one another`);
  }));
  return out;
}

// scriptRoot: SCRIPT_ROOT; a category whose source overlaps it is left out with its own warning (its scripts may hold credentials).
// anySource: LIBRARY_ANY_SOURCE=true; a source may be any existing folder without roots, every other check stays.
export type LibraryConfig = { nfsRoot: string; logRoot: string; roots: string[]; forbidden: string[]; scriptRoot?: string; anySource?: boolean; log: (m: string) => void;
  _pause?: (at: "read" | "build", seq: number) => Promise<void>; // test only: holds a call right after its read and right before its result is kept, to try the read-order guards
};
export type Library = {
  categories(): Promise<Category[]>;           // builtin lot first; re-reads the file; keeps the last good content on a bad read (logs once per change)
  sources(): Promise<string[]>;               // throws 503 while the file has never been read in this process; sourceRoot of every non-builtin category in the file (shape-valid), for the extra-path forbidden set
};

// Separate from Library so the many test fakes of Library keep compiling; only the gateway needs it.
export type LibraryRegistry = { registry(): Promise<Category[]> };  // lot first, then every shape-valid category of the file with NO per-server location check (what the gateway shows; only its source view reads a source, through categories()); same bad-read rule as categories()

export function createLibrary(cfg: LibraryConfig): Library & LibraryRegistry {
  const p = paths(cfg.nfsRoot, cfg.logRoot);
  let lastGood: RawCategory[] = [];
  let everRead = false; // a clean parse (or a missing file) has happened in this process
  const logged = new Map<string, string>(); // key -> last message, so an unchanged problem is logged once
  const logOnce = (key: string, msg: string) => { if (logged.get(key) !== msg) { logged.set(key, msg); cfg.log(msg); } };

  // A read that finishes after a newer one must not replace its result.
  let seq = 0, readSeq = 0, done = { seq: 0, out: [] as Category[] };
  const read = async (my: number): Promise<RawCategory[]> => {
    try {
      let text = "[]";
      try {
        if ((await stat(p.libraryFile)).size > MAX_BYTES) throw new Error("library.json: file is larger than 1 MiB");
        text = await readFile(p.libraryFile, "utf8");
      } catch (e: any) {
        // The message of a file system error holds the full path; only its code is logged.
        if (e?.code === "ENOENT") { text = "[]"; await stat(path.join(path.dirname(p.registryDir), "library.json")).then(() => logOnce("old", "library.json found at the old location agent/library.json; move it to agent/registry/library.json"), () => {}); } else if (e?.code) throw new Error(`read failed (${e.code})`); else throw e;
      }
      const v = parseLibrary(text);
      await cfg._pause?.("read", my);
      everRead = true;
      if (my > readSeq) { readSeq = my; lastGood = v; }
      logged.delete("file");
    } catch (e: any) { logOnce("file", `library file unreadable, keeping last good: ${e.message}`); }
    return lastGood;
  };

  const lotOf = (raw: RawCategory[]): Category => {
    const o = raw.find((c) => c.name === "lot");
    return { name: "lot", description: o?.description ?? LOT_DESCRIPTION, wiki: o?.wiki ?? true, guide: o?.guide, profiles: [], ...wikiOpts(o), builtin: true, sourceRoot: cfg.logRoot, outRoot: p.lotsRoot };
  };

  return {
    async registry() {
      const raw = await read(++seq);
      return [lotOf(raw), ...raw.filter((c) => c.name !== "lot").map((c): Category => ({ name: c.name, description: c.description!, wiki: c.wiki ?? false, guide: c.guide, profiles: c.profiles ?? [], ...wikiOpts(c), builtin: false, sourceRoot: c.source!, outRoot: path.join(p.libraryRoot, c.name) }))];
    },
    async categories() {
      const my = ++seq, raw = await read(my);
      const out: Category[] = [lotOf(raw)];
      // Only categories() logs this; the gateway calls it only for its source view, which is off without roots, so it never logs it.
      const off = cfg.roots.length === 0 && !cfg.anySource;
      const unused = off ? raw.filter((c) => c.name !== "lot").length : 0;
      if (unused) logOnce("noroots", `library: ${unused} registered categories are not used on this server because LIBRARY_ROOTS is not set`); else logged.delete("noroots");
      for (const c of raw) {
        if (c.name === "lot" || off) continue;
        if (cfg.scriptRoot && await overlapsReal(c.source!, cfg.scriptRoot)) { logOnce(`cat:${c.name}`, `library category "${c.name}" left out: its source overlaps the script root (SCRIPT_ROOT)`); continue; }
        try {
          const [r] = await resolveExtraPaths([{ path: c.source! }], cfg.roots, cfg.forbidden, cfg.anySource);
          logged.delete(`cat:${c.name}`);
          out.push({ name: c.name, description: c.description!, wiki: c.wiki ?? false, guide: c.guide, profiles: c.profiles ?? [], ...wikiOpts(c), builtin: false, sourceRoot: r.path, outRoot: path.join(p.libraryRoot, c.name) });
        } catch { logOnce(`cat:${c.name}`, `library category "${c.name}" left out: its source is not an existing folder${cfg.anySource ? "" : " inside the library roots"}, or overlaps a private folder`); }
      }
      // Symlinks can make two different texts one folder; the later one in file order goes.
      const kept = out.filter((c, i) => {
        const dup = out.slice(0, i).find((e) => inside(c.sourceRoot, e.sourceRoot) || inside(e.sourceRoot, c.sourceRoot));
        if (dup && !c.builtin) logOnce(`dup:${c.name}`, `library category "${c.name}" left out: its source overlaps the one of "${dup.name}"`);
        else if (!dup) logged.delete(`dup:${c.name}`);
        return !dup || c.builtin;
      });
      await cfg._pause?.("build", my);
      if (my < done.seq) return done.out;
      done = { seq: my, out: kept };
      return kept;
    },
    sources: async () => {
      const raw = await read(++seq);
      // Without any good read the forbidden set would be empty and a restricted source could be attached; fail closed.
      if (!everRead) throw Object.assign(new Error("library registry is not readable"), { statusCode: 503 });
      return raw.filter((c) => c.name !== "lot").map((c) => c.source!);
    },
  };
}

export const visibleTo = (c: Category, profile: string) => c.profiles.length === 0 || c.profiles.includes(profile);
