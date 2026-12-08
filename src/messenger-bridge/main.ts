import { installCrashHandlers } from "../shared/crash-handlers.ts";
import { listenHost } from "../shared/listen-host.ts";
import { assertName } from "../shared/names.ts";
import { intRange } from "../shared/settings-table.ts";
import { createAdapter, type MessengerAdapter } from "./adapters/index.ts";
import { buildBridge } from "./server.ts";

const env = process.env;
installCrashHandlers("messenger-bridge");
const die = (msg: string): never => {
  console.error(msg);
  process.exit(1);
};
const need = (names: string[]) => {
  const missing = names.filter((k) => !env[k]);
  if (missing.length) die(`missing required environment variables: ${missing.join(", ")}`);
};
// Bad numbers stop the service at startup instead of silently falling back.
const intEnv = (name: string, def: number, min: number, max: number): number => {
  const raw = env[name];
  if (raw === undefined || raw === "") return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) die(`invalid ${name}: ${raw}`);
  return n;
};

need(["GATEWAY_URL", "BRIDGE_KEY", "NFS_ROOT"]);
// The gateway URL is not echoed: it is a host and port the chat must never see.
try { if (!/^https?:$/.test(new URL(env.GATEWAY_URL!).protocol)) throw 0; } catch { die("invalid GATEWAY_URL (need http:// or https://)"); }
let host = "";
try { host = listenHost(env); } catch (e) { die((e as Error).message); }
// Range and default of an editable setting come from the settings table.
const editInt = (name: string): number => { const r = intRange(name); return intEnv(name, r.def, r.min, r.max); };
const port = intEnv("PORT", 8083, 1, 65535);
const maxReplyChars = editInt("MAX_REPLY_CHARS");
const replyTimeoutSec = editInt("REPLY_TIMEOUT_SEC");
const defaultProfile = env.DEFAULT_PROFILE || undefined;
if (defaultProfile) {
  try { assertName("profile", defaultProfile); } catch { die(`invalid DEFAULT_PROFILE`); }
}
// The gateway's schedules send through /internal/send with this secret of its own (never INTERNAL_TOKEN, which agent servers accept).
const sendToken = env.BRIDGE_SEND_TOKEN || undefined;
if (sendToken && Buffer.byteLength(sendToken) < 32) die("BRIDGE_SEND_TOKEN must be at least 32 bytes");
const allowedUsers =(env.ALLOWED_USERS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const adapterName = env.BRIDGE_ADAPTER ?? "webhook";
let adapter: MessengerAdapter | undefined;
try { adapter = createAdapter(adapterName, env); } catch (e) { die((e as Error).message); }

const { app } = buildBridge({
  nfsRoot: env.NFS_ROOT!, gatewayUrl: env.GATEWAY_URL!, bridgeKey: env.BRIDGE_KEY!,
  adapterName, adapter: adapter!, ...(defaultProfile ? { defaultProfile } : {}),
  allowedUsers, maxReplyChars, replyTimeoutSec, logger: true, ...(sendToken ? { sendToken } : {}),
});
await app.listen({ port, host });

let closing = false;
const shutdown = async () => {
  if (closing) process.exit(1); // second signal: stop waiting
  closing = true;
  try {
    await app.close(); // waits for replies still being sent
  } catch (e) {
    console.error("close failed:", e);
  }
  process.exit(0);
};
// A failed stop must still end the process (the crash handlers would otherwise log the rejection and keep a half-stopped server).
const onSignal = () => void shutdown().catch((e) => { console.error("shutdown failed:", e); process.exit(1); });
process.on("SIGTERM", onSignal);
process.on("SIGINT", onSignal);
