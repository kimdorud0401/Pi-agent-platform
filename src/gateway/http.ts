import { stat } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import fastifyStatic from "@fastify/static";
import { Ajv } from "ajv";
import Fastify, { LogController } from "fastify";
import type { FastifyInstance, FastifyReply, FastifyRequest, FastifyServerOptions } from "fastify";
import { validSubject } from "../shared/names.ts";
import { paths } from "../shared/paths.ts";
import type { Caller } from "../shared/types.ts";
import { registerAdmin } from "./admin.ts";
import { profileSecretsStore } from "./profile-env.ts";
import { createAudit } from "./audit.ts";
import { registerMcp } from "./mcp.ts";
import { groupStore, registerSessionGroups } from "./session-groups.ts";
import { registerProfileTests, testStore } from "./profile-tests.ts";
import { createTestRunner, type TestRunnerDeps } from "./test-runs.ts";
import { bridgeSender, createScheduler, registerSchedules, scheduleStore, type Scheduler, type SchedulerDeps } from "./schedules.ts";
import { liveServers } from "./route.ts";
import { extraForbidden, scriptRootPath } from "../shared/extra-paths.ts";
import { createLibrary } from "../shared/library.ts";
import { createWiki, registerWiki } from "./wiki.ts";
import { registerCommands } from "./commands.ts";
import type { KeyStore } from "./keys.ts";
import { AGENT_CALL_HEADER, createOps, fail, publicBlock, schemas, str, toResult } from "./ops.ts";
import type { OpCtx, Up } from "./ops.ts";
import type { FeedbackBody } from "./feedback.ts";
import { COOKIE_NAME, readCookie, signSession, verifySession } from "./session-cookie.ts";
import type { UserPatch, UserStore } from "./users.ts";
import { withoutRawPacket, type SubProviderId } from "../shared/subscription.ts";
import type { CatalogModel, PiOAuth } from "./subscription-pi.ts";
import { createSubscriptions } from "./subscriptions.ts";
import { createExtensionLibrary, type ExtensionLibraryOpts } from "./extension-library.ts";
import { findNpm, REGISTRY } from "./npm-install.ts";

export type GatewayConfig = {
  nfsRoot: string; logRoot: string; internalToken: string; keys: KeyStore; users: UserStore; logger?: FastifyServerOptions["logger"];
  // without login, cookies and /auth/* are off and only Bearer keys work
  login?: { secret: string; publicUrl: string; ttlMs: number; secure: boolean; keyLogin: boolean };
  webDir?: string; // built browser app, served at /
  mcpCommandServers?: boolean; // MCP_COMMAND_SERVERS=true: command (stdio) MCP servers can be registered on the admin screen (docs/adr/0002)
  scriptRoot?: string; // SCRIPT_ROOT; absent: the default <NFS_ROOT>/agent/run_script (never "no check")
  extensionRegistry?: string; // EXTENSION_NPM_REGISTRY, already checked (parseRegistry); absent: the public npm registry
  npmCliPath?: string; // NPM_CLI_PATH; absent: the npm beside this node. Not found: npm installs are refused, file uploads still work
  _extensions?: Pick<ExtensionLibraryOpts, "timeoutMs" | "retryMs" | "maxBytes" | "leaseTtlMs">; // test seam
  // BRIDGE_URL and BRIDGE_SEND_TOKEN: the messenger bridge a schedule sends its answer through; either absent: schedules with a conversation are refused
  bridgeUrl?: string; bridgeSendToken?: string;
  settings?: { file: string; hash: string; restart: () => void }; // set only when the single-node runner started this gateway: its settings file, that file's sha256 at start, and the restart request
  libraryRoots?: string[]; // LIBRARY_ROOTS, given only with LIBRARY_SOURCE_VIEW=true and already checked (parseExtraRoots); empty or absent: the source view is off
  runDirs?: string[]; // the agent server's and the structurer's run folders (LOCAL_RUN_DIR, WIKI_RUN_DIR, <tmp>/lot-wiki-run): no source may touch them
  // CODE_REPOS_FILE (the code repository screen is read-only) and CODE_LOCAL_REPOS=true (that screen also takes absolute folders), as this gateway's environment has them
  codeReposFile?: string; codeLocalRepos?: boolean;
  // test seam: returns an addr to override the real pickServer, or undefined to fall through
  instance?: string; // audit file name part, e.g. hostname-port
  _audit?: ReturnType<typeof createAudit>; // test seam
  _now?: () => number; // test seam: the clock of the login attempt limit
  _streamIdleMs?: number; // test seam: how long a message stream may stay silent
  _testRuns?: Partial<TestRunnerDeps>; // test seam: the 시험 실행 ops and lease
  // test seam: the schedules' clock, the scheduler to tick by hand, its ops, and ticks: false for no timers (the leases still renew)
  _scheduler?: { now?: () => number; take?: (s: Scheduler) => void; ops?: SchedulerDeps["ops"]; ticks?: boolean };
  _pick?: (profile: string, id: string | null, exclude: string[]) => Promise<string | null | undefined>;
  // test seam: subscription login. runtimeDir replaces every installed version; oauth and catalog replace loading pi.
  _subscription?: { runtimeDir?: string; oauth?: (id: SubProviderId) => Promise<PiOAuth | null>; catalog?: (version: unknown, id: SubProviderId) => Promise<CatalogModel[] | null>; now?: () => number; ttlMs?: number };
};

declare module "fastify" {
  interface FastifyRequest { caller: Caller | null; t0: number; audit: Record<string, string | string[]> | null; selfLog: boolean; auditEvent: string | null }
}

const WEB_CSP = "default-src 'self'; img-src 'self' data:; connect-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
export { validSubject };
// The folders no source of the source view may touch: the agent server's private ones (no run folder of its own here), plus the run folders.
export const sourceForbidden = (nfsRoot: string, logRoot: string, scriptRoot: string, runDirs: string[]) => [...extraForbidden(nfsRoot, logRoot, undefined, scriptRoot), ...runDirs];
// ISO date-time only: Date.parse alone accepts "12/31" or "2027", which would silently expire a key.
const isoDateTime = { type: "string", minLength: 1, maxLength: 200, pattern: "^\\d{4}-\\d{2}-\\d{2}T" } as const;
const issueSchema = {
  issue: {
    type: "object", additionalProperties: false, required: ["subject", "profiles"],
    properties: { subject: { type: "string", minLength: 1, maxLength: 128, pattern: "^[^\\x00-\\x1f\\x7f]+$" }, profiles: { type: "array", items: str, maxItems: 200 }, admin: { type: "boolean" }, expiresAt: isoDateTime },
  },
} as const;

// A card answer is checked without Fastify's type coercion: 1, "true" or [true] must not become an approval, nor null a rejection.
const literalAjv = new Ajv({ strict: false, addUsedSchema: false });
const literalTypes = ({ schema }: { schema: object }) => literalAjv.compile(schema);
const MAX_FAILS = 5;
const SLOW_READER_MAX = 4 * 1024 * 1024; // bytes an attach stream may hold unsent before its caller is dropped (the agent server has the same)
const LOCK_MS = 5 * 60_000;
const MAX_TRACKED = 10_000;

const cookieHeader = (value: string, maxAgeSec: number, secure: boolean) =>
  `${COOKIE_NAME}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}${secure ? "; Secure" : ""}`;

// Records the login and sets the session cookie. Key login and (later) SAML both end here.
export async function establishLogin(cfg: GatewayConfig, reply: FastifyReply, subject: string, seed?: UserPatch): Promise<void> {
  const l = cfg.login!;
  await cfg.users.recordLogin(subject, seed);
  if (!(await cfg.users.resolve(subject))) throw fail(403, "account disabled"); // no cookie for a disabled account
  reply.header("set-cookie", cookieHeader(signSession(l.secret, subject, Date.now(), l.ttlMs), Math.floor(l.ttlMs / 1000), l.secure));
}

export function buildGateway(cfg: GatewayConfig): FastifyInstance {
  const p = paths(cfg.nfsRoot, cfg.logRoot);
  const app = Fastify({ bodyLimit: 1_100_000, logger: withoutRawPacket(cfg.logger ?? false), logController: new LogController({ disableRequestLogging: true }), ajv: { customOptions: { removeAdditional: false } } });
  app.decorateRequest("caller", null);
  app.decorateRequest("t0", 0);
  app.decorateRequest("audit", null);
  app.decorateRequest("selfLog", false);
  app.decorateRequest("auditEvent", null);
  const audit = cfg._audit ?? createAudit(p.auditDir, cfg.instance ?? "gw", { log: (m) => app.log.warn(m) });

  // One line per request: never the body, the key or the Authorization header.
  const logged = new WeakSet<object>();
  const logLine = (req: FastifyRequest, status: number) => {
    if (logged.has(req)) return;
    logged.add(req);
    app.log.info({ subject: req.caller?.subject ?? "-", method: req.method, route: req.routeOptions?.url ?? "unmatched", ...req.audit, status, ms: Date.now() - req.t0 }, "request");
    // Never the body, a key, a password or a header: only the route template and values that passed validation.
    const route = req.routeOptions?.url ?? "";
    const event = req.auditEvent ?? (req.caller && req.method !== "GET" && req.method !== "HEAD" && route.startsWith("/v1/admin/") ? "admin" : null);
    if (!event) return;
    const a = req.audit ?? {}, sub = req.caller?.subject ?? a.subject ?? "-";
    audit.record({ event, subject: sub, method: req.method, route, status, ...(a.target ? { target: a.target } : {}), ...(a.command ? { command: a.command } : {}), ...(a.profile ? { profile: a.profile } : {}), ...(a.id ? { id: a.id } : {}), ...(a.lot ? { lot: a.lot } : {}), ...(Array.isArray(a.extraWrite) ? { extraWrite: a.extraWrite } : {}), ...(a.free === "1" ? { free: "1" as const } : {}) });
  };
  // MCP tool calls reach the app log only; a free profile's session made by create_session also gets an audit line.
  const logTool = (subject: string, tool: string, a: Record<string, string | string[]>, status: number, ms: number) => {
    app.log.info({ subject, ...a, tool, method: "POST", route: "mcp", status, ms }, "request");
    if (a.free === "1") audit.record({ event: "session_paths", subject, method: "POST", route: "mcp", status, ...(typeof a.profile === "string" ? { profile: a.profile } : {}), ...(typeof a.id === "string" ? { id: a.id } : {}), ...(typeof a.lot === "string" ? { lot: a.lot } : {}), free: "1" });
  };
  app.addHook("onRequest", async (req) => { req.t0 = Date.now(); });
  // onResponse also fires for hijacked replies; a handler that writes its own lines sets selfLog.
  app.addHook("onResponse", async (req, reply) => { if (!req.selfLog) logLine(req, reply.statusCode); });

  app.setErrorHandler((err: any, req, reply) => {
    const known = Number.isInteger(err?.statusCode) && err.statusCode >= 400 && err.statusCode <= 599;
    if (!known) req.log.error({ err: err?.message }, "unhandled error");
    return reply.code(known ? err.statusCode : 500).send({ error: known ? err.message : "internal error" });
  });

  const groups = groupStore(p.sessionGroupsDir, (m) => app.log.error(m));
  const subs = createSubscriptions(p, { audit: (e) => audit.record(e), log: (m) => app.log.warn(m), seam: cfg._subscription });
  const extensions = createExtensionLibrary(p, { registry: cfg.extensionRegistry ?? REGISTRY, npmCli: findNpm(process.execPath, cfg.npmCliPath), instance: cfg.instance ?? "gw", audit: (e) => audit.record(e), log: (m) => app.log.warn(m), ...cfg._extensions });
  const secrets = profileSecretsStore(p);
  const ops = createOps(cfg, p, groups, (m) => app.log.warn(m), (ids) => subs.tokens.handoff(ids), (profile) => secrets.handoff(profile));
  // Everything but the source view lists the registry as written (registry()). The source view reads a source folder only
  // through categories(), the agent server's location check against this gateway's LIBRARY_ROOTS and private folders.
  const scriptRoot = scriptRootPath(cfg.scriptRoot, cfg.nfsRoot), roots = cfg.libraryRoots ?? [];
  const library = createLibrary({ nfsRoot: cfg.nfsRoot, logRoot: cfg.logRoot, roots, forbidden: sourceForbidden(cfg.nfsRoot, cfg.logRoot, scriptRoot, cfg.runDirs ?? []), scriptRoot, log: (m) => app.log.warn(m) });
  const wiki = createWiki(p, library, { log: (m) => app.log.warn(m), ...(roots.length ? { source: library } : {}) });
  const schedules = scheduleStore(p.schedulesDir);
  const scheduler = createScheduler({
    store: schedules, dir: p.schedulesDir, ops: cfg._scheduler?.ops ?? ops, users: cfg.users, instance: cfg.instance ?? "gw", log: (m) => app.log.warn(m), audit: (e) => audit.record(e),
    ...(cfg._scheduler?.now ? { now: cfg._scheduler.now } : {}),
    ...(cfg.bridgeUrl && cfg.bridgeSendToken ? { send: bridgeSender(cfg.bridgeUrl, cfg.bridgeSendToken) } : {}),
    // The public items listing (the gateway never reads a source folder); a check that could not read every item's wiki is not used.
    // shortcut: the listing stops at the first 500 items by name, later ones never wake; page it if a category grows past that.
    items: async (category) => {
      const { items } = (await wiki.listItems({ caller: { subject: "scheduler", profiles: [], admin: true }, audit: () => {} }, { category })).body as { items: { name: string; pages: number | null; wikiUpdatedAt: string | null }[] };
      return items.some((i) => i.pages === null) ? null : Object.fromEntries(items.map((i) => [i.name, i.wikiUpdatedAt ? Date.parse(i.wikiUpdatedAt) : 0]));
    },
  });
  cfg._scheduler?.take?.(scheduler);
  const testRunner = createTestRunner({ dir: p.profileTestsDir, p, ops, users: cfg.users, instance: cfg.instance ?? "gw", log: (m) => app.log.warn(m), audit: (e) => audit.record(e), ...cfg._testRuns });
  app.addHook("onReady", async () => scheduler.start(cfg._scheduler?.ticks !== false));
  app.addHook("preClose", async () => { testRunner.halt(); scheduler.halt(); }); // no new run while requests drain; runs going on finish normally meanwhile
  // One hook, so the order is fixed: the leases go back first (a running npm is killed), then the audit lines of runs that ended until then are flushed.
  app.addHook("onClose", async () => {
    subs.stop(); // login attempts live in this process only
    const bound = new Promise((r) => setTimeout(r, 5000).unref()); // one bound for both: a hung NFS write or lease release must not block shutdown
    try { await Promise.race([Promise.all([scheduler.stop(), testRunner.close(), extensions.stop()]), bound]); }
    finally { await Promise.race([audit.flush(), bound]); }
  });
  type Params = { Params: { profile: string; id: string } };

  // An agent server's SSE answer to the caller, block by block (publicBlock drops internal fields). keepReading: the caller leaving
  // never cancels the upstream request; else the upstream request goes with the caller. cut: the caller's last event when the
  // upstream breaks; absent: the stream just ends. dropSlow (attach streams): a caller that lets more than SLOW_READER_MAX bytes
  // pile up unsent is dropped, with its upstream request (the turn goes on).
  // shortcut: no backpressure toward a slow caller of a message stream (it must be read to the end so the run is recorded); upgrade
  // if one such stream can outrun its reader by megabytes.
  async function passSse(req: FastifyRequest, reply: FastifyReply, up: Up, o: { keepReading: boolean; cut?: object; dropSlow?: boolean }) {
    reply.hijack();
    const raw = reply.raw;
    let closed = false;
    const gone = () => { closed = true; if (!o.keepReading) (up.body as { destroy?: () => void }).destroy?.(); };
    raw.on("close", gone);
    if (raw.destroyed) gone(); // left while the agent server was answering: no close event comes
    raw.on("error", () => {});
    raw.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    const out = (s: string) => {
      if (!s || closed) return;
      raw.write(s);
      if (o.dropSlow && raw.writableLength > SLOW_READER_MAX) { raw.destroy(); gone(); }
    };
    const dec = new StringDecoder("utf8");
    let buf = "";
    try {
      for await (const chunk of up.body) {
        buf += typeof chunk === "string" ? chunk : dec.write(chunk);
        let i: number;
        while ((i = buf.indexOf("\n\n")) >= 0) { out(publicBlock(buf.slice(0, i)) + "\n\n"); buf = buf.slice(i + 2); }
      }
      out(publicBlock(buf + dec.end()));
    } catch {
      if (o.cut) out(`data: ${JSON.stringify(o.cut)}\n\n`);
    }
    if (!closed) raw.end();
    logLine(req, 200); // onResponse also fires for hijacked replies; the `logged` WeakSet keeps this to one line
  }

  // PUBLIC_URL may list several addresses (comma-separated): the same gateway behind more than one proxy name.
  const origins = new Set((cfg.login?.publicUrl ?? "").split(",").filter((s) => s.trim()).map((s) => new URL(s.trim()).origin));
  const originOk = (req: FastifyRequest) => origins.has(req.headers.origin ?? "");
  // Authorization header wins and never falls back to the cookie; bearerOnly never reads the cookie at all.
  // Sends the error reply itself and returns null.
  async function authenticate(req: FastifyRequest, reply: FastifyReply, bearerOnly = false): Promise<Caller | null> {
    const h = req.headers.authorization;
    let store = "key store";
    try {
      let caller: Caller | null = null;
      if (h !== undefined) {
        const m = /^Bearer\s+(\S+)$/i.exec(h);
        caller = m ? await cfg.keys.verify(m[1]) : null;
        store = "user store";
        if (caller && (await cfg.users.isDisabled(caller.subject))) caller = null; // disabling blocks keys too
      } else if (cfg.login && !bearerOnly) {
        store = "user store";
        const raw = readCookie(req.headers.cookie, COOKIE_NAME);
        const sess = raw ? verifySession(cfg.login.secret, raw, Date.now()) : null;
        caller = sess ? await cfg.users.resolve(sess.subject) : null;
        if (caller && req.method !== "GET" && req.method !== "HEAD" && !originOk(req)) { reply.code(403).send({ error: "cross-site request" }); return null; }
      }
      if (!caller) { reply.code(401).send({ error: "unauthorized" }); return null; }
      return caller;
    } catch {
      reply.code(503).send({ error: `${store} unavailable` }); // never let a request through on a verify error
      return null;
    }
  }

  // shortcut: the counter is per gateway process (several gateways count separately); use a shared store when running more than one.
  const fails = new Map<string, { n: number; at: number }>();
  const now = cfg._now ?? Date.now;
  const locked = (id: string) => { const f = fails.get(id); return !!f && f.n >= MAX_FAILS && now() - f.at < LOCK_MS; };
  // Counts the attempt before the slow async password check so concurrent guesses are counted; success clears it.
  let pruned = 0;
  const attempt = (id: string): number => {
    const t = now(), f = fails.get(id);
    if (!f && fails.size > MAX_TRACKED && t - pruned >= 60_000) {
      pruned = t;
      for (const [k, v] of fails) if (t - v.at >= LOCK_MS) fails.delete(k);
    }
    const n = f && t - f.at < LOCK_MS ? f.n + 1 : 1;
    fails.set(id, { n, at: t });
    while (fails.size > MAX_TRACKED) fails.delete(fails.keys().next().value!); // hard cap: drop the oldest inserted
    return n;
  };
  const tooMany = (reply: FastifyReply) => reply.code(429).send({ error: "too many attempts, try again later" });

  if (cfg.login) {
    const l = cfg.login;
    app.register(async (auth) => {
      const crossSite = (req: FastifyRequest, reply: FastifyReply) => !originOk(req) && (reply.code(403).send({ error: "cross-site request" }), true);
      if (l.keyLogin) {
        auth.post<{ Body: { key: string } }>("/key-login", { schema: { body: { type: "object", additionalProperties: false, required: ["key"], properties: { key: { type: "string", minLength: 1, maxLength: 500 } } } } }, async (req, reply) => {
          if (crossSite(req, reply)) return reply;
          let caller: Caller | null;
          try { caller = await cfg.keys.verify(req.body.key); } catch { return reply.code(503).send({ error: "key store unavailable" }); }
          if (!caller) { req.auditEvent = "login_failed"; return reply.code(401).send({ error: "unauthorized" }); } // subject "-": the key is never logged
          req.audit = { subject: caller.subject };
          // No seed: a first login registers the user with no permissions; an admin grants them.
          try { await establishLogin(cfg, reply, caller.subject); req.auditEvent = "login"; } catch (e: any) { if (e?.statusCode === 403) req.auditEvent = "login_failed"; return reply.code(e?.statusCode === 403 ? 403 : 503).send({ error: e?.statusCode === 403 ? e.message : "user store unavailable" }); }
          return reply.code(204).send();
        });
      }
      auth.post<{ Body: { id: string; password: string } }>("/password-login", { schema: { body: { type: "object", additionalProperties: false, required: ["id", "password"], properties: { id: { type: "string", minLength: 1, maxLength: 128 }, password: { type: "string", minLength: 1, maxLength: 200 } } } } }, async (req, reply) => {
        if (crossSite(req, reply)) return reply;
        const { id, password } = req.body;
        if (!validSubject(id)) return reply.code(401).send({ error: "unauthorized" }); // cannot be an account: not counted
        req.audit = { target: id }; // passed validSubject
        if (locked(id)) return tooMany(reply);
        const n = attempt(id);
        let ok: boolean;
        try { ok = await cfg.users.checkPassword(id, password); } catch { return reply.code(503).send({ error: "user store unavailable" }); }
        if (!ok) { req.auditEvent = n === MAX_FAILS ? "lockout" : "login_failed"; return reply.code(401).send({ error: "unauthorized" }); }
        fails.delete(id);
        req.audit = { subject: id, target: id };
        try { await establishLogin(cfg, reply, id); req.auditEvent = "login"; } catch (e: any) { if (e?.statusCode === 403) req.auditEvent = "login_failed"; return reply.code(e?.statusCode === 403 ? 403 : 503).send({ error: e?.statusCode === 403 ? e.message : "user store unavailable" }); }
        return reply.code(204).send();
      });
      auth.post<{ Body: { current: string; password: string } }>("/password", { schema: { body: { type: "object", additionalProperties: false, required: ["current", "password"], properties: { current: { type: "string", minLength: 1, maxLength: 200 }, password: { type: "string", minLength: 6, maxLength: 200 } } } } }, async (req, reply) => {
        if (crossSite(req, reply)) return reply;
        const c = await authenticate(req, reply);
        if (!c) return reply;
        const id = c.subject;
        req.audit = { subject: id };
        if (locked(id)) return tooMany(reply);
        const n = attempt(id);
        try {
          if (!(await cfg.users.checkPassword(id, req.body.current))) { req.auditEvent = n === MAX_FAILS ? "lockout" : "password_change_failed"; return reply.code(401).send({ error: "wrong password" }); }
          fails.delete(id);
          await cfg.users.setPassword(id, req.body.password);
        } catch { return reply.code(503).send({ error: "user store unavailable" }); }
        req.auditEvent = "password_change";
        return reply.code(204).send();
      });
      auth.post("/logout", async (req, reply) => {
        if (crossSite(req, reply)) return reply;
        const raw = readCookie(req.headers.cookie, COOKIE_NAME);
        const sess = raw ? verifySession(l.secret, raw, Date.now()) : null; // signature only: logout never needs the user store
        if (sess) req.audit = { subject: sess.subject };
        return reply.header("set-cookie", cookieHeader("", 0, l.secure)).code(204).send();
      });
      auth.get("/me", async (req, reply) => {
        const c = await authenticate(req, reply);
        if (c) req.caller = c;
        if (!c) return reply;
        try { return { subject: c.subject, admin: c.admin, profiles: c.profiles, chat: c.chat !== false, hasPassword: await cfg.users.hasPassword(c.subject) }; } catch { return reply.code(503).send({ error: "user store unavailable" }); }
      });
    }, { prefix: "/auth" });
  }

  // Unauthenticated liveness for an external monitor: no addresses, no counts.
  app.get("/healthz", async (req, reply) => {
    req.selfLog = true;
    try {
      if ((await liveServers(p)).some((s) => s.draining !== true)) return { ok: true }; // a draining server takes nothing new
      return reply.code(503).send({ ok: false, reason: "no agent server" });
    } catch {
      return reply.code(503).send({ ok: false, reason: "storage unavailable" });
    }
  });

  app.register(async (v1) => {
    v1.addHook("onRequest", async (req, reply) => {
      const caller = await authenticate(req, reply);
      if (!caller) return reply; // authenticate already answered
      if (caller.chat === false && !/^\/v1\/admin\//.test(req.url)) return reply.code(403).send({ error: "chat not allowed" });
      req.caller = caller;
    });

    const ctxOf = (req: FastifyRequest): OpCtx => ({ caller: req.caller!, audit: (a) => { req.audit = a; }, agentCall: req.headers[AGENT_CALL_HEADER] !== undefined, screen: req.headers.authorization === undefined });

    v1.get("/profiles", async (req, reply) => {
      const r = await ops.listProfiles(ctxOf(req));
      return reply.code(r.status).send(r.body);
    });

    v1.get<{ Querystring: { profile: string; lot?: string } }>("/sessions", { schema: { querystring: schemas.listQuery } }, async (req, reply) => {
      const r = await ops.listSessions(ctxOf(req), req.query);
      return reply.code(r.status).send(r.body);
    });

    // Before the schema: its type coercion would turn a number or array workspace into a string and pass it on.
    const noCoerce = async (req: FastifyRequest) => {
      const w = (req.body as { workspace?: unknown } | undefined)?.workspace;
      if (w !== undefined && typeof w !== "string") throw fail(400, "workspace must be a string");
    };
    registerSessionGroups(v1, groups, noCoerce);
    v1.post<{ Body: { profile: string; lot?: string; name?: string; workspace?: string; group?: string; extraPaths?: { path: string; write?: boolean }[] } }>("/sessions", { schema: { body: schemas.create }, preValidation: noCoerce }, async (req, reply) => {
      const r = await ops.createSession(ctxOf(req), req.body);
      if (Array.isArray(req.audit?.extraWrite) || req.audit?.free === "1") req.auditEvent = "session_paths"; // set only for a created session with write paths or of a free profile
      return reply.code(r.status).send(r.body);
    });

    v1.get<{ Querystring: { profile: string } }>("/extra-paths", { schema: { querystring: { type: "object", additionalProperties: false, required: ["profile"], properties: { profile: str } } } }, async (req, reply) => {
      const r = await ops.extraPaths(ctxOf(req), req.query);
      return reply.code(r.status).send(r.body);
    });

    // ?live=1: while a turn runs, the history up to now instead of waiting for the turn to end.
    v1.get<Params & { Querystring: { live?: string } }>("/sessions/:profile/:id/messages", async (req, reply) => {
      const r = await ops.history(ctxOf(req), { ...req.params, ...(req.query.live === "1" ? { live: true } : {}) });
      return reply.code(r.status).send(r.body);
    });

    v1.get<Params>("/sessions/:profile/:id/tasks", async (req, reply) => {
      const r = await ops.tasks(ctxOf(req), req.params);
      return reply.code(r.status).send(r.body);
    });

    v1.get<Params>("/sessions/:profile/:id", async (req, reply) => {
      const r = await ops.status(ctxOf(req), req.params);
      return reply.code(r.status).send(r.body);
    });

    v1.post<Params>("/sessions/:profile/:id/abort", async (req, reply) => {
      const r = await ops.abort(ctxOf(req), req.params);
      return reply.code(r.status).send(r.body);
    });

    v1.post<Params & { Body: object }>("/sessions/:profile/:id/card", { schema: { body: schemas.card }, validatorCompiler: literalTypes }, async (req, reply) => {
      const r = await ops.answerCard(ctxOf(req), { ...req.params, body: req.body as object });
      return reply.code(r.status).send(r.body);
    });

    v1.put<Params & { Body: { model: string } }>("/sessions/:profile/:id/model", { schema: { body: schemas.model } }, async (req, reply) => {
      const r = await ops.setModel(ctxOf(req), { ...req.params, model: req.body.model });
      return reply.code(r.status).send(r.body);
    });
    v1.put<Params & { Body: { name: string } }>("/sessions/:profile/:id/name", { schema: { body: schemas.name } }, async (req, reply) => {
      const r = await ops.rename(ctxOf(req), { ...req.params, name: req.body.name });
      return reply.code(r.status).send(r.body);
    });
    v1.put<Params & { Body: { group: string | null } }>("/sessions/:profile/:id/group", { schema: { body: schemas.move } }, async (req, reply) => {
      const r = await ops.moveSession(ctxOf(req), { ...req.params, group: req.body.group });
      return reply.code(r.status).send(r.body);
    });

    v1.post<Params & { Body: FeedbackBody }>("/sessions/:profile/:id/feedback", { schema: { body: schemas.feedback } }, async (req, reply) => {
      const r = await ops.feedback(ctxOf(req), { ...req.params, ...req.body });
      return reply.code(r.status).send(r.body);
    });

    v1.post<Params & { Body: { name: string; content: string } }>("/sessions/:profile/:id/files", { schema: { body: schemas.upload }, bodyLimit: 8 * 1024 * 1024 }, async (req, reply) => {
      req.auditEvent = "upload";
      const r = await ops.upload(ctxOf(req), { ...req.params, ...req.body });
      return reply.code(r.status).send(r.body);
    });

    v1.delete<Params>("/sessions/:profile/:id", async (req, reply) => {
      const r = await ops.remove(ctxOf(req), req.params);
      return reply.code(r.status).send(r.body);
    });

    v1.post<Params & { Body: { message: string; stream?: boolean; timeoutSec?: number; files?: string[]; cards?: boolean } }>(
      "/sessions/:profile/:id/messages", { schema: { body: schemas.message } }, async (req, reply) => {
        const { message, stream, timeoutSec, files, cards } = req.body;
        if (cards && !stream && req.headers[AGENT_CALL_HEADER] === undefined) throw fail(400, "cards needs stream: true");
        const args = { ...req.params, message, ...(timeoutSec ? { timeoutSec } : {}), ...(files?.length ? { files } : {}), ...(cards ? { cards } : {}) };
        if (!stream) {
          const r = await ops.sendMessage(ctxOf(req), args);
          return reply.code(r.status).send(r.body);
        }
        const up = await ops.openMessage(ctxOf(req), args);
        // A JSON answer instead of SSE means the agent server failed before streaming started.
        if (up.status !== 200 || !up.type.startsWith("text/event-stream")) {
          const r = await toResult(up);
          return reply.code(r.status).send(r.body);
        }

        // The caller leaving never cancels the upstream request: keep reading so the run is recorded.
        await passSse(req, reply, up, { keepReading: true, cut: { type: "error", message: "agent stream interrupted", status: 502 } });
      },
    );

    // One image file of the session (the agent server's /image). The safety headers are the gateway's own, never the upstream's;
    // only an image type is taken from upstream, anything else is the same 404 as a missing file.
    v1.get<Params & { Querystring: { path?: unknown } }>("/sessions/:profile/:id/image", async (req, reply) => {
      if (typeof req.query.path !== "string" || !req.query.path) throw fail(400, "path is required");
      const up = await ops.image(ctxOf(req), { ...req.params, path: req.query.path });
      if (up.status !== 200) {
        const r = await toResult(up);
        return reply.code(r.status).send(r.body);
      }
      if (!/^image\/(?:png|jpeg|gif|webp|svg\+xml)$/.test(up.type)) {
        (up.body as { destroy?: () => void }).destroy?.();
        throw fail(404, "image not found");
      }
      reply.headers({ "content-type": up.type, "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        "cache-control": "private, no-cache", "cross-origin-resource-policy": "same-origin" });
      return reply.code(200).send(Readable.from(up.body));
    });

    // Attach to the running turn (the agent server's /stream): 204 without one. Read-only: no usage limit, no audit line; the
    // caller leaving drops the upstream request (the turn goes on).
    v1.get<Params>("/sessions/:profile/:id/stream", async (req, reply) => {
      const up = await ops.attach(ctxOf(req), req.params);
      if (up.status !== 200 || !up.type.startsWith("text/event-stream")) {
        const r = await toResult(up);
        return reply.code(r.status).send(r.body);
      }
      await passSse(req, reply, up, { keepReading: false, dropSlow: true });
    });

    const adminOnly = async (req: FastifyRequest) => {
      if (!req.caller!.admin) throw fail(403, "admin only");
    };
    registerAdmin(v1, cfg, p, async (req, password) => {
      const id = req.caller!.subject;
      if (!password) throw fail(403, "password required");
      if (locked(id)) throw fail(429, "too many attempts, try again later");
      const n = attempt(id);
      let ok: boolean;
      try { ok = await cfg.users.checkPassword(id, password); } catch { throw fail(503, "user store unavailable"); }
      // 403, not 401: the web client treats 401 as "logged out".
      if (!ok) { if (n === MAX_FAILS) req.auditEvent = "lockout"; throw fail(403, "wrong password"); }
      fails.delete(id);
    }, subs, extensions);
    registerProfileTests(v1, { adminOnly, store: testStore(p.profileTestsDir), runner: testRunner });
    registerSchedules(v1, {
      adminOnly, store: schedules, scheduler, users: cfg.users, bridge: !!(cfg.bridgeUrl && cfg.bridgeSendToken),
      profileExists: (n) => stat(join(p.profileDir(n), "profile.json")).then((s) => s.isFile(), () => false),
      categories: async () => (await library.registry()).map((c) => ({ name: c.name, wiki: c.wiki })),
    });
    registerWiki(v1, p, wiki);
    registerCommands(v1, p);
    v1.post<{ Body: { subject: string; profiles: string[]; admin?: boolean; expiresAt?: string } }>(
      "/admin/keys", { schema: { body: issueSchema.issue }, preValidation: adminOnly }, async (req, reply) => {
        req.audit = { target: req.body.subject }; // schema-checked: no control characters
        return reply.code(201).send(await cfg.keys.issue(req.body));
      });
    v1.get("/admin/keys", { preValidation: adminOnly }, async () => cfg.keys.list());
    v1.get<{ Params: { id: string } }>("/admin/keys/:id/key", { preValidation: adminOnly }, async (req, reply) => {
      const key = await cfg.keys.reveal(req.params.id);
      if (!key) throw fail(404, "key not stored");
      req.audit = { target: req.params.id };
      req.auditEvent = "key_reveal"; // a GET, but it hands out a secret: recorded with the key id only
      return reply.header("cache-control", "no-store").send({ key });
    });
    v1.put<{ Params: { id: string }; Body: { profiles?: string[]; admin?: boolean; expiresAt?: string | null } }>(
      "/admin/keys/:id", { schema: { body: { type: "object", additionalProperties: false, minProperties: 1, properties: { profiles: { type: "array", items: str, maxItems: 200 }, admin: { type: "boolean" }, expiresAt: { ...isoDateTime, type: ["string", "null"] } } } }, preValidation: adminOnly }, async (req) => {
        const rec = await cfg.keys.update(req.params.id, req.body);
        if (!rec) throw fail(404, "key not found");
        req.audit = { target: req.params.id };
        return rec;
      });
    v1.delete<{ Params: { id: string } }>("/admin/keys/:id", { preValidation: adminOnly }, async (req, reply) => {
      if (!(await cfg.keys.revoke(req.params.id))) throw fail(404, "key not found");
      req.audit = { target: req.params.id }; // only an id that matched: a pasted raw key never reaches the log
      return reply.code(204).send();
    });
  }, { prefix: "/v1" });
  registerMcp(app, { ops, wiki, authenticate, logLine, logTool });

  if (cfg.webDir) {
    // CSP: no remote images/scripts, so a markdown image cannot leak data; the Vite build needs nothing beyond this.
    app.register(fastifyStatic, { root: cfg.webDir, index: "index.html", dotfiles: "deny", setHeaders: (res) => res.header("Content-Security-Policy", WEB_CSP) });
    app.setNotFoundHandler((req, reply) => {
      const api = /^\/(v1|auth)(\/|\?|$)/.test(req.url);
      if (req.method === "GET" && !api && (req.headers.accept ?? "").includes("text/html")) return reply.sendFile("index.html");
      return reply.code(404).send({ message: `Route ${req.method}:${req.url} not found`, error: "Not Found", statusCode: 404 }); // same body as Fastify's default
    });
  }

  return app;
}
