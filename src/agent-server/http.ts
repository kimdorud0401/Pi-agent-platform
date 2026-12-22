import { timingSafeEqual } from "node:crypto";
import { Ajv } from "ajv";
import Fastify from "fastify";
import type { FastifyInstance, FastifyReply, FastifyRequest, FastifyServerOptions } from "fastify";
import { decodeRevision, decodeSecrets, SECRETS_HEADER, SECRETS_REV_HEADER } from "../shared/profile-env.ts";
import { HANDOFF_HEADER, withoutRawPacket } from "../shared/subscription.ts";
import { assertName } from "../shared/names.ts";
import type { AgentEvent } from "../shared/types.ts";
import type { CardAnswer } from "./confirm-cards.ts";
import { IMAGE_HEADERS } from "./session-image.ts";
import type { SessionManager } from "./session-manager.ts";
import type { Relay } from "./subscription-relay.ts";

type Manager = Pick<SessionManager, "activeCount" | "list" | "create" | "extraPathInfo" | "get" | "send" | "history" | "abort" | "remove" | "setModel" | "rename" | "setGroup" | "restartProfile" | "upload" | "running" | "attach" | "scriptBundles" | "tasks" | "setProfileSecrets" | "image" | "pendingCard" | "answerCard">;
// orchestration: ALLOW_ORCHESTRATION=1 with ALLOW_FREE_PROFILES=1 (health says so, for the gateway's profile save check); absent: health answers as before.
// code: where this server reads its code repositories (the admin screen's 코드 저장소 shows it); absent: health has no code.
export type ServerOptions = { relay?: Pick<Relay, "accept">; pingMs?: number; maxActive?: number; orchestration?: boolean; code?: "file" | "registry" | "no-git"; logger?: FastifyServerOptions["logger"] };

const str = { type: "string", minLength: 1, maxLength: 200 } as const;
const SLOW_READER_MAX = 4 * 1024 * 1024; // bytes an attach stream may hold unsent before its reader is dropped (the gateway has the same)
const extraPathsBody = {
  type: "array", maxItems: 8,
  items: { type: "object", additionalProperties: false, required: ["path"], properties: { path: { type: "string", minLength: 1, maxLength: 1024 }, write: { type: "boolean" } } },
} as const;
const createBody = {
  type: "object", additionalProperties: false,
  // kind: sent by gateways of the previous release; accepted and ignored. Remove after the next release.
  properties: { id: str, kind: { enum: ["base", "copy", "plain"] }, lot: str, name: str, extraPaths: extraPathsBody, workspace: { type: "string", minLength: 1, maxLength: 1024 }, group: str },
} as const;
const modelBody = { type: "object", additionalProperties: false, required: ["model"], properties: { model: { type: "string", minLength: 1, maxLength: 264 } } } as const;
const groupBody = { type: "object", additionalProperties: false, required: ["group"], properties: { group: { type: ["string", "null"], minLength: 1, maxLength: 200 } } } as const;
const nameBody = { type: "object", additionalProperties: false, required: ["name"], properties: { name: { type: "string", minLength: 1, maxLength: 100 } } } as const;
// 5 MiB as base64 is just under 7 MB; the size and NUL checks run on the decoded bytes.
const uploadBody = {
  type: "object", additionalProperties: false, required: ["name", "content"],
  properties: { name: { type: "string", minLength: 1, maxLength: 255 }, content: { type: "string", maxLength: 7_000_000 } },
} as const;
const UPLOAD_BODY_LIMIT = 8 * 1024 * 1024;
const B64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
const messageBody = {
  type: "object", additionalProperties: false, required: ["message"],
  properties: { message: { type: "string", minLength: 1, maxLength: 1_000_000 }, timeoutSec: { type: "integer", minimum: 1, maximum: 3600 } },
} as const;
// The answer to a confirmation card, the gateway's schema of POST /v1/sessions/<profile>/<id>/card; confirm-cards.ts checks it against the card.
const cardBody = {
  type: "object", additionalProperties: false, required: ["id"],
  properties: {
    id: str,
    answers: { type: "array", minItems: 1, maxItems: 4, items: { type: "object", additionalProperties: false, properties: {
      picked: { type: "array", maxItems: 5, items: { type: "integer", minimum: 0, maximum: 4 } }, text: { type: "string", maxLength: 1000 } } } },
    approve: { type: "boolean" }, reason: { type: "string", maxLength: 500 },
  },
} as const;
// The card answer is checked without Fastify's type coercion, as the gateway does: 1, "true" or [true] is not an approval.
const literalAjv = new Ajv({ strict: false, addUsedSchema: false });
const literalTypes = ({ schema }: { schema: object }) => literalAjv.compile(schema);

// Errors without a numeric 4xx/5xx statusCode are unknown: 500 and the message stays inside.
const bodyOf = (e: any) => {
  const known = Number.isInteger(e?.statusCode) && e.statusCode >= 400 && e.statusCode <= 599;
  if (!known) return { status: 500, body: { error: "internal error" } as Record<string, unknown> };
  return {
    status: e.statusCode as number,
    body: { error: e.message, ...(e.ownerAddr !== undefined ? { ownerAddr: e.ownerAddr } : {}), ...(e.raw !== undefined ? { raw: e.raw } : {}) } as Record<string, unknown>,
  };
};
// internalDetail (e.g. Pi's stderr tail) is for the log only.
const logInternal = (log: { error: (o: object) => void }, err: any) => log.error({ err, ...(err?.internalDetail ? { internalDetail: err.internalDetail } : {}) });
type P = { profile: string; id: string };

export function buildAgentServer(manager: Manager, internalToken: string, opts: ServerOptions = {}): FastifyInstance {
  const app = Fastify({ bodyLimit: 1_100_000, logger: withoutRawPacket(opts.logger ?? false), ajv: { customOptions: { removeAdditional: false } } });
  const want = Buffer.from(internalToken);

  app.addHook("onRequest", async (req, reply) => {
    const got = Buffer.from(String(req.headers["x-internal-token"] ?? ""));
    if (got.length !== want.length || !timingSafeEqual(got, want)) return reply.code(401).send({ error: "unauthorized" });
  });

  app.setErrorHandler((err: any, req, reply) => {
    const { status, body } = bodyOf(err);
    if (status === 500 || err?.internalDetail) logInternal(req.log, err);
    return reply.code(status).send(body);
  });

  const caller = (h: Record<string, unknown>): string => {
    const s = h["x-caller-subject"];
    if (typeof s !== "string" || !s) throw Object.assign(new Error("x-caller-subject header is required"), { statusCode: 400 });
    try {
      return decodeURIComponent(s); // the gateway percent-encodes it: header values must be latin1
    } catch {
      throw Object.assign(new Error("x-caller-subject is not valid percent-encoding"), { statusCode: 400 });
    }
  };
  const names = (p: { profile: string; id?: string }) => {
    assertName("profile", p.profile);
    if (p.id !== undefined) assertName("session", p.id);
  };
  // The profile's secret environment variables from the gateway (x-profile-env), taken once this server owns the session: no header
  // means the profile has none now (clears what an earlier request left). With x-profile-env-rev, one older than the revision held is
  // dropped (the manager); without it (an older gateway) it applies as before. A header that does not decode, or a revision that is not
  // one, changes nothing; the value is never logged.
  const secretsOwned = (req: Pick<FastifyRequest, "headers" | "log"> & { params: { profile: string } }): (() => void) => {
    const v = req.headers[SECRETS_HEADER], r = req.headers[SECRETS_REV_HEADER];
    const rev = r === undefined ? undefined : typeof r === "string" ? decodeRevision(r) : null;
    const s = rev === null ? null : v === undefined ? {} : typeof v === "string" ? decodeSecrets(v) : null;
    if (!s) req.log.warn("profile secrets hand-off ignored");
    return () => { if (s) manager.setProfileSecrets(req.params.profile, s, rev ?? undefined); };
  };

  app.get("/internal/health", async () => ({ active: manager.activeCount, max: opts.maxActive, ...(opts.orchestration ? { orchestration: true } : {}), ...(opts.code ? { code: opts.code } : {}) }));
  // Bundle folder names under this server's SCRIPT_ROOT for the admin screen: names only, never files or README text.
  app.get("/internal/scripts", async () => ({ bundles: await manager.scriptBundles() }));
  app.post<{ Params: { profile: string } }>("/internal/profiles/:profile/restart", async (req) => manager.restartProfile(req.params.profile));
  app.get<{ Params: { profile: string } }>("/internal/sessions/:profile", async (req) => { names(req.params); return manager.list(req.params.profile); });
  app.post<{ Params: { profile: string }; Body: any }>("/internal/sessions/:profile", { schema: { body: createBody } }, async (req) => {
    names(req.params);
    const owner = caller(req.headers);
    return manager.create({ ...(({ kind: _kind, ...b }) => b)(req.body as { id?: string; kind?: string; lot?: string; name?: string; extraPaths?: { path: string; write?: boolean }[]; workspace?: string; group?: string }), profile: req.params.profile, owner });
  });
  app.get<{ Params: { profile: string } }>("/internal/extra-paths/:profile", async (req) => { names(req.params); return manager.extraPathInfo(req.params.profile); });
  app.get<{ Params: P }>("/internal/sessions/:profile/:id", async (req) => {
    names(req.params);
    const meta = await manager.get(req.params.profile, req.params.id);
    // read together after the await, so one answer never mixes two turns; card: the open event of the running turn's waiting card
    const running = manager.running(req.params.profile, req.params.id), card = manager.pendingCard(req.params.profile, req.params.id);
    return { ...meta, running, ...(card ? { card } : {}) }; // running is true on the lease owner only
  });
  // The user's answer to the waiting confirmation card. 204: the card closed (its event went to the turn's streams). Takes no lease.
  app.post<{ Params: P; Body: CardAnswer }>("/internal/sessions/:profile/:id/card", { schema: { body: cardBody }, validatorCompiler: literalTypes }, async (req, reply) => {
    names(req.params);
    manager.answerCard(req.params.profile, req.params.id, req.body);
    return reply.code(204).send();
  });
  // ?live=1: while a turn runs, Pi is asked at once (once the turn's process is up) instead of after the turn (session-runner.ts history).
  app.get<{ Params: P; Querystring: { noWait?: string; live?: string } }>("/internal/sessions/:profile/:id/messages", async (req) => {
    names(req.params);
    return { messages: await manager.history(req.params.profile, req.params.id, req.query.noWait === "1", req.query.live === "1", secretsOwned(req)) };
  });
  // One image file of the session, bytes as they are; path is relative to its cwd or absolute. Read-only: no Pi, no lease.
  app.get<{ Params: P; Querystring: { path?: unknown } }>("/internal/sessions/:profile/:id/image", async (req, reply) => {
    names(req.params);
    if (typeof req.query.path !== "string" || !req.query.path) throw Object.assign(new Error("path is required"), { statusCode: 400 });
    const { type, bytes } = await manager.image(req.params.profile, req.params.id, req.query.path);
    return reply.headers({ ...IMAGE_HEADERS, "content-type": type }).send(bytes);
  });
  // The running turn's events so far, then the rest as they come, then end (manager.attach). 204: no turn here. Read-only: takes no
  // lease and starts nothing; a disconnect only unsubscribes. The head is written at once, so a queued turn's stream opens too.
  app.get<{ Params: P }>("/internal/sessions/:profile/:id/stream", async (req, reply) => {
    names(req.params);
    const raw = reply.raw;
    let started = false, ping: NodeJS.Timeout | undefined;
    const begin = () => {
      if (started) return;
      started = true;
      reply.hijack();
      raw.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    };
    const off = manager.attach(req.params.profile, req.params.id, (e) => {
      begin(); // the replay runs inside attach()
      if (raw.destroyed) return;
      raw.write(`data: ${JSON.stringify(e)}\n\n`);
      if (e.type === "end") { clearInterval(ping); raw.end(); }
      else if (raw.writableLength > SLOW_READER_MAX) raw.destroy(); // a reader that stopped reading: drop it ("close" unsubscribes); the turn goes on
    });
    if (!off) return reply.code(204).send();
    begin();
    raw.write(": ping\n\n"); // the head goes out with the first bytes: a turn with no events yet must not look like a silent server
    raw.on("error", () => {});
    const close = () => { clearInterval(ping); off(); };
    raw.on("close", close);
    ping = setInterval(() => { if (!raw.destroyed) raw.write(": ping\n\n"); }, opts.pingMs ?? 15_000);
    if (raw.destroyed) close(); // the client left before this handler ran: its "close" already fired
  });
  // The delegated tasks of a parent session: this server's memory while one of its delegate calls runs, else the record file.
  app.get<{ Params: P }>("/internal/sessions/:profile/:id/tasks", async (req) => {
    names(req.params);
    return { tasks: await manager.tasks(req.params.profile, req.params.id) };
  });
  app.post<{ Params: P }>("/internal/sessions/:profile/:id/abort", async (req, reply) => {
    names(req.params);
    await manager.abort(req.params.profile, req.params.id);
    return reply.code(204).send();
  });
  app.put<{ Params: P; Body: { model: string } }>("/internal/sessions/:profile/:id/model", { schema: { body: modelBody } }, async (req) => {
    names(req.params);
    return manager.setModel(req.params.profile, req.params.id, req.body.model);
  });
  app.put<{ Params: P; Body: { name: string } }>("/internal/sessions/:profile/:id/name", { schema: { body: nameBody } }, async (req) => {
    names(req.params);
    return manager.rename(req.params.profile, req.params.id, req.body.name);
  });
  // The group id as the gateway checked it: this server does not know the groups. null: no group.
  app.put<{ Params: P; Body: { group: string | null } }>("/internal/sessions/:profile/:id/group", { schema: { body: groupBody } }, async (req) => {
    names(req.params);
    return manager.setGroup(req.params.profile, req.params.id, req.body.group);
  });
  app.post<{ Params: P; Body: { name: string; content: string } }>("/internal/sessions/:profile/:id/files", { schema: { body: uploadBody }, bodyLimit: UPLOAD_BODY_LIMIT }, async (req) => {
    names(req.params);
    if (!B64_RE.test(req.body.content)) throw Object.assign(new Error("content must be base64"), { statusCode: 400 });
    return manager.upload(req.params.profile, req.params.id, req.body.name, Buffer.from(req.body.content, "base64"));
  });
  app.delete<{ Params: P }>("/internal/sessions/:profile/:id", async (req, reply) => {
    names(req.params);
    await manager.remove(req.params.profile, req.params.id);
    return reply.code(204).send();
  });

  // ?noWait=1: an agent's call (gateway AGENT_CALL_HEADER); a busy session answers 409 instead of queueing it.
  // ?cards=1: the client takes confirmation cards in this turn (a query, not a body field: an older agent server refuses unknown body fields).
  app.post<{ Params: P; Body: { message: string; timeoutSec?: number }; Querystring: { noWait?: string; cards?: string; screen?: string } }>(
    "/internal/sessions/:profile/:id/messages", { schema: { body: messageBody } }, async (req, reply: FastifyReply) => {
      names(req.params);
      const sub = req.headers[HANDOFF_HEADER]; // the access token for subscription models; never logged, handed over only once this server owns the session
      const subject = req.headers["x-caller-subject"] === undefined ? "-" : caller(req.headers); // optional here: only the usage line needs it
      const takeSecrets = secretsOwned(req);
      const onOwned = () => { takeSecrets(); if (typeof sub === "string" && opts.relay) opts.relay.accept(sub); };
      const raw = reply.raw;
      let started = false, closed = false;
      // A client disconnect never aborts the run; we only stop writing.
      raw.on("close", () => { closed = true; clearInterval(ping); });
      raw.on("error", () => {}); // a socket error after disconnect must not crash the process; the run itself is unaffected
      const begin = () => {
        if (started) return;
        started = true;
        reply.hijack();
        raw.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
      };
      const emit = (e: object) => { begin(); if (!closed) raw.write(`data: ${JSON.stringify(e)}\n\n`); };
      // A long wait before the first event still needs bytes on the wire, so the first tick opens the stream.
      const ping = setInterval(() => { begin(); if (!closed) raw.write(": ping\n\n"); }, opts.pingMs ?? 15_000);
      try {
        const r = await manager.send(req.params.profile, req.params.id, req.body.message, {
          ...(req.body.timeoutSec ? { timeoutSec: req.body.timeoutSec } : {}), ...(req.query.noWait === "1" ? { noWait: true } : {}), ...(req.query.cards === "1" ? { cards: true } : {}), ...(req.query.screen === "1" ? { screen: true } : {}), subject, onOwned, // The adapter's own done/error (prompt reached the agent; the runner's error for a turn aborted before that) only open the stream; the one terminal event is written below.
          onEvent: (e: AgentEvent) => (e.type === "done" || e.type === "error" ? begin() : emit(e)),
        });
        emit({ type: "done", text: r.text, ...(r.at ? { at: Date.parse(r.at) } : {}), ...(r.structured !== undefined ? { structured: r.structured } : {}), ...(r.usage ? { contextPct: r.usage.contextPct, usage: { input: r.usage.inputTokens, output: r.usage.outputTokens } } : {}) });
      } catch (err: any) {
        if (!started) throw err; // nothing sent yet: a normal JSON error
        const { status, body } = bodyOf(err);
        if (status === 500 || err?.internalDetail) logInternal(req.log, err);
        const { error, ...extra } = body;
        emit({ type: "error", message: error, status, ...extra });
      } finally {
        clearInterval(ping);
        if (started && !closed) raw.end();
      }
    },
  );

  return app;
}
