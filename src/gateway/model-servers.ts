import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { FastifyInstance } from "fastify";
import { readJson, withLock, writeJson } from "../shared/json-file.ts";
import { listModelRefs, splitRef } from "../shared/models.ts";
import type { paths } from "../shared/paths.ts";
import { validateProfile } from "../shared/profile.ts";
import type { AdminHelpers } from "./admin.ts";
import { agentFile, fail } from "./admin.ts";
import { PI_BUILTIN_PROVIDERS } from "./pi-providers.ts";
import { fromPiLiteral, piLiteral, REVIEW_REASON } from "./pi-literal.ts";
import { readHead, sameOrigin, scrubber } from "./probe.ts";
import { fanOut, profileLock, profilesUsing } from "./profile-refs.ts";
import { isSubRef, type SubProviderId } from "../shared/subscription.ts";
import type { CatalogModel } from "./subscription-pi.ts";
import type { Subscriptions } from "./subscriptions.ts";

type Paths = ReturnType<typeof paths>;
export type RegModel = { id: string; name?: string; contextWindow?: number; maxTokens?: number; reasoning?: boolean; input?: ("text" | "image")[]; samplingParams?: object; cost?: { input: number; output: number; cacheRead: number; cacheWrite: number }; [k: string]: unknown };
export type RegServer = { baseUrl: string; api: string; apiKey: string; headers?: Record<string, string>; compat?: object; models: RegModel[]; updatedAt: string };

const own = <T>(o: Record<string, T> | undefined, k: string): T | undefined => (o && Object.hasOwn(o, k) ? o[k] : undefined);
const isObj = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);
const fileOf = (p: Paths) => join(p.authDir, "model-servers.json");

// A missing file means no servers; a file without a servers object fails closed (like KeyStore.load).
export async function loadModelServers(p: Paths): Promise<Record<string, RegServer>> {
  const d = await readJson<any>(fileOf(p));
  if (d === null) return {};
  if (!isObj(d) || !isObj(d.servers)) throw fail(500, "model-servers.json has no servers object; fix it on NFS");
  for (const [n, s] of Object.entries<any>(d.servers))
    if (!isObj(s) || typeof s.baseUrl !== "string" || typeof s.api !== "string" || typeof s.apiKey !== "string" || !Array.isArray(s.models) || !s.models.every((m: any) => isObj(m) && typeof m.id === "string"))
      throw fail(500, `model-servers.json: server "${n}" must be an object with baseUrl, api, apiKey and a models array; fix it on NFS`);
  return d.servers;
}
// Callers hold withLock(fileOf(p)) from the load to this save.
async function saveModelServers(p: Paths, servers: Record<string, RegServer>): Promise<void> {
  await mkdir(p.authDir, { recursive: true });
  await writeJson(fileOf(p), { servers });
}

// Subscription models (anthropic/…, openai-codex/…) come from pi's catalog, not from the registry; profile.json keeps them in subscriptionRefs.
export const splitRefs = (refs: string[]) => ({ reg: refs.filter((r) => !isSubRef(r)), sub: refs.filter(isSubRef) });
export const handMade = (provider: string) => `이 프로파일에는 손으로 만든 ${provider} 설정이 있습니다.`;
export const NO_CONTAINER = "컨테이너 프로파일에서는 구독 모델을 쓸 수 없습니다.";
export type Catalog = (id: SubProviderId) => Promise<CatalogModel[] | null>;

// 400 unless every subscription ref is in the catalog of the profile's runtime; a container profile cannot have any.
export async function checkSubRefs(sub: string[], catalog: Catalog, isolation: unknown): Promise<void> {
  if (!sub.length) return;
  if (isolation === "container") throw fail(400, NO_CONTAINER);
  const cats = new Map<string, Promise<CatalogModel[] | null>>();
  for (const r of sub) {
    const s = splitRef(r)!;
    if (!cats.has(s.provider)) cats.set(s.provider, catalog(s.provider as SubProviderId));
    if (!(await cats.get(s.provider))?.some((m) => m.id === s.id)) throw fail(400, `unknown model "${r}"`);
  }
}
// A hand-written modelRefs entry for a subscription provider that subscriptionRefs does not own names a hand-made provider entry: a model save never deletes or rewrites it.
const handRef = (r: string, prevSub: string[]) => isSubRef(r) && !prevSub.some((s) => splitRef(s)?.provider === splitRef(r)?.provider);

// Rewrites <dir>/agent/models.json so it holds exactly the registry providers named by refs (each with only the chosen models) and keeps every provider it does not manage.
// sub: subscription refs, written as { models: [{ id }] } only; the agent server points them at its relay in the run copy.
export async function syncProfileModels(dir: string, servers: Record<string, RegServer>, refs: string[], prevRefs: string[], sub: string[] = [], prevSub: string[] = []): Promise<void> {
  const { file, data, providers } = await planModels(dir, servers, refs, prevRefs, sub, prevSub);
  const out = { ...data, providers };
  if (isDeepStrictEqual(out, data)) return; // nothing changed: the admin's file stays byte-identical
  await mkdir(join(dir, "agent"), { recursive: true });
  await writeJson(file, out);
}
// Every check of syncProfileModels and the file it would write; writes nothing, so a caller can check before its own first write.
async function planModels(dir: string, servers: Record<string, RegServer>, refs: string[], prevRefs: string[], sub: string[], prevSub: string[]) {
  const file = await agentFile(dir, "models.json");
  let data: any;
  try { data = (await readJson<any>(file)) ?? {}; } catch (e) { if (e instanceof SyntaxError) throw fail(422, "models.json is not valid JSON; fix it on NFS first"); throw e; }
  if (!isObj(data)) throw fail(422, "models.json must be an object; fix it on NFS first");
  const found: Record<string, any> = isObj(data.providers) ? data.providers : {};
  const subIds = new Map<string, string[]>();
  for (const r of sub) { const s = splitRef(r)!; subIds.set(s.provider, [...(subIds.get(s.provider) ?? []), s.id]); }
  if (subIds.size) {
    const authFile = await agentFile(dir, "auth.json");
    let auth: unknown;
    try { auth = await readJson<unknown>(authFile); } catch (e) { if (e instanceof SyntaxError) throw fail(422, "auth.json is not valid JSON; fix it on NFS first"); throw e; }
    // An entry that subscriptionRefs does not own is hand-made, whatever its shape: subscriptionRefs is written before models.json, so no save of ours leaves one.
    const ours = new Set(prevSub.map((r) => splitRef(r)?.provider));
    for (const name of subIds.keys()) {
      if ((!ours.has(name) && Object.hasOwn(found, name)) || (isObj(auth) && Object.hasOwn(auth, name))) throw fail(409, handMade(name));
    }
  }
  const providers: Record<string, any> = { ...found };
  for (const r of [...prevRefs.filter((r) => !handRef(r, prevSub)), ...prevSub]) { const s = splitRef(r); if (s) delete providers[s.provider]; }
  const chosen = new Map<string, Set<string>>();
  for (const r of refs) {
    const s = splitRef(r);
    if (!s) throw fail(400, `invalid model ref "${r}"`);
    if (!chosen.has(s.provider)) chosen.set(s.provider, new Set());
    chosen.get(s.provider)!.add(s.id);
  }
  for (const [name, ids] of chosen) {
    const srv = own(servers, name);
    if (!srv) throw fail(400, `unknown model server "${name}"`);
    const ex = providers[name];
    // Same connection as the registry entry: left by an interrupted earlier save, so it is ours to replace.
    const ours = isObj(ex) && ex.baseUrl === srv.baseUrl && ex.api === srv.api && ex.apiKey === srv.apiKey && Array.isArray(ex.models) && ex.models.every((m: any) => srv.models.some((r) => r.id === m?.id));
    if (Object.hasOwn(providers, name) && !ours) throw fail(409, `models.json already has a provider named "${name}" that the registry does not manage; remove it from models.json or rename the server`);
    providers[name] = { baseUrl: srv.baseUrl, api: srv.api, apiKey: srv.apiKey, ...(srv.headers && Object.keys(srv.headers).length ? { headers: srv.headers } : {}), ...(srv.compat ? { compat: srv.compat } : {}), models: srv.models.filter((m) => ids.has(m.id)) };
  }
  for (const [name, ids] of subIds) providers[name] = { models: ids.map((id) => ({ id })) };
  return { file, data, providers };
}

// 400 unless every ref names a registry server and one of its models.
export function checkRefs(servers: Record<string, RegServer>, refs: string[]): void {
  for (const r of refs) {
    const s = splitRef(r), srv = s && own(servers, s.provider);
    if (!srv || !srv.models.some((m) => m.id === s!.id)) throw fail(400, `unknown model "${r}"`);
  }
}

const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const API = ["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"];
const baseUrl = { type: "string", minLength: 1, maxLength: 500, pattern: "^https?://" } as const;
const apiKey = { type: "string", maxLength: 500, pattern: "^[\\x21-\\x7e]*$" } as const;
const num = { type: "number", minimum: 0 } as const;
const modelItem = {
  type: "object", required: ["id"], propertyNames: { pattern: "^[A-Za-z][A-Za-z0-9]{0,40}$" },
  // Per-model connection fields would bypass piLiteral, hasKey and the same-origin rule: only the server level sets them.
  not: { anyOf: [{ required: ["headers"] }, { required: ["baseUrl"] }, { required: ["apiKey"] }] },
  properties: {
    id: { type: "string", minLength: 1, maxLength: 200, pattern: "^[\\x21-\\x7e]+$" },
    name: { type: "string", maxLength: 200 },
    contextWindow: { type: "integer", minimum: 1024, maximum: 10_000_000 },
    maxTokens: { type: "integer", minimum: 1, maximum: 1_000_000 },
    reasoning: { type: "boolean" },
    input: { type: "array", uniqueItems: true, items: { enum: ["text", "image"] }, contains: { const: "text" } },
    samplingParams: { type: "object" },
    cost: { type: "object", additionalProperties: false, required: ["input", "output"], properties: { input: num, output: num, cacheRead: num, cacheWrite: num, tiers: { type: "array", maxItems: 20, items: { type: "object" } } } },
  },
} as const;
const fields = {
  baseUrl, api: { enum: API }, apiKey,
  // null deletes a header / the compat object; explicit null types stop ajv from coercing null to "".
  headers: { type: "object", maxProperties: 20, propertyNames: { pattern: "^[A-Za-z0-9-]{1,64}$" }, additionalProperties: { type: ["string", "null"], minLength: 1, maxLength: 500, pattern: "^[\\x20-\\x7e]+$" } },
  compat: { type: ["object", "null"] },
  models: { type: "array", maxItems: 200, items: modelItem },
} as const;
type Body = { baseUrl?: string; api?: string; apiKey?: string; headers?: Record<string, string | null>; compat?: object | null; models?: RegModel[] };

const checkName = (n: string) => { if (!NAME_RE.test(n)) throw fail(400, "server name: lowercase letters, digits, _ and - (max 32), starting with a letter or digit"); };
const size = (v: unknown) => JSON.stringify(v).length;

// Applies a POST/PUT body to the stored entry (undefined on create). Omitted fields keep what is stored; an empty apiKey keeps the stored key.
function apply(old: RegServer | undefined, b: Body): RegServer {
  const url = b.baseUrl ?? old!.baseUrl;
  try { new URL(url); } catch { throw fail(400, "baseUrl is not a valid URL"); }
  const headers: Record<string, string> = { ...old?.headers };
  for (const [k, v] of Object.entries(b.headers ?? {})) {
    if (k.toLowerCase() === "authorization") throw fail(400, "the authorization header is set by the key field");
    for (const h of Object.keys(headers)) if (h.toLowerCase() === k.toLowerCase()) delete headers[h];
    if (v !== null) headers[k] = piLiteral(v);
  }
  if (Object.keys(headers).length > 20) throw fail(400, "at most 20 headers");
  let compat = old?.compat;
  if (b.compat === null) compat = undefined;
  else if (b.compat !== undefined) { if (size(b.compat) > 4000) throw fail(400, "compat is too large (max 4000 characters)"); compat = b.compat; }
  let models = old?.models ?? [];
  if (b.models) {
    const seen = new Set<string>();
    models = b.models.map((m) => {
      if (seen.has(m.id)) throw fail(400, `duplicate model id "${m.id}"`);
      seen.add(m.id);
      if (m.samplingParams !== undefined && size(m.samplingParams) > 2000) throw fail(400, `model "${m.id}": samplingParams is too large`);
      // Pi requires all four cost fields.
      const out = m.cost ? { ...m, cost: { ...m.cost, cacheRead: m.cost.cacheRead ?? 0, cacheWrite: m.cost.cacheWrite ?? 0 } } : m;
      if (size(out) > 8000) throw fail(400, `model "${m.id}" is too large`);
      return out;
    });
  }
  return {
    baseUrl: url, api: b.api ?? old?.api ?? "openai-completions",
    apiKey: b.apiKey ? piLiteral(b.apiKey) : (old?.apiKey ?? "none"),
    ...(Object.keys(headers).length ? { headers } : {}), ...(compat ? { compat } : {}),
    models, updatedAt: new Date().toISOString(),
  };
}

// usedBy for this server: per profile, the model ids it uses (optionally only those in `only`).
const usedByOf = (uses: { profile: string; values: string[] }[], name: string, only?: Set<string>) =>
  uses.map(({ profile, values }) => ({ profile, models: values.map(splitRef).filter((s) => s?.provider === name && (!only || only.has(s.id))).map((s) => s!.id) })).filter((u) => u.models.length > 0);

const decodeKey = (stored: string) => (stored === "none" || stored === "" ? { ok: true as const, value: "" } : fromPiLiteral(stored));

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((r): r is string => typeof r === "string") : []);

export function registerModelServers(v1: FastifyInstance, p: Paths, h: AdminHelpers, subs: Subscriptions): void {
  const { opts, dirOf, gate } = h;

  v1.get("/admin/model-servers", opts(), async () => {
    const servers = await loadModelServers(p);
    const { uses } = await profilesUsing(p, "modelRefs");
    return Object.keys(servers).sort().map((name) => {
      const s = servers[name];
      const hasKey = typeof s.apiKey === "string" && s.apiKey !== "" && s.apiKey !== "none";
      return {
        name, baseUrl: s.baseUrl, api: s.api, hasKey, keyNeedsReview: hasKey && !fromPiLiteral(s.apiKey).ok,
        headerNames: Object.keys(isObj(s.headers) ? s.headers : {}), ...(s.compat ? { compat: s.compat } : {}),
        models: Array.isArray(s.models) ? s.models : [], updatedAt: s.updatedAt, usedBy: usedByOf(uses, name),
      };
    });
  });

  v1.post<{ Body: Body & { name: string } }>("/admin/model-servers", opts({
    body: { type: "object", additionalProperties: false, required: ["name", "baseUrl"], properties: { name: { type: "string", minLength: 1, maxLength: 32 }, ...fields } },
  }), async (req, reply) => {
    const { name, ...b } = req.body;
    checkName(name);
    if (name === "internal" || PI_BUILTIN_PROVIDERS.includes(name)) throw fail(400, `"${name}" is a reserved provider name`);
    req.audit = { target: name };
    const next = apply(undefined, b);
    await withLock(fileOf(p), async () => {
      const servers = await loadModelServers(p);
      if (Object.hasOwn(servers, name)) throw fail(409, `server "${name}" already exists`);
      await saveModelServers(p, { ...servers, [name]: next });
    });
    return reply.code(201).send({ name });
  });

  v1.put<{ Params: { name: string }; Body: Body }>("/admin/model-servers/:name", opts({
    body: { type: "object", additionalProperties: false, minProperties: 1, properties: fields },
  }), async (req, reply) => {
    const { name } = req.params;
    checkName(name);
    req.audit = { target: name };
    // Registry first, then the profiles in name order (each under its own lock).
    return withLock(fileOf(p), async () => {
      const servers = await loadModelServers(p);
      const old = own(servers, name);
      if (!old) throw fail(404, `server "${name}" not found`);
      const next = apply(old, req.body);
      const { uses } = await profilesUsing(p, "modelRefs");
      if (req.body.models) {
        const kept = new Set(next.models.map((m) => m.id));
        const dropped = new Set(old.models.map((m) => m.id).filter((id) => !kept.has(id)));
        const usedBy = usedByOf(uses, name, dropped);
        if (usedBy.length) return reply.code(409).send({ error: "model in use", usedBy });
      }
      const all = { ...servers, [name]: next };
      await saveModelServers(p, all);
      return { ok: true, ...await fanOut(usedByOf(uses, name).map((u) => u.profile).sort(), (profile) => {
        const dir = p.profileDir(profile);
        return profileLock(dir, async () => {
          const pj = await readJson<any>(join(dir, "profile.json"));
          const refs = Array.isArray(pj?.modelRefs) ? pj.modelRefs : [], sub = strings(pj?.subscriptionRefs);
          await checkSubRefs(sub, (id) => subs.catalog(pj.runtimeVersion, id), pj.isolation); // the check of a model save; no-op without subscription models
          await syncProfileModels(dir, all, refs, refs, sub, sub);
        });
      }) };
    });
  });

  v1.delete<{ Params: { name: string } }>("/admin/model-servers/:name", opts(), async (req, reply) => {
    const { name } = req.params;
    checkName(name);
    req.audit = { target: name };
    const usedBy = await withLock(fileOf(p), async () => {
      const servers = await loadModelServers(p);
      if (!own(servers, name)) throw fail(404, `server "${name}" not found`);
      const usedBy = usedByOf((await profilesUsing(p, "modelRefs")).uses, name);
      if (usedBy.length) return usedBy;
      const { [name]: _gone, ...rest } = servers;
      await saveModelServers(p, rest);
      return null;
    });
    if (usedBy) return reply.code(409).send({ error: "server in use", usedBy });
    return reply.code(204).send();
  });

  // The registry's connection test. The stored key and headers are sent only to the stored server's origin and never returned.
  v1.post<{ Body: { name?: string; baseUrl?: string; apiKey?: string; api?: string } }>("/admin/model-servers/fetch-models", opts({
    body: { type: "object", additionalProperties: false, properties: { name: { type: "string", minLength: 1, maxLength: 32 }, baseUrl, apiKey, api: { enum: API } } },
  }), async (req) => {
    const b = req.body;
    let stored: RegServer | undefined;
    if (b.name !== undefined) {
      checkName(b.name);
      req.audit = { target: b.name };
      stored = own(await loadModelServers(p), b.name);
      if (!stored) throw fail(404, `server "${b.name}" not found`);
    }
    const url = b.baseUrl ?? stored?.baseUrl;
    if (!url) throw fail(400, "baseUrl or name required");
    const useStored = !!stored && (b.baseUrl === undefined || sameOrigin(b.baseUrl, stored.baseUrl));
    const secrets: string[] = [];
    let key = b.apiKey ?? "";
    const extra: Record<string, string> = {};
    if (useStored) {
      const parts = [...(b.apiKey === undefined ? [["", stored!.apiKey]] : []), ...Object.entries(isObj(stored!.headers) ? stored!.headers : {})];
      for (const [h, form] of parts) {
        const d = h === "" ? decodeKey(String(form)) : fromPiLiteral(String(form));
        if (!d.ok) return { ok: false, status: null, ms: 0, error: REVIEW_REASON };
        secrets.push(String(form), d.value);
        if (h === "") key = d.value; else extra[h] = d.value;
      }
    }
    secrets.push(key);
    const api = b.api ?? stored?.api ?? "openai-completions";
    const auth: Record<string, string> = !key || key === "none" ? {} : api === "anthropic-messages" ? { "x-api-key": key, "anthropic-version": "2023-06-01" } : api === "google-generative-ai" ? { "x-goog-api-key": key } : { authorization: `Bearer ${key}` };
    const scrub = scrubber(secrets);
    const t0 = Date.now();
    try {
      const r = await fetch(`${url.replace(/\/+$/, "")}/models`, { headers: { ...extra, ...auth }, signal: AbortSignal.timeout(10_000), redirect: "error" });
      const text = await readHead(r, 1 << 20).catch(() => "");
      if (!r.ok) return { ok: false, status: r.status, ms: Date.now() - t0, error: scrub(text).slice(0, 300) };
      let j: any; try { j = JSON.parse(text); } catch { j = null; }
      const raw: unknown[] | null = Array.isArray(j?.data) ? j.data.map((m: any) => m?.id) : Array.isArray(j?.models) ? j.models.map((m: any) => (typeof m?.name === "string" ? m.name.replace(/^models\//, "") : m?.name)) : null;
      if (!raw) return { ok: false, status: r.status, ms: Date.now() - t0, error: "the response is not a model list (data[].id or models[].name)" };
      const models = [...new Set(raw.filter((x): x is string => typeof x === "string" && x.length >= 1 && x.length <= 200))].sort().slice(0, 500);
      return { ok: true, status: r.status, ms: Date.now() - t0, models };
    } catch (e: any) {
      return { ok: false, status: null, ms: Date.now() - t0, error: scrub(e?.name === "TimeoutError" ? "timeout" : String(e?.cause?.message ?? e?.message ?? e)).slice(0, 300) };
    }
  });

  // Chooses registry models for a profile. models.json is written first: a profile.json naming a model missing from models.json breaks process start.
  v1.put<{ Params: { name: string }; Body: { refs: string[]; default: string } }>("/admin/profiles/:name/models", opts({
    body: { type: "object", additionalProperties: false, required: ["refs", "default"], properties: { refs: { type: "array", maxItems: 50, uniqueItems: true, items: { type: "string", minLength: 3, maxLength: 240 } }, default: { type: "string", minLength: 3, maxLength: 240 } } },
  }), async (req) => {
    const dir = await dirOf(req.params.name);
    req.audit = { target: req.params.name };
    const { refs, default: def } = req.body;
    // Registry lock first, then the profile's: the order of the registry fan-out, so a delete or edit cannot slip between the read and the write.
    await withLock(fileOf(p), () => profileLock(dir, async () => {
      const pj = await readJson<any>(join(dir, "profile.json")).catch((e) => { if (!(e instanceof SyntaxError)) throw e; return null; });
      if (!isObj(pj)) throw fail(422, "profile.json is not valid; fix it first");
      if (refs.length > 0) gate(pj);
      const prev = strings(pj.modelRefs), prevSub = strings(pj.subscriptionRefs);
      const { reg, sub } = splitRefs(refs);
      const servers = await loadModelServers(p);
      checkRefs(servers, reg);
      await checkSubRefs(sub, (id) => subs.catalog(pj.runtimeVersion, id), pj.isolation);
      // The hand-made conflict (409) is judged before the default-model check, so the admin sees the same text either way.
      await planModels(dir, servers, reg, prev, sub, prevSub); // a 409 or 422 before profile.json is touched
      if (!refs.includes(def)) {
        // Otherwise only a hand-made provider's model already in models.json; a provider that the old or new selection manages is rewritten below.
        const managed = new Set([...refs, ...prev.filter((r) => !handRef(r, prevSub)), ...prevSub].map((r) => splitRef(r)?.provider));
        await agentFile(dir, "models.json");
        if (managed.has(splitRef(def)?.provider) || !(await listModelRefs(join(dir, "agent"))).includes(def)) throw fail(400, `default model "${def}" is not in the chosen models or models.json`);
      }
      // A hand-written ref of a subscription provider that subscriptionRefs does not own stays in modelRefs where it was, whatever refs hold.
      const modelRefs = [...reg];
      prev.forEach((r, i) => { if (handRef(r, prevSub) && !modelRefs.includes(r)) modelRefs.splice(Math.min(i, modelRefs.length), 0, r); });
      const { modelRefs: _old, subscriptionRefs: _oldSub, ...rest } = pj;
      const next = { ...rest, model: def, ...(modelRefs.length ? { modelRefs } : {}), ...(sub.length ? { subscriptionRefs: sub } : {}) };
      validateProfile(req.params.name, next, dir);
      // subscriptionRefs is written before models.json: an interrupted save leaves the profile marked, never an unmarked anthropic entry.
      if (sub.some((r) => !prevSub.includes(r))) await writeJson(join(dir, "profile.json"), { ...pj, subscriptionRefs: [...new Set([...prevSub, ...sub])] });
      await syncProfileModels(dir, servers, reg, prev, sub, prevSub);
      if (!isDeepStrictEqual(next, pj)) await writeJson(join(dir, "profile.json"), next);
    }));
    return { ok: true };
  });
}
