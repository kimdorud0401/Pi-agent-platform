import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { readJson, writeJson } from "../shared/json-file.ts";
import { fileKey, seenStore } from "../shared/seen-store.ts";

export type Binding = { conversation: string; profile: string; session: string; lot?: string; updatedAt: string };

export { fileKey };

export type State = {
  getBinding(conversation: string): Promise<Binding | null>;
  setBinding(b: Omit<Binding, "updatedAt">): Promise<Binding>;
  claim(messageId: string): Promise<boolean>;
  sweepSeen(maxAgeMs?: number, now?: number): Promise<number>;
};

export function createState(nfsRoot: string): State {
  const convDir = join(nfsRoot, "agent", "bridge", "conversations");
  const seen = seenStore(join(nfsRoot, "agent", "bridge", "seen"));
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
    claim: seen.claim,
    sweepSeen: seen.sweep,
  };
}
