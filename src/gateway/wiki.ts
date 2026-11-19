import { lstat, open } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { assertName } from "../shared/names.ts";
import type { paths } from "../shared/paths.ts";
import { isPagePath, scanWiki } from "../shared/wiki.ts";
import { fail } from "./ops.ts";

const MAX_PAGE_READ = 1024 * 1024;
const TITLE_HEAD = 4096;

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

// Wiki pages are written by the lot agent from untrusted logs: names are checked, every segment is lstat'ed (no symlinks), reads are capped.
// Same scope as lot output for chat sessions: login and the chat permission (the /v1 hook), no per-lot rights.
export function registerWiki(v1: FastifyInstance, p: ReturnType<typeof paths>): void {
  const root = (lot: string) => {
    assertName("lot", lot);
    return join(p.lotOut(lot), "wiki");
  };
  // The wiki root and every folder on the way must be real folders and the page a regular file; anything else is 404.
  // shortcut: lstat then open is not atomic; the wiki agent has no tool that makes symlinks, so a swap in between needs NFS write access.
  const checkChain = async (dir: string, segs: string[]) => {
    for (let i = 0; i <= segs.length; i++) {
      const st = await lstat(join(dir, ...segs.slice(0, i))).catch((e) => { if (e?.code === "ENOENT" || e?.code === "ENOTDIR") return null; throw e; });
      if (!st || st.isSymbolicLink() || (i === segs.length ? !st.isFile() : !st.isDirectory())) throw fail(404, "page not found");
    }
  };

  v1.get<{ Params: { lot: string } }>("/lots/:lot/wiki", async (req) => {
    const dir = root(req.params.lot);
    req.audit = { lot: req.params.lot };
    for (const d of [p.lotOut(req.params.lot), dir]) {
      const st = await lstat(d).catch(() => null);
      if (!st || st.isSymbolicLink() || !st.isDirectory()) return { pages: [] };
    }
    const { pages } = await scanWiki(dir);
    const out = [];
    for (const pg of pages) {
      const h = await head(join(dir, ...pg.path.split("/")), TITLE_HEAD).catch(() => null);
      out.push({ path: pg.path, title: titleOf(h?.text ?? "", pg.path), bytes: pg.bytes, updatedAt: new Date(pg.mtimeMs).toISOString() });
    }
    return { pages: out };
  });

  v1.get<{ Params: { lot: string; "*": string } }>("/lots/:lot/wiki/*", async (req) => {
    const dir = root(req.params.lot);
    const rel = req.params["*"];
    if (!isPagePath(rel)) throw fail(400, "invalid page path");
    req.audit = { lot: req.params.lot };
    const segs = rel.split("/");
    await checkChain(p.lotOut(req.params.lot), ["wiki", ...segs]);
    const h = await head(join(dir, ...segs), MAX_PAGE_READ, MAX_PAGE_READ);
    if (!h) throw fail(404, "page not found");
    return { path: rel, content: h.text };
  });
}
