// Loopback relay for subscription models: a session holds a dummy bearer; the real access token lives only in this process's memory.
// Node built-ins only. The upstream URLs come from the provider table (the parameter exists for tests); no env or file can change them.
import { randomBytes } from "node:crypto";
import http from "node:http";
import https from "node:https";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { LOGIN_REQUIRED, SUBSCRIPTION_PROVIDERS, TOKEN_EXPIRED, decodeHandoff, subProvider, type SubProvider, type SubProviderId } from "../shared/subscription.ts";

export type Relay = {
  accept(headerValue: string): void; // never throws
  register(id: SubProviderId): Promise<{ token: string; baseUrl: string; release(): void }>;
  address(): string | null; // null until the first register opens the port
  close(): Promise<void>;
};
type Opts = { upstreams?: Partial<Record<SubProviderId, string>>; log?: (m: string) => void; now?: () => number; maxConcurrent?: number; connectMs?: number; idleMs?: number; maxBody?: number };

const HOP = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"]);
const DROP_REQ = new Set([...HOP, "authorization", "host", "cookie", "chatgpt-account-id", "expect"]);
const MAX_BODY = 64 * 1024 * 1024;
const NOT_FOUND = '{"error":"not found"}';
// Retry-After as RFC 9110 allows it (delay seconds or an IMF-fixdate); anything else may carry what the upstream echoed.
const RETRY_AFTER = /^(?:\d{1,6}|(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT)$/;
// The header names a Connection header lists: hop-by-hop for that one message.
const named = (v: string | string[] | undefined) => new Set(String(v ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean));

// The fixed, provider-shaped error a session sees. `text` is one of LOGIN_REQUIRED, TOKEN_EXPIRED, "upstream <status>": never provider text.
function errorBody(p: SubProvider, status: number, text: string): string {
  const type = status === 401 ? "authentication_error" : "api_error";
  return JSON.stringify(p.id === "anthropic" ? { type: "error", error: { type, message: text } } : { error: { type, code: text, message: text } });
}

type Held = { access: string; expires: number; accountId?: string };

export function createRelay(o: Opts = {}): Relay {
  const log = o.log ?? (() => {});
  const now = o.now ?? Date.now;
  const maxConcurrent = o.maxConcurrent ?? 64, connectMs = o.connectMs ?? 30_000, idleMs = o.idleMs ?? 15 * 60_000, maxBody = o.maxBody ?? MAX_BODY;
  const held = new Map<SubProviderId, Held>(); // memory only
  const revs = new Map<SubProviderId, number>();
  const tokens = new Map<string, SubProviderId>(); // dummy bearer -> provider
  const live = new Set<http.ClientRequest>();
  let active = 0;
  let server: http.Server | undefined;
  let opening: Promise<string> | undefined;

  const reply = (res: http.ServerResponse, status: number, body: string, extra: http.OutgoingHttpHeaders = {}) => {
    if (res.headersSent) return void res.destroy();
    res.writeHead(status, { "content-type": "application/json", connection: "close", ...extra }).end(body);
  };

  // A throw inside a Node request listener reaches the crash handler and ends the agent server: nothing may leave this one.
  function handle(req: http.IncomingMessage, res: http.ServerResponse) {
    // The whole target string must equal the table's; an absolute-form or "//host" target never matches.
    const p = SUBSCRIPTION_PROVIDERS.find((x) => x.method === req.method && x.target === req.url);
    if (!p) return reply(res, 404, NOT_FOUND);
    try { forward(p, req, res); } catch { try { reply(res, 502, errorBody(p, 502, "upstream 502")); } catch { res.destroy(); } }
  }

  function forward(p: SubProvider, req: http.IncomingMessage, res: http.ServerResponse) {
    // Node keeps only the first of duplicate authorization headers, so count them in the raw list.
    if (req.rawHeaders.filter((h, i) => i % 2 === 0 && h.toLowerCase() === "authorization").length > 1) return reply(res, 400, '{"error":"bad request"}');
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    if (!bearer || tokens.get(bearer) !== p.id) return reply(res, 404, NOT_FOUND); // same answer as a wrong path: no oracle
    const h = held.get(p.id);
    if (!h) return reply(res, 401, errorBody(p, 401, LOGIN_REQUIRED));
    if (h.expires <= now()) return reply(res, 401, errorBody(p, 401, TOKEN_EXPIRED));
    if (active >= maxConcurrent) return reply(res, 503, errorBody(p, 503, "upstream 503"));
    const declared = Number(req.headers["content-length"]);
    if (declared > 2 * maxBody) return reply(res, 413, errorBody(p, 413, "upstream 413")); // not worth reading: the client may see a reset
    if (declared > maxBody) {
      // Read the announced body away so a client still writing gets the 413 instead of a reset; Content-Length bounds what is read.
      res.writeHead(413, { "content-type": "application/json" }).end(errorBody(p, 413, "upstream 413"));
      return void req.resume();
    }

    // From here the token is a snapshot: a later accept() cannot change this call.
    const real = h.access;
    const drop = named(req.headers.connection);
    const headers: http.OutgoingHttpHeaders = {};
    for (const [k, v] of Object.entries(req.headers)) if (!DROP_REQ.has(k) && !drop.has(k)) headers[k] = v;
    headers.authorization = `Bearer ${real}`;
    if (p.id === "openai-codex" && h.accountId) headers["chatgpt-account-id"] = h.accountId;
    const url = new URL(o.upstreams?.[p.id] ?? p.upstream);
    let ended = false;
    const finish = () => { if (!ended) { ended = true; active--; } };
    const fail = (status: number) => { reply(res, status, errorBody(p, status, `upstream ${status}`)); };

    const up = (url.protocol === "https:" ? https : http).request(url, { method: "POST", headers }, (upRes) => {
      const status = upRes.statusCode ?? 502;
      if (status < 200 || status > 299) { // never pass a provider's error text or headers on
        upRes.destroy();
        const ra = upRes.headers["retry-after"];
        return reply(res, status, errorBody(p, status, `upstream ${status}`), typeof ra === "string" && RETRY_AFTER.test(ra) && !ra.includes(real) ? { "retry-after": ra } : {});
      }
      const out: http.OutgoingHttpHeaders = {};
      const upDrop = named(upRes.headers.connection);
      for (const [k, v] of Object.entries(upRes.headers)) {
        if (HOP.has(k) || upDrop.has(k) || k === "set-cookie" || v === undefined) continue;
        if ([v].flat().some((x) => x.includes(real))) continue;
        out[k] = v;
      }
      res.writeHead(status, out);
      res.flushHeaders();
      upRes.pipe(res); // chunk by chunk
      upRes.on("error", () => res.destroy());
    });
    active++; // only once the request exists: a throw above holds no slot
    live.add(up);
    up.on("close", () => { live.delete(up); finish(); });
    up.on("error", () => fail(502));
    up.setTimeout(idleMs, () => up.destroy());
    up.on("socket", (s) => {
      if (!s.connecting) return;
      const t = setTimeout(() => up.destroy(), connectMs);
      s.once(url.protocol === "https:" ? "secureConnect" : "connect", () => clearTimeout(t)); // TLS: the handshake is inside the limit
      up.once("close", () => clearTimeout(t));
    });
    // shortcut: a chunked body over the limit is cut mid-stream, so that client may see a reset instead of the 413; Content-Length is checked above.
    let size = 0;
    const limit = new Transform({ transform(chunk, _e, cb) { size += chunk.length; cb(size > maxBody ? new Error("too large") : null, chunk); } });
    pipeline(req, limit, up).catch((e) => {
      up.destroy();
      if (e?.message === "too large") reply(res, 413, errorBody(p, 413, "upstream 413"));
    });
    // The client went away before the answer finished: drop the upstream call too (`req` close fires once the body is read, so watch `res`).
    res.on("close", () => { if (!res.writableFinished) up.destroy(); });
  }

  const open = () => (opening ??= new Promise<string>((resolve, reject) => {
    const s = http.createServer(handle);
    s.on("upgrade", (_req, socket) => socket.end("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")); // pi falls back to SSE
    // Before listening: the next register tries again. After: a server error must not become an uncaught exception.
    s.on("error", (e) => { if (server === s) log("subscription relay server error"); else { opening = undefined; reject(e); } });
    s.listen(0, "127.0.0.1", () => { server = s; resolve(`http://127.0.0.1:${(s.address() as { port: number }).port}`); });
  }));
  let base: string | null = null;

  return {
    accept(headerValue) {
      try {
        const { items, ignored } = decodeHandoff(headerValue);
        if (ignored === "all") log("subscription hand-off ignored: all");
        else for (const id of ignored) log(`subscription hand-off ignored: ${id}`);
        for (const [id, item] of Object.entries(items) as [SubProviderId, NonNullable<typeof items[SubProviderId]>][]) {
          if (item.rev <= (revs.get(id) ?? -1)) continue;
          revs.set(id, item.rev);
          if (item.access === undefined) held.delete(id);
          else held.set(id, { access: item.access, expires: item.expires!, ...(item.accountId ? { accountId: item.accountId } : {}) });
        }
      } catch { log("subscription hand-off ignored: all"); }
    },
    async register(id) {
      const sp = subProvider(id);
      if (!sp) throw new Error("unknown subscription provider");
      base ??= await open();
      const token = sp.fakeToken(randomBytes(32).toString("base64url"));
      tokens.set(token, id);
      return { token, baseUrl: base, release: () => void tokens.delete(token) };
    },
    address: () => base,
    async close() {
      for (const r of live) r.destroy();
      if (server) { server.closeAllConnections(); await new Promise<void>((r) => server!.close(() => r())); }
      server = undefined; opening = undefined; base = null;
    },
  };
}
