// Local gateway + one agent server on temp folders with fake-pi (no real Pi). Prints connection info as JSON, runs until Ctrl+C / SIGTERM.
// MAX_ACTIVE (default 100) is the agent server's active-process cap.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildAgentServer } from "../../src/agent-server/http.ts";
import { piAdapter } from "../../src/agent-server/pi-adapter.ts";
import { SessionManager } from "../../src/agent-server/session-manager.ts";
import { buildGateway } from "../../src/gateway/http.ts";
import { rmTree } from "../../src/gateway/skills.ts";
import { KeyStore } from "../../src/gateway/keys.ts";
import { UserStore } from "../../src/gateway/users.ts";
import { paths } from "../../src/shared/paths.ts";

const TOKEN = "local-stack-token";
const maxActive = Number(process.env.MAX_ACTIVE ?? 100);
const fakePi = path.resolve(import.meta.dirname, "../../test/fixtures/fake-pi.mjs");
const root = mkdtempSync(path.join(tmpdir(), "local-stack-"));
const nfsRoot = path.join(root, "nfs"), logRoot = path.join(root, "logs");
const p = paths(nfsRoot, logRoot);
mkdirSync(path.join(p.profileDir("load"), "agent"), { recursive: true });
writeFileSync(path.join(p.profileDir("load"), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1", model: "internal/fake" }));
const key = (await new KeyStore(path.join(p.authDir, "keys.json")).issue({ subject: "load", profiles: ["load"], admin: true })).key;

const agentPort = await new Promise((res) => {
	const s = net.createServer().listen(0, "127.0.0.1", () => { const x = s.address().port; s.close(() => res(x)); });
});
const mgr = new SessionManager({
	nfsRoot, logRoot, serverId: "local", addr: `127.0.0.1:${agentPort}`, maxActive, extraPathRoots: [], // main.ts always passes the roots; without them GET /internal/extra-paths threw a TypeError (500)
	localRunDir: path.join(root, "run"),
	adapters: { pi: piAdapter }, cliPathFor: () => fakePi,
});
const agent = buildAgentServer(mgr, TOKEN, { maxActive });
await mgr.start();
await agent.listen({ port: agentPort, host: "127.0.0.1" });
const gwPort = await new Promise((res) => {
	const s = net.createServer().listen(0, "127.0.0.1", () => { const x = s.address().port; s.close(() => res(x)); });
});
const webDir = path.resolve(import.meta.dirname, "../../web/dist");
const gw = buildGateway({
	nfsRoot, logRoot, internalToken: TOKEN, keys: new KeyStore(path.join(p.authDir, "keys.json")),
	users: new UserStore(path.join(p.authDir, "users.json"), ["load"]), // the printed key's subject is admin
	login: { secret: randomBytes(32).toString("hex"), publicUrl: `http://127.0.0.1:${gwPort}`, ttlMs: 8 * 3_600_000, secure: false, keyLogin: true },
	...(existsSync(path.join(webDir, "index.html")) ? { webDir } : {}),
});
await gw.listen({ port: gwPort, host: "127.0.0.1" });
console.log(JSON.stringify({ url: `http://127.0.0.1:${gw.server.address().port}`, key, profile: "load", agentUrl: `http://127.0.0.1:${agentPort}`, internalToken: TOKEN, maxActive }));

let closing = false;
const stop = async () => {
	if (closing) process.exit(1); // second signal: give up waiting
	closing = true;
	await gw.close().catch(() => {});
	// close() waits for running requests; stopping the manager ends them.
	const closed = agent.close().catch(() => {});
	await mgr.stop();
	await closed;
	await rmTree(root).catch(() => {}); // uploaded skills are read-only folders: rm alone fails on Linux
	process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
