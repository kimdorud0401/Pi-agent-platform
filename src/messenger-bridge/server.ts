import Fastify, { LogController, type FastifyInstance } from "fastify";
import type { IncomingMessage, MessengerAdapter } from "./adapters/index.ts";
import { createHandler } from "./commands.ts";
import { gatewayClient } from "../shared/gateway-client.ts";
import { createState } from "./state.ts";
import { errorSentence, splitReply } from "./text.ts";

export type BridgeConfig = {
  nfsRoot: string; gatewayUrl: string; bridgeKey: string;
  adapterName: string; adapter: MessengerAdapter;
  defaultProfile?: string; allowedUsers: string[]; // empty = everyone
  maxReplyChars: number; replyTimeoutSec: number; logger?: boolean;
};

const DAY = 24 * 3600 * 1000;
// Never log exception messages: they can carry hosts or paths. Only the error code/name.
const why = (e: any) => String(e?.code ?? e?.name ?? "error");

export function buildBridge(cfg: BridgeConfig): { app: FastifyInstance; idle(): Promise<void> } {
  const app = Fastify({ bodyLimit: 1_100_000, logger: cfg.logger ?? false, logController: new LogController({ disableRequestLogging: true }) });
  app.removeAllContentTypeParsers();
  app.addContentTypeParser("*", { parseAs: "buffer" }, (_req, body, done) => done(null, body));
  const state = createState(cfg.nfsRoot);
  const handler = createHandler({
    gw: gatewayClient({ url: cfg.gatewayUrl, key: cfg.bridgeKey }), state,
    ...(cfg.defaultProfile ? { defaultProfile: cfg.defaultProfile } : {}), replyTimeoutSec: cfg.replyTimeoutSec,
  });
  const pending = new Set<Promise<void>>();
  const chains = new Map<string, Promise<void>>();
  const idle = async () => { while (pending.size) await Promise.all([...pending]); };

  async function process(msg: IncomingMessage) {
    const t0 = Date.now();
    const who = { user: msg.user, conversation: msg.conversation };
    let out: { text: string; profile?: string; session?: string };
    try {
      out = await handler(msg);
    } catch (e) {
      app.log.error({ ...who, err: why(e) }, "handler failed");
      out = { text: errorSentence(500) };
    }
    try {
      for (const part of splitReply(out.text, cfg.maxReplyChars)) await cfg.adapter.send(msg.conversation, part);
    } catch (e) {
      app.log.error({ ...who, session: out.session, err: why(e) }, "send failed");
      return;
    }
    app.log.info({ ...who, profile: out.profile, session: out.session, ms: Date.now() - t0 }, "message");
  }

  app.get("/health", async () => ({ ok: true }));
  app.post(`/messenger/${cfg.adapterName}`, async (req, reply) => {
    const msg = cfg.adapter.parseIncoming({ headers: req.headers, rawBody: (req.body as Buffer | undefined) ?? Buffer.alloc(0) });
    if (msg === null) return reply.code(401).send({ error: "unauthorized" });
    if (msg === "ignore") return reply.code(200).send("");
    const ack = cfg.adapter.ack?.(msg) ?? { status: 200, body: "" };
    if (cfg.allowedUsers.length && !cfg.allowedUsers.includes(msg.user)) {
      app.log.info({ user: msg.user, conversation: msg.conversation }, "user not allowed");
      return reply.code(ack.status).send(ack.body);
    }
    try {
      if (!(await state.claim(msg.id))) return reply.code(ack.status).send(ack.body);
    } catch (e) {
      app.log.error({ err: why(e) }, "seen store failed");
      return reply.code(503).send({ error: "state store unavailable" });
    }
    // One chain per conversation keeps arrival order (/new before the question); the entry goes away when its chain drains.
    // shortcut: order holds per process only; several bridge instances need sticky routing by conversation.
    const prev = chains.get(msg.conversation) ?? Promise.resolve();
    const p: Promise<void> = prev.then(() => process(msg)).catch((e) => app.log.error({ err: why(e) }, "processing failed")).finally(() => {
      pending.delete(p);
      if (chains.get(msg.conversation) === p) chains.delete(msg.conversation);
    });
    chains.set(msg.conversation, p);
    pending.add(p);
    return reply.code(ack.status).send(ack.body);
  });

  let timer: NodeJS.Timeout | undefined;
  const sweep = () => state.sweepSeen().catch((e) => app.log.error({ err: why(e) }, "seen sweep failed"));
  app.addHook("onReady", async () => { await sweep(); timer = setInterval(sweep, DAY).unref(); });
  app.addHook("onClose", async () => { clearInterval(timer); await idle(); });
  return { app, idle };
}
