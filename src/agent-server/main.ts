import { installCrashHandlers } from "../shared/crash-handlers.ts";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createCodeRepos, gitAvailable, parseCodeRepos } from "./code-repos.ts";
import { parseContainerEnv } from "./container.ts";
import { buildAgentServer } from "./http.ts";
import { piAdapter } from "./pi-adapter.ts";
import { createRelay } from "./subscription-relay.ts";
import { SessionManager } from "./session-manager.ts";
import { pruneUsage } from "./usage.ts";
import { scriptRootFrom } from "./scripts.ts";
import { extraForbidden, parseExtraRoots, parseRunPathRoots } from "../shared/extra-paths.ts";
import { checkWikiRoots } from "../shared/wiki-roots.ts";
import { createLibrary } from "../shared/library.ts";
import { paths } from "../shared/paths.ts";
import { listenHost } from "../shared/listen-host.ts";
import { intRange } from "../shared/settings-table.ts";

const env = process.env;
installCrashHandlers("agent-server");
const fail = (msg: string): never => { console.error(msg); process.exit(1); };
const missing = ["NFS_ROOT", "LOG_ROOT", "INTERNAL_TOKEN", "ADVERTISE_ADDR"].filter((k) => !env[k]);
if (missing.length) fail(`missing required environment variables: ${missing.join(", ")}`);
// A NaN cap would silently disable the limit, so bad numbers stop the server at startup.
const intEnv = (name: string, def: number, max = Number.MAX_SAFE_INTEGER, min = 1): number => {
  const raw = env[name];
  if (raw === undefined || raw === "") return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) fail(`${name} must be an integer between ${min} and ${max}, got "${raw}"`);
  return n;
};
// Range and default of an editable setting come from the settings table.
const editInt = (name: string): number => { const r = intRange(name); return intEnv(name, r.def, r.max, r.min); };
let host = "";
try { host = listenHost(env); } catch (e) { fail((e as Error).message); }
const maxActive = editInt("MAX_ACTIVE");
const port = intEnv("PORT", 8081, 65535);
// How long a stop waits for running answers; 0: stop at once. Keep the service manager's stop timeout above it.
const drainSec = editInt("DRAIN_SEC");
let container;
try { container = parseContainerEnv(env, env.ADVERTISE_ADDR!); } catch (e) { fail((e as Error).message); }
// LOCAL_RUN_DIR defaults per port: two servers on one host must not empty each other's folder.
const localRunDir = env.LOCAL_RUN_DIR ?? path.join(os.tmpdir(), `agent-run-${port}`);
try { for (const w of checkWikiRoots(env.NFS_ROOT!, env.LOG_ROOT!, [localRunDir])) console.error(w); } catch (e) { fail((e as Error).message); }
// SCRIPT_ROOT joins the private folders below, once it is known: its own check needs these roots first.
const forbidden = extraForbidden(env.NFS_ROOT!, env.LOG_ROOT!, localRunDir);
let extraPathRoots: string[] = [];
try { extraPathRoots = parseExtraRoots(env.EXTRA_PATH_ROOTS, forbidden); } catch (e) { fail((e as Error).message); }
// Library: categories of data read-only to chat sessions. Without LIBRARY_ROOTS no registered category is usable (roots: []),
// unless LIBRARY_ANY_SOURCE=true lets a source be any existing folder apart from the private ones (the desktop app).
const libraryAnySource = env.LIBRARY_ANY_SOURCE === "true";
let libraryRoots: string[] = [];
try { libraryRoots = parseExtraRoots(env.LIBRARY_ROOTS, forbidden, "LIBRARY_ROOTS"); } catch (e) { fail((e as Error).message); }
// Script bundles (run_script): a set SCRIPT_ROOT must be an existing absolute folder apart from every folder a session can reach.
let scriptRoot = "";
{
  const p = paths(env.NFS_ROOT!, env.LOG_ROOT!);
  try { scriptRoot = scriptRootFrom(env.SCRIPT_ROOT, env.NFS_ROOT!, [...extraPathRoots, ...libraryRoots, localRunDir, p.sessionsBase, p.profilesRoot, p.logRoot, p.lotsRoot, p.libraryRoot, p.codeRoot]); } catch (e) { fail((e as Error).message); }
}
// Run paths (profile pathDirs): their own range, apart from every folder a session can be given for writing (EXTRA_PATH_ROOTS, its own folders)
// and from the log structurer's run folder (copies of model keys), set or default, as the gateway lists them.
const wikiRunDirs = [env.WIKI_RUN_DIR, path.join(os.tmpdir(), "lot-wiki-run")].filter((d): d is string => !!d).map((d) => path.resolve(d));
let runPathRoots: string[] = [];
try { runPathRoots = parseRunPathRoots(env.RUN_PATH_ROOTS, [...forbidden, ...wikiRunDirs], [...extraPathRoots, ...libraryRoots, ...(scriptRoot ? [scriptRoot] : [])]); } catch (e) { fail((e as Error).message); }
const scriptTimeoutSec = editInt("SCRIPT_TIMEOUT_SEC");
const confirmWaitMin = editInt("CONFIRM_WAIT_MIN");
const library = createLibrary({ nfsRoot: env.NFS_ROOT!, logRoot: env.LOG_ROOT!, roots: libraryRoots, forbidden: [...forbidden, scriptRoot], scriptRoot, anySource: libraryAnySource, log: (m) => app.log.warn(m) });
// Code repositories: a set CODE_REPOS_FILE is read alone and, broken or without git, stops the server. Unset: the registry the admin
// screen writes (a missing file is an empty list); without git the server still starts with code reading off (health code "no-git").
let codeRepos;
let code: "file" | "registry" | "no-git";
const codeCfg = () => ({
  root: paths(env.NFS_ROOT!, env.LOG_ROOT!).codeRoot,
  fetchSec: editInt("CODE_FETCH_SEC"), keepDays: editInt("CODE_KEEP_DAYS"), timeoutSec: editInt("CODE_TIMEOUT_SEC"),
  now: Date.now, log: (m: string) => app.log.warn(m),
});
if (env.CODE_REPOS_FILE) {
  try { parseCodeRepos(readFileSync(env.CODE_REPOS_FILE, "utf8")); } catch (e) { fail(`CODE_REPOS_FILE: ${(e as Error).message.replace(/^CODE_REPOS_FILE: /, "")}`); }
  if (!(await gitAvailable())) fail("CODE_REPOS_FILE is set but git is not available");
  codeRepos = createCodeRepos({ file: env.CODE_REPOS_FILE, ...codeCfg() });
  code = "file";
} else if (await gitAvailable()) {
  codeRepos = createCodeRepos({ file: paths(env.NFS_ROOT!, env.LOG_ROOT!).codeReposFile, registry: { local: env.CODE_LOCAL_REPOS === "true" }, ...codeCfg() });
  code = "registry";
} else code = "no-git";
// Orchestration (delegate tool): off unless ALLOW_ORCHESTRATION=1; the numbers are read (and checked) only then.
const orchestration = env.ALLOW_ORCHESTRATION === "1"
  ? { maxParallel: editInt("ORCH_MAX_PARALLEL"), maxChildren: editInt("ORCH_MAX_CHILDREN"), taskTimeoutSec: editInt("ORCH_TASK_TIMEOUT_SEC") }
  : undefined;
const relay = createRelay({ log: (m) => app.log.warn(m) });
const manager = new SessionManager({ relay,
  nfsRoot: env.NFS_ROOT!, logRoot: env.LOG_ROOT!, serverId: env.ADVERTISE_ADDR!, addr: env.ADVERTISE_ADDR!, maxActive,
  localRunDir, extraPathRoots, runPathRoots, wikiRunDirs, scriptRoot, scriptTimeoutSec, confirmWaitMin, adapters: { pi: piAdapter },
  container, log: (m) => app.log.warn(m), ...(codeRepos ? { codeRepos } : {}), ...(code === "no-git" ? { codeNoGit: true } : {}), library, allowFreeProfiles: env.ALLOW_FREE_PROFILES === "1",
  ...(orchestration ? { orchestration } : {}),
});
// health says orchestration only where it works: without free profiles nothing delegates, so the gateway refuses the profile switch.
const app = buildAgentServer(manager, env.INTERNAL_TOKEN!, { relay, maxActive, logger: true, code, ...(orchestration && env.ALLOW_FREE_PROFILES === "1" ? { orchestration: true } : {}) });
if (code === "no-git") app.log.warn("code repositories are off: git is not available");
await manager.start();
await app.listen({ port, host });
codeRepos?.warm();
// Usage files are kept 400 days; only the agent account can delete them, so the agent server prunes (start + daily).
const prune = () => pruneUsage(paths(env.NFS_ROOT!, env.LOG_ROOT!).usageDir, Date.now()).catch((e) => app.log.warn(`usage prune failed: ${e?.message ?? e}`));
void prune();
setInterval(prune, 24 * 3_600_000).unref();
// Sessions idle longer than SESSION_RETENTION_DAYS are deleted (start + daily); unset: never.
const keepDays = editInt("SESSION_RETENTION_DAYS");
if (keepDays) {
  const pruneSess = () => manager.pruneSessions(keepDays).then((n) => { if (n) app.log.info(`removed ${n} sessions idle for over ${keepDays} days`); }, (e) => app.log.warn(`session prune failed: ${e?.message ?? e}`));
  void pruneSess();
  setInterval(pruneSess, 24 * 3_600_000).unref();
}
if (orchestration && env.ALLOW_FREE_PROFILES !== "1") app.log.warn("ALLOW_ORCHESTRATION=1 has no effect without ALLOW_FREE_PROFILES=1: only free profiles delegate");
if (container && "missing" in container) app.log.info(`container profiles disabled: missing ${container.missing.join(", ")}`);

let closing = false, draining = false;
let cutDrain!: () => void;
const cut = new Promise<void>((r) => { cutDrain = r; });
const shutdown = async () => {
  if (draining) { draining = false; return cutDrain(); } // second signal while draining: stop waiting for running answers
  if (closing) process.exit(1); // a further signal: give up waiting
  closing = true;
  if (drainSec) {
    draining = true;
    app.log.info(`draining: no new sessions, waiting up to ${drainSec}s for running answers`);
    const clean = await manager.drain(drainSec * 1000, cut);
    draining = false;
    app.log.info(clean ? "drained" : "drain ended with answers still running: they are stopped now");
  }
  // close() refuses new requests but waits for running ones; stopping the manager ends those runs so close can finish.
  const closed = app.close();
  await manager.stop();
  await closed;
  await relay.close();
  process.exit(0);
};
// A failed stop must still end the process (the crash handlers would otherwise log the rejection and keep a half-stopped server).
const onSignal = () => void shutdown().catch((e) => { console.error("shutdown failed:", e); process.exit(1); });
process.on("SIGTERM", onSignal);
process.on("SIGINT", onSignal);
