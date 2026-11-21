import { lstat, open, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { visibleTo, type Category, type LibraryRegistry } from "../shared/library.ts";
import { assertName } from "../shared/names.ts";
import type { paths } from "../shared/paths.ts";
import { listProfiles, loadProfile } from "../shared/profile.ts";
import type { Caller } from "../shared/types.ts";
import { isPagePath, scanWiki, type WikiPage } from "../shared/wiki.ts";
import { fail } from "./ops.ts";

const MAX_PAGE_READ = 1024 * 1024;
const TITLE_HEAD = 4096;
const MAX_ITEMS = 500;
const CODE = { name: "code", description: "git 저장소 코드. 세션에서 code_at 도구로 읽는다.", kind: "code", wiki: false } as const;
const notFound = () => fail(404, "category not found");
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

// A leading BOM (files saved by Windows editors) must not hide a first-line heading.
const titleOf = (text: string, path: string) => /^# +(.+?)\s*$/m.exec(text.startsWith("﻿") ? text.slice(1) : text)?.[1] ?? path.split("/").pop()!.replace(/\.md$/, "");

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
export function registerWiki(v1: FastifyInstance, p: ReturnType<typeof paths>, library: LibraryRegistry): void {
  // The wiki root and every folder on the way must be real folders and the page a regular file; anything else is 404.
  // shortcut: lstat then open is not atomic; the wiki agent has no tool that makes symlinks, so a swap in between needs NFS write access.
  const checkChain = async (dir: string, segs: string[]) => {
    for (let i = 0; i <= segs.length; i++) {
      const st = await lstat(join(dir, ...segs.slice(0, i))).catch((e) => { if (e?.code === "ENOENT" || e?.code === "ENOTDIR") return null; throw e; });
      if (!st || st.isSymbolicLink() || (i === segs.length ? !st.isFile() : !st.isDirectory())) throw fail(404, "page not found");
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
      out.push({ path: pg.path, title: titleOf(h?.text ?? "", pg.path), bytes: pg.bytes, updatedAt: new Date(pg.mtimeMs).toISOString() });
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

  v1.get<{ Params: { lot: string } }>("/lots/:lot/wiki", async (req) => {
    assertName("lot", req.params.lot);
    req.audit = { lot: req.params.lot };
    return listPages(p.lotOut(req.params.lot));
  });
  v1.get<{ Params: { lot: string; "*": string } }>("/lots/:lot/wiki/*", async (req) => {
    assertName("lot", req.params.lot);
    const rel = req.params["*"];
    if (!isPagePath(rel)) throw fail(400, "invalid page path");
    req.audit = { lot: req.params.lot };
    return readPage(p.lotOut(req.params.lot), rel);
  });

  // The gateway reads the file as written (no location check) and never touches a source folder.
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

  v1.get("/library", async (req) => {
    const c = req.caller!;
    const cats = (await library.registry()).filter((x) => mayUse(c, x)).map((x) => ({ name: x.name, description: x.description, kind: x.builtin ? "lot" : "library", wiki: x.wiki }));
    return { categories: [...cats, ...((await codeRepos(c)).length ? [CODE] : [])] };
  });

  v1.get<{ Params: { category: string } }>("/library/:category/items", async (req) => {
    const name = req.params.category;
    if (name === "code") {
      const repos = await codeRepos(req.caller!);
      if (!repos.length) throw notFound();
      req.audit = { category: name };
      return { items: repos.slice(0, MAX_ITEMS).map((n) => ({ name: n, pages: null, wikiUpdatedAt: null })) };
    }
    const cat = await category(req.caller!, name);
    req.audit = { category: name };
    if (!cat.builtin && !(await realDir(cat.outRoot))) return { items: [] };
    // withFileTypes marks a symlinked folder as a link, not a directory, so links never become items.
    const dirs = (await readdir(cat.outRoot, { withFileTypes: true }).catch((e) => { if (e?.code === "ENOENT" || e?.code === "ENOTDIR") return []; throw e; }))
      .filter((d) => d.isDirectory() && nameOk(d.name)).map((d) => d.name).sort().slice(0, MAX_ITEMS);
    const items = [];
    for (let i = 0; i < dirs.length; i += 8) {
      items.push(...await Promise.all(dirs.slice(i, i + 8).map(async (n) => {
        const { pages, newest } = await wikiStats(join(cat.outRoot, n));
        return { name: n, pages: pages ? pages.length : null, wikiUpdatedAt: newest ? new Date(newest).toISOString() : null };
      })));
    }
    return { items };
  });

  v1.get<{ Params: { category: string; item: string } }>("/library/:category/:item/wiki", async (req) => {
    const cat = await category(req.caller!, req.params.category);
    assertName("lot", req.params.item);
    req.audit = { category: cat.name, item: req.params.item };
    if (!cat.builtin && !(await realDir(cat.outRoot))) return { pages: [] };
    return listPages(join(cat.outRoot, req.params.item));
  });
  v1.get<{ Params: { category: string; item: string; "*": string } }>("/library/:category/:item/wiki/*", async (req) => {
    const cat = await category(req.caller!, req.params.category);
    assertName("lot", req.params.item);
    const rel = req.params["*"];
    if (!isPagePath(rel)) throw fail(400, "invalid page path");
    req.audit = { category: cat.name, item: req.params.item };
    if (!cat.builtin && !(await realDir(cat.outRoot))) throw fail(404, "page not found");
    return readPage(join(cat.outRoot, req.params.item), rel);
  });
}
