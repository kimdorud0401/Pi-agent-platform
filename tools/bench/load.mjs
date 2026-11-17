// Load test through the public gateway API. Plain Node, no dependencies.
// node load.mjs --url http://gw:8080 --key ak_... --profile p [--sessions 50] [--turns 5] [--agent-url http://agent:8081 --internal-token T]
import { parseArgs } from "node:util";

const { values: a } = parseArgs({
	options: {
		url: { type: "string" }, key: { type: "string" }, profile: { type: "string" },
		sessions: { type: "string", default: "50" }, turns: { type: "string", default: "5" },
		"agent-url": { type: "string" }, "internal-token": { type: "string" },
	},
});
if (!a.url || !a.key || !a.profile) {
	console.error("usage: load.mjs --url <gateway> --key <api key> --profile <name> [--sessions 50] [--turns 5] [--agent-url <url> --internal-token <t>]");
	process.exit(2);
}
const sessions = Number(a.sessions), turns = Number(a.turns);
if (!Number.isInteger(sessions) || sessions < 1 || !Number.isInteger(turns) || turns < 1) {
	console.error("--sessions and --turns must be integers >= 1");
	process.exit(2);
}
const base = a.url.replace(/\/$/, "");
const lat = [];
const errorsByStatus = {};
let ok = 0, failed = 0;
const fail = (s) => { failed++; errorsByStatus[s] = (errorsByStatus[s] ?? 0) + 1; };

const api = (method, path, body) => fetch(base + path, {
	method, headers: { authorization: `Bearer ${a.key}`, ...(body ? { "content-type": "application/json" } : {}) },
	body: body ? JSON.stringify(body) : undefined,
});

let maxActiveSeen;
let poll;
if (a["agent-url"] && a["internal-token"]) {
	maxActiveSeen = 0;
	poll = setInterval(async () => {
		try {
			const r = await fetch(a["agent-url"].replace(/\/$/, "") + "/internal/health", { headers: { "x-internal-token": a["internal-token"] } });
			maxActiveSeen = Math.max(maxActiveSeen, (await r.json()).active ?? 0);
		} catch {}
	}, 500);
}

async function one(n) {
	let id;
	try {
		const r = await api("POST", "/v1/sessions", { profile: a.profile, name: `load-${n}` });
		if (!r.ok) { await r.arrayBuffer(); for (let t = 0; t < turns; t++) fail(r.status); return; }
		id = (await r.json()).id;
	} catch { for (let t = 0; t < turns; t++) fail("network"); return; }
	for (let t = 0; t < turns; t++) {
		const t0 = performance.now();
		try {
			const r = await api("POST", `/v1/sessions/${a.profile}/${id}/messages`, { message: `turn ${t} of ${n}`, stream: false });
			await r.arrayBuffer();
			if (r.ok) { ok++; lat.push(performance.now() - t0); } else fail(r.status);
		} catch { fail("network"); }
	}
}

await Promise.all(Array.from({ length: sessions }, (_, i) => one(i)));
if (poll) clearInterval(poll);
lat.sort((x, y) => x - y);
const at = (q) => (lat.length ? Math.round(lat[Math.min(lat.length - 1, Math.ceil(q * lat.length) - 1)]) : 0);
console.log(JSON.stringify({
	sessions, turns, ok, failed,
	latencyMs: { median: at(0.5), p95: at(0.95), max: lat.length ? Math.round(lat.at(-1)) : 0 },
	errorsByStatus,
	...(maxActiveSeen !== undefined ? { maxActiveSeen } : {}),
}));
process.exitCode = failed || ok === 0 ? 1 : 0;
