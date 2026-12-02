import { lstat, open, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { visibleTo, type Category, type LibraryRegistry } from "../shared/library.ts";
import { assertName } from "../shared/names.ts";
import type { paths } from "../shared/paths.ts";
import { listProfiles, loadProfile } from "../shared/profile.ts";
import type { Caller } from "../shared/types.ts";
import { isPagePath, scanWiki, type WikiPage } from "../shared/wiki.ts";
import { pageTitle } from "../shared/wiki-head.ts";
import { fail, str } from "./ops.ts";
import type { OpResult } from "./ops.ts";
import { hasMarker, inRunDir, isSourcePath, listSource, readSource } from "./source.ts";

const MAX_PAGE_READ = 1024 * 1024;
const TITLE_HEAD = 4096;
const MAX_ITEMS = 500;
const CODE = { name: "code", description: "git 저장소 코드. 세션에서 code_at 도구로 읽는다.", kind: "code", wiki: false } as const;
const notFound = () => fail(404, "category not found");
// One search's limits. Every stop goes through `go` in createWiki, so each one sets truncated the same way.
export const SEARCH = { results: 50, perPage: 5, pages: 2000, ms: 3000, busy: 4, text: 200 } as const;
// Shared by the HTTP query and the MCP tool, so both refuse the same input.
export const searchInput = { type: "object", additionalProperties: false, required: ["q"], properties: { q: { type: "string", minLength: 2, maxLength: 100 }, category: str, item: str } } as const;
// What one search has left; perPage refills at each page.
type Budget = { results: number; perPage: number; pages: number; deadline: number; truncated: boolean };
export type SearchHit = { category: string; item: string; path: string; title: string; line: number; text: string };
export const nameOk = (n: string) => { try { assertName("lot", n); return true; } catch { return false; } };
// A category output folder must be a real directory; a link there could lead anywhere.
export const realDir = (d: string) => lstat(d).then((s) => s.isDirectory() && !s.isSymbolicLink(), () => false);

// First `size` bytes of a regular file; null when the path is missing.
async function head(file: string, size: number, refuseOver?: number): Promise<{ text: string; bytes: number } | null> {
  const fh = await open(file, "r").catch((e) => { if (e?.code === "ENOENT") return null; throw e; });
  if (!fh) return null;
  try {
    const st = await fh.stat();
    if (refuseOver !== undefined && st.size > refuseOver) throw fail(413, "page too large"); // decided on fstat, nothing read
    const buf = Buffer.alloc(Math.min(size, st.size));
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    return { text: buf.subarray(0, bytesRead).toString("utf8"), bytes: st.size };
  } finally { await fh.close(); }
}

// Wiki pages of one item folder (lot or category item) without the service's own log.md; pages null when unreadable.
// Shared by the item list and the admin status so both count the same way.
export async function wikiStats(itemDir: string): Promise<{ pages: WikiPage[] | null; newest: number }> {
  let pages: WikiPage[] | null = [];
  try {
    const s = await lstat(join(itemDir, "wiki")).catch((e) => { if (e?.code === "ENOENT") return null; throw e; });
    if (s?.isDirectory() && !s.isSymbolicLink()) pages = (await scanWiki(join(itemDir, "wiki"))).pages.filter((x) => x.path !== "log.md");
  } catch { pages = null; }
  return { pages, newest: pages?.reduce((m, x) => Math.max(m, x.mtimeMs), 0) ?? 0 };
}

// Wiki pages are written by the lot agent from untrusted logs: names are checked, every segment is lstat'ed (no symlinks), reads are capped.
// Same scope as lot output for chat sessions: login and the chat permission (the /v1 hook), no per-lot rights; a category may be limited to profiles.
// What the wiki functions need of a call: who asks, and where to note category and item for the log.
// signal: the caller went away, so a search stops reading.
export type WikiCtx = { caller: Caller; audit: (a: { category?: string; item?: string; chars?: string; path?: string }) => void; signal?: AbortSignal };
export type WikiOps = {
  listLibrary(ctx: WikiCtx): Promise<OpResult>;
  listItems(ctx: WikiCtx, a: { category: string }): Promise<OpResult>;
  listWikiPages(ctx: WikiCtx, a: { category: string; item: string }): Promise<OpResult>;
  readWikiPage(ctx: WikiCtx, a: { category: string; item: string; path: string }): Promise<OpResult>;
  searchWiki(ctx: WikiCtx, a: { q: string; category?: string; item?: string }): Promise<OpResult>;
};
// The source view is HTTP only: MCP gets WikiOps alone, so its item list stays the output folder and no tool reads source.
export type Wiki = WikiOps & {
  listPages(item: string): Promise<{ pages: unknown[] }>; readPage(item: string, rel: string): Promise<{ path: string; content: string }>;
  listItemsWithSource(ctx: WikiCtx, a: { category: string }): Promise<OpResult>; // the HTTP item list
  listFiles(ctx: WikiCtx, a: { category: string; item: string }): Promise<OpResult>;
  readFile(ctx: WikiCtx, a: { category: string; item: string; path: string }): Promise<OpResult>;
};
// HTTP routes and MCP tools both call these; the lot routes share the page helpers.
// now: the clock of the search deadline; scan: scanWiki (test seams). source: the library with the location check (LIBRARY_ROOTS
// on the gateway, given only with LIBRARY_SOURCE_VIEW=true); absent, the source view is off and the gateway reads no source folder.
export function createWiki(p: ReturnType<typeof paths>, library: LibraryRegistry, o: { now?: () => number; scan?: typeof scanWiki; source?: { categories(): Promise<Category[]> }; log?: (m: string) => void } = {}): Wiki {
  const now = o.now ?? Date.now, scan = o.scan ?? scanWiki;
  // The wiki root and every folder on the way must be real folders and the page a regular file; anything else is 404.
  // shortcut: lstat then open is not atomic; the wiki agent has no tool that makes symlinks, so a swap in between needs NFS write access.
  const checkChain = async (dir: string, segs: string[], missing = "page not found") => {
    for (let i = 0; i <= segs.length; i++) {
      const st = await lstat(join(dir, ...segs.slice(0, i))).catch((e) => { if (e?.code === "ENOENT" || e?.code === "ENOTDIR") return null; throw e; });
      if (!st || st.isSymbolicLink() || (i === segs.length ? !st.isFile() : !st.isDirectory())) throw fail(404, missing);
    }
  };
  // item: the folder that holds wiki/ (lotOut(lot), or <category out>/<item>).
  const listPages = async (item: string) => {
    const dir = join(item, "wiki");
    for (const d of [item, dir]) {
      const st = await lstat(d).catch(() => null);
      if (!st || st.isSymbolicLink() || !st.isDirectory()) return { pages: [] };
    }
    const out = [];
    for (const pg of (await scanWiki(dir)).pages) {
      const h = await head(join(dir, ...pg.path.split("/")), TITLE_HEAD).catch(() => null);
      out.push({ path: pg.path, title: pageTitle(h?.text ?? "", pg.path), bytes: pg.bytes, updatedAt: new Date(pg.mtimeMs).toISOString() });
    }
    return { pages: out };
  };
  const readPage = async (item: string, rel: string) => {
    const segs = rel.split("/");
    await checkChain(item, ["wiki", ...segs]);
    const h = await head(join(item, "wiki", ...segs), MAX_PAGE_READ, MAX_PAGE_READ);
    if (!h) throw fail(404, "page not found");
    return { path: rel, content: h.text };
  };

  // The registry as written (no location check) decides what a caller sees; only the source view below reads a source folder.
  const mayUse = (c: Caller, cat: Category) => c.admin || cat.profiles.length === 0 || c.profiles.some((pr) => visibleTo(cat, pr));
  const codeRepos = async (c: Caller) => {
    const names = c.admin ? await listProfiles(p).catch(() => [] as string[]) : c.profiles;
    const found = await Promise.all(names.map((n) => loadProfile(p, n).then((x) => x.codeRepos, () => [] as string[]))); // a profile that fails to load is skipped
    return [...new Set(found.flat())].sort();
  };
  // A category the caller may not see answers exactly like a missing one; a bad name is the same 404, never a 500.
  const category = async (c: Caller, name: string) => {
    let ok = true;
    try { assertName("category", name); } catch { ok = false; }
    const cat = ok ? (await library.registry()).find((x) => x.name === name) : undefined;
    if (!cat || !mayUse(c, cat)) throw notFound();
    return cat;
  };

  // Item folders of a category: real folders with item names, by name. withFileTypes marks a symlinked folder as a link, so links never become items.
  const itemDirs = async (dir: string) => (await readdir(dir, { withFileTypes: true }).catch((e) => { if (e?.code === "ENOENT" || e?.code === "ENOTDIR") return []; throw e; }))
    .filter((d) => d.isDirectory() && nameOk(d.name)).map((d) => d.name).sort();
  // The one check of a search's limits: false, and truncated, once a limit is reached with more left to read.
  // k: what the next step spends (a page, or a hit of the current page); none: only the deadline, the result count and the caller.
  const go = (b: Budget, signal: AbortSignal | undefined, k?: "pages" | "perPage") => {
    if (!signal?.aborted && now() < b.deadline && b.results > 0 && (!k || b[k] > 0)) {
      if (k === "perPage") { b.perPage--; b.results--; } else if (k === "pages") { b.pages--; b.perPage = SEARCH.perPage; }
      return true;
    }
    b.truncated = true;
    return false;
  };
  let searching = 0;
  // The checked source root of cat (a wiki-off library category the caller may see), as the agent server would give it to a
  // session; undefined when this gateway's check left the category out or the root is, or lies in, a run folder (inRunDir).
  // Permission and wiki-off are checked again on the entry categories() returns, so an admin edit between the two reads
  // cannot serve a new source under an old permission.
  const checkedRoot = async (c: Caller, cat: Category) => {
    const now = (await o.source!.categories()).find((x) => x.name === cat.name);
    if (now && (now.builtin || now.wiki || !mayUse(c, now))) throw notFound();
    return now && !(await inRunDir(now.sourceRoot)) ? now.sourceRoot : undefined;
  };
  // Off is answered before anything is looked up.
  const sourceRoot = async (c: Caller, name: string) => {
    if (!o.source) throw fail(404, "source view is off");
    const cat = await category(c, name);
    if (cat.builtin || cat.wiki) throw notFound(); // the lot, a wiki-on category and code have no source view
    return checkedRoot(c, cat);
  };

  const ok = (body: unknown): OpResult => ({ status: 200, body });
  const wiki: Wiki = {
    listPages, readPage,
    // With the source view on, a wiki-off category lists its source items (an item holding a run-folder marker left out);
    // anything else is listItems. HTTP only: MCP calls listItems, so source item names never travel over MCP.
    async listItemsWithSource(ctx, a) {
      const cat = o.source && a.category !== "code" ? await category(ctx.caller, a.category) : undefined;
      if (!cat || cat.builtin || cat.wiki) return wiki.listItems(ctx, a);
      ctx.audit({ category: a.category });
      const root = await checkedRoot(ctx.caller, cat);
      const names = root ? (await itemDirs(root)).slice(0, MAX_ITEMS) : [];
      const shown = [];
      for (let i = 0; i < names.length; i += 8) {
        shown.push(...await Promise.all(names.slice(i, i + 8).map(async (n) => ((await hasMarker(join(root!, n))) ? [] : [{ name: n, pages: null, wikiUpdatedAt: null }]))));
      }
      return ok({ items: shown.flat() });
    },
    async listLibrary(ctx) {
      const c = ctx.caller;
      const cats = (await library.registry()).filter((x) => mayUse(c, x)).map((x) => ({ name: x.name, description: x.description, kind: x.builtin ? "lot" : "library", wiki: x.wiki }));
      return ok({ categories: [...cats, ...((await codeRepos(c)).length ? [CODE] : [])] });
    },
    async listItems(ctx, { category: name }) {
      if (name === "code") {
        const repos = await codeRepos(ctx.caller);
        if (!repos.length) throw notFound();
        ctx.audit({ category: name });
        return ok({ items: repos.slice(0, MAX_ITEMS).map((n) => ({ name: n, pages: null, wikiUpdatedAt: null })) });
      }
      const cat = await category(ctx.caller, name);
      ctx.audit({ category: name });
      if (!cat.builtin && !(await realDir(cat.outRoot))) return ok({ items: [] });
      const dirs = (await itemDirs(cat.outRoot)).slice(0, MAX_ITEMS);
      const items = [];
      for (let i = 0; i < dirs.length; i += 8) {
        items.push(...await Promise.all(dirs.slice(i, i + 8).map(async (n) => {
          const { pages, newest } = await wikiStats(join(cat.outRoot, n));
          return { name: n, pages: pages ? pages.length : null, wikiUpdatedAt: newest ? new Date(newest).toISOString() : null };
        })));
      }
      return ok({ items });
    },
    async listWikiPages(ctx, a) {
      const cat = await category(ctx.caller, a.category);
      assertName("lot", a.item);
      ctx.audit({ category: cat.name, item: a.item });
      if (!cat.builtin && !(await realDir(cat.outRoot))) return ok({ pages: [] });
      return ok(await listPages(join(cat.outRoot, a.item)));
    },
    async readWikiPage(ctx, a) {
      const cat = await category(ctx.caller, a.category);
      assertName("lot", a.item);
      if (!isPagePath(a.path)) throw fail(400, "invalid page path");
      ctx.audit({ category: cat.name, item: a.item });
      if (!cat.builtin && !(await realDir(cat.outRoot))) throw fail(404, "page not found");
      return ok(await readPage(join(cat.outRoot, a.item), a.path));
    },
    // Every line of every wiki page (log.md aside) in the wiki-on categories the caller may see, matched literally after toLowerCase on both sides.
    // shortcut: no index, each request reads the pages within SEARCH; build an index when the wikis outgrow the deadline.
    async searchWiki(ctx, a) {
      if (searching >= SEARCH.busy) throw fail(503, "search is busy, try again"); // taken before any await, so the cap is exact
      searching++;
      try {
        const cats = a.category !== undefined ? [await category(ctx.caller, a.category)] : (await library.registry()).filter((x) => mayUse(ctx.caller, x));
        if (a.item !== undefined) assertName("lot", a.item);
        ctx.audit({ ...(a.category !== undefined ? { category: a.category } : {}), chars: String([...a.q].length) }); // never the text itself
        const q = a.q.toLowerCase(), b: Budget = { results: SEARCH.results, perPage: 0, pages: SEARCH.pages, deadline: now() + SEARCH.ms, truncated: false };
        const results: SearchHit[] = [];
        // Only the error code and the category name: never the search text or a path. Once per category per search.
        const noted = new Set<string>();
        const unreadable = (cat: string, e: any) => { if (!noted.has(cat)) { noted.add(cat); o.log?.(`wiki search: category "${cat}" not readable (${e?.code ?? "error"})`); } };
        search: for (const cat of cats.filter((x) => x.wiki)) {
          if (!cat.builtin && !(await realDir(cat.outRoot))) continue;
          // A category or item that cannot be read (no access, removed mid-scan) has no pages, as wikiStats counts it; the search goes on.
          for (const item of a.item !== undefined ? [a.item] : await itemDirs(cat.outRoot).catch((e) => { unreadable(cat.name, e); return [] as string[]; })) {
            if (!go(b, ctx.signal)) break search;
            const dir = join(cat.outRoot, item, "wiki");
            if (!(await realDir(join(cat.outRoot, item))) || !(await realDir(dir))) continue;
            // shortcut: scanWiki stops after 2,000 entries of one wiki without saying so; pages past them are never searched.
            for (const pg of (await scan(dir).catch((e) => { unreadable(cat.name, e); return null; }))?.pages ?? []) {
              if (pg.path === "log.md") continue;
              if (!go(b, ctx.signal, "pages")) break search;
              if (pg.bytes > MAX_PAGE_READ) continue;
              const h = await head(join(dir, ...pg.path.split("/")), MAX_PAGE_READ, MAX_PAGE_READ).catch(() => null); // grew past the cap or went away: skipped
              const lower = h?.text.toLowerCase();
              if (!h || !lower?.includes(q)) continue;
              const lines = h.text.split("\n"), low = lower.split("\n"); // toLowerCase never adds or removes a line break
              const title = pageTitle(Buffer.from(h.text).subarray(0, TITLE_HEAD).toString("utf8"), pg.path); // the list's rule: the first TITLE_HEAD bytes
              for (let i = 0; i < low.length; i++) {
                if (!low[i].includes(q)) continue;
                if (!go(b, ctx.signal, "perPage")) break;
                results.push({ category: cat.name, item, path: pg.path, title, line: i + 1, text: [...lines[i].replace(/\r$/, "")].slice(0, SEARCH.text).join("") });
              }
            }
          }
        }
        return ok({ results, truncated: b.truncated });
      } finally { searching--; }
    },
    // A missing item, a symlinked item and a category left out here all list as empty, so nothing tells them apart.
    // shortcut: each call re-runs categories() (a realpath per category); cache it if the registry grows large.
    async listFiles(ctx, a) {
      const root = await sourceRoot(ctx.caller, a.category);
      assertName("lot", a.item);
      ctx.audit({ category: a.category, item: a.item });
      if (!root || !(await realDir(join(root, a.item)))) return ok({ files: [], truncated: false });
      return ok(await listSource(join(root, a.item)));
    },
    // Every step from the item folder to the file must be a real folder or file (the chain the wiki pages get); anything else is 404.
    // shortcut: a folder on the way swapped for a link between the check and the open is followed (O_NOFOLLOW covers only the file);
    // that needs write access to the source, upgrade to an fd-relative walk if untrusted writers share it.
    async readFile(ctx, a) {
      const root = await sourceRoot(ctx.caller, a.category);
      assertName("lot", a.item);
      if (!isSourcePath(a.path)) throw fail(400, "invalid file path");
      ctx.audit({ category: a.category, item: a.item, path: a.path });
      if (!root) throw fail(404, "file not found");
      const segs = [a.item, ...a.path.split("/")];
      await checkChain(root, segs, "file not found");
      // no folder on the way (the root and above were checked in checkedRoot) may hold a run-folder marker
      for (let i = 1; i < segs.length; i++) if (await hasMarker(join(root, ...segs.slice(0, i)))) throw fail(404, "file not found");
      return ok({ path: a.path, ...(await readSource(join(root, ...segs))) });
    },
  };
  return wiki;
}

export function registerWiki(v1: FastifyInstance, p: ReturnType<typeof paths>, wiki: Wiki): void {
  const ctx = (req: FastifyRequest): WikiCtx => ({ caller: req.caller!, audit: (a) => { req.audit = a; } });
  const body = async (r: Promise<OpResult>) => (await r).body;
  v1.get<{ Params: { lot: string } }>("/lots/:lot/wiki", async (req) => {
    assertName("lot", req.params.lot);
    req.audit = { lot: req.params.lot };
    return wiki.listPages(p.lotOut(req.params.lot));
  });
  v1.get<{ Params: { lot: string; "*": string } }>("/lots/:lot/wiki/*", async (req) => {
    assertName("lot", req.params.lot);
    const rel = req.params["*"];
    if (!isPagePath(rel)) throw fail(400, "invalid page path");
    req.audit = { lot: req.params.lot };
    return wiki.readPage(p.lotOut(req.params.lot), rel);
  });


  v1.get("/library", (req) => body(wiki.listLibrary(ctx(req))));
  v1.get<{ Querystring: { q: string; category?: string; item?: string } }>("/library/search", { schema: { querystring: searchInput } }, (req, reply) => {
    const ac = new AbortController();
    reply.raw.once("close", () => ac.abort()); // also fires after the answer is sent, when nothing reads any more
    return body(wiki.searchWiki({ ...ctx(req), signal: ac.signal }, req.query));
  });
  v1.get<{ Params: { category: string } }>("/library/:category/items", (req) => body(wiki.listItemsWithSource(ctx(req), req.params)));
  v1.get<{ Params: { category: string; item: string } }>("/library/:category/:item/wiki", (req) => body(wiki.listWikiPages(ctx(req), req.params)));
  v1.get<{ Params: { category: string; item: string; "*": string } }>("/library/:category/:item/wiki/*", (req) => body(wiki.readWikiPage(ctx(req), { category: req.params.category, item: req.params.item, path: req.params["*"] })));
  v1.get<{ Params: { category: string; item: string } }>("/library/:category/:item/files", (req) => body(wiki.listFiles(ctx(req), req.params)));
  v1.get<{ Params: { category: string; item: string; "*": string } }>("/library/:category/:item/files/*", (req) => body(wiki.readFile(ctx(req), { category: req.params.category, item: req.params.item, path: req.params["*"] })));
}
