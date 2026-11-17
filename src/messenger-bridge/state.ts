import { createHash } from "node:crypto";
import { mkdir, readdir, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readJson, writeJson } from "../shared/json-file.ts";

export type Binding = { conversation: string; profile: string; session: string; lot?: string; updatedAt: string };

// Hashed names keep chat IDs (which may contain "/") out of the path.
export const fileKey = (id: string): string => createHash("sha256").update(id).digest("hex").slice(0, 32);

export type State = {
  getBinding(conversation: string): Promise<Binding | null>;
  setBinding(b: Omit<Binding, "updatedAt">): Promise<Binding>;
  claim(messageId: string): Promise<boolean>;
  sweepSeen(maxAgeMs?: number, now?: number): Promise<number>;
};

export function createState(nfsRoot: string): State {
  const convDir = join(nfsRoot, "agent", "bridge", "conversations");
  const seenDir = join(nfsRoot, "agent", "bridge", "seen");
  return {
    async getBinding(conversation) {
      const b = await readJson<Binding>(join(convDir, fileKey(conversation) + ".json"));
      return b && b.conversation === conversation ? b : null;
    },
    async setBinding(b) {
      const value: Binding = {
        conversation: b.conversation,
        profile: b.profile,
        session: b.session,
        updatedAt: new Date().toISOString(),
      };
      if (b.lot !== undefined) value.lot = b.lot;
      await mkdir(convDir, { recursive: true });
      await writeJson(join(convDir, fileKey(b.conversation) + ".json"), value);
      return value;
    },
    // The key is the message id alone: adapters must supply ids unique across the whole messenger.
    async claim(messageId) {
      await mkdir(seenDir, { recursive: true });
      try {
        await writeFile(join(seenDir, fileKey(messageId)), "", { flag: "wx" });
        return true;
      } catch (e: any) {
        if (e.code === "EEXIST") return false;
        throw e;
      }
    },
    async sweepSeen(maxAgeMs = 7 * 24 * 3600 * 1000, now = Date.now()) {
      let names: string[];
      try {
        names = await readdir(seenDir);
      } catch (e: any) {
        if (e.code === "ENOENT") return 0;
        throw e;
      }
      let removed = 0;
      for (const name of names) {
        const file = join(seenDir, name);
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
