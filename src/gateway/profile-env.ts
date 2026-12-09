// A profile's environment variables and run paths (profile.json: env, pathDirs) and its secret environment variables, kept in
// <authDir>/profile-secrets.json (profile -> name -> value). Only the gateway reads that file; values leave it only in the hand-off
// header of a message or history request (ops.ts), never in an answer, a log line or the audit.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { readJson, withLock, writeJson } from "../shared/json-file.ts";
import { assertName } from "../shared/names.ts";
import type { paths } from "../shared/paths.ts";
import { validateProfile } from "../shared/profile.ts";
import { encodeSecrets, ENV_MAX, ENV_VALUE_MAX, ENV_VALUE_RULE, envNameError, envShape, envValueOk, PATH_DIRS_MAX, SECRETS_MAX } from "../shared/profile-env.ts";
import type { AdminHelpers } from "./admin.ts";
import { profileLock } from "./profile-refs.ts";

type All = Record<string, Record<string, string>>;
export const SECRETS_FILE_ERROR = "profile secrets file cannot be read";
const corrupt = () => Object.assign(new Error(SECRETS_FILE_ERROR), { statusCode: 503 });
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

// A corrupt file is never read as empty and never overwritten: every read and write fails until an operator fixes it (as subscriptions.json).
async function readAll(file: string): Promise<All> {
  let text: string;
  try { text = await readFile(file, "utf8"); } catch (e: any) { if (e?.code === "ENOENT") return {}; throw corrupt(); }
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw corrupt(); }
  if (!isObj(raw) || !Object.values(raw).every((v) => envShape(v) === null)) throw corrupt();
  return raw as All;
}

export type SecretsStore = {
  file: string;
  get(profile: string): Promise<Record<string, string> | undefined>; // undefined: the profile has none
  // fn runs inside the file's lock; a returned map replaces the file. Lock order: this lock first, then profileLock inside.
  update<T>(fn: (all: All) => Promise<{ write?: All; result: T }>): Promise<T>;
  drop(profile: string): Promise<void>;
};

export function profileSecretsStore(p: ReturnType<typeof paths>): SecretsStore {
  const file = join(p.authDir, "profile-secrets.json");
  const update: SecretsStore["update"] = (fn) => withLock(file, async () => {
    const { write, result } = await fn(await readAll(file));
    if (write) await writeJson(file, write, 0o600);
    return result;
  }, { waitMs: 20_000 });
  return {
    file,
    get: async (profile) => { const s = (await readAll(file))[profile]; return s && Object.keys(s).length ? s : undefined; },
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
  const { opts, fail, dirOf } = h;
  const profileJson = async (dir: string) => {
    const pj = await readJson<any>(join(dir, "profile.json")).catch((e) => { if (!(e instanceof SyntaxError)) throw e; return null; });
    if (!isObj(pj)) throw fail(422, "profile.json is not valid; fix it first");
    return pj;
  };
  const varName = (v: string) => { const bad = envNameError(v); if (bad) throw fail(400, `variable name ${bad}`); };

  // Whole replace. Run paths are checked for shape here only: EXTRA_PATH_ROOTS lives on the agent servers, which check every start.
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
      const both = Object.keys(env).find((k) => Object.hasOwn(all[name] ?? {}, k));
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
      const next = { ...all[name], [v]: req.body.value };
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
      const { [v]: _gone, ...left } = all[name] ?? {};
      const { [name]: _old, ...others } = all;
      const write = !Object.hasOwn(all[name] ?? {}, v) ? undefined : Object.keys(left).length ? { ...all, [name]: left } : others;
      return { ...(write ? { write } : {}), result: { names: Object.keys(left).sort() } };
    });
  });
}
