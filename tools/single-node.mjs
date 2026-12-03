// Runs every service on one machine from one settings file. Called by start.sh / start.bat.
// usage: node tools/single-node.mjs [settings file, default single-node.env]
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const file = path.resolve(repo, process.argv[2] ?? "single-node.env");
const die = (msg) => { console.error(`[start] ${msg}`); process.exit(1); };
const DEFAULT_NFS = process.platform === "win32" ? "C:/nfs" : "data/nfs";

if (!existsSync(file)) {
  // The new file names the default NFS_ROOT, so it is visible and editable.
  const example = readFileSync(path.join(repo, "single-node.env.example"), "utf8").replace(/^NFS_ROOT=\s*$/m, `NFS_ROOT=${DEFAULT_NFS}`);
  writeFileSync(file, example, { mode: 0o600 });
  console.log(`[start] created ${file} (edit it to add the model or messenger)`);
}
// A BOM (Notepad) would hide the first key, so strip it before parsing.
let text = readFileSync(file, "utf8").replace(/^﻿/, "");
const fill = (key) => {
  const value = randomBytes(32).toString("base64url");
  const re = new RegExp(`^${key}=\\s*$`, "m");
  text = re.test(text) ? text.replace(re, `${key}=${value}`) : `${text.replace(/\n?$/, "\n")}${key}=${value}\n`;
};
let cfg = parseEnv(text);
const empty = ["INTERNAL_TOKEN", "COOKIE_SECRET", "BRIDGE_SEND_TOKEN"].filter((k) => !cfg[k]);
if (empty.length) {
  empty.forEach(fill);
  writeFileSync(file, text, { mode: 0o600 });
  cfg = parseEnv(text);
  console.log(`[start] wrote new ${empty.join(" / ")} to ${file}`);
}

const abs = (p) => path.resolve(repo, p);
const port = (key, def) => {
  const n = Number(cfg[key] || def);
  if (!Number.isInteger(n) || n < 1 || n > 65535) die(`${key} must be a port number, got "${cfg[key]}"`);
  return String(n);
};
const nfs = abs(cfg.NFS_ROOT || DEFAULT_NFS), logs = abs(cfg.LOG_ROOT || "data/lot-logs"), runLogs = abs(cfg.RUN_LOG_DIR || "data/run-logs");
const gwPort = port("GATEWAY_PORT", 8080), agentPort = port("AGENT_PORT", 8081), bridgePort = port("BRIDGE_PORT", 8083);
for (const d of ["runtime/pi", "profiles", "sessions", "servers", "auth", "lots", "bridge", "schedules", "session-groups"]) mkdirSync(path.join(nfs, "agent", d), { recursive: true });
// Seed NFS_ROOT/agent/runtime/pi/<version> from tools/pi-runtime (npm run setup:pi) when that version is missing.
const PI_PKG = "node_modules/@earendil-works/pi-coding-agent";
const PI_CLI = `${PI_PKG}/dist/bundle/cli.js`;
const piSrc = process.env.SINGLE_NODE_PI_SRC || path.join(repo, "tools", "pi-runtime"); // test seam: tests point it at a small fake
if (existsSync(path.join(piSrc, PI_CLI))) {
  const version = JSON.parse(readFileSync(path.join(piSrc, PI_PKG, "package.json"), "utf8")).version;
  const dest = path.join(nfs, "agent", "runtime", "pi", version);
  // A folder without cli.js may be someone's manual install, so it is left alone.
  if (existsSync(dest)) { if (!existsSync(path.join(dest, PI_CLI))) console.log(`[start] ${dest} has no ${PI_CLI}: Pi ${version} is not seeded (remove the folder or finish that install)`); }
  else {
    // Copy beside the target and rename, so an interrupted copy never looks installed.
    const tmp = `${dest}.tmp-${process.pid}`;
    cpSync(piSrc, tmp, { recursive: true });
    renameSync(tmp, dest);
    console.log(`[start] installed Pi ${version} to ${dest}`);
  }
} else console.log("[start] tools/pi-runtime is not installed: Pi is not seeded into NFS_ROOT (install it with: npm run setup:pi)");
mkdirSync(logs, { recursive: true });
mkdirSync(runLogs, { recursive: true });
if (!existsSync(path.join(repo, "web", "dist", "index.html"))) console.log("[start] web/dist is missing: the gateway serves the API only (build it with: npm run build:web)");

// Settings shared by all services; each service then gets its own PORT.
const publicUrl = cfg.PUBLIC_URL || `http://localhost:${gwPort}`;
// The gateway refuses Secure cookies on an http PUBLIC_URL, so the default follows the scheme.
// Relative values are taken from the repository folder like the other paths; the services require absolute ones.
const wikiRoots = Object.fromEntries(["LOT_WIKI_ROOT", "LIBRARY_WIKI_ROOT"].filter((k) => cfg[k]).map((k) => [k, abs(cfg[k])]));
// shortcut: base hands every service every setting, secrets included (INTERNAL_TOKEN, COOKIE_SECRET, BRIDGE_KEY, the messenger and
// model secrets); only BRIDGE_SEND_TOKEN is kept to the two services that use it. Give each service its own list if that matters.
const { BRIDGE_SEND_TOKEN: sendToken, ...shared } = { ...process.env, ...cfg };
const base = { ...shared, ...wikiRoots, NFS_ROOT: nfs, LOG_ROOT: logs, PUBLIC_URL: publicUrl, COOKIE_SECURE: cfg.COOKIE_SECURE || String(publicUrl.split(",").every((u) => u.trim().startsWith("https:"))) };
// The log structurer runs the wiki agent on the WIKI_PROFILE profile; without that profile it is not started.
const wikiProfile = cfg.WIKI_PROFILE || "lot-wiki";
const hasWiki = existsSync(path.join(nfs, "agent", "profiles", wikiProfile, "profile.json"));
const services = [
  hasWiki ? { name: "log-structurer", script: "src/log-structurer/main.ts", env: { WIKI_PROFILE: wikiProfile } } : null,
  { name: "agent-server", script: "src/agent-server/main.ts", env: { PORT: agentPort, ADVERTISE_ADDR: `127.0.0.1:${agentPort}`, DRAIN_SEC: base.DRAIN_SEC || "10" } }, // inside STOP_WAIT_MS
  // With the bridge running, schedules send their answers through it (its /internal/send takes BRIDGE_SEND_TOKEN, held by these two only).
  { name: "gateway", script: "src/gateway/main.ts", env: { PORT: gwPort, BRIDGE_SEND_TOKEN: sendToken, ...(cfg.BRIDGE_KEY && !cfg.BRIDGE_URL ? { BRIDGE_URL: `http://127.0.0.1:${bridgePort}` } : {}) } },
  cfg.BRIDGE_KEY ? { name: "messenger-bridge", script: "src/messenger-bridge/main.ts", env: { PORT: bridgePort, GATEWAY_URL: `http://127.0.0.1:${gwPort}`, BRIDGE_SEND_TOKEN: sendToken } } : null,
].filter(Boolean);
if (!hasWiki) console.log(`[start] log-structurer not started (profile "${wikiProfile}" not found under NFS_ROOT/agent/profiles; create it, then restart)`);
if (!cfg.BRIDGE_KEY) console.log("[start] messenger-bridge not started (BRIDGE_KEY is empty)");

const QUICK_EXIT_MS = 5000, RESTART_MS = 5000, STOP_WAIT_MS = 15000;
let stopping = false;
const running = new Map(); // name -> child

function run(s) {
  const log = createWriteStream(path.join(runLogs, `${s.name}.log`), { flags: "a" });
  const child = spawn(process.execPath, [path.join(repo, s.script)], { cwd: repo, env: { ...base, ...s.env }, stdio: ["ignore", "pipe", "pipe"] });
  const started = Date.now();
  running.set(s.name, child);
  for (const stream of [child.stdout, child.stderr]) {
    let rest = "";
    stream.setEncoding("utf8").on("data", (chunk) => {
      log.write(chunk);
      const lines = (rest + chunk).split("\n");
      rest = lines.pop();
      for (const l of lines) console.log(`[${s.name}] ${l}`);
    });
  }
  child.on("exit", (code, signal) => {
    running.delete(s.name);
    log.end();
    if (stopping) return;
    if (Date.now() - started < QUICK_EXIT_MS) {
      console.error(`[start] ${s.name} exited at startup (code ${code ?? signal}); fix the setting above and run again`);
      return stop(1);
    }
    console.error(`[start] ${s.name} exited (code ${code ?? signal}); restarting in ${RESTART_MS / 1000}s`);
    setTimeout(() => { if (!stopping) run(s); }, RESTART_MS);
  });
}

function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  console.log("[start] stopping all services");
  // On Windows kill() always ends the process at once; Pi children then exit by themselves.
  for (const c of running.values()) c.kill("SIGTERM");
  const force = setTimeout(() => { for (const c of running.values()) c.kill("SIGKILL"); }, STOP_WAIT_MS);
  const done = () => { if (running.size === 0) { clearTimeout(force); process.exit(code); } };
  for (const c of running.values()) c.on("exit", done);
  done();
}
process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));
process.on("message", (m) => { if (m === "stop") stop(0); }); // test seam: a portable stop

// Agent server first, so the gateway finds it on its first request.
for (const s of services) run(s);
console.log(`[start] open ${base.PUBLIC_URL}  (first login: admin / pass00, then change the password)`);
console.log(`[start] NFS_ROOT: ${nfs}   logs: ${runLogs}   stop: Ctrl+C`);
