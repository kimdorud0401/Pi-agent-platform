import { randomUUID } from "node:crypto";
import { cp, lstat, mkdir, readdir, readFile, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { readJson, readRegistry, withLock, writeJson } from "../shared/json-file.ts";
import { assertName, validSubject } from "../shared/names.ts";
import { listLogFiles } from "../shared/log-files.ts";
import type { paths } from "../shared/paths.ts";
import { listProfiles, loadProfile, PI15, ProfileError, runtimeAtLeast15, validateProfile } from "../shared/profile.ts";
import { MAX_BYTES, parseLibrary, type RawCategory } from "../shared/library.ts";
import { MAX_MANAGED_REPOS, parseCodeRepos, type CodeRepo } from "../shared/code-repos.ts";
import { MAX_REVIEW_REPOS, parseReviewRepos, type ReviewRepo } from "../shared/review-repos.ts";
import { overlapsReal, scriptRootPath } from "../shared/extra-paths.ts";
import { readAudit } from "./audit.ts";
import { HASH_RE, readFeedback, readSystemPrompt } from "./feedback.ts";
import { readUsage } from "./usage.ts";
import { nameOk, realDir, wikiStats } from "./wiki.ts";
import { registerPiSettings } from "./pi-settings.ts";
import { registerPrompts } from "./prompts.ts";
import { localSkills, packageSkills, registerSkills } from "./skills.ts";
import { registerExtensions } from "./extensions.ts";
import { type ExtensionLibrary, registerExtensionLibrary } from "./extension-library.ts";
import { commandServersIn, localMcp, registerMcpRegistry } from "./mcp-registry.ts";
import { registerLimits } from "./limits.ts";
import { registerSettings } from "./settings.ts";
import type { GatewayConfig } from "./http.ts";
import { profileLock } from "./profile-refs.ts";
import { checkRefs, checkSubRefs, loadModelServers, registerModelServers, splitRefs, syncProfileModels } from "./model-servers.ts";
import { subProvidersOf } from "../shared/subscription.ts";
import { fromPiLiteral, piLiteral } from "./pi-literal.ts";
import { readHead, sameOrigin, scrubber } from "./probe.ts";
import { listModelRefs, splitRef } from "../shared/models.ts";
import { listServers, liveServers, STALE_MAX_MS } from "./route.ts";
import { DEFAULT_ADMIN } from "./users.ts";
import { registerSubscriptions, type Subscriptions } from "./subscriptions.ts";
import { profileSecretsStore, registerProfileEnv, storedName } from "./profile-env.ts";
import type { UserPatch } from "./users.ts";

export const fail = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
// 422 when the profile's runtime is below 1.5.
export const gate = (profileJson: any) => { if (!runtimeAtLeast15(profileJson?.runtimeVersion)) throw fail(422, PI15); };
// For whole-profile.json writes: 422 when a below-1.5 profile carries any 1.5-only value.
export const gateProfileJson = (pj: any) => {
  if (runtimeAtLeast15(pj?.runtimeVersion)) return;
  const used = (v: unknown) => Array.isArray(v) && v.length > 0;
  if (pj?.piContextFiles === false || pj?.piMcpLocal === true || pj?.piExtensions === false || used(pj?.modelRefs) || used(pj?.subscriptionRefs) || used(pj?.skills) || used(pj?.extensions) || used(pj?.mcpServers) || used(pj?.mcpTools)) throw fail(422, PI15);
};
export const ORCHESTRATION_OFF = "orchestration is not allowed on this server (ALLOW_ORCHESTRATION and ALLOW_FREE_PROFILES)";
// Registry-derived fields are changed on their own screens; the raw editor must not drift from the managed files.
export const keepDerived = (oldPj: any, newPj: any) => {
  for (const k of ["modelRefs", "subscriptionRefs", "skills", "extensions", "mcpServers", "mcpTools", "piMcp", "piMcpLocal", "env", "pathDirs"])
    if (JSON.stringify(oldPj?.[k] ?? null) !== JSON.stringify(newPj?.[k] ?? null)) throw fail(400, "modelRefs, subscriptionRefs, skills, extensions, mcpServers, mcpTools, piMcp, piMcpLocal, env and pathDirs are changed on their own screens");
};
const str = { type: "string", minLength: 1, maxLength: 200 } as const;
const MAX_PROMPT = 200_000;
const missing = (e: any) => e?.code === "ENOENT";
// A folder the gateway account cannot read is reported as such, not as "empty".
const unreadable = (e: any, what: string) => (e?.code === "EACCES" || e?.code === "EPERM") ? fail(503, `${what} is not readable by the gateway account`) : e;
// A symlinked SYSTEM.md or models.json may point outside the profile: neither read nor replace it.
export const agentFile = async (dir: string, name: string) => {
  const file = join(dir, "agent", name);
  const l = await lstat(file).catch((e) => { if (!missing(e)) throw e; return null; });
  if (l?.isSymbolicLink()) throw fail(422, `${name} is a symlink; edit it on NFS`);
  return file;
};
const PI_CLI = "node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js";
const PROVIDER = "internal"; // the provider the web screens create and edit; other providers in models.json are kept
// Pi fails on a non-ASCII key ("model returned no answer"), so only printable ASCII is accepted.
const modelSchema = {
  type: "object", additionalProperties: false, required: ["baseUrl", "id"],
  properties: {
    baseUrl: { type: "string", minLength: 1, maxLength: 500, pattern: "^https?://" },
    id: { type: "string", minLength: 1, maxLength: 200, pattern: "^[\\x21-\\x7e]+$" },
    apiKey: { type: "string", maxLength: 500, pattern: "^[\\x21-\\x7e]*$" },
    contextWindow: { type: "integer", minimum: 1024, maximum: 10_000_000 },
    maxTokens: { type: "integer", minimum: 1, maximum: 1_000_000 },
    api: { enum: ["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"] },
  },
} as const;
// Passed to the feature files that registerAdmin calls (registerModelServers, …).
export type AdminHelpers = { opts: (schema?: object) => object; fail: typeof fail; dirOf: (name: string) => Promise<string>; agentFile: typeof agentFile; writeText: (file: string, text: string) => Promise<void>; gate: typeof gate; commandMcp: boolean; reauth: Reauth };
// Checks the caller's own password again (http.ts counts it with the login attempts); throws 403 or 429.
export type Reauth = (req: FastifyRequest, password: string | undefined) => Promise<void>;
type ModelInput = { baseUrl: string; id: string; apiKey?: string; contextWindow?: number; maxTokens?: number; api?: string };

export function registerAdmin(v1: FastifyInstance, cfg: GatewayConfig, p: ReturnType<typeof paths>, reauth: Reauth, subs: Subscriptions, extensionLibrary: ExtensionLibrary): void {
  const adminOnly = async (req: FastifyRequest) => {
    if (!req.caller!.admin) throw fail(403, "admin only");
  };
  const opts = (schema?: object) => ({ preValidation: adminOnly, ...(schema ? { schema } : {}) });
  // Sets the audit target only after the value passed validation.
  const subjectOf = (req: FastifyRequest, s: string) => {
    if (!validSubject(s)) throw fail(400, "invalid subject");
    req.audit = { target: s };
    return s;
  };
  const target = (req: FastifyRequest, name: string) => {
    assertName("profile", name);
    req.audit = { target: name };
  };
  const dirOf = async (name: string) => {
    assertName("profile", name);
    const dir = p.profileDir(name);
    try { if (!(await stat(join(dir, "profile.json"))).isFile()) throw fail(404, `profile "${name}" not found`); } catch (e) { throw missing(e) ? fail(404, `profile "${name}" not found`) : e; }
    return dir;
  };

  // Prompt mode is the stored state: SYSTEM.md = replace, APPEND_SYSTEM.md = append, both = hand-made on NFS. null = file absent.
  const promptFiles = async (dir: string) => {
    const read = async (name: string) => { const f = await agentFile(dir, name); return { f, text: await readFile(f, "utf8").catch((e) => { if (!missing(e)) throw e; return null; }) }; };
    const [s, a] = [await read("SYSTEM.md"), await read("APPEND_SYSTEM.md")];
    return { system: s.text, append: a.text, sysFile: s.f, appendFile: a.f };
  };
  const promptModeOf = (f: { system: string | null; append: string | null }) => (f.system !== null && f.append !== null ? "both" : f.append !== null ? "append" : "replace");
  // Per "provider/id" in models.json: whether it declares reasoning, and its contextWindow (Pi's default 128000 when absent).
  const modelInfo = async (agentDir: string) => {
    const data = await readJson<any>(join(agentDir, "models.json")).catch(() => null);
    const out = new Map<string, { reasoning: boolean; contextWindow: number }>();
    for (const [prov, v] of Object.entries<any>(data?.providers ?? {})) for (const m of Array.isArray(v?.models) ? v.models : []) if (typeof m?.id === "string") out.set(`${prov}/${m.id}`, { reasoning: m.reasoning === true, contextWindow: typeof m.contextWindow === "number" ? m.contextWindow : 128000 });
    return out;
  };
  const writeText = async (file: string, text: string) => {
    const tmp = `${file}.${randomUUID()}.tmp`;
    try { await writeFile(tmp, text); await rename(tmp, file); } catch (e) { await unlink(tmp).catch(() => {}); throw e; }
  };

  // models.json holds the provider key: only whether one is set ever leaves the server.
  const readModel = async (dir: string, profileModel: unknown) => {
    const [provider, ...rest] = typeof profileModel === "string" ? profileModel.split("/") : [];
    const id = rest.join("/");
    const file = await agentFile(dir, "models.json");
    const data = await readJson<any>(file).catch((e) => { if (!(e instanceof SyntaxError)) throw e; return null; });
    const prov = data?.providers?.[provider];
    if (!prov || typeof prov !== "object") return null;
    const m = Array.isArray(prov.models) ? prov.models.find((x: any) => x?.id === id) : undefined;
    return { baseUrl: typeof prov.baseUrl === "string" ? prov.baseUrl : "", id, contextWindow: m?.contextWindow, maxTokens: m?.maxTokens, hasKey: typeof prov.apiKey === "string" && prov.apiKey !== "", keyNeedsReview: typeof prov.apiKey === "string" && prov.apiKey !== "" && prov.apiKey !== "none" && !fromPiLiteral(prov.apiKey).ok };
  };
  // Edits one entry of the "internal" provider; omitted apiKey/contextWindow/maxTokens keep what is stored, other entries stay.
  const writeModel = async (dir: string, m: ModelInput) => {
    const file = await agentFile(dir, "models.json");
    const data = (await readJson<any>(file).catch((e) => { if (!(e instanceof SyntaxError)) throw e; return null; })) ?? {};
    const providers = typeof data.providers === "object" && data.providers !== null && !Array.isArray(data.providers) ? data.providers : {};
    const old = providers[PROVIDER];
    const apiKey = (m.apiKey && piLiteral(m.apiKey)) || (typeof old?.apiKey === "string" && old.apiKey) || "none";
    const models: any[] = Array.isArray(old?.models) ? [...old.models] : [];
    const i = models.findIndex((x) => x?.id === m.id);
    const prev = i >= 0 ? models[i] : undefined;
    const entry = { ...prev, id: m.id, contextWindow: m.contextWindow ?? prev?.contextWindow ?? 64000, maxTokens: m.maxTokens ?? prev?.maxTokens ?? 4096 };
    if (i >= 0) models[i] = entry; else models.push(entry);
    providers[PROVIDER] = { ...(typeof old === "object" && old !== null ? old : {}), baseUrl: m.baseUrl, api: m.api ?? (typeof old?.api === "string" ? old.api : "openai-completions"), apiKey, models };
    await mkdir(join(dir, "agent"), { recursive: true });
    await writeJson(file, { ...data, providers });
  };
  const helpers: AdminHelpers = { opts, fail, dirOf, agentFile, writeText, gate, commandMcp: cfg.mcpCommandServers === true, reauth };
  registerModelServers(v1, p, helpers, subs);
  registerPiSettings(v1, helpers);
  registerPrompts(v1, helpers);
  registerSkills(v1, p, helpers);
  registerMcpRegistry(v1, p, helpers);
  registerLimits(v1, p, helpers);
  registerSettings(v1, helpers, cfg.settings);
  registerExtensions(v1, helpers);
  registerExtensionLibrary(v1, p, helpers, extensionLibrary);
  registerSubscriptions(v1, helpers, subs);
  const secrets = profileSecretsStore(p);
  registerProfileEnv(v1, helpers, secrets);
  const runtimeInstalled = (version: unknown) =>
    typeof version === "string" && /^[0-9A-Za-z._-]+$/.test(version) && version !== "." && version !== ".."
      ? stat(join(p.runtime("pi", version), PI_CLI)).then((s) => s.isFile(), () => false)
      : Promise.resolve(false);

  const DAY_RE = "^\\d{4}-\\d{2}-\\d{2}$";
  // UTC days; defaults: to = today, from = to - (defDays - 1). 400 for impossible dates, from > to or more than maxDays inclusive.
  const dayRange = (q: { from?: string; to?: string }, defDays: number, maxDays: number) => {
    const ms = (d: string) => { const t = Date.parse(`${d}T00:00:00Z`); if (isNaN(t) || new Date(t).toISOString().slice(0, 10) !== d) throw fail(400, "invalid date"); return t; };
    const to = q.to ?? new Date().toISOString().slice(0, 10);
    const from = q.from ?? new Date(ms(to) - (defDays - 1) * 86_400_000).toISOString().slice(0, 10);
    if (from > to) throw fail(400, "from is after to");
    if ((ms(to) - ms(from)) / 86_400_000 + 1 > maxDays) throw fail(400, `range is over ${maxDays} days`);
    return { from, to };
  };
  v1.get<{ Querystring: { from?: string; to?: string; subject?: string; limit?: number } }>("/admin/audit", opts({
    querystring: { type: "object", additionalProperties: false, properties: { from: { type: "string", pattern: DAY_RE }, to: { type: "string", pattern: DAY_RE }, subject: { type: "string", minLength: 1, maxLength: 128 }, limit: { type: "integer", minimum: 1, maximum: 1000 } } },
  }), async (req) => {
    const { from, to } = dayRange(req.query, 7, 92);
    return readAudit(p.auditDir, { from, to, ...(req.query.subject !== undefined ? { subject: req.query.subject } : {}), limit: req.query.limit ?? 200 });
  });

  v1.get<{ Querystring: { from?: string; to?: string; rating?: "up" | "down"; group?: string; limit?: number } }>("/admin/feedback", opts({
    querystring: { type: "object", additionalProperties: false, properties: { from: { type: "string", pattern: DAY_RE }, to: { type: "string", pattern: DAY_RE }, rating: { enum: ["up", "down"] }, group: { type: "string", pattern: "^[0-9a-f]{16}$" }, limit: { type: "integer", minimum: 1, maximum: 1000 } } },
  }), async (req) => {
    const { rating, group } = req.query;
    return readFeedback(p.feedbackDir, p.usageDir, { ...dayRange(req.query, 30, 366), limit: req.query.limit ?? 200, ...(rating ? { rating } : {}), ...(group ? { group } : {}) });
  });

  // A system prompt text as sessions ran on it (kept by the agent servers), by the hash the rating groups show.
  v1.get<{ Params: { hash: string } }>("/admin/system-prompts/:hash", opts({
    params: { type: "object", properties: { hash: { type: "string", pattern: HASH_RE } } },
  }), async (req) => {
    const r = await readSystemPrompt(p.usageDir, req.params.hash);
    if (!r) throw fail(404, "system prompt not kept");
    return r;
  });

  v1.get<{ Querystring: { from?: string; to?: string; groupBy?: "profile" | "subject" | "day" } }>("/admin/usage", opts({
    querystring: { type: "object", additionalProperties: false, properties: { from: { type: "string", pattern: DAY_RE }, to: { type: "string", pattern: DAY_RE }, groupBy: { enum: ["profile", "subject", "day"] } } },
  }), async (req) => {
    return readUsage(p.usageDir, { ...dayRange(req.query, 30, 366), groupBy: req.query.groupBy ?? "profile" });
  });

  v1.get("/admin/runtimes", opts(), async () => {
    const dir = p.runtime("pi", "");
    const names = await readdir(dir).catch((e) => { if (!missing(e)) throw e; return [] as string[]; });
    const ok = await Promise.all(names.map(async (n) => ((await runtimeInstalled(n)) ? n : null)));
    return ok.filter((n): n is string => n !== null).sort();
  });

  v1.get("/admin/users", opts(), async () => cfg.users.list());

  v1.get("/admin/warnings", opts(), async () => ({ defaultAdminPassword: await cfg.users.checkPassword(DEFAULT_ADMIN.id, DEFAULT_ADMIN.password) }));

  // Admin only: the addresses are internal.
  v1.get("/admin/servers", opts(), async () => {
    const live = await liveServers(p);
    const now = Date.now();
    // Files past the live window but within 24 h: the server stopped reporting (crash, hang).
    const stale = (await listServers(p)).filter((s) => !live.some((l) => l.addr === s.addr) && now - Date.parse(s.updatedAt) <= STALE_MAX_MS)
      .map(({ addr, active, updatedAt }) => ({ addr, active, max: null, ok: false, stale: true, updatedAt }));
    return [...await Promise.all(live.map(async ({ addr, active, draining, clockSkewMs, skillLibraryError }) => {
      const extra = { ...(draining === true ? { draining: true } : {}), ...(typeof clockSkewMs === "number" ? { clockSkewMs } : {}),
        ...(typeof skillLibraryError === "string" && /^[A-Z0-9_]{1,32}$/.test(skillLibraryError) ? { skillLibraryError } : {}) }; // an error code only: the screen shows it
      try {
        const r = await fetch(`http://${addr}/internal/health`, { headers: { "x-internal-token": cfg.internalToken }, signal: AbortSignal.timeout(2000), redirect: "error" });
        if (!r.ok) throw new Error(String(r.status));
        const body: any = await r.json();
        return { addr, active, max: typeof body?.max === "number" ? body.max : null, ok: true, ...extra };
      } catch {
        return { addr, active, max: null, ok: false, ...extra };
      }
    })), ...stale];
  });

  // Turning a profile's orchestrate on (on a free profile): every live agent server that answers must hand tasks out (its health says
  // orchestration: ALLOW_ORCHESTRATION with ALLOW_FREE_PROFILES), and one must answer. A profile that already has it on saves without this check.
  const orchestrationOn = async (): Promise<boolean> => {
    let answered = 0, off = 0;
    await Promise.all((await liveServers(p)).map(async ({ addr }) => {
      try {
        const r = await fetch(`http://${addr}/internal/health`, { headers: { "x-internal-token": cfg.internalToken }, signal: AbortSignal.timeout(2000), redirect: "error" });
        if (!r.ok) throw new Error(String(r.status));
        const b: any = await r.json();
        answered++;
        if (b?.orchestration !== true) off++;
      } catch { /* counted as not answered */ }
    }));
    return answered > 0 && off === 0;
  };

  // Script bundle names for the profile screen; only agent servers read the folders under SCRIPT_ROOT. The union over live servers that answered.
  v1.get("/admin/scripts", opts(), async () => {
    const names = new Set<string>();
    let answered = 0;
    await Promise.all((await liveServers(p)).map(async ({ addr }) => {
      try {
        const r = await fetch(`http://${addr}/internal/scripts`, { headers: { "x-internal-token": cfg.internalToken }, signal: AbortSignal.timeout(5000), redirect: "error" });
        const b: any = r.ok ? await r.json() : null; // an older server answers 404
        if (!Array.isArray(b?.bundles) || !b.bundles.every((n: unknown) => typeof n === "string")) throw new Error(String(r.status));
        for (const n of b.bundles) names.add(n);
        answered++;
      } catch { /* counted as not answered */ }
    }));
    if (!answered) throw fail(503, "no agent server answered with its script bundles");
    return { bundles: [...names].sort() };
  });

  v1.put<{ Params: { subject: string }; Body: UserPatch }>("/admin/users/:subject", opts({
    body: { type: "object", additionalProperties: false, properties: { admin: { type: "boolean" }, profiles: { type: "array", items: str, maxItems: 200 }, disabled: { type: "boolean" }, chat: { type: "boolean" } } },
  }), async (req) => {
    const subject = subjectOf(req, req.params.subject);
    if (subject === req.caller!.subject && (req.body.admin === false || req.body.disabled === true)) throw fail(400, "cannot remove your own admin access");
    const { passwordHash: _h, ...rec } = await cfg.users.put(subject, req.body);
    return rec;
  });

  v1.put<{ Params: { subject: string }; Body: { password: string } }>("/admin/users/:subject/password", opts({
    body: { type: "object", additionalProperties: false, required: ["password"], properties: { password: { type: "string", minLength: 6, maxLength: 200 } } },
  }), async (req, reply) => {
    await cfg.users.setPassword(subjectOf(req, req.params.subject), req.body.password);
    return reply.code(204).send();
  });

  v1.delete<{ Params: { subject: string } }>("/admin/users/:subject", opts(), async (req, reply) => {
    const subject = subjectOf(req, req.params.subject);
    if (subject === req.caller!.subject) throw fail(400, "cannot remove your own admin access");
    if (!(await cfg.users.remove(subject))) throw fail(404, "user not found");
    return reply.code(204).send();
  });

  v1.get("/admin/profiles", opts(), async () =>
    Promise.all((await listProfiles(p)).map((name) => loadProfile(p, name).then(
      () => ({ name, valid: true }),
      (e) => ({ name, valid: false, error: e instanceof ProfileError ? e.message : "profile unreadable" }),
    ))));

  // Either a copy ({name, from}) or a new profile ({name, runtimeVersion, systemPrompt?} with model, or with registry refs + default).
  v1.post<{ Body: { name: string; from?: string; runtimeVersion?: string; model?: ModelInput; refs?: string[]; default?: string; systemPrompt?: string } }>("/admin/profiles", opts({
    body: {
      type: "object", additionalProperties: false, required: ["name"],
      properties: { name: str, from: str, runtimeVersion: { type: "string", minLength: 1, maxLength: 64, pattern: "^[0-9A-Za-z._-]+$" }, model: modelSchema, systemPrompt: { type: "string" },
        refs: { type: "array", minItems: 1, maxItems: 50, uniqueItems: true, items: { type: "string", minLength: 3, maxLength: 240 } }, default: { type: "string", minLength: 3, maxLength: 240 } },
    },
  }), async (req, reply) => {
    const { name, from, runtimeVersion, model, refs, default: def, systemPrompt } = req.body;
    target(req, name);
    const fresh = from === undefined;
    if (fresh && (!runtimeVersion || (!model) === (!refs))) throw fail(400, "from, or runtimeVersion and either model or refs, required");
    if (!fresh && (runtimeVersion || model || refs || systemPrompt !== undefined)) throw fail(400, "from cannot be combined with runtimeVersion, model, refs or systemPrompt");
    if ((refs === undefined) !== (def === undefined)) throw fail(400, "refs and default go together");
    if (refs && !refs.includes(def!)) throw fail(400, `default model "${def}" is not in the chosen models`);
    const servers = refs ? await loadModelServers(p) : {};
    const { reg, sub } = splitRefs(refs ?? []);
    if (refs) checkRefs(servers, reg);
    if (runtimeVersion === "." || runtimeVersion === "..") throw fail(400, "invalid runtimeVersion");
    await checkSubRefs(sub, (id) => subs.catalog(runtimeVersion, id), "account");
    if (systemPrompt !== undefined && Buffer.byteLength(systemPrompt) > MAX_PROMPT) throw fail(400, "systemPrompt too large");
    const src = fresh ? "" : await dirOf(from);
    if (!fresh) { // a copy carries subscriptionRefs: the same check as a model save (an unreadable profile.json is copied as before)
      const spj = await readJson<any>(join(src, "profile.json")).catch(() => null);
      const ssub: string[] = Array.isArray(spj?.subscriptionRefs) ? spj.subscriptionRefs.filter((r: unknown) => typeof r === "string") : [];
      await checkSubRefs(ssub, (id) => subs.catalog(spj.runtimeVersion, id), spj?.isolation);
    }
    const dst = p.profileDir(name);
    const profileJson = fresh ? { agent: "pi", runtimeVersion, model: refs ? def : `${PROVIDER}/${model!.id}`, ...(reg.length ? { modelRefs: reg } : {}), ...(sub.length ? { subscriptionRefs: sub } : {}), tools: ["read", "grep", "find", "ls"], isolation: "account", allowShellWithoutContainer: false, ...(runtimeAtLeast15(runtimeVersion) ? { piContextFiles: false, piMcp: false, piExtensions: false } : {}) } : null;
    if (profileJson) { validateProfile(name, profileJson, dst); gateProfileJson(profileJson); } // 422 before anything is written
    await mkdir(p.profilesRoot, { recursive: true });
    try { await mkdir(dst); } catch (e: any) { throw e.code === "EEXIST" ? fail(409, `profile "${name}" already exists`) : e; }
    try {
      await secrets.drop(name); // after the mkdir (the name is ours): left by a folder removed by hand; a copy never takes the source's secrets
      if (!fresh) await cp(src, dst, { recursive: true, force: false, filter: (f) => basename(f) !== "profile.json.lock" }); // the source's lock folder is not ours
      else {
        if (refs) await syncProfileModels(dst, servers, reg, [], sub, []); else await writeModel(dst, model!);
        await writeText(join(dst, "agent", "SYSTEM.md"), systemPrompt ?? "");
        await writeJson(join(dst, "profile.json"), profileJson); // last: the profile is listed only once it is complete
      }
    } catch (e) {
      await rm(dst, { recursive: true, force: true }); // we created dst just above, so it is ours to remove
      throw e;
    }
    return reply.code(201).send({ name });
  });

  v1.put<{ Params: { name: string }; Body: ModelInput }>("/admin/profiles/:name/model", opts({ body: modelSchema }), async (req) => {
    target(req, req.params.name);
    const dir = await dirOf(req.params.name);
    await profileLock(dir, async () => {
      const pj = await readJson<any>(join(dir, "profile.json")).catch((e) => { if (!(e instanceof SyntaxError)) throw e; return null; });
      if (!pj || typeof pj !== "object" || Array.isArray(pj)) throw fail(422, "profile.json is not valid; fix it first");
      const next = { ...pj, model: `${PROVIDER}/${req.body.id}` };
      validateProfile(req.params.name, next, dir);
      await writeModel(dir, req.body);
      if (pj.model !== next.model) await writeJson(join(dir, "profile.json"), next);
    });
    return { ok: true };
  });

  v1.delete<{ Params: { name: string } }>("/admin/profiles/:name", opts(), async (req, reply) => {
    target(req, req.params.name);
    await dirOf(req.params.name);
    // Another spelling of the folder (a case-insensitive volume) would remove the folder but not its secrets, which are keyed by spelling.
    if ((await storedName(p.profilesRoot, req.params.name)) !== req.params.name) throw fail(404, `profile "${req.params.name}" not found`);
    // Live or past sessions reference the profile's runtime and model, so a profile with sessions is not removed.
    const sessions = await readdir(p.sessionsRoot(req.params.name)).catch((e) => { if (!missing(e)) throw e; return [] as string[]; });
    if (sessions.length > 0) throw fail(409, "profile has sessions; delete them first");
    // shortcut: a session created between the check and the rm is not prevented (admin only, low rate).
    await secrets.drop(req.params.name); // first: a profile made later under this name must not inherit them
    await rm(p.profileDir(req.params.name), { recursive: true, force: true });
    return reply.code(204).send();
  });

  // Tests the endpoint with one tiny completion. Body fields override the stored model; the stored key is sent only to the stored server origin and is never returned.
  // shortcut: sends /chat/completions whatever the provider's api is (false failure for anthropic-messages); D-4's fetch-models replaces this.
  const testSchema = { type: "object", additionalProperties: false, properties: { baseUrl: modelSchema.properties.baseUrl, id: modelSchema.properties.id, apiKey: modelSchema.properties.apiKey } };
  v1.post<{ Params: { name: string }; Body: { baseUrl?: string; id?: string; apiKey?: string } }>("/admin/profiles/:name/model-test", opts({ body: testSchema }), async (req) => {
    target(req, req.params.name);
    const dir = await dirOf(req.params.name);
    const pj = await readJson<any>(join(dir, "profile.json")).catch((e) => { if (!(e instanceof SyntaxError)) throw e; return null; });
    const stored = await readModel(dir, pj?.model).catch((e) => { if (e?.statusCode === 422) return null; throw e; });
    const data = await readJson<any>(await agentFile(dir, "models.json")).catch((e) => { if (!(e instanceof SyntaxError) && !missing(e)) throw e; return null; });
    const storedKey = data?.providers?.[typeof pj?.model === "string" ? pj.model.split("/")[0] : PROVIDER]?.apiKey;
    const baseUrl = req.body.baseUrl ?? stored?.baseUrl;
    const id = req.body.id ?? stored?.id;
    // The stored key is only sent to the stored server: a different origin needs the key typed in.
    const same = !req.body.baseUrl || !stored?.baseUrl || sameOrigin(req.body.baseUrl, stored.baseUrl);
    let key = req.body.apiKey ?? "";
    let storedForm = "";
    if (req.body.apiKey === undefined && same && typeof storedKey === "string") {
      storedForm = storedKey;
      const d = storedKey === "none" ? { ok: true as const, value: "none" } : fromPiLiteral(storedKey);
      if (!d.ok) return { ok: false, status: null, ms: 0, error: d.reason };
      key = d.value;
    }
    if (!baseUrl || !id) throw fail(400, "baseUrl and id required");
    const t0 = Date.now();
    const scrub = scrubber([key, storedForm]);
    try {
      const r = await fetch(`${baseUrl.replace(/\/+$/, "")}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(key && key !== "none" ? { authorization: `Bearer ${key}` } : {}) },
        body: JSON.stringify({ model: id, messages: [{ role: "user", content: "ping" }], max_tokens: 1, stream: false }),
        signal: AbortSignal.timeout(10_000), redirect: "error",
      });
      let text = "";
      if (!r.ok) text = await readHead(r, 64 * 1024).catch(() => "");
      else await r.body?.cancel().catch(() => {});
      return { ok: r.ok, status: r.status, ms: Date.now() - t0, ...(r.ok ? {} : { error: scrub(text).slice(0, 300) }) };
    } catch (e: any) {
      return { ok: false, status: null, ms: Date.now() - t0, error: scrub(e?.name === "TimeoutError" ? "timeout" : String(e?.message ?? e)) };
    }
  });

  // 교체 경고 in state.json (an older file without the field: none). Only time and log file name leave, never page names. The file may be
  // edited by hand: wrong-typed entries are dropped, at most the latest 5 leave, strings cut (by code point).
  const cut = (s: string, n: number) => (s.length > n ? [...s].slice(0, n).join("") : s);
  const warningsOf = (state: any): { at: string; file: string }[] =>
    Array.isArray(state?.replaceWarnings) ? state.replaceWarnings.filter((w: any) => typeof w?.at === "string" && typeof w?.file === "string").slice(-5).map((w: any) => ({ at: cut(w.at, 40), file: cut(w.file, 200) })) : [];
  // Counts only: lot folders hold wiki pages and log excerpts, which never leave through this route.
  // Per-lot read errors give null fields (screen: unknown). pages/wikiUpdatedAt: readable wiki pages and the newest one's mtime;
  // unprocessed: chunks given up after repeated wiki failures (state.json). replaceWarnings: the lot's 교체 경고 (at most 5),
  // replaceWarningFiles: their time and log file name, for the screen's tooltip.
  v1.get("/admin/lots", opts(), async () => {
    const lots = (await readdir(p.lotsRoot, { withFileTypes: true }).catch((e) => { if (!missing(e)) throw unreadable(e, "lots folder"); return []; }))
      .filter((d) => d.isDirectory()).map((d) => d.name).sort().slice(0, 500);
    const one = async (lot: string) => {
      const out = p.lotOut(lot);
      const { pages, newest } = await wikiStats(out); // log.md is the service's own record, not counted
      // backlogBytes = log bytes not yet processed (current size minus state offset); null when the log folder or state.json is unreadable here.
      let backlogBytes: number | null = null;
      const state = await readJson<any>(join(out, "state.json")).catch(() => null);
      // Same listing as the structurer (subfolders included), so the keys match state.json. stat first: a missing folder is unknown here, not empty.
      const files = await stat(p.lotLogs(lot)).then(() => listLogFiles(p.lotLogs(lot))).catch(() => null);
      if (state?.files && files) {
        backlogBytes = 0;
        for (const [n, s] of files) backlogBytes += Math.max(0, s.size - (Number(state.files[n]?.offset) || 0));
      }
      const unprocessed = state ? (Number.isInteger(state.unprocessed) ? state.unprocessed : 0) : null;
      const warned = state ? warningsOf(state) : null;
      return { lot, pages: pages ? pages.length : null, wikiUpdatedAt: newest ? new Date(newest).toISOString() : null, unprocessed, backlogBytes,
        replaceWarnings: warned ? warned.length : null, replaceWarningFiles: warned ?? [] };
    };
    const res: Awaited<ReturnType<typeof one>>[] = [];
    for (let i = 0; i < lots.length; i += 8) res.push(...await Promise.all(lots.slice(i, i + 8).map(one)));
    return res;
  });

  // The registry as written plus one status line per category: sums of the lot-style numbers over the category's output folder.
  // Source folders are never read here; "source" leaves the gateway only on this admin route.
  // The structurer leaves out a category whose source overlaps the script root (for the lot it does not start); real paths as this host sees them.
  const scriptRoot = scriptRootPath(cfg.scriptRoot, cfg.nfsRoot);
  const libraryStatus = async (c: RawCategory) => {
    const lot = c.name === "lot", root = lot ? p.lotsRoot : join(p.libraryRoot, c.name);
    const overlapsScriptRoot = await overlapsReal(lot ? cfg.logRoot : c.source!, scriptRoot);
    // Same folders as the public items list: real output folder, directories only, valid names.
    const dirs = !lot && !(await realDir(root)) ? [] : await readdir(root, { withFileTypes: true }).then((l) => l.filter((d) => d.isDirectory() && nameOk(d.name)).map((d) => d.name).sort().slice(0, 500), (e) => (missing(e) || e?.code === "ENOTDIR" ? [] : null));
    let pages: number | null = 0, newest = 0, unprocessed = 0, warnings = 0, withState = 0, backlog = 0;
    for (const n of dirs ?? []) {
      const w = await wikiStats(join(root, n));
      pages = pages === null || !w.pages ? null : pages + w.pages.length;
      newest = Math.max(newest, w.newest);
      const st = await readJson<any>(join(root, n, "state.json")).catch(() => null);
      if (st) { withState++; unprocessed += Number.isInteger(st.unprocessed) ? st.unprocessed : 0; warnings += warningsOf(st).length;
        // As of the structurer's last scan: size and offset come from state.json, the source folder is not read.
        if (st.files && typeof st.files === "object") for (const f of Object.values<any>(st.files)) { const sz = Number(f?.size), off = Number(f?.offset ?? 0); if (Number.isFinite(sz) && Number.isFinite(off)) backlog += Math.max(0, sz - off); } // a hand-edited non-finite entry counts 0
      }
    }
    // Items with no state.json yet count nothing; null only when there are items and none has a state. replaceWarnings: 교체 경고 summed over the items.
    const known = dirs && (dirs.length === 0 || withState);
    return { category: c.name, kind: lot ? "lot" : "library", wiki: c.wiki ?? lot, items: dirs ? dirs.length : null, pages: dirs ? pages : null, unprocessed: known ? unprocessed : null, backlogBytes: known ? backlog : null, replaceWarnings: known ? warnings : null, wikiUpdatedAt: newest ? new Date(newest).toISOString() : null, overlapsScriptRoot };
  };
  v1.get("/admin/library", opts(), async () => {
    let categories: RawCategory[] = [], error: string | null = null;
    try {
      const f = p.libraryFile;
      const st = await stat(f).catch((e) => { if (!missing(e)) throw unreadable(e, "library.json"); return null; });
      if (st && st.size > MAX_BYTES) throw new Error("library.json: file is larger than 1 MiB"); // same text as parseLibrary, nothing read
      if (st) categories = parseLibrary(await readFile(f, "utf8"));
    } catch (e: any) { if (e?.statusCode) throw e; categories = []; error = e instanceof Error && e.message.startsWith("library.json:") ? e.message : "library.json: unreadable"; }
    const rest = categories.filter((c) => c.name !== "lot");
    const status = await Promise.all([categories.find((c) => c.name === "lot") ?? { name: "lot" }, ...rest].map(libraryStatus));
    return { categories, error, status };
  });

  v1.put<{ Body: { categories: unknown[] } }>("/admin/library", opts({
    body: { type: "object", additionalProperties: false, required: ["categories"], properties: { categories: { type: "array" } } },
  }), async (req) => {
    let categories: RawCategory[];
    try { categories = parseLibrary(JSON.stringify(req.body.categories)); } catch (e: any) { throw fail(400, e.message); } // the message names the item and the rule, never a path
    req.audit = { target: categories.map((c) => c.name).join(",") }; // names only: not paths or guide text
    // Scripts may hold credentials and the structurer would turn them into wiki pages. Same message whether the folder exists on this host or not.
    for (const [i, c] of categories.entries()) if (c.source && await overlapsReal(c.source, scriptRoot)) throw fail(422, `library.json: item ${i} (${c.name}): source overlaps the script root (SCRIPT_ROOT)`);
    try { await withLock(p.libraryFile, () => writeJson(p.libraryFile, categories)); } catch (e: any) { // withLock creates the folder; two admins saving at once no longer interleave
      if (!["EACCES", "EPERM", "EROFS"].includes(e?.code)) throw e;
      req.log.error(`library registry write failed (${e.code})`); // the code only: the message of a file system error holds the path
      throw fail(500, "library registry is not writable");
    }
    return { categories };
  });

  // 코드 저장소: the registry agent servers read when they have no CODE_REPOS_FILE. With CODE_REPOS_FILE in this gateway's
  // environment the screen shows that file read-only, each url cut at its first ? or # (a hand-written url may carry a token there).
  // servers: each live agent server's health code (an older server has none and is left out); none when the heartbeats cannot be read.
  const codeReposView = async () => {
    const own = cfg.codeReposFile, file = own ?? p.codeReposFile, label = own ? "CODE_REPOS_FILE" : "code-repos.json";
    let repos: CodeRepo[] = [], error: string | null = null;
    try { repos = own ? parseCodeRepos(await readFile(own, "utf8")).map((r) => ({ ...r, url: r.url.replace(/[?#][\s\S]*$/, "?…") })) : parseCodeRepos(await readRegistry(file, label), label); }
    catch (e: any) { error = e instanceof Error && e.message.startsWith(`${label}:`) ? e.message : `${label}: unreadable`; } // a file system message holds the path
    const servers = (await Promise.all((await liveServers(p).catch(() => [])).map(async ({ addr }) => {
      try {
        const r = await fetch(`http://${addr}/internal/health`, { headers: { "x-internal-token": cfg.internalToken }, signal: AbortSignal.timeout(2000), redirect: "error" });
        const b: any = r.ok ? await r.json() : null;
        return ["file", "registry", "no-git"].includes(b?.code) ? [{ id: addr, code: b.code as string }] : [];
      } catch { return []; }
    }))).flat();
    return { source: own ? "file" : "registry", file, repos, local: !!cfg.codeLocalRepos, error, servers };
  };
  v1.get("/admin/code-repos", opts(), codeReposView);

  v1.put<{ Body: { repos: unknown[] } }>("/admin/code-repos", opts({
    // Bounds the work before any regex runs; parseCodeRepos and checkManagedRepo still check every rule (like other admin bodies, a number is coerced to a string).
    body: { type: "object", additionalProperties: false, required: ["repos"], properties: { repos: { type: "array", maxItems: MAX_MANAGED_REPOS,
      items: { type: "object", properties: { name: { type: "string", maxLength: 64 }, url: { type: "string", maxLength: 2000 }, branch: { type: "string", maxLength: 200 } } } } } },
  }), async (req) => {
    if (cfg.codeReposFile) throw fail(409, "code repositories are managed by CODE_REPOS_FILE on this server");
    let repos: CodeRepo[];
    // The agent servers read the registry with the same rules (an entry breaking one is left out there); never echoes a url.
    try { repos = parseCodeRepos(JSON.stringify(req.body.repos), "code-repos.json", { local: !!cfg.codeLocalRepos }); } catch (e: any) { throw fail(422, e.message); }
    req.audit = { target: repos.map((r) => r.name).join(",") }; // names only: a url may name an internal host
    try { await withLock(p.codeReposFile, () => writeJson(p.codeReposFile, repos)); } catch (e: any) {
      if (e?.statusCode) throw e; // the lock is busy: 503
      req.log.error(`code repository registry write failed (${e?.code ?? "unknown"})`); // the code only: the message of a file system error holds the path
      throw fail(500, "code repository registry is not writable");
    }
    return codeReposView();
  });

  // PR 리뷰 연결: the registry the review bridge reads when it has no REVIEW_REPOS_FILE (that value is the bridge's own, the gateway never sees it).
  // warnings: the first reason per item that its review cannot work; saved anyway, so the profile can be fixed afterwards.
  const reviewReposView = async () => {
    const file = p.reviewReposFile;
    let items: ReviewRepo[] = [], error: string | null = null;
    try { items = parseReviewRepos(await readRegistry(file, "review-repos.json"), "review-repos.json"); }
    catch (e: any) { error = e instanceof Error && e.message.startsWith("review-repos.json:") ? e.message : "review-repos.json: unreadable"; } // a file system message holds the path
    // A check whose input cannot be read is skipped: a broken profile or registry is shown on its own screen, never as a wrong warning here.
    const names = await listProfiles(p).catch(() => null);
    // The names the agent servers use: an entry they leave out is not registered.
    const registered = cfg.codeReposFile ? null : await readRegistry(p.codeReposFile, "code-repos.json")
      .then((t) => parseCodeRepos(t, "code-repos.json", { local: !!cfg.codeLocalRepos, skip: () => {} }).map((r) => r.name)).catch(() => null);
    const loaded = new Map<string, Promise<{ codeRepos: string[]; codePullRequests: boolean } | null>>();
    const profile = (n: string) => { if (!loaded.has(n)) loaded.set(n, loadProfile(p, n).catch(() => null)); return loaded.get(n)!; };
    const warnings: { github: string; why: string }[] = [];
    for (const it of items) {
      const found = !names || names.includes(it.profile), pr = names && found ? await profile(it.profile) : null;
      const why = !found ? "profile not found"
        : pr && !pr.codeRepos.includes(it.repo) ? "profile does not read this repository"
        : pr && !pr.codePullRequests ? "profile does not read pull requests"
        : registered && !registered.includes(it.repo) ? "repository is not registered" : null;
      if (why) warnings.push({ github: it.github, why });
    }
    return { file, items, error, warnings };
  };
  v1.get("/admin/review-repos", opts(), reviewReposView);

  v1.put<{ Body: { items: unknown[] } }>("/admin/review-repos", opts({
    body: { type: "object", additionalProperties: false, required: ["items"], properties: { items: { type: "array", maxItems: MAX_REVIEW_REPOS,
      items: { type: "object", properties: { github: { type: "string", maxLength: 200 }, repo: { type: "string", maxLength: 64 }, profile: { type: "string", maxLength: 64 }, comments: { type: "string", maxLength: 16 } } } } } },
  }), async (req) => {
    let items: ReviewRepo[];
    try { items = parseReviewRepos(JSON.stringify(req.body.items), "review-repos.json"); } catch (e: any) { throw fail(422, e.message); }
    req.audit = { target: items.map((r) => r.github).join(",") };
    try { await withLock(p.reviewReposFile, () => writeJson(p.reviewReposFile, items)); } catch (e: any) {
      if (e?.statusCode) throw e; // the lock is busy: 503
      req.log.error(`review repository registry write failed (${e?.code ?? "unknown"})`); // the code only: the message of a file system error holds the path
      throw fail(500, "review repository registry is not writable");
    }
    return reviewReposView();
  });

  // Counts and the newest mtime only: the files map chat rooms to sessions.
  v1.get("/admin/bridge", opts(), async () => {
    const base = join(cfg.nfsRoot, "agent", "bridge");
    const list = (d: string) => readdir(join(base, d)).catch((e) => { if (!missing(e)) throw unreadable(e, "bridge folder"); return [] as string[]; });
    const conv = await list("conversations");
    let last = 0;
    for (let i = 0; i < conv.length; i += 16) for (const m of await Promise.all(conv.slice(i, i + 16).map((n) => stat(join(base, "conversations", n)).then((x) => x.mtimeMs, () => 0)))) last = Math.max(last, m);
    return { conversations: conv.length, seen: (await list("seen")).length, lastActivityAt: last ? new Date(last).toISOString() : null };
  });

  v1.get<{ Params: { name: string } }>("/admin/profiles/:name", opts(), async (req) => {
    target(req, req.params.name);
    const dir = await dirOf(req.params.name);
    let error: string | undefined;
    await loadProfile(p, req.params.name).catch((e) => {
      if (!(e instanceof ProfileError)) throw e;
      if (e.statusCode === 404) throw e;
      error = e.message;
    });
    const profileJson = await readJson<any>(join(dir, "profile.json")).catch((e) => { if (!(e instanceof SyntaxError)) throw e; return null; });
    const sys = await promptFiles(dir);
    const messageGuide = await readFile(await agentFile(dir, "MESSAGE.md"), "utf8").catch((e) => { if (!missing(e)) throw e; return ""; });
    const promptMode = promptModeOf(sys);
    const systemPrompt = promptMode === "append" ? sys.append! : sys.system ?? "";
    const modelRefs: string[] = Array.isArray(profileJson?.modelRefs) ? profileJson.modelRefs.filter((r: unknown) => typeof r === "string") : [];
    const subscriptionRefs: string[] = Array.isArray(profileJson?.subscriptionRefs) ? profileJson.subscriptionRefs.filter((r: unknown) => typeof r === "string") : [];
    const managed = new Set([...modelRefs, ...subscriptionRefs].map((r) => splitRef(r)?.provider));
    // A subscription model's values come from pi's catalog for the profile's runtime; without a catalog, what models.json says.
    const cats = new Map(await Promise.all(subProvidersOf(subscriptionRefs).map(async (id) => [id as string, await subs.catalog(profileJson?.runtimeVersion, id)] as const)));
    const linked = await agentFile(dir, "models.json").then(() => false, (e) => { if (e?.statusCode === 422) return true; throw e; });
    const info = linked ? new Map<string, { reasoning: boolean; contextWindow: number }>() : await modelInfo(join(dir, "agent"));
    const models = linked ? [] : (await listModelRefs(join(dir, "agent"))).map((ref) => {
      const s = splitRef(ref), c = s ? cats.get(s.provider)?.find((m) => m.id === s.id) : undefined;
      return { ref, managed: managed.has(s?.provider), reasoning: c ? c.reasoning : info.get(ref)?.reasoning ?? false, contextWindow: c ? c.contextWindow : info.get(ref)?.contextWindow ?? 128000 };
    });
    // The legacy editor shows the default model only when its provider is hand-made ("프로파일 전용 설정").
    const model = typeof profileJson?.model === "string" && managed.has(splitRef(profileJson.model)?.provider) ? null
      : await readModel(dir, profileJson?.model).catch((e) => { if (e?.statusCode === 422) return null; throw e; });
    const skills: string[] = Array.isArray(profileJson?.skills) ? profileJson.skills.filter((r: unknown) => typeof r === "string") : [];
    const own = await localSkills(dir, skills);
    const extensions: string[] = Array.isArray(profileJson?.extensions) ? profileJson.extensions.filter((r: unknown) => typeof r === "string") : [];
    const mcpServers: string[] = Array.isArray(profileJson?.mcpServers) ? profileJson.mcpServers.filter((r: unknown) => typeof r === "string") : [];
    return { profileJson, systemPrompt, promptMode, ...(promptMode === "both" ? { appendPrompt: sys.append } : {}), messageGuide, model, modelRefs, subscriptionRefs, models, skills, localSkills: own, packageSkills: profileJson?.isolation === "container" ? [] : await packageSkills(dir, [...skills, ...own]), extensions, mcpServers, localMcp: await localMcp(dir, mcpServers), runtimeInstalled: await runtimeInstalled(profileJson?.runtimeVersion), ...(error ? { error } : {}) };
  });

  v1.put<{ Params: { name: string }; Body: { profileJson?: object; systemPrompt?: string; promptMode?: "replace" | "append"; messageGuide?: string } }>("/admin/profiles/:name", opts({
    body: { type: "object", additionalProperties: false, properties: { profileJson: { type: "object" }, systemPrompt: { type: "string" }, promptMode: { enum: ["replace", "append"] }, messageGuide: { type: "string", maxLength: 4000 } } },
  }), async (req) => {
    const { profileJson, systemPrompt, promptMode, messageGuide } = req.body;
    if (profileJson === undefined && systemPrompt === undefined && promptMode === undefined && messageGuide === undefined) throw fail(400, "profileJson, systemPrompt, promptMode or messageGuide required");
    // The chat screens hide everything up to the first such line, so the guide itself must not hold one.
    if (messageGuide !== undefined && /^\[요청\]\s*$/m.test(messageGuide)) throw fail(400, "messageGuide must not contain a line that is only [요청]");
    if (systemPrompt !== undefined && Buffer.byteLength(systemPrompt) > MAX_PROMPT) throw fail(400, "systemPrompt too large");
    target(req, req.params.name);
    const dir = await dirOf(req.params.name);
    await profileLock(dir, async () => { // profileJson is the whole file from the screen: locked, but the last save wins
      if (profileJson !== undefined) {
        validateProfile(req.params.name, profileJson, dir); // 422 before anything is written
        gateProfileJson(profileJson);
        const pj = profileJson as any;
        await checkSubRefs(Array.isArray(pj.subscriptionRefs) ? pj.subscriptionRefs : [], (id) => subs.catalog(pj.runtimeVersion, id), pj.isolation);
        // The other way round (assigning one to a container profile) is refused in mcp-registry.ts.
        const cmds = (profileJson as any).isolation === "container" ? await commandServersIn(p, (profileJson as any).mcpServers) : [];
        if (cmds.length) throw fail(422, `take the command MCP servers (${cmds.join(", ")}) out of this profile before switching it to container isolation`);
        const old = await readJson<any>(join(dir, "profile.json")).catch((e) => { if (!(e instanceof SyntaxError)) throw e; return undefined; });
        if (old !== undefined) keepDerived(old && typeof old === "object" && !Array.isArray(old) ? old : {}, profileJson); // unparsable stored file: nothing to compare
        // Only then can env reach the file from here (validateProfile checked its shape): the env screen's "not also a secret" rule still
        // holds. A readable stored file pins env (keepDerived), so the secrets file is not read and a broken one blocks no such save.
        const plain = old === undefined && pj.env && typeof pj.env === "object" ? Object.keys(pj.env) : [];
        const own = plain.length ? (await secrets.get((await storedName(p.profilesRoot, req.params.name)) ?? req.params.name)) ?? {} : {};
        const both = plain.find((k) => Object.hasOwn(own, k));
        if (both) throw fail(409, `${both} is already a secret environment variable of this profile`);
        const orchOn = (j: any) => j?.orchestrate === true && j?.free === true; // what validateProfile keeps on
        if (orchOn(pj) && !orchOn(old) && !(await orchestrationOn())) throw fail(422, ORCHESTRATION_OFF);
      }
      // Refuse a symlink and decide the target file before writing anything.
      let write: { file: string; text: string; remove?: string } | null = null;
      if (systemPrompt !== undefined || promptMode !== undefined) {
        const cur = await promptFiles(dir), mode = promptModeOf(cur);
        if (promptMode === undefined) {
          if (mode === "append") gate(profileJson ?? await readJson<any>(join(dir, "profile.json")).catch(() => null)); // APPEND_SYSTEM.md is a 1.5 feature
          write = { file: mode === "append" ? cur.appendFile : cur.sysFile, text: systemPrompt! };
        }
        else {
          if (mode === "both") throw fail(409, "SYSTEM.md and APPEND_SYSTEM.md both exist; remove one on NFS");
          if (promptMode === "append") gate(profileJson ?? await readJson<any>(join(dir, "profile.json")).catch(() => null));
          const text = systemPrompt ?? (mode === "append" ? cur.append! : cur.system ?? "");
          write = promptMode === "append" ? { file: cur.appendFile, text, ...(cur.system !== null ? { remove: cur.sysFile } : {}) } : { file: cur.sysFile, text, ...(cur.append !== null ? { remove: cur.appendFile } : {}) };
        }
      }
      const guideFile = messageGuide !== undefined ? await agentFile(dir, "MESSAGE.md") : "";
      if (profileJson !== undefined) await writeJson(join(dir, "profile.json"), profileJson);
      if (messageGuide !== undefined) {
        await mkdir(join(dir, "agent"), { recursive: true });
        await writeText(guideFile, messageGuide);
      }
      if (write) {
        await mkdir(join(dir, "agent"), { recursive: true });
        await writeText(write.file, write.text);
        if (write.remove) await unlink(write.remove).catch((e) => { if (!missing(e)) throw e; }); // a failure here leaves both files: visible and safe
      }
    });
    return { ok: true };
  });

  // Drops the idle Pi processes of the profile on every live server; the next message starts one on a fresh agent/ copy.
  v1.post<{ Params: { name: string } }>("/admin/profiles/:name/restart", opts(), async (req) => {
    target(req, req.params.name);
    await dirOf(req.params.name);
    const out = { restarted: 0, busy: 0, failed: 0 };
    await Promise.all((await liveServers(p)).map(async ({ addr }) => {
      try {
        const r = await fetch(`http://${addr}/internal/profiles/${encodeURIComponent(req.params.name)}/restart`, { method: "POST", headers: { "x-internal-token": cfg.internalToken }, signal: AbortSignal.timeout(5000), redirect: "error" });
        const b: any = r.ok ? await r.json() : null; // an older server answers 404
        if (!Number.isInteger(b?.restarted) || !Number.isInteger(b?.busy)) throw new Error(String(r.status));
        out.restarted += b.restarted; out.busy += b.busy;
      } catch { out.failed++; }
    }));
    return out;
  });
}
