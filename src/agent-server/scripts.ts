// Prepared scripts (run_script): the extension table, bundle listing and running one script on the host.
// Scripts run with the server account's rights, outside the session's path guard and container (docs/adr/0001).
import { execFile, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { inside, resolveReal } from "../shared/extra-paths.ts";
import { assertName } from "../shared/names.ts";

const WIN = process.platform === "win32";
// probe: arguments with which a found exe must exit 0 to count as installed (see runnerPath).
type Runner = { exe: string; pre: string[]; batch?: true; probe?: string[] };
// The one table of runnable extensions on this platform. Nothing else branches on extensions.
const RUNNERS: Record<string, Runner> = {
  // On Windows "bash" on PATH is often WSL, which cannot open a Windows path (and is useless without a distro): only a bash that finds this
  // Windows-style path (Git for Windows) is listed, so .sh files are not offered where they would fail.
  ".sh": { exe: "bash", pre: [], probe: ["-c", 'test -e "$0"', process.execPath] },
  ".ps1": { exe: WIN ? "powershell" : "pwsh", pre: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"] },
  ".py": { exe: WIN ? "python" : "python3", pre: [], probe: ["-c", "pass"] }, // skips the Microsoft Store stub and broken launcher shims
  ".js": { exe: process.execPath, pre: [] },
  ".mjs": { exe: process.execPath, pre: [] },
  // Node refuses to spawn .bat/.cmd without a shell: they go through cmd.exe, and their arguments must pass BATCH_ARG.
  ...(WIN ? { ".bat": { exe: process.env.ComSpec || "cmd.exe", pre: [], batch: true as const }, ".cmd": { exe: process.env.ComSpec || "cmd.exe", pre: [], batch: true as const } } : {}),
};
// cmd.exe parses the command line itself; only characters it never treats specially (also not its , ; = separators) pass.
const BATCH_ARG = /^[A-Za-z0-9_.:/\\+@-]+$/;
export const MAX_ARGS = 32, MAX_ARG_CHARS = 1000, MAX_OUTPUT = 64 * 1024, MAX_README = 4000;

const found = new Map<string, string | null>();
// Full path of a runner on the server's PATH that passes its probe (cached for the process lifetime); null: not installed, its files are not listed.
function runnerPath(exe: string, probe?: string[]): string | null {
  if (path.isAbsolute(exe)) return fs.existsSync(exe) ? exe : null;
  if (found.has(exe)) return found.get(exe)!;
  const exts = WIN ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";").filter(Boolean) : [""];
  let hit: string | null = null;
  for (const dir of (process.env.PATH ?? "").split(path.delimiter).filter(Boolean)) {
    for (const x of exts) {
      const f = path.join(dir, exe + x);
      try {
        if (!fs.statSync(f).isFile()) continue;
        if (probe && spawnSync(f, probe, { stdio: "ignore", timeout: 10000, windowsHide: true }).status !== 0) continue;
        hit = f; break;
      } catch {}
    }
    if (hit) break;
  }
  found.set(exe, hit);
  return hit;
}
const runnerOf = (file: string): Runner | undefined => {
  const r = RUNNERS[path.extname(file).toLowerCase()];
  return r && runnerPath(r.exe, r.probe) ? r : undefined;
};

const okName = (n: string) => { try { assertName("script bundle", n); return true; } catch { return false; } };

// SCRIPT_ROOT: unset is <NFS_ROOT>/agent/run_script (a missing folder means no bundles); a set value must be an existing
// absolute folder that does not overlap any of `others` (extra path and library roots, run and data folders).
export function scriptRootFrom(raw: string | undefined, nfsRoot: string, others: string[]): string {
  if (raw === undefined || raw === "") return path.join(nfsRoot, "agent", "run_script");
  if (!path.isAbsolute(raw)) throw new Error(`SCRIPT_ROOT: "${raw}" is not an absolute path`);
  let dir = false;
  try { dir = fs.statSync(raw).isDirectory(); } catch {}
  if (!dir) throw new Error(`SCRIPT_ROOT: "${raw}" is not an existing folder`);
  const real = resolveReal(raw);
  if (others.map(resolveReal).some((o) => inside(real, o) || inside(o, real))) throw new Error(`SCRIPT_ROOT: "${raw}" overlaps EXTRA_PATH_ROOTS, LIBRARY_ROOTS, the run folder or a data folder`);
  return raw;
}

// Bundle folder names directly under the root (no files, no README); a missing root has none.
export async function bundleNames(root: string): Promise<string[]> {
  let entries: string[];
  try { entries = await fs.promises.readdir(root); } catch { return []; }
  const out: string[] = [];
  for (const n of entries) if (okName(n) && (await fs.promises.stat(path.join(root, n)).then((s) => s.isDirectory(), () => false))) out.push(n);
  return out.sort();
}

// Real path of a regular file `name` in `dir` (already real), or null when it is missing, not a file, or a link leading outside.
async function fileIn(dir: string, name: string): Promise<string | null> {
  try {
    const real = await fs.promises.realpath(path.join(dir, name));
    if (real === dir || !inside(real, dir)) return null;
    return (await fs.promises.stat(real)).isFile() ? real : null;
  } catch { return null; }
}

export type Bundle = { name: string; files: { name: string; path: string }[]; readme: string };
// One bundle: its runnable files directly under the folder and its README.md text. null: no such folder.
export async function listBundle(root: string, name: string): Promise<Bundle | null> {
  if (!okName(name)) return null;
  let dir: string;
  try {
    dir = await fs.promises.realpath(path.join(root, name));
    if (!(await fs.promises.stat(dir)).isDirectory()) return null;
  } catch { return null; }
  const files: Bundle["files"] = [];
  for (const n of (await fs.promises.readdir(dir)).sort()) {
    // Names go into the system prompt line by line: a control character would inject a line.
    if (/[\x00-\x1f\x7f]/.test(n) || !runnerOf(n)) continue;
    const p = await fileIn(dir, n);
    if (p) files.push({ name: n, path: p });
  }
  const rm = await fileIn(dir, "README.md");
  const readme = rm ? (await fs.promises.readFile(rm, "utf8").catch(() => "")).slice(0, MAX_README) : "";
  return { name, files, readme };
}

// Kills the process and what it started, as far as the platform allows.
function killTree(pid: number | undefined) {
  if (!pid) return;
  if (WIN) execFile("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true }, () => {});
  else { try { process.kill(-pid, "SIGKILL"); } catch {} }
}

type RunResult = { code: number | null; timedOut: boolean; output: string; truncated: boolean; ms: number };
// Runs one file without a shell (cmd.exe for .bat/.cmd); settles once the process is gone. Rejects only when it cannot start or on abort.
// name: the listed name, which picks the runner (a link's target may have another extension).
function runFile(o: { name: string; file: string; args: string[]; cwd: string; env: Record<string, string>; timeoutMs: number; signal: AbortSignal }): Promise<RunResult> {
  const r = runnerOf(o.name)!;
  const exe = runnerPath(r.exe, r.probe)!;
  const argv = r.batch ? ["/d", "/s", "/v:off", "/c", `""${o.file}"${o.args.map((a) => " " + a).join("")}"`] : [...r.pre, o.file, ...o.args];
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    if (o.signal.aborted) return reject(new Error("cancelled"));
    const child = spawn(exe, argv, { cwd: o.cwd, env: o.env, stdio: ["ignore", "pipe", "pipe"], detached: !WIN, windowsHide: true, ...(r.batch ? { windowsVerbatimArguments: true } : {}) });
    let chunks: Buffer[] = [], size = 0, truncated = false, timedOut = false, code: number | null = null, done = false;
    const take = (c: Buffer) => {
      chunks.push(c); size += c.length;
      if (size > 2 * MAX_OUTPUT) { const b = Buffer.concat(chunks); chunks = [b.subarray(b.length - MAX_OUTPUT)]; size = MAX_OUTPUT; truncated = true; }
    };
    child.stdout!.on("data", take);
    child.stderr!.on("data", take);
    // A process that survives the kill must not hold the session's one run slot forever.
    const kill = () => { killTree(child.pid); setTimeout(() => finish(), 5000).unref(); };
    const timer = setTimeout(() => { timedOut = true; kill(); }, o.timeoutMs);
    const onAbort = kill;
    o.signal.addEventListener("abort", onAbort, { once: true });
    const finish = (err?: Error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      o.signal.removeEventListener("abort", onAbort);
      if (err) return reject(err);
      if (o.signal.aborted) return reject(new Error("cancelled"));
      let b = Buffer.concat(chunks);
      if (b.length > MAX_OUTPUT) { b = b.subarray(b.length - MAX_OUTPUT); truncated = true; }
      let i = 0;
      if (truncated) while (i < 3 && i < b.length && (b[i]! & 0xc0) === 0x80) i++; // a cut UTF-8 character at the start
      resolve({ code, timedOut, output: b.subarray(i).toString("utf8"), truncated, ms: Date.now() - t0 });
    };
    child.on("error", (e) => finish(new Error(`script could not start: ${(e as any).code ?? e.message}`)));
    // A grandchild may keep the pipes open after the script ended: wait for them briefly, not forever.
    child.on("exit", (c) => { code = c; setTimeout(() => finish(), 1000).unref(); });
    child.on("close", () => finish());
  });
}

const fmt = (r: RunResult, timeoutSec: number) => [
  r.timedOut ? `시간 초과: ${timeoutSec}초가 지나 프로세스를 끝냈다.` : `종료 코드: ${r.code ?? "없음"}`,
  `걸린 시간: ${(r.ms / 1000).toFixed(1)}초`,
  ...(r.truncated ? [`출력이 길어 끝 ${MAX_OUTPUT / 1024}KB만 싣는다.`] : []),
  "출력:", r.output,
].join("\n");

export type ScriptSession = {
  root: string; bundles: string[]; profile: string; sessionId: string; sessionDir: string; lot?: string;
  timeoutSec: number; running: Set<string>; log?: (line: string) => void;
};

// The run_script handle of one session: refuses anything not listed for an assigned bundle, runs one script at a time.
export function scriptHandle(s: ScriptSession) {
  const key = `${s.profile}/${s.sessionId}`;
  return async (a: { bundle?: unknown; file?: unknown; args?: unknown }, signal: AbortSignal): Promise<string> => {
    const b = typeof a.bundle === "string" && s.bundles.includes(a.bundle) ? await listBundle(s.root, a.bundle) : null;
    if (!b) throw new Error("unknown script bundle");
    // Exact match with a listed name: refuses subfolders, "..", README.md, unknown extensions and links leading outside.
    const f = typeof a.file === "string" ? b.files.find((x) => x.name === a.file) : undefined;
    if (!f) throw new Error("unknown script");
    const args = a.args ?? [];
    if (!Array.isArray(args) || args.length > MAX_ARGS || !args.every((x) => typeof x === "string" && x.length <= MAX_ARG_CHARS && !x.includes("\0"))) {
      throw new Error(`args must be an array of at most ${MAX_ARGS} strings of at most ${MAX_ARG_CHARS} characters without NUL`);
    }
    if (runnerOf(f.name)?.batch && (f.path.includes("%") || !args.every((x) => BATCH_ARG.test(x)))) {
      throw new Error("arguments of .bat and .cmd scripts may only hold letters, digits and _ . : / \\ + @ -");
    }
    if (s.running.has(key)) throw new Error("another script is running in this session");
    s.running.add(key);
    const t0 = Date.now();
    let exit = "error";
    try {
      const env: Record<string, string> = {};
      for (const k of WIN ? ["PATH", "PATHEXT", "SystemRoot", "SystemDrive", "windir", "ComSpec", "TEMP", "TMP"] : ["PATH", "LANG", "TMPDIR"]) {
        if (process.env[k] !== undefined) env[k] = process.env[k]!;
      }
      Object.assign(env, { AGENT_PROFILE: s.profile, AGENT_SESSION_DIR: s.sessionDir, ...(s.lot ? { AGENT_LOT: s.lot } : {}) });
      const r = await runFile({ name: f.name, file: f.path, args: args as string[], cwd: s.sessionDir, env, timeoutMs: s.timeoutSec * 1000, signal }).catch((e) => {
        if (e?.message === "cancelled") exit = "cancelled";
        throw e;
      });
      exit = r.timedOut ? "timeout" : String(r.code);
      return fmt(r, s.timeoutSec);
    } finally {
      s.running.delete(key);
      // Never the argument values: they may hold anything the session typed.
      s.log?.(`run_script profile=${s.profile} session=${s.sessionId} bundle=${b.name} file=${f.name} exit=${exit} ms=${Date.now() - t0}`);
    }
  };
}

// The [스크립트] block of the system prompt.
export function scriptBlock(bundles: Bundle[], timeoutSec: number): string {
  const parts = bundles.map((b) => `- ${b.name}: ${b.files.map((f) => f.name).join(", ") || "(실행할 파일 없음)"}${b.readme.trim() ? `\n  설명 (README.md):\n${b.readme.trim().split(/\r?\n/).map((l) => `  ${l}`).join("\n")}` : ""}`);
  return `
[스크립트]
관리자가 준비한 스크립트를 run_script 도구로 실행할 수 있다. 아래 묶음과 파일 이름만 쓸 수 있다.
- 인자는 문자열 배열로 준다. 셸을 거치지 않으므로 따옴표나 파이프는 그대로 글자로 간다.
- 스크립트는 세션 폴더에서 한 번에 하나씩, ${timeoutSec}초까지 돈다. 결과로 종료 코드와 출력(표준 출력과 오류를 합친 끝 ${MAX_OUTPUT / 1024}KB)을 받는다.
- 종료 코드가 0이 아니면 출력을 읽고 실패 이유를 답에 밝힌다.
${parts.join("\n")}
`;
}
