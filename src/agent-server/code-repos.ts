import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, mkdir, open, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readJson, readRegistry, withLock, writeJson } from "../shared/json-file.ts";
import { parseCodeRepos, validBranch, type CodeRepo } from "../shared/code-repos.ts";

export { parseCodeRepos, type CodeRepo };
export class CodeError extends Error {}

export type CodeAtResult = { path: string; commit: string; text: string; created: boolean };
export type CodeReposConfig = {
  file: string; root: string; fetchSec: number; keepDays: number; timeoutSec: number;
  // the registry the admin screen writes (no CODE_REPOS_FILE): a missing file is an empty list, an entry breaking a rule is left out alone.
  // local: CODE_LOCAL_REPOS=true. Absent: the hand-written CODE_REPOS_FILE, read as before.
  registry?: { local: boolean };
  now: () => number; log: (m: string) => void;
  // test seams: wait for a busy fetch lock, and the rename cleanup uses to move a folder out of at/
  _lockWaitMs?: number; _rename?: typeof rename;
};
export type CodeRepos = {
  names(): Promise<string[]>;
  atDir(name: string): string;
  prDir(name: string): string;
  resolve(req: { repo: string; time?: string; allowed: string[]; mayCreate: boolean; signal?: AbortSignal }): Promise<CodeAtResult>;
  resolvePr(req: { repo: string; number: number; base?: string; head?: string; allowed: string[]; mayCreate: boolean; signal?: AbortSignal }): Promise<CodeAtResult>;
  warm(): void;
};

// GIT_LFS_SKIP_SMUDGE: never download LFS objects while checking out.
// Every git call has a time limit (the process is killed on expiry), or a remote that stops answering would hang the lock forever.
// Running git children are killed when the server exits, so none outlives it.
const children = new Set<ChildProcess>();
let exitHooked = false;
export const killGitChildren = () => { for (const c of children) c.kill("SIGKILL"); children.clear(); };
export const trackGitChild = (c: ChildProcess) => {
  if (!exitHooked) { exitHooked = true; process.on("exit", killGitChildren); }
  children.add(c);
  c.once("close", () => children.delete(c));
};
export const runningGitChildren = () => children.size;
const gitEnv = (env: Record<string, string | undefined>) => ({ ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_LFS_SKIP_SMUDGE: "1", ...env });
// A failure carries git's exit code (null when killed), so callers can tell "does not exist" from a timeout.
const gitFailure = (args: string[], text: string, code: unknown) => Object.assign(new Error(`git ${args[0]} failed: ${text}`), { code });
const runGit = (args: string[], env: Record<string, string | undefined>, timeout: number) =>
  new Promise<string>((resolve, reject) =>
    trackGitChild(execFile("git", args, { env: gitEnv(env), maxBuffer: 16 << 20, windowsHide: true, timeout, killSignal: "SIGKILL" }, (err, out, errOut) =>
      err ? reject(gitFailure(args, errOut || err.message, (err as any).code)) : resolve(out))));
// Output goes straight to the file as raw bytes: no size limit and no text decoding.
const runGitToFile = async (args: string[], file: string, timeout: number): Promise<void> => {
  const fh = await open(file, "w");
  try {
    await new Promise<void>((resolve, reject) => {
      const c = spawn("git", args, { env: gitEnv({}), stdio: ["ignore", fh.fd, "pipe"], windowsHide: true });
      trackGitChild(c);
      let errText = "";
      c.stderr!.on("data", (d) => { if (errText.length < 4096) errText += d; });
      const timer = setTimeout(() => c.kill("SIGKILL"), timeout);
      c.once("error", (e) => { clearTimeout(timer); reject(gitFailure(args, e.message, null)); });
      c.once("close", (code) => { clearTimeout(timer); code === 0 ? resolve() : reject(gitFailure(args, errText || "killed", code)); });
    });
  } finally { await fh.close(); }
};
const CLONE_MS = 1_800_000, LOCK_WAIT_MS = 15_000;

export async function gitAvailable(): Promise<boolean> {
  try { await runGit(["--version"], {}, 30_000); return true; } catch { return false; }
}

const TIME_RE = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/;
const exists = (p: string) => access(p).then(() => true, () => false);

// Windows can refuse a rename for a moment (antivirus, indexer); retry while the destination is still free.
async function renameRetry(from: string, to: string): Promise<void> {
  for (let i = 0; ; i++) {
    try { return await rename(from, to); } catch (e: any) {
      if (process.platform !== "win32" || i >= 5 || !["EPERM", "EBUSY", "EACCES"].includes(e?.code) || (await exists(to))) throw e;
      await new Promise((r) => setTimeout(r, 20 * (i + 1)));
    }
  }
}

export function createCodeRepos(cfg: CodeReposConfig): CodeRepos {
  const dirOf = (name: string) => join(cfg.root, name);
  const atDir = (name: string) => join(dirOf(name), "at");
  const prDir = (name: string) => join(dirOf(name), "pr");
  let lastGood: CodeRepo[] = [];
  const leftOut = new Set<string>(); // names already logged as left out, so a session start or a call does not repeat the line

  const list = async (): Promise<CodeRepo[]> => {
    const reg = cfg.registry;
    try {
      if (!reg) return (lastGood = parseCodeRepos(await readFile(cfg.file, "utf8")));
      // The registry folder is written by the gateway account: this server checks every rule itself. A broken entry goes alone, logged
      // once (by name, or by place when the name itself is bad) and again if it breaks again after being fixed; the reason never holds the url.
      const out: string[] = [];
      lastGood = parseCodeRepos(await readRegistry(cfg.file, "code-repos.json"), "code-repos.json", { local: reg.local, skip: (i, name, why) => {
        const key = name ?? `#${i}`;
        out.push(key);
        if (!leftOut.has(key)) cfg.log(`code repository ${name ? `"${name}"` : `item ${i}`} left out: ${why.startsWith("url") ? "its url is not allowed here" : why}`);
      } });
      leftOut.clear();
      for (const k of out) leftOut.add(k);
    } catch (e: any) { cfg.log(`code repos file unreadable, keeping last good: ${e.message}`); }
    return lastGood;
  };

  const fetchMs = cfg.fetchSec * 1000, localMs = cfg.timeoutSec * 1000;
  const git = (args: string[], env: Record<string, string | undefined> = {}, ms = localMs) => runGit(args, env, ms);
  // Calls that reach the remote: from the registry, git may use only the transports the url rules allow, whatever the url becomes
  // (an insteadOf rule in the server account's git config, a scheme git hands to a remote helper). CODE_REPOS_FILE: as before.
  const remote = cfg.registry ? { GIT_ALLOW_PROTOCOL: cfg.registry.local ? "https:http:ssh:file" : "https:http:ssh" } : {};
  const readFetched = async (name: string) => readJson<{ at: number; failedAt?: number }>(join(dirOf(name), "fetched.json")).catch(() => null);
  const mv = cfg._rename ?? rename;
  // repo.git must still come from the configured url/branch.
  const checkOrigin = async (r: CodeRepo) => {
    const o = await readJson<{ url?: string; branch?: string }>(join(dirOf(r.name), "origin.json")).catch(() => null);
    if (o && (o.url !== r.url || o.branch !== r.branch)) throw new Error("origin.json differs from the configured url/branch");
  };
  // A fetch killed by its time limit leaves git's own lock files behind; only the holder of our lock writes here, so they are stale.
  const dropStaleLocks = async (r: CodeRepo, gitDir: string, extra: string[] = []) => {
    for (const l of ["packed-refs.lock", "shallow.lock", "FETCH_HEAD.lock", join("refs", "heads", `${r.branch}.lock`), ...extra]) await rm(join(gitDir, l), { force: true }).catch(() => {});
  };

  // Old versions go; the branch head stays however old, and tmp leftovers of crashed requests go after a day. Runs inside the fetch lock.
  // A folder is renamed out of at/ before it is deleted, so a half-deleted version is never visible there; each removal is on its own.
  const cleanup = async (r: CodeRepo, gitDir: string) => {
    const tmp = join(dirOf(r.name), "tmp"), at = atDir(r.name), cutoff = cfg.now() - cfg.keepDays * 86_400_000;
    let budget = 5; // at most 5 folders per pass across at/, pr/code and pr/diff, so a cleanup cannot outlast the lock's stale time; the rest go in later passes
    try {
      const head = (await git(["--git-dir", gitDir, "rev-parse", `refs/heads/${r.branch}`])).trim();
      const commits = new Set((await readdir(at).catch(() => [] as string[])).map((n) => n.replace(/\.used$/, "")).filter((n) => /^[0-9a-f]{40}$/.test(n) && n !== head));
      for (const c of commits) {
        if (budget <= 0) break;
        try {
          const st = (await stat(join(at, `${c}.used`)).catch(() => null)) ?? (await stat(join(at, c)).catch(() => null));
          if (!st || st.mtimeMs >= cutoff) continue;
          budget--;
          const gone = join(tmp, randomUUID());
          if (await exists(join(at, c))) await mv(join(at, c), gone);
          await rm(join(at, `${c}.used`), { force: true });
          await rm(gone, { recursive: true, force: true });
        } catch (e: any) { cfg.log(`code repo ${r.name}: cleanup of ${c} failed: ${e.message}`); }
      }
    } catch (e: any) { cfg.log(`code repo ${r.name}: cleanup failed: ${e.message}`); }
    // shortcut: refs/pr/* of closed pull requests pile up in repo.git, prune old ones if disk becomes a problem
    for (const sub of ["code", "diff"]) {
      const d = join(prDir(r.name), sub);
      for (const n of await readdir(d).catch(() => [] as string[])) {
        if (budget <= 0) break;
        try {
          const st = await stat(join(d, n)).catch(() => null);
          if (!st || st.mtimeMs >= cutoff) continue;
          budget--;
          const gone = join(tmp, randomUUID());
          await mv(join(d, n), gone);
          await rm(gone, { recursive: true, force: true });
        } catch (e: any) { cfg.log(`code repo ${r.name}: cleanup of pr/${sub}/${n} failed: ${e.message}`); }
      }
    }
    for (const n of await readdir(tmp).catch(() => [] as string[])) {
      try {
        const st = await stat(join(tmp, n)).catch(() => null);
        if (st && st.mtimeMs < cfg.now() - 86_400_000) await rm(join(tmp, n), { recursive: true, force: true });
      } catch (e: any) { cfg.log(`code repo ${r.name}: tmp sweep of ${n} failed: ${e.message}`); }
    }
  };

  type Synced = { fetched: boolean; failed: boolean };
  // Clone or fetch one repo under a lock folder (nothing is left behind). `failed` means the copy we have may be old.
  const doSync = async (r: CodeRepo, deadline: number): Promise<Synced> => {
    const dir = dirOf(r.name), gitDir = join(dir, "repo.git");
    const meta = (f: string, v: unknown) => exists(join(dir, f)).then(async (ok) => { if (!ok) await writeJson(join(dir, f), v); });
    await mkdir(join(dir, "tmp"), { recursive: true });
    // fresh: nothing to do; backoff: a fetch failed less than fetchSec ago, answer from the copy; stale: fetch.
    const check = async (since: number) => {
      const f = await readFetched(r.name);
      if (!f) return "stale";
      if (cfg.now() - f.at <= fetchMs || f.at > since) return "fresh";
      return f.failedAt !== undefined && cfg.now() - f.failedAt <= fetchMs ? "backoff" : "stale";
    };
    const have0 = await exists(gitDir);
    let since = -1;
    if (have0) {
      await checkOrigin(r);
      // repo.git present but metadata missing (crash after the rename): rewrite it from the current config.
      await meta("origin.json", { url: r.url, branch: r.branch });
      await meta("fetched.json", { at: cfg.now() });
      since = (await readFetched(r.name))?.at ?? -1;
      const s = await check(Infinity);
      if (s !== "stale") return { fetched: false, failed: s === "backoff" };
    }
    let timer: NodeJS.Timeout | undefined;
    const work = withLock<Synced>(join(dir, "fetch"), async () => {
      clearTimeout(timer);
      const have = await exists(gitDir);
      if (have) {
        const s = await check(since);
        if (s !== "stale") return { fetched: false, failed: s === "backoff" };
      }
      let failed = false;
      if (!have) {
        // Clone beside the final place and rename, so repo.git is never half-written.
        const part = join(dir, "tmp", `${randomUUID()}.git`);
        try {
          await git(["clone", "--bare", "--single-branch", "--branch", r.branch, "--", r.url, part], remote, CLONE_MS);
          await renameRetry(part, gitDir).catch(async (e) => { if (!(await exists(gitDir))) throw e; });
        } finally { await rm(part, { recursive: true, force: true }); }
        await meta("origin.json", { url: r.url, branch: r.branch });
        await writeJson(join(dir, "fetched.json"), { at: cfg.now() });
      } else {
        // Bounded by what is left of this request, keeping a quarter for the local commands.
        const fetchLimit = Math.max(1000, Math.min(localMs / 2, deadline - Date.now() - localMs / 4));
        await dropStaleLocks(r, gitDir);
        try {
          await git(["--git-dir", gitDir, "fetch", "--prune", "--", "origin", `+refs/heads/${r.branch}:refs/heads/${r.branch}`], remote, fetchLimit);
          await writeJson(join(dir, "fetched.json"), { at: cfg.now() });
        } catch (e: any) {
          failed = true;
          cfg.log(`code repo ${r.name}: fetch failed, using the copy we have: ${e.message}`);
          await writeJson(join(dir, "fetched.json"), { at: (await readFetched(r.name))?.at ?? 0, failedAt: cfg.now() }).catch(() => {});
        }
      }
      await cleanup(r, gitDir);
      return { fetched: true, failed };
    }, { waitMs: Math.max(0, deadline - Date.now()), staleMs: (have0 ? localMs / 2 : CLONE_MS) + 60_000 });
    work.catch(() => {});
    if (!have0) return work.catch((e) => { throw e?.statusCode === 503 ? new CodeError("timed out") : e; });
    // With a local copy a busy or broken lock is not worth a long wait: answer from the copy.
    const fallback = (why: string): Synced => { cfg.log(`code repo ${r.name}: ${why}, using the copy we have`); return { fetched: false, failed: true }; };
    const giveUp = new Promise<Synced>((res) => { timer = setTimeout(() => res(fallback("fetch lock busy")), Math.min(cfg._lockWaitMs ?? LOCK_WAIT_MS, localMs / 2)); });
    try { return await Promise.race([work.catch((e) => fallback(`lock/fetch error ${e?.message}`)), giveUp]); } finally { clearTimeout(timer); }
  };

  // Files are written with checkout into a scratch work tree (no .git, no hooks), then the folder is renamed into place.
  const makeFolder = async (gitDir: string, name: string, commit: string, dest: string): Promise<boolean> => {
    const tmpRoot = join(dirOf(name), "tmp"), id = randomUUID(), work = join(tmpRoot, id), index = join(tmpRoot, `${id}.index`);
    await mkdir(work, { recursive: true });
    try {
      await git(["--git-dir", gitDir, "--work-tree", work, "-c", `core.hooksPath=${join(tmpRoot, "no-hooks")}`,
        // Same bytes on every host: no line-ending rewrite, no LFS filter, and links become plain text files so they cannot point out of the folder.
        "-c", "core.autocrlf=false", "-c", "core.eol=lf", "-c", "core.symlinks=false", "-c", "filter.lfs.smudge=", "-c", "filter.lfs.process=", "-c", "filter.lfs.required=false", "checkout", "-f", commit, "--", "."], { GIT_INDEX_FILE: index });
      await mkdir(dirname(dest), { recursive: true });
      try {
        await renameRetry(work, dest);
        return true;
      } catch (e: any) {
        // Another request made the same commit first; its folder is as good as ours (Windows reports EPERM).
        if (["EEXIST", "ENOTEMPTY", "EPERM"].includes(e?.code) && (await exists(dest))) return false;
        throw e;
      }
    } finally {
      await rm(work, { recursive: true, force: true });
      await rm(index, { force: true });
    }
  };

  return {
    async resolve(req) {
      const info = { commit: "", fetched: false, why: "" };
      return framed(req.signal, "repository not available", info, (t0) => `code_at repo=${req.repo} time=${req.time ?? "latest"} commit=${info.commit || "-"} fetched=${info.fetched} ms=${Date.now() - t0}${info.why ? ` error=${info.why}` : ""}`, (deadline) => resolveOnce(req, info, deadline));
    },
    async resolvePr(req) {
      const info = { commit: "", why: "" };
      return framed(req.signal, "pull request not available", info, (t0) => `code_pr repo=${req.repo} number=${req.number} head=${info.commit.slice(0, 7) || "-"} ms=${Date.now() - t0}${info.why ? ` error=${info.why}` : ""}`, (deadline) => resolvePrOnce(req, info, deadline));
    },
    names: async () => (await list()).map((r) => r.name),
    atDir,
    prDir,
    warm() {
      void list().then((rs) => Promise.all(rs.map((r) => doSync(r, Date.now() + localMs).catch((e) => cfg.log(`code repo ${r.name}: warm failed: ${e.message}`)))));
    },
  };
  // Time limit, abort and log line shared by both entry points. The work is not stopped on timeout or abort: a started fetch also serves other sessions.
  async function framed<T>(signal: AbortSignal | undefined, failure: string, info: { why: string }, line: (t0: number) => string, run: (deadline: number) => Promise<T>): Promise<T> {
    const t0 = Date.now();
    const work = run(t0 + cfg.timeoutSec * 1000);
    work.catch(() => {});
    let timer: NodeJS.Timeout | undefined, onAbort: (() => void) | undefined;
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new CodeError("timed out")), cfg.timeoutSec * 1000);
      if (signal?.aborted) reject(new CodeError("timed out"));
      else signal?.addEventListener("abort", onAbort = () => reject(new CodeError("timed out")), { once: true });
    });
    try {
      const res = await Promise.race([work, limit]);
      cfg.log(line(t0));
      return res;
    } catch (e: any) {
      info.why = e instanceof CodeError ? e.message : String(e?.message ?? e);
      cfg.log(line(t0));
      if (e instanceof CodeError) throw e;
      throw new CodeError(failure);
    } finally {
      clearTimeout(timer);
      if (onAbort) signal?.removeEventListener("abort", onAbort);
    }
  }
  async function resolvePrOnce(req: Parameters<CodeRepos["resolvePr"]>[0], info: { commit: string; why: string }, deadline: number): Promise<CodeAtResult> {
    const r = (await list()).find((x) => x.name === req.repo && req.allowed.includes(x.name));
    if (!r) throw new CodeError("unknown repository");
    if (!Number.isInteger(req.number) || req.number < 1) throw new CodeError("bad pull request number");
    const base = req.base || r.branch, n = req.number;
    if (!validBranch(base)) throw new CodeError("bad base branch");
    if (req.head && !/^[0-9a-f]{40}$/.test(req.head)) throw new CodeError("pull request head changed");
    const dir = dirOf(r.name), gitDir = join(dir, "repo.git");
    const notAvailable = (e: any): never => { cfg.log(`code repo ${r.name}: ${e.message}`); throw new CodeError("pull request not available"); };
    let head: string, baseSha: string, mergeBase: string;
    try {
      if (await exists(gitDir)) await checkOrigin(r); else await doSync(r, deadline);
      // Every call fetches (a new commit must show at once); the three commits are read inside the lock because another base would overwrite refs/pr/<n>/base.
      ({ head, baseSha, mergeBase } = await withLock(join(dir, "fetch"), async () => {
        const fetchLimit = Math.max(1000, Math.min(localMs / 2, deadline - Date.now() - localMs / 4));
        await dropStaleLocks(r, gitDir, [join("refs", "pr", String(n), "head.lock"), join("refs", "pr", String(n), "base.lock")]);
        await git(["--git-dir", gitDir, "fetch", "--", "origin", `+refs/pull/${n}/head:refs/pr/${n}/head`, `+refs/heads/${base}:refs/pr/${n}/base`], remote, fetchLimit);
        const rev = async (ref: string) => (await git(["--git-dir", gitDir, "rev-parse", "--verify", `${ref}^{commit}`])).trim();
        const [head, baseSha] = [await rev(`refs/pr/${n}/head`), await rev(`refs/pr/${n}/base`)];
        await cleanup(r, gitDir); // before the folders are checked below, so one it removes is made again
        return { head, baseSha, mergeBase: (await git(["--git-dir", gitDir, "merge-base", baseSha, head])).trim() };
      }, { waitMs: Math.max(0, deadline - Date.now()), staleMs: localMs / 2 + 60_000 }));
    } catch (e: any) { return e instanceof CodeError ? Promise.reject(e) : notAvailable(e); }
    info.commit = head;
    if (req.head && req.head !== head) throw new CodeError("pull request head changed");
    const code = join(prDir(r.name), "code", head), diff = join(prDir(r.name), "diff", `${head}-${mergeBase}`);
    let created = false;
    try {
      if (!(await exists(code))) {
        if (!req.mayCreate) throw new CodeError("too many code versions in this session");
        created = await makeFolder(gitDir, r.name, head, code);
      }
      if (!(await exists(diff))) await makeDiff(gitDir, r.name, head, mergeBase, diff);
    } catch (e) { return e instanceof CodeError ? Promise.reject(e) : notAvailable(e); }
    // cleanup goes by folder mtime, so every use renews it
    for (const d of [code, diff]) await utimes(d, cfg.now() / 1000, cfg.now() / 1000).catch((e: any) => cfg.log(`code repo ${r.name}: mtime not updated: ${e.message}`));
    const lines = [`코드 경로: ${code}`, `변경분: ${join(diff, "changes.diff")}`, `바뀐 파일 목록: ${join(diff, "files.txt")}`];
    if (await exists(join(diff, "REVIEW.md"))) lines.push(`리뷰 규칙: ${join(diff, "REVIEW.md")}`);
    lines.push(`PR: #${n}, head ${head}, 대상 브랜치 ${base} (${baseSha}), 공통 조상 ${mergeBase}`);
    return { path: code, commit: head, created, text: lines.join("\n") };
  }
  // Three files go to a scratch folder, then the folder is renamed into place. REVIEW.md comes from the merge base, not from the PR.
  async function makeDiff(gitDir: string, name: string, head: string, mergeBase: string, dest: string): Promise<void> {
    const work = join(dirOf(name), "tmp", randomUUID()), g = ["--git-dir", gitDir, "-c", "core.quotepath=false"];
    const range = ["--no-ext-diff", "--no-textconv", "--no-color", "-M", mergeBase, head, "--"];
    await mkdir(work, { recursive: true });
    try {
      await runGitToFile([...g, "diff", ...range], join(work, "changes.diff"), localMs);
      await runGitToFile([...g, "diff", "--name-status", ...range], join(work, "files.txt"), localMs);
      // Only "no such object" (git exits 1 or 128) means no rules; a timeout or any other failure must not leave a folder without them.
      const hasRules = await git([...g, "cat-file", "-e", `${mergeBase}:REVIEW.md`]).then(() => true, (e) => { if (e?.code === 1 || e?.code === 128) return false; throw e; });
      if (hasRules) await runGitToFile([...g, "show", `${mergeBase}:REVIEW.md`], join(work, "REVIEW.md"), localMs);
      await mkdir(dirname(dest), { recursive: true });
      // Another request may have made the same folder first; its copy is as good as ours.
      await renameRetry(work, dest).catch(async (e) => { if (!(await exists(dest))) throw e; });
    } finally { await rm(work, { recursive: true, force: true }); }
  }
  async function resolveOnce(req: Parameters<CodeRepos["resolve"]>[0], info: { commit: string; fetched: boolean; why: string }, deadline: number): Promise<CodeAtResult> {
      const r = (await list()).find((x) => x.name === req.repo && req.allowed.includes(x.name));
      if (!r) throw new CodeError("unknown repository");
      let seconds: number | undefined;
      if (req.time !== undefined) {
        const ms = TIME_RE.test(req.time) ? Date.parse(req.time) : NaN;
        if (Number.isNaN(ms)) throw new CodeError("time must be ISO 8601 with a time zone");
        if (ms > cfg.now()) throw new CodeError("time is in the future");
        seconds = Math.floor(ms / 1000);
      }
      const gitDir = join(dirOf(r.name), "repo.git");
      const notAvailable = (e: any): never => { cfg.log(`code repo ${r.name}: ${e.message}`); throw new CodeError("repository not available"); };
      let commit: string, when: string, fetchedAt = "", failed = false;
      try {
        ({ fetched: info.fetched, failed } = await doSync(r, deadline));
        const ref = `refs/heads/${r.branch}`;
        commit = (seconds === undefined
          ? await git(["--git-dir", gitDir, "rev-parse", ref])
          : await git(["--git-dir", gitDir, "rev-list", "-1", "--first-parent", `--before=${seconds}`, ref])).trim();
        when = commit ? (await git(["--git-dir", gitDir, "log", "-1", "--format=%cI", commit])).trim() : "";
        fetchedAt = new Date(JSON.parse(await readFile(join(dirOf(r.name), "fetched.json"), "utf8")).at).toISOString();
      } catch (e) { return e instanceof CodeError ? Promise.reject(e) : notAvailable(e); }
      info.commit = commit;
      if (!commit) throw new CodeError(`no commit on ${r.branch} at or before ${req.time}`);
      const dest = join(atDir(r.name), commit);
      let created = false;
      if (!(await exists(dest))) {
        if (!req.mayCreate) throw new CodeError("too many code versions in this session");
        try { created = await makeFolder(gitDir, r.name, commit, dest); } catch (e) { return notAvailable(e); }
      }
      // The .used mtime tells cleanup which versions are still wanted.
      const used = `${dest}.used`;
      try { await writeFile(used, "", { flag: "a" }); await utimes(used, cfg.now() / 1000, cfg.now() / 1000); } catch (e: any) { cfg.log(`code repo ${r.name}: .used not updated: ${e.message}`); }
      const basis = req.time !== undefined
        ? `요청 시각 ${req.time} 기준으로 고른 추정이다(배포 기록이 아니라 커밋 시각 기준).`
        : `최신 배포 코드다(마지막으로 받아 온 시각 ${fetchedAt}).`;
      const lines = [`경로: ${dest}`, `커밋: ${commit} (${when})`, `브랜치: ${r.branch}`, basis];
      if (failed) lines.push("원격에서 최신 내용을 받아 오지 못해 이미 가진 사본으로 답한다.");
      return { path: dest, commit, created, text: lines.join("\n") };
  }
}
