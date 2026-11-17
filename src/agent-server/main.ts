import os from "node:os";
import path from "node:path";
import { buildAgentServer } from "./http.ts";
import { piAdapter } from "./pi-adapter.ts";
import { SessionManager } from "./session-manager.ts";

const env = process.env;
const missing = ["NFS_ROOT", "LOG_ROOT", "INTERNAL_TOKEN", "ADVERTISE_ADDR"].filter((k) => !env[k]);
if (missing.length) {
  console.error(`missing required environment variables: ${missing.join(", ")}`);
  process.exit(1);
}
const maxActive = Number(env.MAX_ACTIVE ?? 50);
const manager = new SessionManager({
  nfsRoot: env.NFS_ROOT!, logRoot: env.LOG_ROOT!, serverId: env.ADVERTISE_ADDR!, addr: env.ADVERTISE_ADDR!, maxActive,
  localRunDir: env.LOCAL_RUN_DIR ?? path.join(os.tmpdir(), "agent-run"), adapters: { pi: piAdapter },
});
const app = buildAgentServer(manager, env.INTERNAL_TOKEN!, { maxActive, logger: true });
await manager.start();
await app.listen({ port: Number(env.PORT ?? 8081), host: "0.0.0.0" });
const shutdown = async () => {
  await app.close();
  await manager.stop();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
