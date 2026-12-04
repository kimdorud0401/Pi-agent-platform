import net from "node:net";

const listenOnce = (port) => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once("error", reject);
  server.listen(port, "127.0.0.1", () => {
    const { port: got } = /** @type {net.AddressInfo} */ (server.address());
    server.close(() => resolve(got));
  });
});

/** `preferred` when a listen on 127.0.0.1 works, else a free port the OS gives. */
export const pickPort = (preferred) => listenOnce(preferred).catch(() => listenOnce(0));

/** Two different ports; the agent port is picked again if the OS handed out the gateway's. */
export async function pickPorts(gatewayPreferred, agentPreferred) {
  const gateway = await pickPort(gatewayPreferred);
  let agent = await pickPort(agentPreferred);
  if (agent === gateway) agent = await pickPort(0);
  return { gateway, agent };
}
