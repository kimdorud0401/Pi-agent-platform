import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync, writeFileSync, writeSync } from "node:fs";
import { rename as fsRename, rm } from "node:fs/promises";
import path from "node:path";
import { eligible, eligibleVersions, incompleteProblem, installedVersions, lockProblem, npmArgs, npmEnv, parseVersion, PI_CLI, PI_PKG, profilesByVersion, REGISTRY, removalProblem, TESTED } from "./pi-versions.mjs";

/** @typedef {{ kind: "install" | "remove", version: string, since: number }} Busy */
/** @typedef {{ ok: boolean, text: string }} Result */

const INSTALL_TIMEOUT_MS = 10 * 60_000;
const rmOpts = { recursive: true, force: true, maxRetries: 5 }; // Windows: a just-killed npm may hold a file for a moment
const LOG_MAX = 1 << 20, LOG_KEEP = 256 << 10, DEBUG_TAIL = 16 << 10; // pi-versions.log: above LOG_MAX at the start of an operation only the last LOG_KEEP stay
const RENAME_TRIES = 20; // x renameWaitMs: an antivirus scan of the ~16,000 fresh files can hold the folder for a few seconds
const KILL_GRACE_MS = 5000; // after a kill, an npm that still has not exited is given up on
const BUSY = new Set(["EPERM", "EBUSY", "EACCES"]);
class Refused extends Error {} // its message is the sentence the screen shows

/** The version of Pi that tools/pi-runtime holds, which the runner seeds on every start; "" when it is not there. */
export function bundledVersion(platformDir) {
  try { return JSON.parse(readFileSync(path.join(platformDir, "tools", "pi-runtime", "node_modules", ...PI_PKG.split("/"), "package.json"), "utf8")).version ?? ""; } catch { return ""; }
}

/** The npm of a node: beside it (a Node install on Windows, and what the installers ship), or ../lib/node_modules/npm (a Node install on Linux); null when neither is there. As findNpm in src/gateway/npm-install.ts. */
export function npmBeside(nodeExe) {
  const r = spawnSync(nodeExe, ["-p", "process.execPath"], { encoding: "utf8", windowsHide: true });
  if (r.status !== 0) return null;
  const dir = path.dirname(r.stdout.trim()), cli = path.join("node_modules", "npm", "bin", "npm-cli.js");
  return [path.join(dir, cli), path.join(dir, "..", "lib", cli)].find((f) => existsSync(f)) ?? null;
}

/** taskkill.exe by full path: SystemRoot only when it is an absolute path that exists, else C:\Windows. */
export function taskkillExe(env = process.env) {
  const root = env.SystemRoot;
  return path.join(root && path.win32.isAbsolute(root) && existsSync(root) ? root : "C:\\Windows", "System32", "taskkill.exe");
}

/** The real path of `p`, resolving the deepest folder that exists and keeping the rest as written. */
function realDeep(p) {
  const rest = [];
  for (let c = p; ; c = path.dirname(c)) {
    try { return path.join(realpathSync.native(c), ...rest.reverse()); }
    catch (e) { if (e?.code !== "ENOENT" || path.dirname(c) === c) throw e; rest.push(path.basename(c)); }
  }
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
 * `registry`, `timeoutMs`, `retryMs`, `env`, `fetch`, `rename`, `renameWaitMs`, `kill` and `killGraceMs` are for the tests; the app passes none of them (nothing on the screen or in a file reaches them).
 * @param {{ dataDir: string, nfsRoot: string, workDir: string, logFile: string, nodeExe: string, npmCli: string, bundled: string,
 *   registry?: string, timeoutMs?: number, retryMs?: number, env?: Record<string, string | undefined>, fetch?: typeof globalThis.fetch,
 *   rename?: (from: string, to: string) => Promise<void>, renameWaitMs?: number, kill?: (c: import("node:child_process").ChildProcess) => void, killGraceMs?: number }} o
 */
export function piManager({ dataDir, nfsRoot, workDir, logFile, nodeExe, npmCli, bundled, registry = REGISTRY, timeoutMs = INSTALL_TIMEOUT_MS, retryMs, env = process.env, fetch = globalThis.fetch, rename = fsRename, renameWaitMs = 250, kill = killTree, killGraceMs = KILL_GRACE_MS }) {
  const piRoot = path.join(nfsRoot, "agent", "runtime", "pi");
  const profilesDir = path.join(nfsRoot, "agent", "profiles");
  /** @type {Busy | null} */ let busy = null;
  /** @type {Result | null} */ let last = null;
  /** @type {string[] | null} */ let offered = null; // the registry's eligible versions as last read
  /** @type {import("node:child_process").ChildProcess | null} */ let child = null;
  let stopped = false; // the app is closing: nothing may start or be renamed into place any more
  const alive = () => { if (stopped) throw new Refused("앱이 닫히는 중이라 작업을 멈췄습니다."); };

  const log = (text) => { try { mkdirSync(path.dirname(logFile), { recursive: true }); writeFileSync(logFile, `[${new Date().toISOString()}] ${text}\n`, { flag: "a" }); } catch {} };

  /** Folder renames that Windows refuses for a moment (antivirus, indexer) are tried again for a few seconds, without blocking the main process. */
  async function renameRetry(from, to) {
    for (let i = 1; ; i++) {
      alive();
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
    try { res = await fetch(`${registry}${PI_PKG.replace("/", "%2f")}`, { headers: { accept: "application/vnd.npm.install-v1+json" }, signal: AbortSignal.timeout(15_000), redirect: "error" }); } // an answer from another address is a failure
    catch (e) { log(`registry: ${e?.cause?.code ?? e?.message ?? e}`); throw new Refused("npm 레지스트리(registry.npmjs.org)에 닿지 못했습니다. 인터넷 연결을 확인하세요."); }
    if (!res.ok) { log(`registry: HTTP ${res.status}`); throw new Refused(`npm 레지스트리가 버전 목록을 주지 않았습니다(HTTP ${res.status}).`); }
    const j = await res.json().catch(() => null);
    if (!j?.versions || typeof j.versions !== "object" || Array.isArray(j.versions)) { log("registry: the answer has no versions"); throw new Refused("npm 레지스트리의 버전 목록을 읽지 못했습니다."); }
    offered = eligibleVersions(Object.keys(j.versions));
    return offered;
  }

  /** Writes and deletes go only where they should: no link (junction, symlink) may lead the version folder or the npm work folder out of the data folder. */
  function checkLinks() {
    try {
      const root = realDeep(dataDir), same = (a, b) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);
      for (const dir of [piRoot, path.join(workDir, "npm")]) {
        const real = realDeep(dir);
        if (!same(real, path.join(root, path.relative(dataDir, dir)))) { log(`links: ${dir} is really ${real}`); throw new Refused(`데이터 폴더 안의 폴더가 다른 곳을 가리키는 연결이라 멈췄습니다. 자세한 것은 로그 폴더의 ${path.basename(logFile)}에 있습니다.`); }
      }
    } catch (e) { if (e instanceof Refused) throw e; log(`links: ${e?.stack ?? e}`); throw new Refused(`데이터 폴더의 경로를 확인하지 못해 멈췄습니다. 자세한 것은 로그 폴더의 ${path.basename(logFile)}에 있습니다.`); }
  }

  /** Runs one operation; a second one while it runs is refused. Every outcome, also a refusal, becomes the last result. */
  async function exclusive(kind, version, fn) {
    if (stopped) return { ok: false, text: "앱이 닫히는 중입니다." };
    if (busy) return { ok: false, text: "다른 설치나 삭제가 진행 중입니다. 끝난 뒤에 다시 하세요." };
    busy = { kind, version, since: Date.now() };
    trimLog();
    const what = kind === "install" ? "설치" : "삭제";
    try { checkLinks(); last = { ok: true, text: await fn() }; }
    catch (e) {
      if (!(e instanceof Refused)) log(`${kind} ${version}: ${e?.stack ?? e}`);
      last = { ok: false, text: e instanceof Refused ? e.message : `${what}하지 못했습니다(${e?.code ?? e?.message ?? e}). 자세한 것은 로그 폴더의 ${path.basename(logFile)}에 있습니다.` };
    } finally { busy = null; }
    return last;
  }

  /** npm install in `cwd`; resolves to its exit code, "timeout" after it was killed, or "stuck" when it did not exit after that either. */
  async function runNpm(cwd, cli) {
    const work = path.join(workDir, "npm"), home = path.join(work, "home");
    await rm(work, rmOpts); // async: a leftover from a killed run can be thousands of files
    alive(); // the last wait before npm starts
    for (const d of [path.join(home, "tmp"), path.join(home, "AppData", "Roaming", "npm"), path.join(home, "AppData", "Local")]) mkdirSync(d, { recursive: true });
    for (const f of ["user-npmrc", "global-npmrc"]) writeFileSync(path.join(work, f), "");
    const args = npmArgs({ npmCli: cli, registry, work, retryMs });
    log(`npm: ${nodeExe} ${args.join(" ")} (in ${cwd})`);
    const out = openSync(logFile, "a");
    return new Promise((resolve) => {
      let timer, grace, timedOut = false, ended = false;
      const done = (v) => { if (ended) return; ended = true; clearTimeout(timer); clearTimeout(grace); child = null; closeSync(out); if (v !== 0) debugTail(work); const cleaned = rm(work, rmOpts).catch(() => {}); if (v === "stuck") resolve(v); else cleaned.then(() => resolve(v)); }; // an npm that never exited may still hold its files: do not wait for them
      const c = spawn(nodeExe, args, { cwd, env: npmEnv(env, home), stdio: ["ignore", out, out], shell: false, windowsHide: true });
      child = c;
      c.once("error", (e) => { writeSync(out, `${e.message}\n`); if (c.pid === undefined) done(-1); });
      c.once("exit", (code) => done(timedOut ? "timeout" : code ?? -1));
      timer = setTimeout(() => {
        timedOut = true;
        grace = setTimeout(() => { log(`npm: still running ${killGraceMs} ms after the kill (pid ${c.pid}); the install is given up`); done("stuck"); }, killGraceMs); // armed first: a throwing kill must not leave the operation open
        try { kill(c); } catch (e) { log(`npm: the kill failed: ${e?.message ?? e}`); }
      }, timeoutMs);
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
      let list, error = "";
      try { list = await registryVersions(); } catch (e) { error = e instanceof Refused ? e.message : String(e?.message ?? e); }
      const installed = installedVersions(piRoot), used = profilesByVersion(profilesDir); // after the registry answer: an install that ended meanwhile is seen whole
      const available = list ? { versions: list.filter((v) => !installed.includes(v)).map((v) => ({ version: v, tested: TESTED.includes(v), blocked: existsSync(path.join(piRoot, v)) ? incompleteProblem(v, path.join(piRoot, v)) : "" })) } : { error };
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
        alive();
        const dest = path.join(piRoot, v);
        if (installedVersions(piRoot).includes(v)) throw new Refused(`Pi ${v} 버전은 이미 설치되어 있습니다.`);
        if (existsSync(dest)) throw new Refused(incompleteProblem(v, dest));
        const cli = npmCli ? (existsSync(npmCli) ? npmCli : null) : npmBeside(nodeExe); // a path the packaged app was given may be missing too
        if (!cli) { log(`install ${v}: no npm-cli.js beside ${nodeExe}`); throw new Refused(`npm을 찾지 못해 설치할 수 없습니다. 자세한 것은 로그 폴더의 ${path.basename(logFile)}에 있습니다.`); }
        // npm fills <version>.tmp-<pid>\pkg; only the rename makes <version>. The outer name is the runner's leftover rule (a dead pid's folder goes
        // at the next start), and the gateway never lists it because cli.js sits one level deeper.
        const tmp = `${dest}.tmp-${process.pid}`, pkg = path.join(tmp, "pkg");
        let stuck = false;
        try {
          await rm(tmp, rmOpts);
          mkdirSync(pkg, { recursive: true });
          writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ name: "pi-runtime", private: true, dependencies: { [PI_PKG]: v } }, null, 2));
          const code = await runNpm(pkg, cli);
          alive(); // a stop killed npm: say so, not "npm failed"
          stuck = code === "stuck";
          if (code === "timeout" || stuck) throw new Refused(`${timeoutMs / 60_000}분 안에 끝나지 않아 설치를 멈췄습니다.`);
          if (code !== 0) throw new Refused(`npm이 설치에 실패했습니다(${code}). 자세한 것은 로그 폴더의 ${path.basename(logFile)}에 있습니다.`);
          const got = JSON.parse(readFileSync(path.join(pkg, "node_modules", ...PI_PKG.split("/"), "package.json"), "utf8")).version;
          if (got !== v || !existsSync(path.join(pkg, PI_CLI))) throw new Refused(`설치된 패키지가 Pi ${v} 버전이 아닙니다(${got}).`);
          const lockText = (() => { try { return readFileSync(path.join(pkg, "package-lock.json"), "utf8"); } catch { return null; } })();
          const bad = lockProblem(lockText, registry, v);
          if (bad) { log(`install ${v}: refused, ${bad}`); throw new Refused(`의존 패키지 가운데 npm 레지스트리 밖에서 받았거나 무결성 값이 없는 것이 있어 설치를 거절했습니다. 자세한 것은 로그 폴더의 ${path.basename(logFile)}에 있습니다.`); }
          await renameRetry(pkg, dest);
        } finally { const cleaned = rm(tmp, rmOpts).catch((e) => log(`install ${v}: ${tmp} stays until the next start: ${e?.code ?? e}`)); if (!stuck) await cleaned; } // a stuck npm holds its folder (cwd): the retries would take ~10 s // async: a failed install may leave thousands of files, and the window must not freeze
        log(`installed Pi ${v}`);
        return `Pi ${v} 버전을 설치했습니다.`;
      });
    },

    /** @param {unknown} version */
    remove(version) {
      return exclusive("remove", String(version), async () => {
        if (!parseVersion(version)) throw new Refused("지울 수 없는 이름입니다.");
        const v = /** @type {string} */ (version);
        let used;
        try { used = profilesByVersion(profilesDir, true); } catch (e) { log(`remove ${v}: ${e.message}`); throw new Refused(e.message); }
        const problem = removalProblem({ version: v, installed: installedVersions(piRoot), bundled, usedBy: used.get(v) ?? [] });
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

    /** The app is closing: no operation starts or finishes after this, and a running npm is killed. Its temp folder goes at the next start. */
    stop() { stopped = true; try { if (child) kill(child); } catch (e) { log(`stop: the kill failed: ${e?.message ?? e}`); } },
  };
}

function killTree(c) {
  if (c.exitCode !== null || c.pid === undefined) return;
  if (process.platform === "win32") spawnSync(taskkillExe(), ["/pid", String(c.pid), "/t", "/f"], { shell: false, windowsHide: true }); // by full path: the current folder and PATH must not decide which taskkill runs
  c.kill("SIGKILL"); // also when taskkill did nothing
}
