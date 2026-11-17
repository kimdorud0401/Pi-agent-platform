import { createHmac, timingSafeEqual } from "node:crypto";
import type { Env, IncomingMessage, IncomingRequest, MessengerAdapter } from "./index.ts";

export function sign(secret: string, timestamp: string, body: string | Buffer): string {
  return "sha256=" + createHmac("sha256", secret).update(`${timestamp}.`).update(body).digest("hex");
}

const isText = (v: unknown, max: number): v is string => typeof v === "string" && v.length >= 1 && v.length <= max;

// Signature is checked before the body, so an unsigned caller never reaches the body checks.
export function webhookAdapter(o: {
  secret: string;
  replyUrl: string;
  now?: () => number;
  fetch?: typeof fetch;
}): MessengerAdapter {
  const now = o.now ?? Date.now;
  return {
    parseIncoming(req: IncomingRequest): IncomingMessage | null | "ignore" {
      const ts = req.headers["x-timestamp"];
      const sig = req.headers["x-signature"];
      if (typeof ts !== "string" || typeof sig !== "string") return null;
      if (!/^\d{1,12}$/.test(ts) || Math.abs(now() / 1000 - Number(ts)) > 300) return null;
      const expected = Buffer.from(sign(o.secret, ts, req.rawBody));
      const given = Buffer.from(sig);
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;

      let v: any;
      try {
        v = JSON.parse(req.rawBody.toString("utf8"));
      } catch {
        return "ignore";
      }
      if (!isText(v?.id, 200) || !isText(v?.conversation, 200) || !isText(v?.user, 200) || !isText(v?.text, 1_000_000))
        return "ignore";
      return { id: v.id, conversation: v.conversation, user: v.user, text: v.text };
    },
    async send(conversation: string, text: string): Promise<void> {
      const body = JSON.stringify({ conversation, text });
      const ts = String(Math.floor(now() / 1000));
      const res = await (o.fetch ?? fetch)(o.replyUrl, {
        method: "POST",
        headers: { "content-type": "application/json", "x-timestamp": ts, "x-signature": sign(o.secret, ts, body) },
        body,
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`reply endpoint answered ${res.status}`);
    },
  };
}

export function webhookFromEnv(env: Env): MessengerAdapter {
  const secret = env.BRIDGE_WEBHOOK_SECRET ?? "";
  if (Buffer.byteLength(secret) < 32) throw new Error("BRIDGE_WEBHOOK_SECRET must be at least 32 bytes");
  let replyUrl: URL | undefined;
  try {
    replyUrl = new URL(env.BRIDGE_REPLY_URL ?? "");
  } catch {}
  if (replyUrl?.protocol !== "http:" && replyUrl?.protocol !== "https:")
    throw new Error("BRIDGE_REPLY_URL must be an http(s) URL");
  return webhookAdapter({ secret, replyUrl: replyUrl.href });
}
