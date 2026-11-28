import http from "node:http";
import net from "node:net";
import { after } from "node:test";
import type { FastifyInstance } from "fastify";
import { webhookAdapter, sign } from "../../src/messenger-bridge/adapters/webhook.ts";
import { buildBridge, type BridgeConfig } from "../../src/messenger-bridge/server.ts";

export const SECRET = "s".repeat(32);

const closers: (() => Promise<unknown>)[] = [];
after(async () => { for (const c of closers) await c().catch(() => {}); });

export async function fakeMessenger(mode: "ok" | "500" = "ok") {
  const got: { conversation: string; text: string }[] = [];
  const signed: boolean[] = [];
  const srv = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks);
      const ts = String(req.headers["x-timestamp"]);
      signed.push(req.headers["x-signature"] === sign(SECRET, ts, raw));
      got.push(JSON.parse(raw.toString("utf8")));
      res.writeHead(mode === "500" ? 500 : 200).end();
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  closers.push(() => new Promise((r) => { srv.closeAllConnections(); srv.close(r); }));
  return { url: `http://127.0.0.1:${(srv.address() as net.AddressInfo).port}/reply`, got, signed };
}

export async function mkBridge(o: { gatewayUrl: string; bridgeKey: string; nfsRoot: string; replyUrl: string } & Partial<BridgeConfig>) {
  const { replyUrl, ...rest } = o;
  const { app, idle } = buildBridge({
    adapterName: "webhook", adapter: webhookAdapter({ secret: SECRET, replyUrl }),
    allowedUsers: [], maxReplyChars: 4000, replyTimeoutSec: 30, ...rest,
  });
  await app.listen({ port: 0, host: "127.0.0.1" });
  closers.push(() => app.close());
  return { port: (app.server.address() as net.AddressInfo).port, app: app as FastifyInstance, idle };
}

export function post(port: number, msg: object | string, o: { secret?: string; ts?: string; sig?: string | null; path?: string } = {}) {
  const body = typeof msg === "string" ? msg : JSON.stringify(msg);
  const ts = o.ts ?? String(Math.floor(Date.now() / 1000));
  const headers: Record<string, string | number> = { "content-type": "application/json", "content-length": Buffer.byteLength(body), "x-timestamp": ts };
  if (o.sig !== null) headers["x-signature"] = o.sig ?? sign(o.secret ?? SECRET, ts, body);
  return new Promise<{ status: number; text: string }>((res, rej) => {
    const r = http.request({ host: "127.0.0.1", port, method: "POST", path: o.path ?? "/messenger/webhook", headers }, (m) => {
      let text = "";
      m.setEncoding("utf8").on("data", (c) => (text += c)).on("end", () => res({ status: m.statusCode!, text }));
    });
    r.on("error", rej);
    r.end(body);
  });
}

// The server answers 413 from content-length and closes without reading the body, so send only the headers,
// read the answer, and then drop the request: the result must not depend on how fast the body could be written.
export function postOversized(port: number, size: number) {
  return new Promise<{ status: number }>((res, rej) => {
    const r = http.request({ host: "127.0.0.1", port, method: "POST", path: "/messenger/webhook",
      headers: { "content-type": "application/json", "content-length": size, "x-timestamp": String(Math.floor(Date.now() / 1000)), "x-signature": "0" } }, (m) => {
      m.resume();
      res({ status: m.statusCode! });
      r.destroy();
    });
    r.on("error", rej);
    r.setTimeout(3000, () => r.destroy(new Error("no answer before the body was sent")));
    r.flushHeaders();
  });
}

export const waitFor = async (cond: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
};
