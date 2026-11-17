// Usage: [PI_CLI=<cli.js>] node bench-rpc.mjs <N>. N `pi --mode rpc` processes, measure time-to-first-response and memory.
import { spawn, execSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const N = Number(process.argv[2] ?? 10);
const root = import.meta.dirname;
const cli = process.env.PI_CLI ?? path.join(root, "node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js");
const agentDir = mkdtempSync(path.join(tmpdir(), "bench-agent-"));

function start(i) {
	return new Promise((resolve, reject) => {
		const t0 = performance.now();
		const p = spawn(process.execPath, [cli, "--mode", "rpc", "--no-session", ...process.argv.slice(3)], {
			env: { ...process.env, PI_CODING_AGENT_DIR: agentDir },
			cwd: root,
			stdio: ["pipe", "pipe", "pipe"],
		});
		let buf = "";
		let err = "";
		p.stderr.on("data", (d) => (err += d));
		p.stdout.on("data", (d) => {
			buf += d;
			let nl;
			while ((nl = buf.indexOf("\n")) >= 0) {
				const line = buf.slice(0, nl);
				buf = buf.slice(nl + 1);
				try {
					const m = JSON.parse(line);
					if (m.id === "s") resolve({ p, ms: performance.now() - t0, ok: m.success });
				} catch {}
			}
		});
		p.on("exit", (c) => reject(new Error(`proc ${i} exited ${c}: ${err.slice(0, 500)}`)));
		p.stdin.write(JSON.stringify({ type: "get_state", id: "s" }) + "\n");
		setTimeout(() => reject(new Error(`proc ${i} timeout: ${err.slice(0, 500)} | ${buf.slice(0, 300)}`)), 60000);
	});
}

const t0 = performance.now();
const procs = await Promise.all(Array.from({ length: N }, (_, i) => start(i)));
const wall = performance.now() - t0;
await new Promise((r) => setTimeout(r, 3000)); // let memory settle
const ids = procs.map((x) => x.p.pid).join(",");
// [workingSet/RSS bytes, private bytes/peak RSS bytes] per process
function memory() {
	if (process.platform !== "win32") {
		return procs.map((x) => {
			const st = readFileSync(`/proc/${x.p.pid}/status`, "utf8");
			const kb = (k) => Number(new RegExp(`^${k}:\\s+(\\d+) kB`, "m").exec(st)?.[1] ?? 0) * 1024;
			return [kb("VmRSS"), kb("VmHWM")]; // on Linux "private" column is the peak RSS
		});
	}
	return execSync(
		`powershell -NoProfile -Command "Get-Process -Id ${procs.map((x) => x.p.pid).join(",")} | ForEach-Object { '{0} {1}' -f $_.WorkingSet64, $_.PrivateMemorySize64 }"`,
	).toString().trim().split(/\r?\n/).map((l) => l.split(" ").map(Number));
}
const out = memory();
const mb = (b) => (b / 1048576).toFixed(0);
const avg = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const ms = procs.map((x) => x.ms).sort((a, b) => a - b);
console.log(JSON.stringify({
	N, allOk: procs.every((x) => x.ok),
	wallMsAllReady: Math.round(wall),
	readyMs: { min: Math.round(ms[0]), median: Math.round(ms[ms.length >> 1]), max: Math.round(ms.at(-1)) },
	workingSetMB: { avg: mb(avg(out.map((o) => o[0]))), total: mb(out.reduce((s, o) => s + o[0], 0)) },
	privateMB: { avg: mb(avg(out.map((o) => o[1]))), total: mb(out.reduce((s, o) => s + o[1], 0)) },
}));
for (const x of procs) x.p.stdin.end();
setTimeout(() => { for (const x of procs) x.p.kill(); process.exit(0); }, 3000);
