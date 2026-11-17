import { webhookFromEnv } from "./webhook.ts";

// id must be unique across the whole messenger (dedupe key); prefix the conversation id if the messenger's ids are per-room.
export type IncomingMessage = { id: string; conversation: string; user: string; text: string };
export type IncomingRequest = { headers: Record<string, string | string[] | undefined>; rawBody: Buffer };

export interface MessengerAdapter {
  parseIncoming(req: IncomingRequest): IncomingMessage | null | "ignore"; // null = 검증 실패(401)
  send(conversation: string, text: string): Promise<void>;
  ack?(msg: IncomingMessage): { status: number; body: string };
}

export type Env = Record<string, string | undefined>;

export const adapters: Record<string, (env: Env) => MessengerAdapter> = { webhook: webhookFromEnv };

export function createAdapter(name: string, env: Env): MessengerAdapter {
  const make = Object.hasOwn(adapters, name) ? adapters[name] : undefined;
  if (!make) throw new Error(`unknown BRIDGE_ADAPTER: ${name} (available: ${Object.keys(adapters).join(", ")})`);
  return make(env);
}
