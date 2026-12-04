import { installCrashHandlers } from "../shared/crash-handlers.ts";
import { gatewayClient } from "../shared/gateway-client.ts";
import { listenHost } from "../shared/listen-host.ts";
import { readEnv, type BridgeEnv } from "./config.ts";
import { githubClient } from "./github.ts";
import { buildReviewBridge } from "./server.ts";

installCrashHandlers("review-bridge");
const die = (msg: string): never => {
  console.error(msg);
  process.exit(1);
};

let env: BridgeEnv | undefined;
try { env = readEnv(process.env); } catch (e) { die((e as Error).message); }
const cfg = env!;
// The gateway URL is not echoed: it is a host and port that must not reach the logs.
try { if (!/^https?:$/.test(new URL(cfg.gatewayUrl).protocol)) throw 0; } catch { die("invalid GATEWAY_URL (need http:// or https://)"); }

let host = "";
try { host = listenHost(process.env); } catch (e) { die((e as Error).message); }

let built: ReturnType<typeof buildReviewBridge> | undefined;
try {
  built = buildReviewBridge({
    ...cfg, logger: true,
    github: githubClient({ apiUrl: cfg.githubApiUrl, token: cfg.githubToken }),
    gw: gatewayClient({ url: cfg.gatewayUrl, key: cfg.reviewKey }),
  });
} catch (e: any) {
  die(String(e?.message).startsWith("REVIEW_REPOS_FILE") ? e.message : "REVIEW_REPOS_FILE: cannot read");
}
const { app } = built!;
await app.listen({ port: cfg.port, host });

let closing = false;
const shutdown = async () => {
  if (closing) process.exit(1); // second signal: stop waiting
  closing = true;
  try {
    await app.close(); // waits for reviews still running or queued
  } catch (e) {
    console.error("close failed:", (e as any)?.code ?? (e as any)?.name ?? "error");
  }
  process.exit(0);
};
// A failed stop must still end the process (the crash handlers would otherwise log the rejection and keep a half-stopped server).
const onSignal = () => void shutdown().catch((e) => { console.error("shutdown failed:", e?.code ?? e?.name ?? "error"); process.exit(1); });
process.on("SIGTERM", onSignal);
process.on("SIGINT", onSignal);
