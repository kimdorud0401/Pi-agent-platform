import { installCrashHandlers } from "../shared/crash-handlers.ts";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { parseExtraRoots, scriptRootPath } from "../shared/extra-paths.ts";
import { listenHost } from "../shared/listen-host.ts";
import { paths } from "../shared/paths.ts";
import { checkWikiRoots } from "../shared/wiki-roots.ts";
import os, { hostname } from "node:os";
import { pruneAudit } from "./audit.ts";
import { buildGateway, sourceForbidden, validSubject } from "./http.ts";
import type { GatewayConfig } from "./http.ts";
import { requestRestart } from "./settings.ts";
import { KeyStore } from "./keys.ts";
import { parseRegistry } from "../shared/registry-url.ts";
import { seedDefaultSkills } from "./skills.ts";
import { DEFAULT_ADMIN, UserStore } from "./users.ts";

const env = process.env;
installCrashHandlers("gateway");
const die = (msg: string): never => {
  console.error(msg);
  process.exit(1);
};
const need = (names: string[]) => {
  const missing = names.filter((k) => !env[k]);
  if (missing.length) die(`missing required environment variables: ${missing.join(", ")}`);
};
// With COOKIE_SECRET the key is also stored encrypted so admins can view it; changing the secret makes old ones unviewable (they still work).
const keyStore = () => new KeyStore(path.join(paths(env.NFS_ROOT!, env.LOG_ROOT ?? "").authDir, "keys.json"), env.COOKIE_SECRET || undefined);

if (process.argv[2] === "issue-key") {
  need(["NFS_ROOT"]);
  const usage = "usage: issue-key --subject <name> --profiles a,b [--admin]";
  let values!: { subject?: string; profiles?: string; admin?: boolean };
  try { values = parseArgs({ args: process.argv.slice(3), options: { subject: { type: "string" }, profiles: { type: "string" }, admin: { type: "boolean" } }, strict: true }).values; } catch { die(usage); }
  if (values.subject !== undefined && !validSubject(values.subject)) die("invalid subject: 1..128 characters, no control characters");
  if (!values.subject || values.profiles === undefined) die(usage);
  const { key } = await keyStore().issue({
    subject: values.subject!, profiles: values.profiles!.split(",").map((s) => s.trim()).filter(Boolean),
    admin: values.admin ?? false,
  });
  console.log(key); // stored as a hash, plus encrypted when COOKIE_SECRET is set
  process.exit(0);
}

need(["NFS_ROOT", "LOG_ROOT", "INTERNAL_TOKEN"]);
try { for (const w of checkWikiRoots(env.NFS_ROOT!, env.LOG_ROOT!)) console.error(w); } catch (e) { die((e as Error).message); }
// Library sources overlapping the agent servers' script root are refused; the folder lives on their hosts, so only its form is checked here.
let scriptRoot = "";
try { scriptRoot = scriptRootPath(env.SCRIPT_ROOT, env.NFS_ROOT!); } catch (e) { die((e as Error).message); }
// The source view of wiki-less categories: on only with LIBRARY_SOURCE_VIEW=true and LIBRARY_ROOTS. The single node feeds one
// settings file to every service, so LIBRARY_ROOTS alone (set for the sessions) must not turn it on; off, it is not even read.
// Checked like the agent server's, with the script root and the run folders (copies of model keys) kept out too. The agent
// server's default run folder (<tmp>/agent-run-<its port>) is not known here; its marker file keeps it out (source.ts inRunDir).
const sourceView = env.LIBRARY_SOURCE_VIEW === "true";
const runDirs = [env.LOCAL_RUN_DIR, env.WIKI_RUN_DIR, path.join(os.tmpdir(), "lot-wiki-run")].filter((d): d is string => !!d).map((d) => path.resolve(d));
let libraryRoots: string[] = [];
if (sourceView) try { libraryRoots = parseExtraRoots(env.LIBRARY_ROOTS, sourceForbidden(env.NFS_ROOT!, env.LOG_ROOT!, scriptRoot, runDirs), "LIBRARY_ROOTS"); } catch (e) { die((e as Error).message); }
let host = "";
try { host = listenHost(env); } catch (e) { die((e as Error).message); }
const port = Number(env.PORT ?? 8080);
if (!Number.isInteger(port) || port < 1 || port > 65535) die(`invalid PORT: ${env.PORT}`);
const sessionHours = Number(env.SESSION_HOURS ?? 8);
if (!(sessionHours > 0)) die(`invalid SESSION_HOURS: ${env.SESSION_HOURS}`);
let login: GatewayConfig["login"];
if (env.COOKIE_SECRET) {
  if (Buffer.byteLength(env.COOKIE_SECRET) < 32) die("COOKIE_SECRET must be at least 32 bytes");
  const publicUrl = env.PUBLIC_URL ?? die("PUBLIC_URL is required when COOKIE_SECRET is set");
  const urls = publicUrl.split(",").map((s) => s.trim()).filter(Boolean); // several addresses: comma-separated
  if (!urls.length) die("PUBLIC_URL is empty");
  for (const u of urls) try { if (!/^https?:$/.test(new URL(u).protocol)) throw 0; } catch { die(`invalid PUBLIC_URL (need http:// or https://): ${u}`); }
  const secure = env.COOKIE_SECURE !== "false";
  // Browsers drop a Secure cookie on a non-localhost http page, so login would loop with no error shown.
  if (secure && urls.some((u) => new URL(u).protocol === "http:")) die(`PUBLIC_URL is http:// but cookies are Secure: use an https PUBLIC_URL, or set COOKIE_SECURE=false for local development only (${publicUrl})`);
  login = { secret: env.COOKIE_SECRET, publicUrl, ttlMs: sessionHours * 3_600_000, secure, keyLogin: env.KEY_LOGIN !== "false" };
}
const bridgeUrl = env.BRIDGE_URL?.trim() || undefined, bridgeSendToken = env.BRIDGE_SEND_TOKEN || undefined;
// Not echoed: an internal host and port. /internal/send is added to the URL, so it may not carry a path, query or fragment.
if (bridgeUrl) {
  try { const u = new URL(bridgeUrl); if (!/^https?:$/.test(u.protocol) || u.pathname !== "/" || u.search || u.hash) throw 0; } catch { die("invalid BRIDGE_URL (need http:// or https:// with no path, query or fragment)"); }
  if (!bridgeSendToken) die("BRIDGE_SEND_TOKEN is required when BRIDGE_URL is set");
}
if (bridgeSendToken && Buffer.byteLength(bridgeSendToken) < 32) die("BRIDGE_SEND_TOKEN must be at least 32 bytes");
// The extension library's npm registry; checked here so a typo stops the start instead of every install.
const extensionRegistry = env.EXTENSION_NPM_REGISTRY?.trim() ? parseRegistry(env.EXTENSION_NPM_REGISTRY.trim()) ?? die("invalid EXTENSION_NPM_REGISTRY (need http:// or https:// without user, password, query or fragment)") : undefined;
const npmCliPath = env.NPM_CLI_PATH?.trim() || undefined;
const adminSubjects =(env.ADMIN_SUBJECTS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const users = new UserStore(path.join(paths(env.NFS_ROOT!, env.LOG_ROOT!).authDir, "users.json"), adminSubjects);
if (login && (await users.ensureDefaultAdmin())) console.error(`created default admin account "${DEFAULT_ADMIN.id}" with the default password; change it on the users page`);
const defaultWeb =path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "web", "dist");
if (env.WEB_DIR && !existsSync(path.join(env.WEB_DIR, "index.html"))) die(`WEB_DIR has no index.html: ${env.WEB_DIR}`);
const webDir = env.WEB_DIR ?? (existsSync(defaultWeb) ? defaultWeb : undefined);
// Set by the single-node runner (tools/single-node.mjs), which also takes the "restart-settings" message over the IPC channel it opened.
const settings = env.SETTINGS_FILE && env.SETTINGS_HASH && process.send ? { file: env.SETTINGS_FILE, hash: env.SETTINGS_HASH, restart: requestRestart } : undefined;
const app = buildGateway({ ...(settings ? { settings } : {}), nfsRoot: env.NFS_ROOT!, logRoot: env.LOG_ROOT!, internalToken: env.INTERNAL_TOKEN!, keys: keyStore(), users, scriptRoot, libraryRoots, runDirs, ...(env.CODE_REPOS_FILE ? { codeReposFile: env.CODE_REPOS_FILE } : {}), codeLocalRepos: env.CODE_LOCAL_REPOS === "true", mcpCommandServers: env.MCP_COMMAND_SERVERS === "true", ...(extensionRegistry ? { extensionRegistry } : {}), ...(npmCliPath ? { npmCliPath } : {}), ...(bridgeUrl ? { bridgeUrl, bridgeSendToken } : {}), ...(login ? { login } : {}), ...(webDir ? { webDir } : {}), instance: `${hostname()}-${port}`, logger: true });
await app.listen({ port, host });
// Not fatal (unlike the default admin, which login needs): a slow or read-only NFS only leaves the library without its defaults. Runs after listen so start is not delayed.
const defaultSkills = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "skills");
void seedDefaultSkills(paths(env.NFS_ROOT!, env.LOG_ROOT!), defaultSkills)
  .then((n) => { if (n) console.error(`added ${n} default skill(s) to the skill library`); })
  .catch((e) => console.error("default skills not added:", (e as Error).message));
const prune = () => { const p = paths(env.NFS_ROOT!, env.LOG_ROOT!); return Promise.all([pruneAudit(p.auditDir, Date.now()), pruneAudit(p.feedbackDir, Date.now(), 400)]); };
const pruneAll = () => prune().catch((e) => console.error("audit prune failed:", e));
void pruneAll();
setInterval(pruneAll, 24 * 3_600_000).unref();
let closing = false;
const shutdown = async () => {
  if (closing) process.exit(1); // second signal: stop waiting
  closing = true;
  try {
    await app.close();
  } catch (e) {
    console.error("close failed:", e);
  }
  process.exit(0);
};
// A failed stop must still end the process (the crash handlers would otherwise log the rejection and keep a half-stopped server).
const onSignal = () => void shutdown().catch((e) => { console.error("shutdown failed:", e); process.exit(1); });
process.on("SIGTERM", onSignal);
process.on("SIGINT", onSignal);
