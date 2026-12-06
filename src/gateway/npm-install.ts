import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import path from "node:path";

// npm isolation for the extension library, copied from desktop/lib/pi-versions.mjs and pi-manager.mjs: src cannot import desktop/lib
// (it is not in the installed package). test/gateway/npm-parity.test.ts keeps the copies equal. Intended differences: --omit=peer
// (an extension's peer on Pi would install Pi itself beside it), the package is a parameter of lockProblem, and npmEnv also sets TMPDIR (Linux).

export const REGISTRY = "https://registry.npmjs.org/";

// The registry as http(s) with a trailing "/" (lockProblem compares by prefix: without it "…npmjs.org.evil/" would pass); null when unusable.
// No credentials, query or fragment: the address is shown on the admin screen and written to logs.
export function parseRegistry(s: string): string | null {
  let u: URL;
  try { u = new URL(s); } catch { return null; }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.search || u.hash) return null;
  return u.href.endsWith("/") ? u.href : `${u.href}/`;
}

// The npm command line after node. Every config file npm would read is replaced by an empty one, the registry and the cache are fixed,
// no package script runs and no peer dependency is installed. `retryMs` is for the tests only (npm's own retry waits are 10 s and 60 s).
export const npmArgs = ({ npmCli, registry, work, retryMs }: { npmCli: string; registry: string; work: string; retryMs?: number }) => [
  npmCli, "install", "--ignore-scripts", "--no-audit", "--no-fund", "--omit=dev", "--omit=peer", "--no-update-notifier", "--no-progress",
  "--workspaces=false", // else npm keeps walking up and adopts an ancestor folder whose package.json lists this one as a workspace, and with it that folder's .npmrc
  `--registry=${registry}`, `--cache=${path.join(work, "cache")}`, `--userconfig=${path.join(work, "user-npmrc")}`, `--globalconfig=${path.join(work, "global-npmrc")}`,
  ...(retryMs ? [`--fetch-retry-mintimeout=${retryMs}`, `--fetch-retry-maxtimeout=${retryMs}`] : []),
];

const plainUrl = (s: string) => { try { const u = new URL(s); return `${u.protocol}//${u.host}${u.pathname}`; } catch { return "(주소 형식이 아님)"; } };

// Why the package-lock.json npm wrote must not be accepted, or "" when it may: the entry of `pkg` itself with `version` is required; every other
// entry must come from `registry` with an integrity value, or lie in the tarball (inBundle) of a parent that passed. Links (local paths) are refused.
export function lockProblem(lockText: string | null, registry: string, pkg: string, version: string): string {
  let packages: any;
  try { packages = JSON.parse(lockText ?? "").packages; } catch { return "package-lock.json을 읽지 못했습니다."; }
  if (!packages || typeof packages !== "object") return "package-lock.json에 패키지 목록이 없습니다.";
  if (packages[`node_modules/${pkg}`]?.version !== version) return `${pkg} ${version} 항목이 없습니다.`;
  const passed = new Set<string>();
  for (const key of Object.keys(packages).sort((a, b) => a.length - b.length)) { // a parent's key is a prefix of its children's, so it comes first
    const e = packages[key];
    if (key === "") continue;
    if (e?.link === true) return `${key}: 다른 폴더를 가리키는 연결입니다.`;
    if (e?.inBundle === true) {
      const i = key.lastIndexOf("node_modules/");
      if (i < 1 || !passed.has(key.slice(0, i - 1))) return `${key}: 묶음 안의 항목인데 그것을 담은 패키지가 검사를 통과하지 못했습니다.`;
    } else {
      if (typeof e?.resolved !== "string" || !e.resolved.startsWith(registry)) return `${key}: 받은 곳이 ${registry} 밖입니다(${e?.resolved === undefined ? "없음" : plainUrl(e.resolved)}).`;
      if (typeof e.integrity !== "string" || !e.integrity) return `${key}: 무결성 값이 없습니다.`;
    }
    passed.add(key);
  }
  return "";
}

// What Windows and Node need to start; nothing that npm or Node reads as configuration (npm_config_*, NODE_OPTIONS, *_PROXY, PATH).
const KEEP = ["SystemRoot", "windir", "ComSpec", "PATHEXT", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS"];

// npm's environment: the KEEP names from `base` (matched without case, as Windows does) and a home of its own, so no user's .npmrc,
// npm folder or temp folder is found through HOME, USERPROFILE, APPDATA or TMPDIR.
export function npmEnv(base: Record<string, string | undefined>, home: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of KEEP) {
    const hit = Object.keys(base).find((b) => b.toLowerCase() === k.toLowerCase());
    if (hit && base[hit] !== undefined) env[k] = base[hit]!;
  }
  const tmp = path.join(home, "tmp");
  return { ...env, HOME: home, USERPROFILE: home, APPDATA: path.join(home, "AppData", "Roaming"), LOCALAPPDATA: path.join(home, "AppData", "Local"), TEMP: tmp, TMP: tmp, TMPDIR: tmp };
}

// npm-cli.js beside this node: node_modules/npm next to node.exe (Windows, the desktop app), or ../lib/node_modules/npm (Linux tarball and
// most packages). `override` (NPM_CLI_PATH) wins, made absolute here (the gateway runs npm from another folder); null when no file is there.
export function findNpm(nodeExe: string, override?: string): string | null {
  if (override) { const f = path.resolve(override); try { return statSync(f, { throwIfNoEntry: false })?.isFile() ? f : null; } catch { return null; } } // EACCES etc. must not stop the gateway from starting
  const dir = path.dirname(nodeExe);
  return [path.join(dir, "node_modules", "npm", "bin", "npm-cli.js"), path.join(dir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js")].find((f) => existsSync(f)) ?? null;
}

// taskkill.exe by full path: SystemRoot only when it is an absolute path that exists, else C:\Windows.
const taskkillExe = (env = process.env) => {
  const root = env.SystemRoot;
  return path.join(root && path.win32.isAbsolute(root) && existsSync(root) ? root : "C:\\Windows", "System32", "taskkill.exe");
};

export function killTree(c: ChildProcess): void {
  if (c.exitCode !== null || c.pid === undefined) return;
  if (process.platform === "win32") spawnSync(taskkillExe(), ["/pid", String(c.pid), "/t", "/f"], { shell: false, windowsHide: true }); // by full path: the current folder and PATH must not decide which taskkill runs
  c.kill("SIGKILL"); // also when taskkill did nothing
}

export type NpmRun = { code: number | "timeout" | "stuck"; tail: string };
const TAIL = 8192, KILL_GRACE_MS = 5000;

// npm install in `cwd`; `work` holds the cache and the two empty config files and must exist. Resolves to the exit code, "timeout" after it was
// killed, or "stuck" when it did not exit after that either; `tail` is the end of its output. onChild hands out the process so a stop can kill it.
export function runNpm(o: { nodeExe: string; npmCli: string; cwd: string; work: string; registry: string; timeoutMs: number; retryMs?: number; env?: Record<string, string | undefined>; onChild?: (c: ChildProcess | null) => void; kill?: (c: ChildProcess) => void }): Promise<NpmRun> {
  const args = npmArgs({ npmCli: o.npmCli, registry: o.registry, work: o.work, ...(o.retryMs ? { retryMs: o.retryMs } : {}) });
  const kill = o.kill ?? killTree;
  return new Promise((resolve) => {
    let tail = "", timer: NodeJS.Timeout | undefined, grace: NodeJS.Timeout | undefined, timedOut = false, ended = false;
    const keep = (b: Buffer) => { tail = (tail + b.toString("utf8")).slice(-TAIL); };
    const done = (code: NpmRun["code"]) => { if (ended) return; ended = true; clearTimeout(timer); clearTimeout(grace); o.onChild?.(null); resolve({ code, tail }); };
    const c = spawn(o.nodeExe, args, { cwd: o.cwd, env: npmEnv(o.env ?? process.env, path.join(o.work, "home")), stdio: ["ignore", "pipe", "pipe"], shell: false, windowsHide: true });
    o.onChild?.(c);
    c.stdout.on("data", keep); c.stderr.on("data", keep);
    c.once("error", (e) => { keep(Buffer.from(`${e.message}\n`)); if (c.pid === undefined) done(-1); });
    c.once("exit", (code) => done(timedOut ? "timeout" : code ?? -1));
    timer = setTimeout(() => {
      timedOut = true;
      grace = setTimeout(() => done("stuck"), KILL_GRACE_MS); // armed first: a throwing kill must not leave the run open
      try { kill(c); } catch {}
    }, o.timeoutMs);
  });
}
