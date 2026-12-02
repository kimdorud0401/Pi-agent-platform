import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";

// Wiki pages are written by an agent that reads untrusted logs: every reader walks them with these bounds.
export const MAX_DEPTH = 4; // folders below the wiki root
const MAX_ENTRIES = 2000;
export const MAX_PATH = (MAX_DEPTH + 1) * 100 + MAX_DEPTH; // longest path isPagePath accepts: 5 segments of 100 plus 4 slashes
const SEG = /^[A-Za-z0-9._-]{1,100}$/;

export type WikiPage = { path: string; bytes: number; mtimeMs: number }; // path: "/"-separated, relative to the wiki root

// A readable page path: [A-Za-z0-9._-] segments, no "." or "..", at most MAX_DEPTH folders, ending in .md.
export function isPagePath(rel: string): boolean {
  const segs = rel.split("/");
  return segs.length <= MAX_DEPTH + 1 && segs.every((s) => SEG.test(s) && s !== "." && s !== "..") && rel.endsWith(".md");
}

// Regular .md files with valid names; everything else (other files, symlinks, bad names, too deep) goes to `other`.
// A missing wiki folder is empty. Stops after MAX_ENTRIES entries.
export async function scanWiki(dir: string): Promise<{ pages: WikiPage[]; other: string[] }> {
  const pages: WikiPage[] = [];
  const other: string[] = [];
  let seen = 0;
  const walk = async (rel: string, depth: number) => {
    let names: string[];
    try {
      names = (await readdir(join(dir, rel))).sort();
    } catch (e: any) {
      if (e.code === "ENOENT" && rel === "") return;
      throw e;
    }
    for (const n of names) {
      if (++seen > MAX_ENTRIES) return;
      const r = rel ? `${rel}/${n}` : n;
      const s = await lstat(join(dir, r)).catch(() => null);
      if (!s) continue;
      if (s.isDirectory() && !s.isSymbolicLink() && SEG.test(n) && depth < MAX_DEPTH) await walk(r, depth + 1);
      else if (s.isFile() && isPagePath(r)) pages.push({ path: r, bytes: s.size, mtimeMs: s.mtimeMs });
      else other.push(r);
    }
  };
  await walk("", 0);
  return { pages, other };
}
