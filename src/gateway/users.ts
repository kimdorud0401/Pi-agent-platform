import { mkdir, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { readJson, writeJson } from "../shared/json-file.ts";
import type { Caller } from "../shared/types.ts";

export type UserRecord = { admin: boolean; profiles: string[]; canWriteBaseSession: boolean; disabled: boolean; createdAt: string; lastLoginAt?: string };
export type UserPatch = Partial<Pick<UserRecord, "admin" | "profiles" | "canWriteBaseSession" | "disabled">>;
type UserMap = Record<string, UserRecord>;
type UserFile = { users: UserMap };

const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
const isUserFile = (v: unknown): v is UserFile => {
  const users = (v as UserFile | null)?.users;
  return typeof users === "object" && users !== null && !Array.isArray(users);
};
// Own keys only, so a subject such as "constructor" cannot match Object.prototype.
const own = (users: UserMap, subject: string): UserRecord | undefined => (Object.hasOwn(users, subject) ? users[subject] : undefined);
// Only the four permission fields are stored, so a caller passing a whole Caller cannot write subject or other keys.
const PATCH_KEYS = ["admin", "profiles", "canWriteBaseSession", "disabled"] as const;
const pick = (p: UserPatch): UserPatch => Object.fromEntries(PATCH_KEYS.filter((k) => p[k] !== undefined).map((k) => [k, p[k]])) as UserPatch;
const newRecord = (seed: UserPatch, now: string): UserRecord => ({
  admin: false, profiles: [], canWriteBaseSession: false, disabled: false, ...pick(seed), createdAt: now,
});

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
      return { subject, profiles, admin: true, canWriteBaseSession: true };
    }
    if (!rec || !isStringArray(rec.profiles) || rec.disabled !== false) return null;
    return { subject, profiles: [...rec.profiles], admin: rec.admin === true, canWriteBaseSession: rec.canWriteBaseSession === true };
  }

  // For Bearer callers: only a record with disabled:true blocks (no record = phase-1 key user); ADMIN_SUBJECTS never.
  async isDisabled(subject: string): Promise<boolean> {
    return !this.adminSubjects.has(subject) && own(await this.load(), subject)?.disabled === true;
  }

  // seed applies only when the user is new; an existing user keeps their permissions.
  async recordLogin(subject: string, seed: UserPatch = {}): Promise<void> {
    await this.mutate((users) => {
      const now = new Date().toISOString();
      users[subject] = { ...(own(users, subject) ?? newRecord(seed, now)), lastLoginAt: now };
    });
  }

  async list(): Promise<Array<{ subject: string } & UserRecord & { fixedAdmin: boolean }>> {
    const users = structuredClone(await this.load());
    return Object.entries(users).map(([subject, rec]) => ({ subject, ...rec, fixedAdmin: this.adminSubjects.has(subject) }));
  }

  // Registers a missing user with no permissions, then applies patch.
  async put(subject: string, patch: UserPatch): Promise<UserRecord> {
    return this.mutate((users) => {
      const rec = { ...(own(users, subject) ?? newRecord({}, new Date().toISOString())), ...pick(patch) };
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

  // shortcut: read-modify-write without a lock. Two writes at the same moment can lose one update: two admin
  // edits, or a login (recordLogin rewrites the whole file) racing an admin put({disabled:true}), so the late
  // write can undo a just-set disabled. Move to a database or a lock before either path goes concurrent.
  private async mutate<R>(change: (users: UserMap) => R): Promise<R> {
    const users = structuredClone(await this.load(true)); // fresh read, never the cache, so writes see the file as it is
    const result = change(users);
    await mkdir(dirname(this.file), { recursive: true });
    await writeJson(this.file, { users });
    return result;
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
