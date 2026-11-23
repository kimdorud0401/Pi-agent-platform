import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";

export const MAX_LOG_DEPTH = 8; // folders below the item folder; deeper ones are not read

// Regular files of an item's source folder, subfolders included. Keys are "/"-separated paths relative to dir
// (the keys of state.json's files, on every platform), sorted. A missing folder is empty.
// Symlinked folders are not followed (loops, files from outside the source); symlinked files are, as before.
export async function listLogFiles(dir: string): Promise<Map<string, { size: number; mtimeMs: number }>> {
  const found: [string, { size: number; mtimeMs: number }][] = [];
  const gone = (e: any) => {
    if (e.code !== "ENOENT") throw e; // removed between the listing and the look
    return null;
  };
  const walk = async (rel: string, depth: number) => {
    const entries = await readdir(join(dir, rel), { withFileTypes: true }).catch(gone);
    for (const d of entries ?? []) {
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) {
        if (depth < MAX_LOG_DEPTH) await walk(r, depth + 1);
        continue;
      }
      const s = await stat(join(dir, r)).catch(gone);
      if (s?.isFile()) found.push([r, { size: s.size, mtimeMs: s.mtimeMs }]);
    }
  };
  await walk("", 0);
  return new Map(found.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}
