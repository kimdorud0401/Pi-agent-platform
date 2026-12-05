// Subscription login: the pieces the gateway builds once (store, login attempts, pi loading) and the four admin routes.
// No pi module is imported until a route or a hand-off needs one; an install that never logs in never touches pi here.
import type { FastifyInstance } from "fastify";
import type { paths } from "../shared/paths.ts";
import { subProvider, SUBSCRIPTION_PROVIDERS, type SubProviderId } from "../shared/subscription.ts";
import type { AdminHelpers } from "./admin.ts";
import type { AuditEntry } from "./audit.ts";
import type { GatewayConfig } from "./http.ts";
import { createSubLogin, SUB_ERROR_TEXT, type SubErrorCode, type SubLogin } from "./subscription-login.ts";
import { installedRuntimes, loadCatalog, loadOAuth, type CatalogModel, type PiOAuth } from "./subscription-pi.ts";
import { stateOf, subscriptionStore, type SubStore } from "./subscription-store.ts";
import { createSubTokens, type SubTokens } from "./subscription-tokens.ts";

export type Subscriptions = {
  store: SubStore; login: SubLogin; tokens: SubTokens;
  highest(): Promise<string | null>;
  oauth(id: SubProviderId): Promise<PiOAuth | null>;
  catalog(version: unknown, id: SubProviderId): Promise<CatalogModel[] | null>;
  stop(): void;
};

const VERSION = /^[0-9A-Za-z._-]{1,64}$/;

export function createSubscriptions(p: ReturnType<typeof paths>, d: { audit(e: Omit<AuditEntry, "at">): void; log(m: string): void; seam?: GatewayConfig["_subscription"] }): Subscriptions {
  const seam = d.seam ?? {};
  const store = subscriptionStore(p);
  const highest = async () => (await installedRuntimes(p)).at(-1) ?? null;
  const oauth = seam.oauth ?? (async (id: SubProviderId) => {
    const v = seam.runtimeDir ? null : await highest();
    const dir = seam.runtimeDir ?? (v ? p.runtime("pi", v) : null);
    return dir ? loadOAuth(dir, id) : null;
  });
  const catalog = seam.catalog ?? (async (version: unknown, id: SubProviderId) => {
    if (typeof version !== "string" || !VERSION.test(version)) return null;
    if (seam.runtimeDir) return loadCatalog(seam.runtimeDir, id);
    return (await installedRuntimes(p)).includes(version) ? loadCatalog(p.runtime("pi", version), id) : null;
  });
  const login = createSubLogin({ store, oauth, audit: d.audit, log: d.log, ...(seam.now ? { now: seam.now } : {}), ...(seam.ttlMs ? { ttlMs: seam.ttlMs } : {}) });
  const tokens = createSubTokens({ store, oauth, log: d.log, ...(seam.now ? { now: seam.now } : {}) });
  return { store, login, tokens, highest, oauth, catalog, stop: () => login.stop() };
}

type Prov = { Params: { provider: string } };
const attemptStr = { type: "string", minLength: 1, maxLength: 64 } as const;

export function registerSubscriptions(v1: FastifyInstance, h: AdminHelpers, subs: Subscriptions): void {
  const provider = (name: string): SubProviderId => {
    if (!subProvider(name)) throw h.fail(404, "unknown subscription provider");
    return name as SubProviderId;
  };
  // The four codes are answered with both the text and the code; anything else goes to the gateway's error handler.
  const coded = async <T>(reply: any, fn: () => Promise<T>) => {
    try { return await fn(); } catch (e: any) {
      if (e?.subCode) return reply.code(400).send({ error: SUB_ERROR_TEXT[e.subCode as SubErrorCode], code: e.subCode });
      throw e;
    }
  };

  v1.get<{ Querystring: { runtime?: string; attempt?: string } }>("/admin/subscriptions", h.opts({
    querystring: { type: "object", additionalProperties: false, properties: { runtime: { type: "string", pattern: "^[0-9A-Za-z._-]{1,64}$" }, attempt: attemptStr } },
  }), async (req) => {
    const file = await subs.store.read(); // a corrupt file: 503 before anything else
    const all = await Promise.all(SUBSCRIPTION_PROVIDERS.map((sp) => subs.oauth(sp.id)));
    if (all.some((o) => !o)) return { supported: false, providers: [] };
    const version = req.query.runtime ?? (await subs.highest());
    const { attempt } = req.query;
    // An attempt this gateway does not know (another gateway's, or ended long ago) is "gone" on every row.
    const known = attempt ? SUBSCRIPTION_PROVIDERS.find((sp) => subs.login.status(sp.id, attempt).status !== "gone")?.id : undefined;
    const providers = await Promise.all(SUBSCRIPTION_PROVIDERS.map(async (sp) => {
      const e = file?.[sp.id];
      const models = ((await subs.catalog(version, sp.id)) ?? []).map((m) => ({ id: m.id, name: m.name, reasoning: m.reasoning, contextWindow: m.contextWindow }));
      return {
        id: sp.id, label: sp.label, flow: sp.flow, state: stateOf(e),
        ...(typeof e?.loggedInAt === "string" ? { loggedInAt: e.loggedInAt } : {}),
        ...(attempt && (!known || known === sp.id) ? { attempt: subs.login.status(sp.id, attempt) } : {}),
        models,
      };
    }));
    return { supported: true, providers };
  });

  v1.post<Prov>("/admin/subscriptions/:provider/login", h.opts(), async (req, reply) => {
    const id = provider(req.params.provider);
    req.auditEvent = "subscription_login_start";
    req.audit = { target: id };
    return coded(reply, () => subs.login.start(id, req.caller!.subject));
  });

  v1.post<Prov & { Body: { attempt: string; code: string } }>("/admin/subscriptions/:provider/login/code", h.opts({
    body: { type: "object", additionalProperties: false, required: ["attempt", "code"], properties: { attempt: attemptStr, code: { type: "string", minLength: 1, maxLength: 4096 } } },
  }), async (req, reply) => {
    const id = provider(req.params.provider);
    req.audit = { target: id };
    return coded(reply, async () => { await subs.login.submitCode(id, req.body.attempt, req.body.code); return { ok: true }; });
  });

  v1.delete<Prov & { Body: { attempt?: string; logout?: true } | undefined }>("/admin/subscriptions/:provider/login", h.opts({
    body: { type: "object", additionalProperties: false, properties: { attempt: attemptStr, logout: { const: true } } },
  }), async (req) => {
    const id = provider(req.params.provider);
    const b = req.body ?? {};
    if ((b.attempt === undefined) === (b.logout === undefined)) throw h.fail(400, "give either attempt or logout: true");
    req.audit = { target: id };
    if (b.logout) { req.auditEvent = "subscription_logout"; await subs.login.logout(id); }
    else subs.login.cancel(id, b.attempt!);
    return { ok: true };
  });
}
