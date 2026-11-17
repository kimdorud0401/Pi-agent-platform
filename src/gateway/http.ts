import http from "node:http";
import { join } from "node:path";
import { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import fastifyStatic from "@fastify/static";
import Fastify, { LogController } from "fastify";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { readJson } from "../shared/json-file.ts";
import { assertName, validSubject } from "../shared/names.ts";
import { paths } from "../shared/paths.ts";
import { listProfiles, loadProfile } from "../shared/profile.ts";
import type { Caller, SessionMeta } from "../shared/types.ts";
import { registerAdmin } from "./admin.ts";
import type { KeyStore } from "./keys.ts";
import { pickServer } from "./route.ts";
import { COOKIE_NAME, readCookie, signSession, verifySession } from "./session-cookie.ts";
import type { UserPatch, UserStore } from "./users.ts";

export type GatewayConfig = {
  nfsRoot: string; logRoot: string; internalToken: string; keys: KeyStore; users: UserStore; logger?: boolean;
  // without login, cookies and /auth/* are off and only Bearer keys work
  login?: { secret: string; publicUrl: string; ttlMs: number; secure: boolean; keyLogin: boolean };
  webDir?: string; // built browser app, served at /
  // test seam: returns an addr to override the real pickServer, or undefined to fall through
  _pick?: (profile: string, id: string | null, exclude: string[]) => Promise<string | null | undefined>;
};

declare module "fastify" {
  interface FastifyRequest { caller: Caller | null; t0: number; audit: Record<string, string> | null }
}

const WEB_CSP = "default-src 'self'; img-src 'self' data:; connect-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const fail = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
export { validSubject };
const str = { type: "string", minLength: 1, maxLength: 200 } as const;
const schemas = {
  create: { type: "object", additionalProperties: false, required: ["profile"], properties: { profile: str, lot: str, base: { type: "boolean" }, name: str } },
  copy: { type: "object", additionalProperties: false, properties: { name: str } },
  message: {
    type: "object", additionalProperties: false, required: ["message"],
    properties: { message: { type: "string", minLength: 1, maxLength: 1_000_000 }, stream: { type: "boolean" }, timeoutSec: { type: "integer", minimum: 1, maximum: 3600 } },
  },
  listQuery: { type: "object", additionalProperties: false, required: ["profile"], properties: { profile: str, lot: str } },
  issue: {
    type: "object", additionalProperties: false, required: ["subject", "profiles"],
    properties: { subject: { type: "string", minLength: 1, maxLength: 128, pattern: "^[^\\x00-\\x1f\\x7f]+$" }, profiles: { type: "array", items: str, maxItems: 200 }, admin: { type: "boolean" }, canWriteBaseSession: { type: "boolean" }, expiresAt: str },
  },
} as const;

// Errors that prove the request never reached an agent server; anything else after sending may have run.
const OWNER_DOWN = "session owner unavailable, retry later";
const NOT_DELIVERED = new Set(["ECONNREFUSED", "ENOTFOUND", "EHOSTUNREACH", "ENETUNREACH"]);
type Up = { status: number; type: string; body: AsyncIterable<Buffer | string> };
const readText = async (b: AsyncIterable<Buffer | string>) => {
  let s = "";
  for await (const c of b) s += c.toString();
  return s;
};

// One SSE block as the caller may see it: an error event never carries the internal ownerAddr.
function publicBlock(block: string): string {
  if (!block.startsWith("data: ")) return block;
  try {
    const e = JSON.parse(block.slice(6));
    if (e?.type !== "error" || !("ownerAddr" in e)) return block;
    delete e.ownerAddr;
    return `data: ${JSON.stringify(e)}`;
  } catch {
    return block;
  }
}

function rawRequest(addr: string, token: string, subject: string, method: string, urlPath: string, body?: string): Promise<http.IncomingMessage> {
  const i = addr.lastIndexOf(":");
  return new Promise((resolve, reject) => {
    let r: http.ClientRequest;
    try {
      // node:http, not fetch: no header/body timeouts on long runs and no URL normalization of the path.
      r = http.request({
        host: addr.slice(0, i), port: Number(addr.slice(i + 1)), method, path: urlPath,
        headers: {
          "x-internal-token": token, "x-caller-subject": encodeURIComponent(subject),
          ...(body !== undefined ? { "content-type": "application/json", "content-length": Buffer.byteLength(body) } : {}),
        },
      }, resolve);
    } catch (e) {
      return reject(Object.assign(e as Error, { internal: true })); // a bug on our side, not a connection failure
    }
    let sent = false;
    r.on("finish", () => { sent = true; });
    r.on("error", (e) => reject(Object.assign(e, { retryable: !sent || NOT_DELIVERED.has((e as any).code) })));
    r.end(body);
  });
}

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
  const app = Fastify({ bodyLimit: 1_100_000, logger: cfg.logger ?? false, logController: new LogController({ disableRequestLogging: true }), ajv: { customOptions: { removeAdditional: false } } });
  app.decorateRequest("caller", null);
  app.decorateRequest("t0", 0);
  app.decorateRequest("audit", null);

  // One line per request: never the body, the key or the Authorization header.
  const logged = new WeakSet<object>();
  const logLine = (req: FastifyRequest, status: number) => {
    if (logged.has(req)) return;
    logged.add(req);
    app.log.info({ subject: req.caller?.subject ?? "-", ...req.audit, method: req.method, route: req.routeOptions?.url ?? "unmatched", status, ms: Date.now() - req.t0 }, "request");
  };
  app.addHook("onRequest", async (req) => { req.t0 = Date.now(); });
  app.addHook("onResponse", async (req, reply) => logLine(req, reply.statusCode));

  app.setErrorHandler((err: any, req, reply) => {
    const known = Number.isInteger(err?.statusCode) && err.statusCode >= 400 && err.statusCode <= 599;
    if (!known) req.log.error({ err: err?.message }, "unhandled error");
    return reply.code(known ? err.statusCode : 500).send({ error: known ? err.message : "internal error" });
  });

  const pick = async (profile: string, id: string | null, exclude: string[]) =>
    (await cfg._pick?.(profile, id, exclude)) ?? pickServer(p, profile, id, exclude);

  // Sends to the owning server. A 409 is followed once to ownerAddr; a connection failure or 503
  // excludes that server and tries another, 3 attempts in all.
  async function dispatch(profile: string, id: string | null, subject: string, method: string, urlPath: string, body?: unknown): Promise<Up> {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const exclude: string[] = [];
    let failures = 0, redirected = false;
    let addr = await pick(profile, id, exclude);
    for (;;) {
      if (!addr) throw fail(503, "no agent server available");
      let res: http.IncomingMessage | null = null;
      try {
        res = await rawRequest(addr, cfg.internalToken, subject, method, urlPath, payload);
      } catch (e: any) {
        if (e?.internal) throw e; // our own bug (e.g. bad header value): 500, never a "server down" 503
        if (!e?.retryable) throw fail(502, "agent server connection lost"); // may have been received and be running
      }
      if (res && res.statusCode === 503) { res.resume(); res = null; }
      if (!res) {
        if (redirected) throw fail(503, OWNER_DOWN); // never try a non-owner after a redirect: it would only answer 409 again
        exclude.push(addr);
        if (++failures > 2) throw fail(503, "no agent server available");
        addr = await pick(profile, id, exclude);
        continue;
      }
      const type = String(res.headers["content-type"] ?? "");
      if (res.statusCode === 409) {
        const text = await readText(res);
        if (redirected) throw fail(503, OWNER_DOWN); // the owner itself says "not mine": the lease is changing hands
        let owner: unknown;
        try { owner = JSON.parse(text).ownerAddr; } catch {}
        if (typeof owner === "string" && owner) { redirected = true; addr = owner; continue; }
        return { status: 409, type, body: Readable.from([text]) };
      }
      return { status: res.statusCode ?? 502, type, body: res };
    }
  }

  const relay = async (reply: FastifyReply, up: Up) => {
    const text = await readText(up.body);
    reply.code(up.status);
    if (!text) return reply.send();
    let out = text;
    try {
      const j = JSON.parse(text);
      if (j && typeof j === "object" && "ownerAddr" in j) { delete j.ownerAddr; out = JSON.stringify(j); } // internal address
    } catch {}
    return reply.header("content-type", "application/json; charset=utf-8").send(out);
  };

  const profileOk = (c: Caller, profile: string) => {
    if (!c.admin && !c.profiles.includes(profile)) throw fail(403, "profile not allowed");
  };
  const canSee = (c: Caller, m: SessionMeta) => m.kind === "base" || m.owner === c.subject || c.admin;
  const canWrite = (c: Caller, m: SessionMeta) => (m.kind === "base" ? c.canWriteBaseSession : m.owner === c.subject || c.admin);
  // Names are checked before any file path or internal URL is built.
  const checkNames = (req: FastifyRequest, profile: string, id?: string, lot?: string) => {
    assertName("profile", profile);
    if (id !== undefined) assertName("session", id);
    if (lot !== undefined) assertName("lot", lot);
    req.audit = { profile, ...(id !== undefined ? { id } : {}), ...(lot !== undefined ? { lot } : {}) }; // only validated values reach the log
  };
  async function loadSession(req: FastifyRequest, profile: string, id: string, allow: (c: Caller, m: SessionMeta) => boolean) {
    checkNames(req, profile, id);
    const c = req.caller!;
    profileOk(c, profile);
    const meta = await readJson<SessionMeta>(join(p.sessionDir(profile, id), "meta.json"));
    if (!meta) throw fail(404, "session not found");
    if (!allow(c, meta)) throw fail(403, "forbidden");
    return c;
  }
  const sUrl = (profile: string, id?: string, tail = "") => `/internal/sessions/${profile}${id ? `/${id}` : ""}${tail}`;
  type Params = { Params: { profile: string; id: string } };

  const originOk = (req: FastifyRequest) => req.headers.origin === new URL(cfg.login!.publicUrl).origin;
  // Authorization header wins and never falls back to the cookie. Sends the error reply itself and returns null.
  async function authenticate(req: FastifyRequest, reply: FastifyReply): Promise<Caller | null> {
    const h = req.headers.authorization;
    let store = "key store";
    try {
      let caller: Caller | null = null;
      if (h !== undefined) {
        const m = /^Bearer\s+(\S+)$/i.exec(h);
        caller = m ? await cfg.keys.verify(m[1]) : null;
        store = "user store";
        if (caller && (await cfg.users.isDisabled(caller.subject))) caller = null; // disabling blocks keys too
      } else if (cfg.login) {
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

  if (cfg.login) {
    const l = cfg.login;
    app.register(async (auth) => {
      const crossSite = (req: FastifyRequest, reply: FastifyReply) => !originOk(req) && (reply.code(403).send({ error: "cross-site request" }), true);
      if (l.keyLogin) {
        auth.post<{ Body: { key: string } }>("/key-login", { schema: { body: { type: "object", additionalProperties: false, required: ["key"], properties: { key: { type: "string", minLength: 1, maxLength: 500 } } } } }, async (req, reply) => {
          if (crossSite(req, reply)) return reply;
          let caller: Caller | null;
          try { caller = await cfg.keys.verify(req.body.key); } catch { return reply.code(503).send({ error: "key store unavailable" }); }
          if (!caller) return reply.code(401).send({ error: "unauthorized" });
          req.audit = { subject: caller.subject };
          // No seed: a first login registers the user with no permissions; an admin grants them.
          try { await establishLogin(cfg, reply, caller.subject); } catch (e: any) { return reply.code(e?.statusCode === 403 ? 403 : 503).send({ error: e?.statusCode === 403 ? e.message : "user store unavailable" }); }
          return reply.code(204).send();
        });
      }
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
        return c ? { subject: c.subject, admin: c.admin, profiles: c.profiles, canWriteBaseSession: c.canWriteBaseSession } : reply;
      });
    }, { prefix: "/auth" });
  }

  app.register(async (v1) => {
    v1.addHook("onRequest", async (req, reply) => {
      const caller = await authenticate(req, reply);
      if (caller) req.caller = caller;
      else return reply; // authenticate already answered
    });

    v1.get("/profiles", async (req) => {
      const c = req.caller!;
      const names = (await listProfiles(p)).filter((n) => c.admin || c.profiles.includes(n));
      const out = await Promise.all(names.map((n) => loadProfile(p, n).then((pr) => ({ name: pr.name, agent: pr.agent, model: pr.model }), () => null)));
      return out.filter((x) => x !== null);
    });

    v1.get<{ Querystring: { profile: string; lot?: string } }>("/sessions", { schema: { querystring: schemas.listQuery } }, async (req, reply) => {
      const { profile, lot } = req.query;
      checkNames(req, profile, undefined, lot);
      const c = req.caller!;
      profileOk(c, profile);
      const up = await dispatch(profile, null, c.subject, "GET", sUrl(profile));
      if (up.status !== 200) return relay(reply, up);
      const all = JSON.parse(await readText(up.body)) as SessionMeta[];
      return all.filter((m) => (lot === undefined || m.lot === lot) && (c.admin || m.kind === "base" || m.owner === c.subject));
    });

    v1.post<{ Body: { profile: string; lot?: string; base?: boolean; name?: string } }>("/sessions", { schema: { body: schemas.create } }, async (req, reply) => {
      const { profile, lot, base, name } = req.body;
      checkNames(req, profile, undefined, lot);
      const c = req.caller!;
      profileOk(c, profile);
      if (base) {
        if (!c.canWriteBaseSession) throw fail(403, "base session needs canWriteBaseSession");
        if (!lot) throw fail(400, "base session needs a lot");
      }
      return relay(reply, await dispatch(profile, null, c.subject, "POST", sUrl(profile), { kind: base ? "base" : "plain", ...(lot ? { lot } : {}), ...(name ? { name } : {}) }));
    });

    v1.post<Params & { Body: { name?: string } }>("/sessions/:profile/:id/copy", { schema: { body: schemas.copy } }, async (req, reply) => {
      const { profile, id } = req.params;
      const c = await loadSession(req, profile, id, canSee);
      return relay(reply, await dispatch(profile, id, c.subject, "POST", sUrl(profile, id, "/copy"), req.body?.name ? { name: req.body.name } : {}));
    });

    v1.get<Params>("/sessions/:profile/:id/messages", async (req, reply) => {
      const { profile, id } = req.params;
      const c = await loadSession(req, profile, id, canSee);
      return relay(reply, await dispatch(profile, id, c.subject, "GET", sUrl(profile, id, "/messages")));
    });

    v1.post<Params>("/sessions/:profile/:id/abort", async (req, reply) => {
      const { profile, id } = req.params;
      const c = await loadSession(req, profile, id, canWrite);
      return relay(reply, await dispatch(profile, id, c.subject, "POST", sUrl(profile, id, "/abort")));
    });

    v1.delete<Params>("/sessions/:profile/:id", async (req, reply) => {
      const { profile, id } = req.params;
      const c = await loadSession(req, profile, id, (cc, m) => cc.admin || (m.kind !== "base" && m.owner === cc.subject));
      return relay(reply, await dispatch(profile, id, c.subject, "DELETE", sUrl(profile, id)));
    });

    v1.post<Params & { Body: { message: string; stream?: boolean; timeoutSec?: number } }>(
      "/sessions/:profile/:id/messages", { schema: { body: schemas.message } }, async (req, reply) => {
        const { profile, id } = req.params;
        const { message, stream, timeoutSec } = req.body;
        const c = await loadSession(req, profile, id, canWrite);
        const up = await dispatch(profile, id, c.subject, "POST", sUrl(profile, id, "/messages"), { message, ...(timeoutSec ? { timeoutSec } : {}) });
        // A JSON answer instead of SSE means the agent server failed before streaming started.
        if (up.status !== 200 || !up.type.startsWith("text/event-stream")) return relay(reply, up);

        if (!stream) {
          let text: string;
          try { text = await readText(up.body); } catch { throw fail(502, "agent server connection lost"); }
          const events = text.split("\n\n").filter((b) => b.startsWith("data: ")).map((b) => JSON.parse(b.slice(6)));
          const err = events.find((e) => e.type === "error" && e.status !== undefined);
          if (err) {
            const { type: _t, message: m, status, ownerAddr: _o, ...extra } = err;
            return reply.code(Number.isInteger(status) ? status : 502).send({ error: m, ...extra });
          }
          const done = events.findLast((e) => e.type === "done");
          if (!done) throw fail(502, "agent server closed the stream without a result");
          return { text: done.text, ...(done.structured !== undefined ? { structured: done.structured } : {}) };
        }

        reply.hijack();
        const raw = reply.raw;
        let closed = false;
        raw.on("close", () => { closed = true; });
        raw.on("error", () => {});
        raw.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
        // The caller leaving never cancels the upstream request: keep reading so the run is recorded.
        // shortcut: no backpressure toward a slow caller, upgrade if one stream can outrun its reader by megabytes.
        const out = (s: string) => { if (s && !closed) raw.write(s); };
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
          out(`data: ${JSON.stringify({ type: "error", message: "agent stream interrupted", status: 502 })}\n\n`);
        }
        if (!closed) raw.end();
        logLine(req, 200); // hijacked replies skip onResponse
      },
    );

    const adminOnly = async (req: FastifyRequest) => {
      if (!req.caller!.admin) throw fail(403, "admin only");
    };
    registerAdmin(v1, cfg, p);
    v1.post<{ Body: { subject: string; profiles: string[]; admin?: boolean; canWriteBaseSession?: boolean; expiresAt?: string } }>(
      "/admin/keys", { schema: { body: schemas.issue }, preValidation: adminOnly }, async (req, reply) => {
        req.audit = { target: req.body.subject }; // schema-checked: no control characters
        return reply.code(201).send(await cfg.keys.issue(req.body));
      });
    v1.get("/admin/keys", { preValidation: adminOnly }, async () => cfg.keys.list());
    v1.delete<{ Params: { id: string } }>("/admin/keys/:id", { preValidation: adminOnly }, async (req, reply) => {
      if (!(await cfg.keys.revoke(req.params.id))) throw fail(404, "key not found");
      req.audit = { target: req.params.id }; // only an id that matched: a pasted raw key never reaches the log
      return reply.code(204).send();
    });
  }, { prefix: "/v1" });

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
