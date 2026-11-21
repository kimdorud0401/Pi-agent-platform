import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, mkdir, readFile, rename, rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assertName } from "../shared/names.ts";
import { writeJson } from "../shared/json-file.ts";

export type CodeRepo = { name: string; url: string; branch: string };
export class CodeError extends Error {}

export function parseCodeRepos(text: string): CodeRepo[] {
  const bad = (why: string): never => { throw new Error(`CODE_REPOS_FILE: ${why}`); };
  let v: unknown;
  try { v = JSON.parse(text); } catch { return bad("not valid JSON"); }
  if (!Array.isArray(v)) return bad("must be an array");
  const seen = new Set<string>();
  return v.map((it, i) => {
    if (typeof it !== "object" || it === null || Array.isArray(it)) return bad(`item ${i} must be an object`);
    const { name, url, branch } = it as Record<string, unknown>;
    if (typeof name !== "string") return bad(`item ${i}: name must be a string`);
    try { assertName("repository", name); } catch (e: any) { return bad(`item ${i}: ${e.message}`); }
    if (typeof url !== "string" || !url) return bad(`item ${i}: url must be a non-empty string`);
    if (typeof branch !== "string" || !branch) return bad(`item ${i}: branch must be a non-empty string`);
    if (seen.has(name)) return bad(`duplicate name "${name}"`);
    seen.add(name);
    return { name, url, branch };
  });
}

export type CodeAtResult = { path: string; commit: string; text: string; created: boolean };
export type CodeReposConfig = {
  file: string; root: string; instanceId: string; fetchSec: number; keepDays: number; timeoutSec: number;
  now: () => number; log: (m: string) => void;
};
export type CodeRepos = {
  names(): Promise<string[]>;
  atDir(name: string): string;
  resolve(req: { repo: string; time?: string; allowed: string[]; mayCreate: boolean; signal?: AbortSignal }): Promise<CodeAtResult>;
  warm(): void;
};

// GIT_LFS_SKIP_SMUDGE: never download LFS objects while checking out.
const git = (args: string[], env: Record<string, string | undefined> = {}) =>
  new Promise<string>((resolve, reject) =>
    execFile("git", args, { env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_LFS_SKIP_SMUDGE: "1", ...env }, maxBuffer: 16 << 20, windowsHide: true }, (err, out, errOut) =>
      err ? reject(new Error(`git ${args[0]} failed: ${errOut || err.message}`)) : resolve(out)));

export async function gitAvailable(): Promise<boolean> {
  try { await git(["--version"]); return true; } catch { return false; }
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
  let lastGood: CodeRepo[] = [];

  const list = async (): Promise<CodeRepo[]> => {
    try { lastGood = parseCodeRepos(await readFile(cfg.file, "utf8")); } catch (e: any) { cfg.log(`code repos file unreadable, keeping last good: ${e.message}`); }
    return lastGood;
  };

  // One clone per repo at a time inside this process.
  const cloning = new Map<string, Promise<void>>();
  const ensureRepo = (r: CodeRepo): Promise<void> => {
    const gitDir = join(dirOf(r.name), "repo.git");
    let p = cloning.get(r.name);
    if (!p) {
      p = (async () => {
        const meta = (f: string, v: unknown) => exists(join(dirOf(r.name), f)).then(async (ok) => { if (!ok) await writeJson(join(dirOf(r.name), f), v); });
        await mkdir(join(dirOf(r.name), "tmp"), { recursive: true });
        if (!(await exists(gitDir))) {
          // Clone beside the final place and rename, so repo.git is never half-written.
          const part = join(dirOf(r.name), "tmp", `${randomUUID()}.git`);
          try {
            await git(["clone", "--bare", "--single-branch", "--branch", r.branch, "--", r.url, part]);
            await renameRetry(part, gitDir).catch(async (e) => { if (!(await exists(gitDir))) throw e; });
          } finally { await rm(part, { recursive: true, force: true }); }
        }
        // repo.git present but metadata missing (crash after the rename): rewrite it from the current config.
        await meta("origin.json", { url: r.url, branch: r.branch });
        await meta("fetched.json", { at: cfg.now() });
      })().finally(() => cloning.delete(r.name));
      cloning.set(r.name, p);
    }
    return p;
  };

  // Files are written with checkout into a scratch work tree (no .git, no hooks), then the folder is renamed into place.
  const makeFolder = async (gitDir: string, name: string, commit: string, dest: string): Promise<boolean> => {
    const tmpRoot = join(dirOf(name), "tmp"), id = randomUUID(), work = join(tmpRoot, id), index = join(tmpRoot, `${id}.index`);
    await mkdir(work, { recursive: true });
    try {
      await git(["--git-dir", gitDir, "--work-tree", work, "-c", `core.hooksPath=${join(tmpRoot, "no-hooks")}`,
        // Same bytes on every host: no line-ending rewrite, no LFS filter, and links become plain text files so they cannot point out of the folder.
        "-c", "core.autocrlf=false", "-c", "core.eol=lf", "-c", "core.symlinks=false", "-c", "filter.lfs.smudge=", "-c", "filter.lfs.process=", "-c", "filter.lfs.required=false", "checkout", "-f", commit, "--", "."], { GIT_INDEX_FILE: index });
      await mkdir(atDir(name), { recursive: true });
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
      try { return await resolveOnce(req); } catch (e: any) {
        if (e instanceof CodeError) throw e;
        cfg.log(`code repo ${req.repo}: ${e?.message ?? e}`);
        throw new CodeError("repository not available");
      }
    },
    names: async () => (await list()).map((r) => r.name),
    atDir,
    warm() {
      void list().then((rs) => Promise.all(rs.map((r) => ensureRepo(r).catch((e) => cfg.log(`code repo ${r.name}: warm failed: ${e.message}`)))));
    },
  };
  async function resolveOnce(req: Parameters<CodeRepos["resolve"]>[0]): Promise<CodeAtResult> {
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
      let commit: string, when: string, fetchedAt = "";
      try {
        await ensureRepo(r);
        const ref = `refs/heads/${r.branch}`;
        commit = (seconds === undefined
          ? await git(["--git-dir", gitDir, "rev-parse", ref])
          : await git(["--git-dir", gitDir, "rev-list", "-1", "--first-parent", `--before=${seconds}`, ref])).trim();
        when = commit ? (await git(["--git-dir", gitDir, "log", "-1", "--format=%cI", commit])).trim() : "";
        fetchedAt = new Date(JSON.parse(await readFile(join(dirOf(r.name), "fetched.json"), "utf8")).at).toISOString();
      } catch (e) { return notAvailable(e); }
      if (!commit) throw new CodeError(`no commit on ${r.branch} at or before ${req.time}`);
      const dest = join(atDir(r.name), commit);
      let created = false;
      if (!(await exists(dest))) {
        if (!req.mayCreate) throw new CodeError("too many code versions in this session");
        try { created = await makeFolder(gitDir, r.name, commit, dest); } catch (e) { return notAvailable(e); }
      }
      // The .used mtime tells cleanup (later task) which versions are still wanted.
      const used = `${dest}.used`;
      try { await writeFile(used, "", { flag: "a" }); await utimes(used, cfg.now() / 1000, cfg.now() / 1000); } catch (e: any) { cfg.log(`code repo ${r.name}: .used not updated: ${e.message}`); }
      const basis = req.time !== undefined
        ? `요청 시각 ${req.time} 기준으로 고른 추정이다(배포 기록이 아니라 커밋 시각 기준).`
        : `최신 배포 코드다(마지막으로 받아 온 시각 ${fetchedAt}).`;
      return { path: dest, commit, created, text: [`경로: ${dest}`, `커밋: ${commit} (${when})`, `브랜치: ${r.branch}`, basis].join("\n") };
  }
}
