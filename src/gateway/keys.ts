import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { readJson, writeJson } from "../shared/json-file.ts";
import type { Caller } from "../shared/types.ts";

export type KeyRecord = {
  id: string; hash: string; subject: string; profiles: string[];
  admin: boolean; canWriteBaseSession: boolean; expiresAt?: string; createdAt: string;
};
type KeyFile = { keys: KeyRecord[] };

// ak_ + 8 hex id + _ + 43 base64url chars (32 random bytes). Fixed lengths, so the
// secret may itself contain "_" or "-" without ambiguity.
const KEY_SHAPE = /^ak_([0-9a-f]{8})_([A-Za-z0-9_-]{43})$/;

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export class KeyStore {
  private readonly file: string;
  private cache: { mtimeMs: number; size: number; keys: KeyRecord[] } | null = null;

  constructor(file: string) {
    this.file = file;
  }

  async issue(input: { subject: string; profiles: string[]; admin?: boolean; canWriteBaseSession?: boolean; expiresAt?: string }): Promise<{ id: string; key: string }> {
    const id = randomBytes(4).toString("hex");
    const key = `ak_${id}_${randomBytes(32).toString("base64url")}`;
    // shortcut: read-modify-write without a lock, so two gateways issuing at the same
    // moment can lose one update. Move to a database or a lock when admins issue keys concurrently.
    const data = (await readJson<KeyFile>(this.file)) ?? { keys: [] };
    if (!Array.isArray(data.keys)) throw new Error("keys.json is corrupt: no keys array");
    data.keys.push({
      id, hash: sha256(key), subject: input.subject, profiles: input.profiles,
      admin: input.admin ?? false, canWriteBaseSession: input.canWriteBaseSession ?? false,
      expiresAt: input.expiresAt, createdAt: new Date().toISOString(),
    });
    await mkdir(dirname(this.file), { recursive: true });
    await writeJson(this.file, data);
    return { id, key };
  }

  async verify(key: string, now = new Date()): Promise<Caller | null> {
    const m = KEY_SHAPE.exec(key);
    if (!m) return null; // wrong shape: reject without touching the file
    const rec = (await this.load()).find((r) => r.id === m[1]);
    if (!rec) return null;
    const want = Buffer.from(sha256(key), "hex");
    const got = Buffer.from(rec.hash, "hex");
    if (got.length !== want.length || !timingSafeEqual(want, got)) return null;
    if (rec.expiresAt && new Date(rec.expiresAt) <= now) return null;
    return { subject: rec.subject, profiles: [...rec.profiles], admin: rec.admin === true, canWriteBaseSession: rec.canWriteBaseSession === true };
  }

  async list(): Promise<Omit<KeyRecord, "hash">[]> {
    return (await this.load()).map(({ hash: _hash, ...rest }) => rest);
  }

  async revoke(id: string): Promise<boolean> {
    // shortcut: same lost-update risk as issue(); fine for admin-only, low-rate writes.
    const data = await readJson<KeyFile>(this.file);
    if (!data) return false;
    if (!Array.isArray(data.keys)) throw new Error("keys.json is corrupt: no keys array");
    const keys = data.keys.filter((r) => r.id !== id);
    if (keys.length === data.keys.length) return false;
    await writeJson(this.file, { keys });
    return true;
  }

  // Re-read only when the file's mtime or size changed. A missing file means no keys.
  // A corrupt file throws and never falls back to the previous cache.
  private async load(): Promise<KeyRecord[]> {
    let st;
    try {
      st = await stat(this.file);
    } catch (e: any) {
      if (e.code === "ENOENT") return [];
      throw e;
    }
    if (this.cache && this.cache.mtimeMs === st.mtimeMs && this.cache.size === st.size) return this.cache.keys;
    // The file exists (stat succeeded), so a null here means the content is "null": corrupt, fail closed.
    const data = await readJson<KeyFile>(this.file);
    if (!data || !Array.isArray(data.keys)) throw new Error("keys.json is corrupt: no keys array");
    this.cache = { mtimeMs: st.mtimeMs, size: st.size, keys: data.keys };
    return data.keys;
  }
}
