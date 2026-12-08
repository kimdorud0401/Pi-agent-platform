import { installCrashHandlers } from "../shared/crash-handlers.ts";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { assertLogRootSeparate } from "../agent-server/session-manager.ts";
import { extraForbidden, inside, overlapsReal, parseExtraRoots, resolveReal, scriptRootPath } from "../shared/extra-paths.ts";
import { checkWikiRoots } from "../shared/wiki-roots.ts";
import { createLibrary, type Category } from "../shared/library.ts";
import { paths } from "../shared/paths.ts";
import { intRange } from "../shared/settings-table.ts";
import { encodingName, isUtf16 } from "./decode.ts";
import { createLibraryRunner } from "./library-runner.ts";
import { Structurer } from "./service.ts";
import { createWiki, loadWikiProfile, piCliPath, prepareRunDir } from "./wiki.ts";

const env = process.env;
installCrashHandlers("log-structurer");
const fail = (msg: string): never => { console.error(msg); process.exit(1); };
const missing = ["NFS_ROOT", "LOG_ROOT"].filter((k) => !env[k]);
if (missing.length) fail(`missing required environment variables: ${missing.join(", ")}`);
const intEnv = (name: string, def: number, max = Number.MAX_SAFE_INTEGER): number => {
  const raw = env[name];
  if (raw === undefined || raw === "") return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > max) fail(`${name} must be an integer between 1 and ${max}, got "${raw}"`);
  return n;
};
const log = (o: Record<string, unknown>) => console.log(JSON.stringify({ time: new Date().toISOString(), ...o }));
// Candidates in order, LOG_ENCODING first. UTF-16 is found by BOM or NUL bytes, never listed.
const encodings: string[] = [];
for (const raw of [env.LOG_ENCODING ?? "", ...(env.LOG_ENCODINGS || "utf-8,euc-kr").split(",")]) {
  if (!raw.trim()) continue;
  let e = "";
  try { e = encodingName(raw); } catch { fail(`LOG_ENCODINGS/LOG_ENCODING: not a supported encoding: "${raw}"`); }
  if (isUtf16(e)) fail(`LOG_ENCODINGS/LOG_ENCODING: "${raw}" is detected by BOM or NUL bytes; do not list it`);
  if (!encodings.includes(e)) encodings.push(e);
}
// Range and default of an editable setting come from the settings table (min stays 1 here; RANGE_BYTES has its own check below).
const editInt = (name: string): number => { const r = intRange(name); return intEnv(name, r.def, r.max); };
const scanMs = editInt("SCAN_INTERVAL_SEC") * 1000;
const profile = env.WIKI_PROFILE || "lot-wiki";
const runDir = env.WIKI_RUN_DIR || path.join(os.tmpdir(), "lot-wiki-run");
const instanceId = env.INSTANCE_ID || `${os.hostname()}-${process.pid}`;
const timeoutSec = editInt("WIKI_TIMEOUT_SEC");
const maxConcurrent = editInt("WIKI_MAX_CONCURRENT");
const rangeBytes = editInt("RANGE_BYTES");
if (rangeBytes < 1024 * 1024) fail(`RANGE_BYTES must be an integer between 1048576 (1 MiB) and 16777216 (16 MiB), got "${env.RANGE_BYTES}"`);
if (env.CHUNK_CHARS) log({ msg: "CHUNK_CHARS is no longer used; the range per turn is RANGE_BYTES" });
const idleStopMs = editInt("IDLE_STOP_DAYS") * 86_400_000;
const idleScanMs = editInt("IDLE_SCAN_SEC") * 1000;
const maxLots = editInt("MAX_LOTS");

const libraryRoots: string[] = [];
let scriptRoot = "";
// A missing, invalid or pre-1.5 profile is a configuration error: stop here, like a bad number.
try {
  assertLogRootSeparate(env.LOG_ROOT!, env.NFS_ROOT!, runDir, "WIKI_RUN_DIR");
  // Same value as the agent servers; the folder may exist only on their hosts, so only its form is checked here.
  scriptRoot = scriptRootPath(env.SCRIPT_ROOT, env.NFS_ROOT!);
  // Every lot folder under LOG_ROOT is structured: scripts there would become lot wiki pages (the agent server refuses the same value).
  if (await overlapsReal(scriptRoot, env.LOG_ROOT!)) throw new Error(`SCRIPT_ROOT: "${scriptRoot}" overlaps LOG_ROOT`);
  for (const w of checkWikiRoots(env.NFS_ROOT!, env.LOG_ROOT!, [runDir])) log({ msg: w });
  // The run folder holds copies of auth.json/models.json: never on NFS.
  if (inside(resolveReal(runDir), resolveReal(env.NFS_ROOT!))) throw new Error("WIKI_RUN_DIR must not be or lie inside NFS_ROOT: it holds copies of model keys");
  // The library folders are read by the wiki agent: never the private ones.
  libraryRoots.push(...parseExtraRoots(env.LIBRARY_ROOTS, extraForbidden(env.NFS_ROOT!, env.LOG_ROOT!, runDir), "LIBRARY_ROOTS"));
  await prepareRunDir(runDir);
} catch (e) { fail((e as Error).message); }

// The Pi limit is per process: every lot shares this one wiki runner.
const wiki = createWiki({ nfsRoot: env.NFS_ROOT!, logRoot: env.LOG_ROOT!, profile, runDir, timeoutSec, maxConcurrent, instanceId, log });
const lib = createLibrary({ nfsRoot: env.NFS_ROOT!, logRoot: env.LOG_ROOT!, roots: libraryRoots, forbidden: extraForbidden(env.NFS_ROOT!, env.LOG_ROOT!, runDir), scriptRoot, anySource: env.LIBRARY_ANY_SOURCE === "true", log: (m) => log({ msg: m }) });
// The built-in lot with no override runs exactly as before (no collection); any other category, or a lot with its own guide, profile or cap, gets one.
const make = (c: Category) => new Structurer({
  nfsRoot: env.NFS_ROOT!, logRoot: env.LOG_ROOT!, rangeBytes, encodings, passBudgetMs: scanMs, tailSettleMs: scanMs * 5, idleStopMs, now: Date.now, log,
  instanceId, wiki, scanMs, idleScanMs, leaseTtlMs: 30_000, renewMs: 10_000, maxLots,
  ...(c.builtin && c.guide === undefined && c.wikiProfile === undefined && c.wikiMaxConcurrent === undefined ? {} : { collection: { name: c.name, sourceRoot: c.sourceRoot, outRoot: c.outRoot, description: c.description, guide: c.guide, wikiProfile: c.wikiProfile, wikiMaxConcurrent: c.wikiMaxConcurrent } }),
});
const runner = createLibraryRunner({ library: lib, make, scanMs, log });
try { await runner.start(); } catch (e) { fail(`start failed: ${(e as Error).message}`); }
log({ msg: "log structurer started", profile });
// A missing or broken profile/runtime is not a start failure: the admin screen fixes it and every scan retries (lots log "wiki unavailable").
try {
  const p = paths(env.NFS_ROOT!, env.LOG_ROOT!);
  const cli = piCliPath(p, await loadWikiProfile(p, profile));
  await access(cli, constants.R_OK).catch(() => { throw new Error(`Pi runtime not readable: ${cli}`); });
} catch (e) { log({ msg: "wiki unavailable", profile, error: (e as Error).message }); }

let closing = false;
const shutdown = async () => {
  if (closing) process.exit(1); // 두 번째 신호는 기다리지 않는다
  closing = true;
  await runner.stop();
  process.exit(0);
};
// A failed stop must still end the process (the crash handlers would otherwise log the rejection and keep a half-stopped server).
const onSignal = () => void shutdown().catch((e) => { console.error("shutdown failed:", e); process.exit(1); });
process.on("SIGTERM", onSignal);
process.on("SIGINT", onSignal);
