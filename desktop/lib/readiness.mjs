import net from "node:net";

const tcpOpen = (port) => new Promise((resolve) => {
  const socket = net.connect({ port, host: "127.0.0.1" });
  socket.once("connect", () => { socket.destroy(); resolve(true); });
  socket.once("error", () => resolve(false));
});

/**
 * The server is usable when the gateway answers /healthz with 200 and the agent server accepts a connection.
 * The agent server listens only after a 20 s twin check when it restarts soon after a stop, and until then session creation is 503.
 */
export async function isReady(gatewayPort, agentPort) {
  const gateway = await fetch(`http://127.0.0.1:${gatewayPort}/healthz`, { signal: AbortSignal.timeout(2000) }).then((r) => r.status === 200, () => false);
  return gateway && (await tcpOpen(agentPort));
}

/**
 * @param {{ gatewayPort: number, agentPort: number, timeoutMs: number, intervalMs?: number, runnerGone: () => boolean }} o
 * @returns {Promise<"ready" | "timeout" | "runnerExit">}
 */
export async function waitReady({ gatewayPort, agentPort, timeoutMs, intervalMs = 250, runnerGone }) {
  for (const end = Date.now() + timeoutMs; Date.now() < end;) {
    if (runnerGone()) return "runnerExit";
    if (await isReady(gatewayPort, agentPort)) return "ready";
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return "timeout";
}
