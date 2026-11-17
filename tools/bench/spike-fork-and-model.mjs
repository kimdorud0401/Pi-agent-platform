// Throwaway spike 2: fake OpenAI-compatible server, models.json, real turns, --fork into another session dir.
import http from "node:http";
import { spawn, execSync } from "node:child_process";
import { mkdirSync, writeFileSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";

const root = import.meta.dirname;
const cli = path.join(root, "node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js");
const agentDir = path.join(root, "agentdir2"), base = path.join(root, "sd2/base"), copy = path.join(root, "sd2/copy");
rmSync(path.join(root, "sd2"), { recursive: true, force: true }); rmSync(agentDir, { recursive: true, force: true });
for (const d of [agentDir, base, copy]) mkdirSync(d, { recursive: true });

let calls = 0, lastBody; const out = {};
const server = http.createServer((req, res) => {
	let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => {
		calls++; lastBody = JSON.parse(b || "{}");
		res.writeHead(200, { "content-type": "text/event-stream" });
		const chunk = (delta, fin = null) => res.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", model: "fake", choices: [{ index: 0, delta, finish_reason: fin }] })}\n\n`);
		chunk({ role: "assistant", content: `reply ${calls} ` + "lorem ".repeat(400) });
		chunk({}, "stop");
		res.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", model: "fake", choices: [], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } })}\n\n`);
		res.end("data: [DONE]\n\n");
	});
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
writeFileSync(path.join(agentDir, "models.json"), JSON.stringify({ providers: { internal: { baseUrl: `http://127.0.0.1:${port}/v1`, api: "openai-completions", apiKey: "dummy", models: [{ id: "fake", contextWindow: 64000, maxTokens: 4096 }] } } }));

function rpc(args) {
	const p = spawn(process.execPath, [cli, "--mode", "rpc", "--model", "internal/fake", "--tools", "read,grep,find,ls", "--no-approve", ...args], {
		cwd: root, stdio: ["pipe", "pipe", "pipe"],
		env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, USERPROFILE: process.env.USERPROFILE, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1", PI_TELEMETRY: "0" },
	});
	let buf = "", err = ""; const waiters = [];
	p.stderr.on("data", (d) => (err += d));
	p.stdout.on("data", (d) => { buf += d; let nl; while ((nl = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, nl); buf = buf.slice(nl + 1); let m; try { m = JSON.parse(line); } catch { continue; } for (const w of [...waiters]) if (w.test(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); } } });
	const wait = (test, ms = 30000) => new Promise((resolve, reject) => { waiters.push({ test, resolve }); setTimeout(() => reject(new Error("timeout; stderr=" + err.slice(0, 800))), ms); });
	let n = 0;
	const cmd = (c) => { const id = "c" + ++n; p.stdin.write(JSON.stringify({ ...c, id }) + "\n"); return wait((m) => m.id === id); };
	const prompt = async (message) => { const settled = wait((m) => m.type === "agent_settled"); const r = await cmd({ type: "prompt", message }); if (!r.success) { out.rejected = (out.rejected ?? 0) + 1; out.rejectError = r.error; return r; } await settled; return r; };
	const rss = () => Math.round(Number(execSync(`powershell -NoProfile -Command "(Get-Process -Id ${p.pid}).WorkingSet64"`).toString().trim()) / 1048576);
	const stop = () => new Promise((r) => { p.on("exit", r); p.stdin.end(); setTimeout(() => p.kill(), 5000); });
	return { cmd, prompt, rss, stop, err: () => err };
}
const hash = (f) => createHash("sha256").update(readFileSync(f)).digest("hex").slice(0, 12);


const a = rpc(["--session-dir", base, "--session-id", "lot-1"]);
out.model = (await a.cmd({ type: "get_state" })).data.model?.id;
out.rssIdleMB = a.rss();
for (let i = 0; i < 20; i++) await a.prompt("state message " + i + " " + "x".repeat(2000));
const st = (await a.cmd({ type: "get_state" })).data;
out.afterTurns = { messageCount: st.messageCount, rssMB: a.rss(), modelCalls: calls };
out.toolsSentToModel = (lastBody.tools ?? []).map((t) => t.function?.name);
await a.stop();
const baseFile = path.join(base, readdirSync(base)[0]);
out.baseFile = path.basename(baseFile); out.baseBytes = readFileSync(baseFile).length;
const h0 = hash(baseFile);

const b = rpc(["--fork", baseFile, "--session-dir", copy]);
const fs0 = (await b.cmd({ type: "get_state" })).data;
out.fork = { sessionFile: fs0.sessionFile, sessionId: fs0.sessionId, messageCount: fs0.messageCount };
await b.prompt("question in copy");
out.forkAfterPrompt = { messageCount: (await b.cmd({ type: "get_state" })).data.messageCount, stderr: b.err().slice(0, 300) };
await b.stop();
out.baseUnchanged = hash(baseFile) === h0;
out.baseDirFiles = readdirSync(base); out.copyDirFiles = readdirSync(copy);
out.agentDirFiles = readdirSync(agentDir);
console.log(JSON.stringify(out, null, 1));
server.close(); process.exit(0);
