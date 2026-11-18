import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { readJson, writeJson } from "../shared/json-file.ts";
import type { Caller } from "../shared/types.ts";

// enc: the key itself, AES-256-GCM under a key derived from the secret (COOKIE_SECRET), so admins can view it later.
export type KeyRecord = {
  id: string; hash: string; enc?: string; subject: string; profiles: string[];
  admin: boolean; canWriteBaseSession: boolean; expiresAt?: string; createdAt: string;
};
type KeyFile = { keys: KeyRecord[] };

// ak_ + 8 hex id + _ + 43 base64url chars (32 random bytes). Fixed lengths, so the
// secret may itself contain "_" or "-" without ambiguity.
const KEY_SHAPE = /^ak_([0-9a-f]{8})_([A-Za-z0-9_-]{43})$/;

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

export class KeyStore {
  private readonly file: string;
  private readonly aes: Buffer | null;
  private cache: { mtimeMs: number; size: number; ino: number; keys: KeyRecord[] } | null = null;

  // Without a secret, keys are stored as a hash only and cannot be viewed again.
  constructor(file: string, secret?: string) {
    this.file = file;
    this.aes = secret ? createHash("sha256").update(`key-store:${secret}`).digest() : null;
  }

  private seal(key: string): string | undefined {
    if (!this.aes) return undefined;
    const iv = randomBytes(12), c = createCipheriv("aes-256-gcm", this.aes, iv);
    const ct = Buffer.concat([c.update(key, "utf8"), c.final()]);
    return [iv, c.getAuthTag(), ct].map((b) => b.toString("base64url")).join(".");
  }

  // null: no such key, stored without a secret, or sealed under a different secret.
  async reveal(id: string): Promise<string | null> {
    const enc = (await this.load()).find((r) => r.id === id)?.enc;
    if (!this.aes || typeof enc !== "string") return null;
    try {
      const [iv, tag, ct] = enc.split(".").map((s) => Buffer.from(s, "base64url"));
      const d = createDecipheriv("aes-256-gcm", this.aes, iv);
      d.setAuthTag(tag);
      return Buffer.concat([d.update(ct), d.final()]).toString("utf8");
    } catch {
      return null;
    }
  }

  async issue(input: { subject: string; profiles: string[]; admin?: boolean; canWriteBaseSession?: boolean; expiresAt?: string }): Promise<{ id: string; key: string }> {
    if (input.expiresAt !== undefined && Number.isNaN(Date.parse(input.expiresAt))) {
      throw Object.assign(new Error("invalid expiresAt"), { statusCode: 400 });
    }
    if (input.expiresAt !== undefined && Date.parse(input.expiresAt) <= Date.now()) {
      throw Object.assign(new Error("expiresAt is in the past"), { statusCode: 400 });
    }
    const id = randomBytes(4).toString("hex");
    const key = `ak_${id}_${randomBytes(32).toString("base64url")}`;
    // shortcut: read-modify-write without a lock, so two gateways issuing at the same
    // moment can lose one update. Move to a database or a lock when admins issue keys concurrently.
    const data = (await readJson<KeyFile>(this.file)) ?? { keys: [] };
    if (!Array.isArray(data.keys)) throw new Error("keys.json is corrupt: no keys array");
    data.keys.push({
      id, hash: sha256(key), enc: this.seal(key), subject: input.subject, profiles: input.profiles,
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
    // Invalid or empty expiresAt fails closed: Date.parse gives NaN, and NaN > now is false.
    if (rec.expiresAt !== undefined && !(Date.parse(rec.expiresAt) > now.getTime())) return null;
    if (!isStringArray(rec.profiles)) return null;
    return { subject: rec.subject, profiles: [...rec.profiles], admin: rec.admin === true, canWriteBaseSession: rec.canWriteBaseSession === true };
  }

  async list(): Promise<(Omit<KeyRecord, "hash" | "enc"> & { stored: boolean })[]> {
    return (await this.load()).map(({ hash: _hash, enc, profiles, ...rest }) => ({ ...rest, profiles: [...profiles], stored: typeof enc === "string" }));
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

  // Changes only profiles, admin, canWriteBaseSession and expiresAt (null removes the expiry; a past date expires the key at once).
  async update(id: string, patch: { profiles?: string[]; admin?: boolean; canWriteBaseSession?: boolean; expiresAt?: string | null }): Promise<(Omit<KeyRecord, "hash" | "enc"> & { stored: boolean }) | null> {
    if (typeof patch.expiresAt === "string" && Number.isNaN(Date.parse(patch.expiresAt))) throw Object.assign(new Error("invalid expiresAt"), { statusCode: 400 });
    // shortcut: same lost-update risk as issue(); fine for admin-only, low-rate writes.
    const data = await readJson<KeyFile>(this.file);
    if (!data) return null;
    if (!Array.isArray(data.keys)) throw new Error("keys.json is corrupt: no keys array");
    const rec = data.keys.find((r) => r.id === id);
    if (!rec) return null;
    if (patch.profiles !== undefined) rec.profiles = [...patch.profiles];
    if (patch.admin !== undefined) rec.admin = patch.admin;
    if (patch.canWriteBaseSession !== undefined) rec.canWriteBaseSession = patch.canWriteBaseSession;
    if (patch.expiresAt === null) delete rec.expiresAt;
    else if (patch.expiresAt !== undefined) rec.expiresAt = patch.expiresAt;
    await writeJson(this.file, data);
    const { hash: _h, enc, profiles, ...rest } = rec;
    return { ...rest, profiles: [...profiles], stored: typeof enc === "string" };
  }

  // Re-read only when the file's mtime, size or inode changed (writeJson renames, so the inode
  // changes on every write). A missing file means no keys. A corrupt file throws and never
  // falls back to the previous cache.
  private async load(): Promise<KeyRecord[]> {
    let st;
    try {
      st = await stat(this.file);
    } catch (e: any) {
      if (e.code === "ENOENT") return [];
      throw e;
    }
    const c = this.cache;
    if (c && c.mtimeMs === st.mtimeMs && c.size === st.size && c.ino === st.ino) return c.keys;
    // The file exists (stat succeeded), so a null here means the content is "null": corrupt, fail closed.
    const data = await readJson<KeyFile>(this.file);
    if (!data || !Array.isArray(data.keys)) throw new Error("keys.json is corrupt: no keys array");
    this.cache = { mtimeMs: st.mtimeMs, size: st.size, ino: st.ino, keys: data.keys };
    return data.keys;
  }
}
