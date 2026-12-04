import { isIP } from "node:net";

// The address a service listens on. Empty or absent keeps 0.0.0.0 (every interface); anything else must be an IP address literal.
export function listenHost(env: Record<string, string | undefined>): string {
  const raw = env.LISTEN_HOST?.trim();
  if (!raw) return "0.0.0.0";
  if (!isIP(raw)) throw new Error(`invalid LISTEN_HOST (need an IP address such as 127.0.0.1): ${raw}`);
  return raw;
}
