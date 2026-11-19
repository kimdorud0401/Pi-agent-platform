import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { stat } from "node:fs/promises";
import { readJson, withLock, writeJson } from "../shared/json-file.ts";
import type { Caller } from "../shared/types.ts";

// chat: may use the chat page (cookie logins only). A record without the field predates it and counts as allowed.
export type UserRecord = { admin: boolean; profiles: string[]; disabled: boolean; chat?: boolean; passwordHash?: string; createdAt: string; lastLoginAt?: string };
export type UserPatch = Partial<Pick<UserRecord, "admin" | "profiles" | "disabled" | "chat">>;
type UserMap = Record<string, UserRecord>;
type UserFile = { users: UserMap };

const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
const isUserFile = (v: unknown): v is UserFile => {
  const users = (v as UserFile | null)?.users;
  return typeof users === "object" && users !== null && !Array.isArray(users);
};
// Own keys only, so a subject such as "constructor" cannot match Object.prototype.
const own = (users: UserMap, subject: string): UserRecord | undefined => (Object.hasOwn(users, subject) ? users[subject] : undefined);
// Only the permission fields are stored, so a caller passing a whole Caller cannot write subject, passwordHash or other keys.
const PATCH_KEYS = ["admin", "profiles", "disabled", "chat"] as const;
const pick = (p: UserPatch): UserPatch => Object.fromEntries(PATCH_KEYS.filter((k) => p[k] !== undefined).map((k) => [k, p[k]])) as UserPatch;
const newRecord = (seed: UserPatch, now: string): UserRecord => ({
  admin: false, profiles: [], disabled: false, chat: false, ...pick(seed), createdAt: now,
});

const SCRYPT_LEN = 32;
const scryptAsync = (pw: string, salt: Buffer) => new Promise<Buffer>((res, rej) => scrypt(pw, salt, SCRYPT_LEN, (e, k) => (e ? rej(e) : res(k))));
async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("hex")}$${(await scryptAsync(pw, salt)).toString("hex")}`;
}
const HASH_SHAPE = /^scrypt\$([0-9a-f]{32})\$([0-9a-f]{64})$/;
// An unknown id or a malformed hash still runs one scrypt, so the answer time does not tell which ids exist.
async function checkHash(stored: unknown, pw: string): Promise<boolean> {
  const m = typeof stored === "string" ? HASH_SHAPE.exec(stored) : null;
  const got = await scryptAsync(pw, Buffer.from(m ? m[1] : "0".repeat(32), "hex"));
  return m !== null && timingSafeEqual(got, Buffer.from(m[2], "hex"));
}
export const DEFAULT_ADMIN = { id: "admin", password: "pass00" } as const;

export class UserStore {
  private readonly file: string;
  private readonly adminSubjects: Set<string>;
  private cache: { mtimeMs: number; size: number; ino: number; users: UserMap } | null = null;

  constructor(file: string, adminSubjects: string[]) {
    this.file = file;
    this.adminSubjects = new Set(adminSubjects);
  }

  // ADMIN_SUBJECTS are admin whatever their record holds (missing, null, disabled, bad profiles), so no one can lock out admins.
  async resolve(subject: string): Promise<Caller | null> {
    const rec = own(await this.load(), subject);
    if (this.adminSubjects.has(subject)) {
      const profiles = rec && isStringArray(rec.profiles) ? [...rec.profiles] : [];
      return { subject, profiles, admin: true, chat: true };
    }
    if (!rec || !isStringArray(rec.profiles) || rec.disabled !== false) return null;
    const admin = rec.admin === true;
    return { subject, profiles: [...rec.profiles], admin, chat: admin || rec.chat !== false };
  }

  // For Bearer callers: only a record with disabled:true blocks (no record = phase-1 key user); ADMIN_SUBJECTS never.
  async isDisabled(subject: string): Promise<boolean> {
    return !this.adminSubjects.has(subject) && own(await this.load(), subject)?.disabled === true;
  }

  // seed applies only when the user is new; an existing user keeps their permissions.
  // For a known user the write only stamps lastLoginAt: a failed write (NFS full, read-only, lock busy) must not block the login.
  async recordLogin(subject: string, seed: UserPatch = {}): Promise<void> {
    const known = !!own(await this.load(), subject);
    const write = this.mutate((users) => {
      const now = new Date().toISOString();
      users[subject] = { ...(own(users, subject) ?? newRecord(seed, now)), lastLoginAt: now };
    });
    await (known ? write.catch(() => {}) : write);
  }

  // Never returns passwordHash, only whether one is set.
  async list(): Promise<Array<{ subject: string } & Omit<UserRecord, "passwordHash"> & { fixedAdmin: boolean; hasPassword: boolean }>> {
    const users = structuredClone(await this.load());
    return Object.entries(users).map(([subject, rec]) => {
      const { passwordHash, canWriteBaseSession: _b, ...rest } = (rec ?? {}) as UserRecord & { canWriteBaseSession?: unknown };
      return { subject, ...rest, fixedAdmin: this.adminSubjects.has(subject), hasPassword: typeof passwordHash === "string" };
    });
  }

  // Registers a missing user with no permissions, like put().
  async setPassword(subject: string, password: string): Promise<void> {
    const passwordHash = await hashPassword(password); // before mutate, so the read-modify-write window stays short
    await this.mutate((users) => {
      users[subject] = { ...(own(users, subject) ?? newRecord({}, new Date().toISOString())), passwordHash };
    });
  }

  async hasPassword(subject: string): Promise<boolean> {
    return typeof own(await this.load(), subject)?.passwordHash === "string";
  }

  // Checks the password only; whether the account may log in is resolve()'s job.
  async checkPassword(subject: string, password: string): Promise<boolean> {
    return checkHash(own(await this.load(), subject)?.passwordHash, password);
  }

  // When no account has a password yet, admin/pass00 becomes an admin (first start with password login).
  async ensureDefaultAdmin(): Promise<boolean> {
    if (Object.values(await this.load(true)).some((r) => typeof r?.passwordHash === "string")) return false;
    const passwordHash = await hashPassword(DEFAULT_ADMIN.password);
    await this.mutate((users) => {
      users[DEFAULT_ADMIN.id] = { ...(own(users, DEFAULT_ADMIN.id) ?? newRecord({}, new Date().toISOString())), admin: true, chat: true, disabled: false, passwordHash };
    });
    return true;
  }

  // Registers a missing user with no permissions, then applies patch.
  async put(subject: string, patch: UserPatch): Promise<UserRecord> {
    return this.mutate((users) => {
      const { canWriteBaseSession: _old, ...rec } = { ...(own(users, subject) ?? newRecord({}, new Date().toISOString())), ...pick(patch) } as UserRecord & { canWriteBaseSession?: unknown }; // legacy field dropped on write
      if (!isStringArray(rec.profiles)) throw Object.assign(new Error("invalid profiles"), { statusCode: 400 });
      users[subject] = rec;
      return rec;
    });
  }

  async remove(subject: string): Promise<boolean> {
    return this.mutate((users) => {
      if (!own(users, subject)) return false;
      delete users[subject];
      return true;
    });
  }

  // Read-modify-write under withLock: a login (recordLogin rewrites the whole file) can no longer undo an admin's put({disabled:true})
  // made at the same moment, on this gateway or another.
  private mutate<R>(change: (users: UserMap) => R): Promise<R> {
    return withLock(this.file, async () => {
      const users = structuredClone(await this.load(true)); // fresh read, never the cache, so writes see the file as it is
      const result = change(users);
      await writeJson(this.file, { users });
      return result;
    });
  }

  // Re-read only when the file's mtime, size or inode changed (writeJson renames, so the inode
  // changes on every write). A missing file means no users. A corrupt file throws and never
  // falls back to the previous cache.
  private async load(fresh = false): Promise<UserMap> {
    let st;
    try {
      st = await stat(this.file);
    } catch (e: any) {
      if (e.code === "ENOENT") return {};
      throw e;
    }
    const c = this.cache;
    if (!fresh && c && c.mtimeMs === st.mtimeMs && c.size === st.size && c.ino === st.ino) return c.users;
    // The file exists (stat succeeded), so a null here means the content is "null": corrupt, fail closed.
    const data = await readJson<UserFile>(this.file);
    if (!isUserFile(data)) throw new Error("users.json is corrupt: no users object");
    this.cache = { mtimeMs: st.mtimeMs, size: st.size, ino: st.ino, users: data.users };
    return data.users;
  }
}
