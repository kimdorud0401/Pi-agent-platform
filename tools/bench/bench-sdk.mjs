// Throwaway spike: N in-process SDK sessions, measure memory growth and creation time.
import { createAgentSession, SessionManager } from "@earendil-works/pi-coding-agent";
import path from "node:path";
const N = Number(process.argv[2] ?? 10);
const agentDir = path.join(import.meta.dirname, "agentdir");
process.env.PI_CODING_AGENT_DIR = agentDir;
const mb = (b) => Math.round(b / 1048576);
const base = process.memoryUsage().rss;
const sessions = [];
const times = [];
for (let i = 0; i < N; i++) {
	const t = performance.now();
	const { session } = await createAgentSession({ sessionManager: SessionManager.inMemory(), agentDir, cwd: import.meta.dirname });
	await session.bindExtensions?.({});
	times.push(performance.now() - t);
	sessions.push(session);
}
globalThis.gc?.();
await new Promise((r) => setTimeout(r, 2000));
const rss = process.memoryUsage().rss;
times.sort((a, b) => a - b);
console.log(JSON.stringify({ N, baseMB: mb(base), totalMB: mb(rss), perSessionMB: ((rss - base) / 1048576 / N).toFixed(1), createMs: { first: Math.round(times.at(-1)), median: Math.round(times[N >> 1]) } }));
process.exit(0);
