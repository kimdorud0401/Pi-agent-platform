// Throwaway spike 3: copy reopen, fork without prompt, resume, kill mid-run, model failure.
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
const root = import.meta.dirname;
const cli = path.join(root, "node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js");
const agentDir = path.join(root, "agentdir3"), base = path.join(root, "sd3/base"), copy = path.join(root, "sd3/copy"), empty = path.join(root, "sd3/empty"), ecopy = path.join(root, "sd3/ecopy");
rmSync(path.join(root, "sd3"), { recursive: true, force: true }); rmSync(agentDir, { recursive: true, force: true });
for (const d of [agentDir, base, copy, empty, ecopy]) mkdirSync(d, { recursive: true });
let calls = 0, mode = "ok"; const out = {};
const server = http.createServer((req, res) => { let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => {
	calls++;
	if (mode === "fail") { res.writeHead(500, { "content-type": "application/json" }); return res.end('{"error":{"message":"boom"}}'); }
	if (mode === "hang") return; // never answer
	res.writeHead(200, { "content-type": "text/event-stream" });
	const chunk = (delta, fin = null) => res.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", model: "fake", choices: [{ index: 0, delta, finish_reason: fin }] })}\n\n`);
	chunk({ role: "assistant", content: `reply ${calls}` }); chunk({}, "stop"); res.end("data: [DONE]\n\n");
}); });
await new Promise((r) => server.listen(0, "127.0.0.1", r));
writeFileSync(path.join(agentDir, "models.json"), JSON.stringify({ providers: { internal: { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: "openai-completions", apiKey: "dummy", models: [{ id: "fake" }] } } }));
function rpc(args) {
	const p = spawn(process.execPath, [cli, "--mode", "rpc", "--model", "internal/fake", "--tools", "read,grep,find,ls", "--no-approve", ...args], { cwd: root, stdio: ["pipe", "pipe", "pipe"],
		env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, USERPROFILE: process.env.USERPROFILE, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1", PI_TELEMETRY: "0" } });
	let buf = "", err = ""; const waiters = [], events = [];
	p.stderr.on("data", (d) => (err += d));
	p.stdout.on("data", (d) => { buf += d; let nl; while ((nl = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, nl); buf = buf.slice(nl + 1); let m; try { m = JSON.parse(line); } catch { continue; } if (!m.id) events.push(m.type + (m.type === "message_end" ? ":" + JSON.stringify(m.message?.stopReason ?? m.message?.errorMessage ?? "") : "")); for (const w of [...waiters]) if (w.test(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); } } });
	const wait = (test, ms = 25000) => new Promise((resolve, reject) => { waiters.push({ test, resolve }); setTimeout(() => reject(new Error("timeout " + err.slice(0, 300))), ms); });
	let n = 0; const cmd = (c) => { const id = "c" + ++n; p.stdin.write(JSON.stringify({ ...c, id }) + "\n"); return wait((m) => m.id === id); };
	const prompt = async (message) => { const s = wait((m) => m.type === "agent_settled"); const r = await cmd({ type: "prompt", message }); if (r.success) await s; return r; };
	const stop = () => new Promise((r) => { p.on("exit", r); p.stdin.end(); setTimeout(() => p.kill(), 5000); });
	const count = async () => (await cmd({ type: "get_state" })).data.messageCount;
	return { p, cmd, prompt, stop, count, events, wait, err: () => err };
}
const baseArgs = ["--session-dir", base, "--session-id", "lot-1"];
let a = rpc(baseArgs); await a.prompt("one"); await a.prompt("two"); out.baseCount = await a.count(); await a.stop();
// 3. resume
a = rpc(baseArgs); out.resumeCount = await a.count(); out.resumeStderr = a.err().slice(0, 200); await a.prompt("three"); out.afterResumeCount = await a.count(); await a.stop();
out.baseFiles = readdirSync(base).length;
// 3b. kill mid-run then resume
mode = "hang"; a = rpc(baseArgs); a.cmd({ type: "prompt", message: "hang" }).catch(() => {}); await new Promise((r) => setTimeout(r, 1500)); a.p.kill(); await new Promise((r) => setTimeout(r, 500));
mode = "ok"; a = rpc(baseArgs); out.afterKillCount = await a.count(); await a.prompt("four"); out.afterKillPromptCount = await a.count();
// 4. model failure
mode = "fail"; const before = (await a.cmd({ type: "get_last_assistant_text" })).data; await a.prompt("will fail").catch((e) => (out.failErr = String(e)));
out.failEvents = [...new Set(a.events.slice(-14))]; out.lastTextBefore = before; out.lastTextAfterFail = (await a.cmd({ type: "get_last_assistant_text" })).data; mode = "ok"; await a.stop();
const baseFile = path.join(base, readdirSync(base)[0]);
// 2. fork without prompt
let b = rpc(["--fork", baseFile, "--session-dir", copy]); const fs = (await b.cmd({ type: "get_state" })).data; out.forkCount = fs.messageCount; await b.stop();
out.copyFilesAfterForkNoPrompt = readdirSync(copy);
// 1. reopen copy: by custom id, by pi id, by file
const copyFile = readdirSync(copy)[0] && path.join(copy, readdirSync(copy)[0]);
b = rpc(["--session-dir", copy, "--session-id", "my-copy-id"]); out.reopenByCustomId = await b.count(); await b.stop();
b = rpc(["--session-dir", copy, "--session-id", fs.sessionId]); out.reopenByPiId = await b.count(); await b.stop();
if (copyFile) { b = rpc(["--session-dir", copy, "--session", copyFile]); out.reopenByFile = await b.count(); await b.stop(); }
out.copyFilesEnd = readdirSync(copy).length;
// 1b. fork with explicit session id
const c2 = path.join(root, "sd3/copy2"); mkdirSync(c2);
b = rpc(["--fork", baseFile, "--session-dir", c2, "--session-id", "copy-xyz"]); const st2 = (await b.cmd({ type: "get_state" }).catch((e) => ({ data: { err: String(e) } }))).data; out.forkWithId = { id: st2.sessionId, count: st2.messageCount, err: st2.err }; await b.stop(); out.copy2Files = readdirSync(c2);
// 10. empty source
let e = rpc(["--session-dir", empty, "--session-id", "e1"]); await e.count(); await e.stop(); out.emptyFiles = readdirSync(empty);
console.log(JSON.stringify(out, null, 1)); server.close(); process.exit(0);
