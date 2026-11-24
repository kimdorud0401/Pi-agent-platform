import { createHash } from "node:crypto";
import { mkdir, readdir, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

// Hashed names keep outside IDs (which may contain "/") out of the path.
export const fileKey = (id: string): string => createHash("sha256").update(id).digest("hex").slice(0, 32);

export type SeenStore = { claim(id: string): Promise<boolean>; sweep(maxAgeMs?: number, now?: number): Promise<number> };

// One empty file per ID: creating it with "wx" is the claim, so several servers on one NFS see each ID once.
export function seenStore(dir: string): SeenStore {
  return {
    async claim(id) {
      await mkdir(dir, { recursive: true });
      try {
        await writeFile(join(dir, fileKey(id)), "", { flag: "wx" });
        return true;
      } catch (e: any) {
        if (e.code === "EEXIST") return false;
        throw e;
      }
    },
    async sweep(maxAgeMs = 7 * 24 * 3600 * 1000, now = Date.now()) {
      let names: string[];
      try {
        names = await readdir(dir);
      } catch (e: any) {
        if (e.code === "ENOENT") return 0;
        throw e;
      }
      let removed = 0;
      for (const name of names) {
        const file = join(dir, name);
        try {
          if (now - (await stat(file)).mtimeMs > maxAgeMs) {
            await unlink(file);
            removed++;
          }
        } catch (e: any) {
          // Another server may have removed it first (NFS shared by several servers).
          if (e.code !== "ENOENT") throw e;
        }
      }
      return removed;
    },
  };
}
