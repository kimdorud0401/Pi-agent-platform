// A profile's environment variables and run paths (profile.json: env, pathDirs) and its secret environment variables, kept in
// <authDir>/profile-secrets.json (profile -> name -> value). Only the gateway reads that file; values leave it only in the hand-off
// header of a message or history request (ops.ts), never in an answer, a log line or the audit.
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { FastifyInstance } from "fastify";
import { readJson, withLock, writeJson } from "../shared/json-file.ts";
import { assertName } from "../shared/names.ts";
import type { paths } from "../shared/paths.ts";
import { validateProfile } from "../shared/profile.ts";
import { encodeSecrets, ENV_MAX, ENV_VALUE_MAX, ENV_VALUE_RULE, envNameError, envShape, envValueOk, PATH_DIRS_MAX, SECRETS_MAX } from "../shared/profile-env.ts";
import type { AdminHelpers } from "./admin.ts";
import { profileLock } from "./profile-refs.ts";

// Profile -> entry as read; an entry is checked only when its own profile uses it (entryOf), so one bad entry stops no other profile.
type All = Record<string, unknown>;
export const SECRETS_FILE_ERROR = "profile secrets file cannot be read";
// Fixed text: the shape rule's own reason would quote a hand-edited name, which may be a pasted value.
export const SECRETS_ENTRY_ERROR = "the secret environment variables of this profile are not valid in the secrets file; clear them and enter them again";
const corrupt = () => Object.assign(new Error(SECRETS_FILE_ERROR), { statusCode: 503 });
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

// A file that is not JSON or not an object is never read as empty and never overwritten: every read and write fails until an
// operator fixes it (as subscriptions.json).
async function readAll(file: string): Promise<All> {
  let text: string;
  try { text = await readFile(file, "utf8"); } catch (e: any) { if (e?.code === "ENOENT") return {}; throw corrupt(); }
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw corrupt(); }
  if (!isObj(raw)) throw corrupt();
  return raw;
}

// The profile's own entry ({} when it has none; own keys only: a profile may be named "constructor"); 422 when it breaks the rules.
export function entryOf(all: All, profile: string): Record<string, string> {
  if (!Object.hasOwn(all, profile)) return {};
  const s = all[profile];
  if (envShape(s) !== null) throw Object.assign(new Error(SECRETS_ENTRY_ERROR), { statusCode: 422 });
  return s as Record<string, string>;
}

// Per profile, the revision of its secrets: every change of its entry (put, delete, clear, profile delete) raises it, and it stays after
// the entry goes, under a key no profile name can be. The hand-off carries it, so an agent server drops a hand-off older than one it
// already took (ops.ts reads the value, a newer request overtakes it). From the clock, so a file moved aside or restored from a backup
// still gives revisions above the ones the agent servers hold (unless the new clock reading is not later).
export const REVISIONS_KEY = "#revisions";
const revisionOf = (all: All, profile: string): number => {
  const r = isObj(all[REVISIONS_KEY]) && Object.hasOwn(all[REVISIONS_KEY], profile) ? (all[REVISIONS_KEY] as Record<string, unknown>)[profile] : 0;
  // Above 15 digits the agent server's decodeRevision ignores the header for good, so such a value counts as never set.
  return Number.isSafeInteger(r) && (r as number) > 0 && (r as number) <= 999_999_999_999_999 ? (r as number) : 0;
};
function withRevisions(before: All, after: All): All {
  const revs: Record<string, unknown> = { ...(isObj(before[REVISIONS_KEY]) ? before[REVISIONS_KEY] : {}) };
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (k !== REVISIONS_KEY && JSON.stringify(before[k]) !== JSON.stringify(after[k])) revs[k] = Math.max(revisionOf(before, k) + 1, Date.now());
  }
  return { ...after, [REVISIONS_KEY]: revs };
}

// The profile folder's own spelling of name (exact first). On a case-insensitive volume "team" opens the folder "Team", while secrets
// are keyed by spelling: they belong to the folder's own spelling only. Callers have already found the profile under name.
export async function storedName(profilesRoot: string, name: string): Promise<string | undefined> {
  const names = await readdir(profilesRoot).catch(() => [] as string[]);
  return names.includes(name) ? name : names.find((n) => n.toLowerCase() === name.toLowerCase());
}

export type SecretsStore = {
  file: string;
  get(profile: string): Promise<Record<string, string> | undefined>; // undefined: the profile has none
  // What a hand-off carries: the secrets (absent: none) and their revision (0: never set).
  handoff(profile: string): Promise<{ env?: Record<string, string>; rev: number }>;
  // fn runs inside the file's lock; a returned map replaces the file. Lock order: this lock first, then profileLock inside.
  update<T>(fn: (all: All) => Promise<{ write?: All; result: T }>): Promise<T>;
  drop(profile: string): Promise<void>; // the profile's whole entry, valid or not
};

export function profileSecretsStore(p: ReturnType<typeof paths>): SecretsStore {
  const file = join(p.authDir, "profile-secrets.json");
  const update: SecretsStore["update"] = (fn) => withLock(file, async () => {
    const all = await readAll(file);
    const { write, result } = await fn(all);
    if (write) await writeJson(file, withRevisions(all, write), 0o600);
    return result;
  }, { waitMs: 20_000 });
  return {
    file,
    get: async (profile) => { const s = entryOf(await readAll(file), profile); return Object.keys(s).length ? s : undefined; },
    handoff: async (profile) => {
      const all = await readAll(file);
      const s = entryOf(all, profile);
      return { ...(Object.keys(s).length ? { env: s } : {}), rev: revisionOf(all, profile) };
    },
    update,
    drop: (profile) => update(async (all) => {
      if (!Object.hasOwn(all, profile)) return { result: undefined };
      const { [profile]: _gone, ...rest } = all;
      return { write: rest, result: undefined };
    }),
  };
}

const envBody = {
  type: "object", additionalProperties: false, required: ["env", "pathDirs"],
  properties: {
    env: { type: "object", maxProperties: ENV_MAX, additionalProperties: { type: "string", maxLength: ENV_VALUE_MAX } },
    pathDirs: { type: "array", maxItems: PATH_DIRS_MAX, items: { type: "string", minLength: 1, maxLength: 1024 } },
  },
} as const;
const secretBody = { type: "object", additionalProperties: false, required: ["value"], properties: { value: { type: "string", maxLength: ENV_VALUE_MAX } } } as const;

export function registerProfileEnv(v1: FastifyInstance, h: AdminHelpers, store: SecretsStore): void {
  const { opts, fail } = h;
  // Only the folder's exact spelling reaches the secrets (storedName): another spelling of an existing profile is not found here.
  const dirOf = async (name: string) => {
    const dir = await h.dirOf(name);
    if ((await storedName(dirname(dir), name)) !== name) throw fail(404, `profile "${name}" not found`);
    return dir;
  };
  const profileJson = async (dir: string) => {
    const pj = await readJson<any>(join(dir, "profile.json")).catch((e) => { if (!(e instanceof SyntaxError)) throw e; return null; });
    if (!isObj(pj)) throw fail(422, "profile.json is not valid; fix it first");
    return pj;
  };
  const varName = (v: string) => { const bad = envNameError(v); if (bad) throw fail(400, `variable name ${bad}`); };

  // Whole replace. Run paths are checked for shape here only: RUN_PATH_ROOTS lives on the agent servers, which check every start.
  v1.put<{ Params: { name: string }; Body: { env: Record<string, string>; pathDirs: string[] } }>("/admin/profiles/:name/env", opts({ body: envBody }), async (req) => {
    const name = req.params.name;
    assertName("profile", name);
    const { env, pathDirs } = req.body;
    // Names only, never values, and only names that pass the rule: a value pasted into the name column never reaches the audit or the log.
    const named = Object.keys(env).filter((k) => envNameError(k) === null);
    req.audit = { target: name, ...(named.length ? { id: named.join(",") } : {}) };
    const dir = await dirOf(name);
    await store.update(async (all) => profileLock(dir, async () => {
      const pj = await profileJson(dir);
      const { env: _e, pathDirs: _d, ...rest } = pj;
      const next = { ...rest, ...(Object.keys(env).length ? { env } : {}), ...(pathDirs.length ? { pathDirs } : {}) };
      validateProfile(name, next, dir); // 422 with the rule that failed, before anything is written
      const both = Object.keys(env).find((k) => Object.hasOwn(entryOf(all, name), k));
      if (both) throw fail(409, `${both} is already a secret environment variable of this profile`);
      await writeJson(join(dir, "profile.json"), next);
      return { result: undefined };
    }));
    return { env, pathDirs };
  });

  v1.get<{ Params: { name: string } }>("/admin/profiles/:name/secrets", opts(), async (req) => {
    assertName("profile", req.params.name);
    req.audit = { target: req.params.name };
    await dirOf(req.params.name);
    return { names: Object.keys((await store.get(req.params.name)) ?? {}).sort() };
  });

  v1.put<{ Params: { name: string; var: string }; Body: { value: string } }>("/admin/profiles/:name/secrets/:var", opts({ body: secretBody }), async (req) => {
    const { name, var: v } = req.params;
    assertName("profile", name);
    varName(v);
    req.audit = { target: name, id: v };
    if (!envValueOk(req.body.value)) throw fail(400, `value ${ENV_VALUE_RULE}`);
    const dir = await dirOf(name);
    return store.update(async (all) => profileLock(dir, async () => {
      const pj = await profileJson(dir);
      if (isObj(pj.env) && Object.hasOwn(pj.env, v)) throw fail(409, `${v} is already a plain environment variable of this profile`);
      const next = { ...entryOf(all, name), [v]: req.body.value };
      if (Object.keys(next).length > ENV_MAX) throw fail(422, `a profile has at most ${ENV_MAX} secret environment variables`);
      if (encodeSecrets(next) === null) throw fail(422, `the secret environment variables of this profile would not fit in the ${SECRETS_MAX}-character hand-off`);
      return { write: { ...all, [name]: next }, result: { names: Object.keys(next).sort() } };
    }));
  });

  v1.delete<{ Params: { name: string; var: string } }>("/admin/profiles/:name/secrets/:var", opts(), async (req) => {
    const { name, var: v } = req.params;
    assertName("profile", name);
    varName(v);
    req.audit = { target: name, id: v };
    await dirOf(name);
    return store.update(async (all) => {
      const cur = entryOf(all, name);
      const { [v]: _gone, ...left } = cur;
      const { [name]: _old, ...others } = all;
      const write = !Object.hasOwn(cur, v) ? undefined : Object.keys(left).length ? { ...all, [name]: left } : others;
      return { ...(write ? { write } : {}), result: { names: Object.keys(left).sort() } };
    });
  });

  // All of the profile's secrets at once, also an entry that breaks the rules (hand-edited, or a name a later release reserves):
  // the screen's way out of SECRETS_ENTRY_ERROR without editing the file.
  v1.delete<{ Params: { name: string } }>("/admin/profiles/:name/secrets", opts(), async (req) => {
    assertName("profile", req.params.name);
    req.audit = { target: req.params.name };
    await dirOf(req.params.name);
    await store.drop(req.params.name);
    return { names: [] };
  });
}
