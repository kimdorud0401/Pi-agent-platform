import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, statSync, writeFileSync, writeSync } from "node:fs";
import { rename as fsRename, rm } from "node:fs/promises";
import path from "node:path";
import { eligible, eligibleVersions, incompleteProblem, installedVersions, lockProblem, npmArgs, npmEnv, parseVersion, PI_CLI, PI_PKG, profilesByVersion, REGISTRY, removalProblem, TESTED } from "./pi-versions.mjs";

/** @typedef {{ kind: "install" | "remove", version: string, since: number }} Busy */
/** @typedef {{ ok: boolean, text: string }} Result */

const INSTALL_TIMEOUT_MS = 10 * 60_000;
const rmOpts = { recursive: true, force: true, maxRetries: 5 }; // Windows: a just-killed npm may hold a file for a moment
const LOG_MAX = 1 << 20, LOG_KEEP = 256 << 10, DEBUG_TAIL = 16 << 10; // pi-versions.log: above LOG_MAX at the start of an operation only the last LOG_KEEP stay
const RENAME_TRIES = 20; // x renameWaitMs: an antivirus scan of the ~16,000 fresh files can hold the folder for a few seconds
const BUSY = new Set(["EPERM", "EBUSY", "EACCES"]);
class Refused extends Error {} // its message is the sentence the screen shows

/** The version of Pi that tools/pi-runtime holds, which the runner seeds on every start; "" when it is not there. */
export function bundledVersion(platformDir) {
  try { return JSON.parse(readFileSync(path.join(platformDir, "tools", "pi-runtime", "node_modules", ...PI_PKG.split("/"), "package.json"), "utf8")).version ?? ""; } catch { return ""; }
}

/** The npm beside a node: the layout of a Node install (node.exe, node_modules\npm), which the installer copies. */
export function npmBeside(nodeExe) {
  const r = spawnSync(nodeExe, ["-p", "process.execPath"], { encoding: "utf8", windowsHide: true });
  if (r.status !== 0) throw new Error(`${nodeExe}를 찾지 못했습니다.`);
  return path.join(path.dirname(r.stdout.trim()), "node_modules", "npm", "bin", "npm-cli.js");
}

/** The last `n` bytes of a file as text, from the first whole line on; "" when it cannot be read. */
function tail(file, n) {
  try {
    const size = statSync(file).size, fd = openSync(file, "r");
    try {
      const buf = Buffer.alloc(Math.min(size, n));
      readSync(fd, buf, 0, buf.length, size - buf.length);
      const t = buf.toString("utf8");
      return size > n ? t.slice(t.indexOf("\n") + 1) : t;
    } finally { closeSync(fd); }
  } catch { return ""; }
}

/**
 * Installs and removes Pi versions under <nfsRoot>\agent\runtime\pi, one operation at a time.
 * `registry`, `timeoutMs`, `retryMs`, `env`, `fetch`, `rename` and `renameWaitMs` are for the tests; the app passes none of them (nothing on the screen or in a file reaches them).
 * @param {{ nfsRoot: string, workDir: string, logFile: string, nodeExe: string, npmCli: string, bundled: string,
 *   registry?: string, timeoutMs?: number, retryMs?: number, env?: Record<string, string | undefined>, fetch?: typeof globalThis.fetch,
 *   rename?: (from: string, to: string) => Promise<void>, renameWaitMs?: number }} o
 */
export function piManager({ nfsRoot, workDir, logFile, nodeExe, npmCli, bundled, registry = REGISTRY, timeoutMs = INSTALL_TIMEOUT_MS, retryMs, env = process.env, fetch = globalThis.fetch, rename = fsRename, renameWaitMs = 250 }) {
  const piRoot = path.join(nfsRoot, "agent", "runtime", "pi");
  const profilesDir = path.join(nfsRoot, "agent", "profiles");
  /** @type {Busy | null} */ let busy = null;
  /** @type {Result | null} */ let last = null;
  /** @type {string[] | null} */ let offered = null; // the registry's eligible versions as last read
  /** @type {import("node:child_process").ChildProcess | null} */ let child = null;

  const log = (text) => { try { mkdirSync(path.dirname(logFile), { recursive: true }); writeFileSync(logFile, `[${new Date().toISOString()}] ${text}\n`, { flag: "a" }); } catch {} };

  /** Folder renames that Windows refuses for a moment (antivirus, indexer) are tried again for a few seconds, without blocking the main process. */
  async function renameRetry(from, to) {
    for (let i = 1; ; i++) {
      try { return await rename(from, to); }
      catch (e) { if (!BUSY.has(e?.code) || i >= RENAME_TRIES) throw e; await new Promise((r) => setTimeout(r, renameWaitMs)); }
    }
  }

  /** The log is only appended to; keep its tail once it is big. */
  function trimLog() {
    try { if (statSync(logFile).size > LOG_MAX) writeFileSync(logFile, tail(logFile, LOG_KEEP)); } catch {}
  }

  async function registryVersions() {
    let res;
    try { res = await fetch(`${registry}${PI_PKG.replace("/", "%2f")}`, { headers: { accept: "application/vnd.npm.install-v1+json" }, signal: AbortSignal.timeout(15_000) }); }
    catch (e) { log(`registry: ${e?.cause?.code ?? e?.message ?? e}`); throw new Refused("npm 레지스트리(registry.npmjs.org)에 닿지 못했습니다. 인터넷 연결을 확인하세요."); }
    if (!res.ok) { log(`registry: HTTP ${res.status}`); throw new Refused(`npm 레지스트리가 버전 목록을 주지 않았습니다(HTTP ${res.status}).`); }
    const j = await res.json().catch(() => null);
    offered = eligibleVersions(Object.keys(j?.versions ?? {}));
    return offered;
  }

  /** Runs one operation; a second one while it runs is refused. Every outcome, also a refusal, becomes the last result. */
  async function exclusive(kind, version, fn) {
    if (busy) return { ok: false, text: "다른 설치나 삭제가 진행 중입니다. 끝난 뒤에 다시 하세요." };
    busy = { kind, version, since: Date.now() };
    trimLog();
    const what = kind === "install" ? "설치" : "삭제";
    try { last = { ok: true, text: await fn() }; }
    catch (e) {
      if (!(e instanceof Refused)) log(`${kind} ${version}: ${e?.stack ?? e}`);
      last = { ok: false, text: e instanceof Refused ? e.message : `${what}하지 못했습니다(${e?.code ?? e?.message ?? e}). 자세한 것은 로그 폴더의 ${path.basename(logFile)}에 있습니다.` };
    } finally { busy = null; }
    return last;
  }

  /** npm install in `cwd`; resolves to its exit code, or "timeout" after it was killed. */
  async function runNpm(cwd, cli) {
    const work = path.join(workDir, "npm"), home = path.join(work, "home");
    await rm(work, rmOpts); // async: a leftover from a killed run can be thousands of files
    for (const d of [path.join(home, "tmp"), path.join(home, "AppData", "Roaming", "npm"), path.join(home, "AppData", "Local")]) mkdirSync(d, { recursive: true });
    for (const f of ["user-npmrc", "global-npmrc"]) writeFileSync(path.join(work, f), "");
    const args = npmArgs({ npmCli: cli, registry, work, retryMs });
    log(`npm: ${nodeExe} ${args.join(" ")} (in ${cwd})`);
    const out = openSync(logFile, "a");
    return new Promise((resolve) => {
      let timer, timedOut = false, ended = false;
      const done = (v) => { if (ended) return; ended = true; clearTimeout(timer); child = null; closeSync(out); if (v !== 0) debugTail(work); rm(work, rmOpts).catch(() => {}).then(() => resolve(v)); };
      const c = spawn(nodeExe, args, { cwd, env: npmEnv(env, home), stdio: ["ignore", out, out], shell: false, windowsHide: true });
      child = c;
      c.once("error", (e) => { writeSync(out, `${e.message}\n`); if (c.pid === undefined) done(-1); });
      c.once("exit", (code) => done(timedOut ? "timeout" : code ?? -1));
      timer = setTimeout(() => { timedOut = true; kill(c); }, timeoutMs);
    });
  }

  /** npm's own debug log lies in the cache folder, which is deleted right after; keep its end in ours (npm's "a complete log can be found in" line points there). */
  function debugTail(work) {
    try {
      const logs = path.join(work, "cache", "_logs"), newest = readdirSync(logs).sort().at(-1);
      if (newest) appendFileSync(logFile, `--- npm debug log (${newest}, last part; the file itself is deleted) ---\n${tail(path.join(logs, newest), DEBUG_TAIL)}\n`);
    } catch {}
  }

  return {
    /** What the screen shows. The registry is read each time; its failure is a sentence in `available.error`. */
    async state() {
      const installed = installedVersions(piRoot), used = profilesByVersion(profilesDir);
      let available;
      try { available = { versions: (await registryVersions()).filter((v) => !installed.includes(v)).map((v) => ({ version: v, tested: TESTED.includes(v), blocked: existsSync(path.join(piRoot, v)) ? incompleteProblem(v, path.join(piRoot, v)) : "" })) }; }
      catch (e) { available = { error: e instanceof Refused ? e.message : String(e?.message ?? e) }; }
      return {
        installed: installed.map((v) => {
          const usedBy = used.get(v) ?? [];
          return { version: v, bundled: v === bundled, tested: TESTED.includes(v), usedBy, removeProblem: parseVersion(v) ? removalProblem({ version: v, installed, bundled, usedBy }) : "이 화면에서 지울 수 없는 이름입니다." };
        }),
        available, busy, last,
      };
    },

    /** @param {unknown} version */
    install(version) {
      return exclusive("install", String(version), async () => {
        if (!eligible(version)) throw new Refused("설치할 수 없는 버전입니다. 1.5.0 이상의 정식 버전만 설치합니다.");
        const v = /** @type {string} */ (version);
        if (!(offered ?? (await registryVersions())).includes(v)) throw new Refused(`npm 레지스트리에 Pi ${v} 버전이 없습니다.`);
        const dest = path.join(piRoot, v);
        if (installedVersions(piRoot).includes(v)) throw new Refused(`Pi ${v} 버전은 이미 설치되어 있습니다.`);
        if (existsSync(dest)) throw new Refused(incompleteProblem(v, dest));
        // npm fills <version>.tmp-<pid>\pkg; only the rename makes <version>. The outer name is the runner's leftover rule (a dead pid's folder goes
        // at the next start), and the gateway never lists it because cli.js sits one level deeper.
        const tmp = `${dest}.tmp-${process.pid}`, pkg = path.join(tmp, "pkg");
        try {
          await rm(tmp, rmOpts);
          mkdirSync(pkg, { recursive: true });
          writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ name: "pi-runtime", private: true, dependencies: { [PI_PKG]: v } }, null, 2));
          const code = await runNpm(pkg, npmCli ?? npmBeside(nodeExe));
          if (code === "timeout") throw new Refused(`${timeoutMs / 60_000}분 안에 끝나지 않아 설치를 멈췄습니다.`);
          if (code !== 0) throw new Refused(`npm이 설치에 실패했습니다(${code}). 자세한 것은 로그 폴더의 ${path.basename(logFile)}에 있습니다.`);
          const got = JSON.parse(readFileSync(path.join(pkg, "node_modules", ...PI_PKG.split("/"), "package.json"), "utf8")).version;
          if (got !== v || !existsSync(path.join(pkg, PI_CLI))) throw new Refused(`설치된 패키지가 Pi ${v} 버전이 아닙니다(${got}).`);
          const lockText = (() => { try { return readFileSync(path.join(pkg, "package-lock.json"), "utf8"); } catch { return null; } })();
          const bad = lockProblem(lockText, registry);
          if (bad) { log(`install ${v}: refused, ${bad}`); throw new Refused(`의존 패키지 가운데 npm 레지스트리 밖에서 받았거나 무결성 값이 없는 것이 있어 설치를 거절했습니다. 자세한 것은 로그 폴더의 ${path.basename(logFile)}에 있습니다.`); }
          await renameRetry(pkg, dest);
        } finally { await rm(tmp, rmOpts).catch((e) => log(`install ${v}: ${tmp} stays until the next start: ${e?.code ?? e}`)); } // async: a failed install may leave thousands of files, and the window must not freeze
        log(`installed Pi ${v}`);
        return `Pi ${v} 버전을 설치했습니다.`;
      });
    },

    /** @param {unknown} version */
    remove(version) {
      return exclusive("remove", String(version), async () => {
        if (!parseVersion(version)) throw new Refused("지울 수 없는 이름입니다.");
        const v = /** @type {string} */ (version);
        const problem = removalProblem({ version: v, installed: installedVersions(piRoot), bundled, usedBy: profilesByVersion(profilesDir).get(v) ?? [] });
        if (problem) throw new Refused(problem);
        // Moved into a temp folder first, so a delete cut short never leaves a half folder under the version's name.
        const dest = path.join(piRoot, v), tmp = `${dest}.tmp-${process.pid}`;
        await rm(tmp, rmOpts);
        mkdirSync(tmp);
        try { await renameRetry(dest, path.join(tmp, v)); }
        catch (e) { await rm(tmp, rmOpts).catch(() => {}); log(`remove ${v}: ${e?.stack ?? e}`); throw new Refused(`Pi ${v} 버전의 파일이 사용 중이라 지우지 못했습니다(${e?.code ?? e}). 그 버전으로 돌던 세션이 끝난 뒤 다시 하세요.`); }
        try { await rm(tmp, rmOpts); }
        catch (e) { log(`remove ${v}: ${e?.stack ?? e}`); return `Pi ${v} 버전을 지웠습니다. 남은 파일은 앱을 다시 켤 때 지웁니다.`; }
        log(`removed Pi ${v}`);
        return `Pi ${v} 버전을 지웠습니다.`;
      });
    },

    /** Stops a running npm (the app is closing). Its temp folder goes at the next start. */
    stop() { if (child) kill(child); },
  };
}

function kill(c) {
  if (c.exitCode !== null || c.pid === undefined) return;
  if (process.platform === "win32") spawnSync(path.join(process.env.SystemRoot ?? process.env.windir ?? "C:\\Windows", "System32", "taskkill.exe"), ["/pid", String(c.pid), "/t", "/f"], { shell: false, windowsHide: true }); // by full path: the current folder and PATH must not decide which taskkill runs
  else c.kill("SIGKILL");
}
