// Runs every service on one machine from one settings file. Called by start.sh / start.bat.
// usage: node tools/single-node.mjs [settings file, default single-node.env]
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { cpSync, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { paths } from "../src/shared/paths.ts";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const file = path.resolve(repo, process.argv[2] ?? "single-node.env");
class Fail extends Error {} // a setting that cannot be used: ends a first start, but only fails a restart (which is then rolled back)
const die = (msg) => { throw new Fail(msg); };
const DEFAULT_NFS = process.platform === "win32" ? "C:/nfs" : "data/nfs";

if (!existsSync(file)) {
  // The new file names the default NFS_ROOT, so it is visible and editable.
  const example = readFileSync(path.join(repo, "single-node.env.example"), "utf8").replace(/^NFS_ROOT=\s*$/m, `NFS_ROOT=${DEFAULT_NFS}`);
  writeFileSync(file, example, { mode: 0o600 });
  console.log(`[start] created ${file} (edit it to add the model or messenger)`);
}

// Everything that depends on the settings file, so a restart can read the file again. A bad setting throws Fail.
function load() {
  // One read per attempt: these bytes are parsed, hashed, kept as lastGood once proven and written to .rejected on a rollback.
  tried = undefined;
  tried = readFileSync(file);
  // A BOM (Notepad) would hide the first key, so strip it before parsing.
  let text = tried.toString("utf8").replace(/^﻿/, "");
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
    tried = Buffer.from(text);
    cfg = parseEnv(text);
    console.log(`[start] wrote new ${empty.join(" / ")} to ${file}`);
  }
  // The gateway is told which file it runs from and what that file held once the secrets were filled in.
  const hash = createHash("sha256").update(tried).digest("hex");

  const abs = (p) => path.resolve(repo, p);
  const port = (key, def) => {
    const n = Number(cfg[key] || def);
    if (!Number.isInteger(n) || n < 1 || n > 65535) die(`${key} must be a port number, got "${cfg[key]}"`);
    return String(n);
  };
  const nfs = abs(cfg.NFS_ROOT || DEFAULT_NFS), logs = abs(cfg.LOG_ROOT || "data/lot-logs"), runLogs = abs(cfg.RUN_LOG_DIR || "data/run-logs");
  const gwPort = port("GATEWAY_PORT", 8080), agentPort = port("AGENT_PORT", 8081), bridgePort = port("BRIDGE_PORT", 8083);
  for (const d of ["runtime/pi", "profiles", "sessions", "servers", "auth", "lots", "bridge", "schedules", "profile-tests", "session-groups", "extension-library"]) mkdirSync(path.join(nfs, "agent", d), { recursive: true });
  // A Pi copy cut short (the desktop app closed during its first start) leaves <version>.tmp-<pid>. Another runner on this NFS_ROOT
  // may be copying right now, so only the folder of a pid that is no longer running goes.
  // shortcut: the pid is checked on this host only; runners on two hosts sharing one NFS_ROOT would need the host in the folder name.
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
  const piRoot = path.join(nfs, "agent", "runtime", "pi");
  for (const n of readdirSync(piRoot)) {
    const pid = Number(/\.tmp-(\d+)$/.exec(n)?.[1]);
    if (pid && !alive(pid)) { rmSync(path.join(piRoot, n), { recursive: true, force: true }); console.log(`[start] removed ${n} left by an interrupted Pi copy`); }
  }
  // Seed NFS_ROOT/agent/runtime/pi/<version> from tools/pi-runtime (npm run setup:pi) when that version is missing.
  const PI_PKG = "node_modules/@earendil-works/pi-coding-agent";
  const PI_CLI = `${PI_PKG}/dist/bundle/cli.js`;
  const piSrc = process.env.SINGLE_NODE_PI_SRC || path.join(repo, "tools", "pi-runtime"); // test seam: tests point it at a small fake
  let piVersion = ""; // set once that version is installed under NFS_ROOT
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
    if (existsSync(path.join(dest, PI_CLI))) piVersion = version;
  } else console.log("[start] tools/pi-runtime is not installed: Pi is not seeded into NFS_ROOT (install it with: npm run setup:pi)");
  // First start only: a read-only "default" profile (and "free" with ALLOW_FREE_PROFILES=1), shaped like the admin screen's new profile
  // (src/gateway/admin.ts; test/tools/single-node.test.ts loads them through loadProfile). The marker keeps deleted ones from coming back.
  // "internal/unset" names no model: the admin registers a model server, then picks one on the profile's model screen.
  function seedProfiles(version) {
    const agent = path.join(nfs, "agent"), marker = path.join(agent, ".default-profiles"), root = path.join(agent, "profiles");
    const has = readdirSync(root, { withFileTypes: true }).some((e) => e.isDirectory() && existsSync(path.join(root, e.name, "profile.json")));
    if (existsSync(marker)) return;
    if (!has) {
      const [major, minor] = version.split(".").map(Number);
      const v15 = major > 1 || (major === 1 && minor >= 5);
      const base = { agent: "pi", runtimeVersion: version, model: "internal/unset", tools: ["read", "grep", "find", "ls"], isolation: "account", allowShellWithoutContainer: false, ...(v15 ? { piContextFiles: false, piMcp: false, piExtensions: false } : {}) };
      const made = [];
      for (const [name, extra] of [["default", {}], ...(cfg.ALLOW_FREE_PROFILES === "1" ? [["free", { free: true }]] : [])]) {
        const dir = path.join(root, name);
        mkdirSync(path.join(dir, "agent"), { recursive: true }); // a folder left by a crash has no profile.json and is not listed, so it is reused
        writeFileSync(path.join(dir, "agent", "SYSTEM.md"), "");
        writeFileSync(path.join(dir, "profile.json.tmp"), JSON.stringify({ ...base, ...extra }, null, 2));
        renameSync(path.join(dir, "profile.json.tmp"), path.join(dir, "profile.json")); // last: the profile is listed only once it is complete
        made.push(name);
      }
      console.log(`[start] created profile ${made.join(" and ")} (model internal/unset: register a model server in the admin screen, then pick a model for each)`);
    }
    writeFileSync(marker, "");
  }
  // shortcut: a crash between the two profile.json renames leaves only "default"; add "free" by hand (admin screen) in that rare case.
  if (piVersion) seedProfiles(piVersion);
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
    { name: "agent-server", script: "src/agent-server/main.ts", env: { PORT: agentPort, ADVERTISE_ADDR: `127.0.0.1:${agentPort}`, DRAIN_SEC: base.DRAIN_SEC || "10" }, // inside STOP_WAIT_MS
      serverFile: paths(nfs, logs).serverFile(`127.0.0.1:${agentPort}`) },
    // With the bridge running, schedules send their answers through it (its /internal/send takes BRIDGE_SEND_TOKEN, held by these two only).
    // ipc: the gateway asks for a restart with process.send("restart-settings") when an admin saves settings.
    { name: "gateway", script: "src/gateway/main.ts", ipc: true, env: { PORT: gwPort, SETTINGS_FILE: file, SETTINGS_HASH: hash, BRIDGE_SEND_TOKEN: sendToken, ...(cfg.BRIDGE_KEY && !cfg.BRIDGE_URL ? { BRIDGE_URL: `http://127.0.0.1:${bridgePort}` } : {}) } },
    cfg.BRIDGE_KEY ? { name: "messenger-bridge", script: "src/messenger-bridge/main.ts", env: { PORT: bridgePort, GATEWAY_URL: `http://127.0.0.1:${gwPort}`, BRIDGE_SEND_TOKEN: sendToken } } : null,
  ].filter(Boolean);
  if (!hasWiki) console.log(`[start] log-structurer not started (profile "${wikiProfile}" not found under NFS_ROOT/agent/profiles; create it, then restart)`);
  if (!cfg.BRIDGE_KEY) console.log("[start] messenger-bridge not started (BRIDGE_KEY is empty)");
  console.log(`[start] settings hash ${hash.slice(0, 12)}`);
  return { base, services, runLogs, nfs };
}

const QUICK_EXIT_MS = 5000, RESTART_MS = 5000, STOP_WAIT_MS = 15000;
let stopping = false;
let downing = false; // services are being taken down on purpose (a stop, or a restart that has not started them again yet)
// "first": a hand-started run; "restart": started again on a request, not yet proven; "retry": started again on the old settings
// after a rollback; "running": every service has stayed up QUICK_EXIT_MS.
let phase = "first", generation = 0; // generation: a pending auto-restart or proof timer of an earlier start does nothing
let cur, lastGood; // cur: what load() returned; lastGood: the exact bytes of the last settings file that started (Buffer)
let tried; // the bytes the latest start attempt read (Buffer); undefined when it could not read the file
const running = new Map(); // name -> child

function run(s) {
  const log = createWriteStream(path.join(cur.runLogs, `${s.name}.log`), { flags: "a" });
  const child = spawn(process.execPath, [path.join(repo, s.script)], { cwd: repo, env: { ...cur.base, ...s.env }, stdio: ["ignore", "pipe", "pipe", ...(s.ipc ? ["ipc"] : [])] });
  const started = Date.now(), gen = generation;
  running.set(s.name, child);
  if (s.ipc) child.on("message", (m) => { if (m === "restart-settings") restartAll(); });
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
    if (stopping || downing) return s.serverFile && dropServerFile(s.serverFile, child.pid);
    if (Date.now() - started < QUICK_EXIT_MS) {
      console.error(`[start] ${s.name} exited at startup (code ${code ?? signal})${phase === "restart" ? "" : "; fix the setting above and run again"}`);
      return phase === "restart" ? rollBack() : stop(1);
    }
    console.error(`[start] ${s.name} exited (code ${code ?? signal}); restarting in ${RESTART_MS / 1000}s`);
    setTimeout(() => { if (!stopping && gen === generation) run(s); }, RESTART_MS);
  });
}

// Windows ends a service at once, so the agent server never deletes its own server file, and the next start would wait 20 s
// in assertNoTwin (src/agent-server/session-manager.ts). The process that wrote it is gone; a twin's file names another pid.
function dropServerFile(file, pid) {
  try { const f = JSON.parse(readFileSync(file, "utf8")); if (f.pid === pid && f.host === hostname()) rmSync(file, { force: true }); } catch {} // already gone (Linux: the server removed it)
}

// Takes every service down and resolves once they are gone; the caller starts them again or exits.
function down() {
  downing = true;
  generation++;
  // On Windows kill() always ends the process at once; Pi children then exit by themselves.
  for (const c of running.values()) c.kill("SIGTERM");
  return new Promise((resolve) => {
    const force = setTimeout(() => { for (const c of running.values()) c.kill("SIGKILL"); }, STOP_WAIT_MS);
    const done = () => { if (running.size === 0) { clearTimeout(force); resolve(); } };
    for (const c of running.values()) c.on("exit", done);
    done();
  });
}

function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  console.log("[start] stopping all services");
  down().then(() => process.exit(code));
}

// Reads the settings file and starts every service. Throws when a setting cannot be used.
function begin(next) {
  phase = next;
  cur = load();
  downing = false;
  const gen = ++generation, bytes = tried;
  // Agent server first, so the gateway finds it on its first request.
  for (const s of cur.services) run(s);
  // A settings file is good once every service has stayed up past the quick-exit window (a quick exit is a bad setting).
  setTimeout(() => {
    if (stopping || downing || gen !== generation) return;
    lastGood = bytes;
    if (phase === "restart") rmSync(`${file}.rolledback`, { force: true });
    phase = "running";
  }, QUICK_EXIT_MS);
  console.log(`[start] open ${cur.base.PUBLIC_URL}  (first login: admin / pass00, then change the password)`);
  console.log(`[start] NFS_ROOT: ${cur.nfs}   logs: ${cur.runLogs}   stop: Ctrl+C`);
}

// A request while services are being taken down or started again, or before the last start has been proven, is ignored:
// a failed start then would have no good file to go back to.
async function restartAll() {
  if (stopping || downing) return;
  if (phase !== "running") return console.log("[start] restart request ignored: a start is still being checked");
  console.log("[start] restarting all services (settings changed)");
  await down();
  if (stopping) return;
  try { begin("restart"); } catch (e) { console.error(`[start] ${e.message}`); rollBack(); }
}

// The saved settings did not start: keep the bytes that were tried as .rejected (none when the file could not be read),
// put the last good file back and start once more.
async function rollBack() {
  phase = "retry"; // a quick exit from here on ends the run
  const rejected = tried;
  await down();
  if (stopping) return;
  if (!lastGood) { console.error("[start] no earlier settings to go back to"); return stop(1); }
  try {
    if (rejected) writeFileSync(`${file}.rejected`, rejected, { mode: 0o600 });
    writeFileSync(file, lastGood);
    writeFileSync(`${file}.rolledback`, JSON.stringify({ at: new Date().toISOString() }));
  } catch (e) { console.error(`[start] could not go back to the earlier settings: ${e.message}`); return stop(1); }
  console.log(`[start] settings rolled back: the saved settings did not start (${rejected ? `kept as ${file}.rejected` : "the file could not be read"})`);
  try { begin("retry"); } catch (e) { console.error(`[start] ${e.message}`); stop(1); }
}

process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));
process.on("message", (m) => { if (m === "stop") stop(0); else if (m === "restart-settings") restartAll(); }); // test seam: a portable stop and restart
process.on("disconnect", () => stop(0)); // the parent (the desktop app) is gone: only fires when started with an IPC channel, never from start.bat

try { begin("first"); } catch (e) {
  if (!(e instanceof Fail)) throw e;
  console.error(`[start] ${e.message}`);
  process.exit(1);
}
