import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { createCodeRepos } from "../../src/agent-server/code-repos.ts";
import { paths } from "../../src/shared/paths.ts";

const dirs: string[] = [];
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "code-reg-")); dirs.push(d); return d; };

const setup = (local: boolean | null = false, dir = tmp(), fetchSec = 60) => {
  const file = path.join(dir, "registry", "code-repos.json"), logs: string[] = [];
  // local null: CODE_REPOS_FILE mode on the same file
  const repos = createCodeRepos({ file, root: path.join(dir, "code"), ...(local === null ? {} : { registry: { local } }), fetchSec, keepDays: 7, timeoutSec: 60, now: Date.now, log: (m) => logs.push(m) });
  const write = (v: unknown) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof v === "string" ? v : JSON.stringify(v)); };
  return { repos, logs, write, dir };
};

test("등록부: 파일이 없으면 빈 목록이고 기록을 남기지 않는다", async () => {
  const { repos, logs } = setup();
  assert.deepEqual(await repos.names(), []);
  assert.deepEqual(logs, []);
});

test("등록부: 주소 규칙에 맞지 않는 항목은 건너뛰고 이름마다 한 번만 남긴다, 깨진 파일은 직전 내용을 쓴다", async () => {
  const { repos, logs, write } = setup();
  write([{ name: "ok", url: "https://h/ok.git", branch: "main" }, { name: "bad", url: "ext::sh -c secret", branch: "main" }, { name: "dir", url: "C:/repos/dir", branch: "main" }]);
  assert.deepEqual(await repos.names(), ["ok"]);
  assert.deepEqual(await repos.names(), ["ok"]);
  assert.deepEqual(logs, ['code repository "bad" left out: its url is not allowed here', 'code repository "dir" left out: its url is not allowed here']);
  write("{broken");
  assert.deepEqual(await repos.names(), ["ok"]);
  assert.match(logs.at(-1)!, /^code repos file unreadable, keeping last good: code-repos\.json: not valid JSON$/);
  await assert.rejects(repos.resolve({ repo: "bad", allowed: ["bad"], mayCreate: true }), /unknown repository/);
});

test("등록부: 고쳤다가 다시 깨진 항목은 다시 남기고, 너무 긴 주소는 그 항목만 뺀다", async () => {
  const { repos, logs, write } = setup();
  const bad = { name: "r", url: "ext::x", branch: "main" }, good = { name: "r", url: "https://h/r.git", branch: "main" };
  write([bad]); await repos.names();
  write([good]); assert.deepEqual(await repos.names(), ["r"]);
  write([bad]); assert.deepEqual(await repos.names(), []);
  assert.equal(logs.filter((l) => l === 'code repository "r" left out: its url is not allowed here').length, 2, logs.join("\n"));
  write([{ name: "long", url: `x://${":".repeat(5000)}@h`, branch: "main" }, good]);
  assert.deepEqual(await repos.names(), ["r"]);
  assert.equal(logs.at(-1), 'code repository "long" left out: its url is not allowed here');
});

test("등록부: 규칙에 걸린 항목(인증 정보 포함)은 그것만 빼고, 지운 항목은 바로 빠진다. 처음 읽을 때도 맞는 항목은 남는다", async () => {
  const { repos, logs, write } = setup();
  const R = (name: string, url = `https://h/${name}.git`, branch = "main") => ({ name, url, branch });
  write([R("a"), R("b")]);
  assert.deepEqual(await repos.names(), ["a", "b"]);
  write([R("a"), R("c", "https://u:tok-secret@h/c.git")]);
  assert.deepEqual(await repos.names(), ["a"]);
  assert.deepEqual(logs, ['code repository "c" left out: its url is not allowed here']);
  const cold = setup();
  cold.write([R("x", "https://tok-secret@h/x.git"), R("ok"), { name: "../y", url: "https://h/y", branch: "main" }, R("br", undefined, "a.lock/b"), R("nourl", "")]);
  assert.deepEqual(await cold.repos.names(), ["ok"]);
  assert.deepEqual(cold.logs, ['code repository "x" left out: its url is not allowed here', "code repository item 2 left out: invalid repository name",
    'code repository "br" left out: branch must be a valid git branch name (A-Z a-z 0-9 . _ / -)', 'code repository "nourl" left out: its url is not allowed here']);
  assert.ok(!cold.logs.join("\n").includes("secret"));
  await cold.repos.names();
  assert.equal(cold.logs.length, 4); // once per entry
});

test("등록부: 대소문자만 다른 이름은 뒤의 것을 뺀다(Windows에서 같은 폴더)", async () => {
  const { repos, logs, write } = setup();
  write([{ name: "Api", url: "https://h/a.git", branch: "main" }, { name: "api", url: "https://h/b.git", branch: "main" }]);
  assert.deepEqual(await repos.names(), ["Api"]);
  assert.deepEqual(logs, ['code repository "api" left out: duplicate name "api"']);
});

test("등록부: 1 MiB나 50개를 넘는 파일은 통째로 직전 내용을 쓴다", async () => {
  const { repos, logs, write } = setup();
  write([{ name: "a", url: "https://h/a.git", branch: "main" }]);
  await repos.names();
  write(Array.from({ length: 51 }, (_, i) => ({ name: `r${i}`, url: "https://h/a.git", branch: "main" })));
  assert.deepEqual(await repos.names(), ["a"]);
  assert.equal(logs.at(-1), "code repos file unreadable, keeping last good: code-repos.json: at most 50 items");
  write("[" + " ".repeat(1 << 20) + "]");
  assert.deepEqual(await repos.names(), ["a"]);
  assert.equal(logs.at(-1), "code repos file unreadable, keeping last good: code-repos.json: file is larger than 1 MiB");
});

// An insteadOf rule in the server account's git config turns an accepted https url into a local folder.
test("등록부: git이 주소를 다른 방식으로 바꿔도 허용한 방식만 쓴다(로컬이 꺼져 있으면 폴더로 받지 않는다)", async () => {
  const dir = tmp(), origin = path.join(dir, "origin");
  fs.mkdirSync(origin);
  const g = (args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: origin, stdio: "pipe" });
  g(["init", "-b", "main"]);
  fs.writeFileSync(path.join(origin, "a.txt"), "v1");
  g(["add", "."]); g(["commit", "-m", "c1"]);
  const cfgFile = path.join(dir, "gitconfig");
  fs.writeFileSync(cfgFile, `[url "${dir.replaceAll("\\", "/")}/"]\n\tinsteadOf = https://example.invalid/\n`);
  const saved = { g: process.env.GIT_CONFIG_GLOBAL, s: process.env.GIT_CONFIG_NOSYSTEM };
  process.env.GIT_CONFIG_GLOBAL = cfgFile; // no user or system config: only this rule
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  try {
    const entry = [{ name: "r", url: "https://example.invalid/origin", branch: "main" }];
    const ask = (repos: ReturnType<typeof createCodeRepos>) => repos.resolve({ repo: "r", allowed: ["r"], mayCreate: true });
    // CODE_REPOS_FILE mode: unchanged, the rewrite works (so the rule is in effect)
    const file = setup(null);
    file.write(entry);
    assert.match((await ask(file.repos)).text, /커밋: [0-9a-f]{40}/);
    const off = setup(false);
    off.write(entry);
    await assert.rejects(ask(off.repos), /repository not available/);
    assert.ok(off.logs.some((l) => /transport 'file' not allowed/.test(l)), off.logs.join("\n"));
    // both fetch paths, on the copy the file mode made: refused too
    const again = setup(false, file.dir, 0);
    assert.match((await ask(again.repos)).text, /이미 가진 사본으로 답한다/);
    await assert.rejects(again.repos.resolvePr({ repo: "r", number: 1, allowed: ["r"], mayCreate: true }), /pull request not available/);
    assert.equal(again.logs.filter((l) => /transport 'file' not allowed/.test(l)).length, 2, again.logs.join("\n"));
    const on = setup(true);
    on.write([{ name: "r", url: origin, branch: "main" }]);
    assert.match((await ask(on.repos)).text, /커밋: [0-9a-f]{40}/);
  } finally {
    for (const [k, v] of [["GIT_CONFIG_GLOBAL", saved.g], ["GIT_CONFIG_NOSYSTEM", saved.s]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

test("등록부: CODE_LOCAL_REPOS면 절대 경로 폴더를 읽는다", async () => {
  const { repos, logs, write } = setup(true);
  write([{ name: "dir", url: "C:/repos/dir", branch: "main" }, { name: "posix", url: "/srv/x", branch: "main" }]);
  assert.deepEqual(await repos.names(), ["dir", "posix"]);
  assert.deepEqual(logs, []);
});

// The real main.ts; without git means PATH is one empty folder.
const freePort = () => new Promise<number>((res) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); }); });
const MAIN = path.resolve(import.meta.dirname, "../../src/agent-server/main.ts");
const baseEnv = (base: string, port: number, pathVar: string) => ({ PATH: pathVar, SystemRoot: process.env.SystemRoot, NFS_ROOT: path.join(base, "nfs"), LOG_ROOT: path.join(base, "logs"),
  INTERNAL_TOKEN: "t", ADVERTISE_ADDR: `127.0.0.1:${port}`, PORT: String(port), LISTEN_HOST: "127.0.0.1", LOCAL_RUN_DIR: path.join(base, "run"), TEMP: base, TMP: base, TMPDIR: base });

async function healthOf(env: Record<string, string | undefined>, port: number) {
  const c = spawn(process.execPath, [MAIN], { env, stdio: ["ignore", "pipe", "pipe"] });
  const exited = new Promise((r) => c.once("exit", r)); // taken now: an exit before the loop sees it must not leave finally waiting
  let out = "";
  c.stdout.on("data", (d) => (out += d));
  c.stderr.on("data", (d) => (out += d));
  try {
    for (const end = Date.now() + 20_000; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) {
      if (c.exitCode !== null) throw new Error(`exited: ${out}`);
      const r = await fetch(`http://127.0.0.1:${port}/internal/health`, { headers: { "x-internal-token": "t" } }).catch(() => null);
      if (r?.ok) return { health: await r.json() as any, out };
    }
    throw new Error(`no health: ${out}`);
  } finally { c.kill(); await exited; }
}

test("main: CODE_REPOS_FILE 없이 git도 없으면 시작하고 health code는 no-git, 한 줄 남긴다", async () => {
  const base = tmp(), port = await freePort();
  const { health, out } = await healthOf(baseEnv(base, port, tmp()), port);
  assert.equal(health.code, "no-git");
  assert.equal(out.split("code repositories are off: git is not available").length - 1, 1, out);
});

test("main: git이 있으면 등록부 방식(registry), CODE_REPOS_FILE이면 file", async () => {
  const base = tmp(), port = await freePort();
  assert.equal((await healthOf(baseEnv(base, port, process.env.PATH!), port)).health.code, "registry");
  const file = path.join(base, "repos.json");
  fs.writeFileSync(file, "[]");
  const port2 = await freePort();
  assert.equal((await healthOf({ ...baseEnv(base, port2, process.env.PATH!), CODE_REPOS_FILE: file }, port2)).health.code, "file");
  assert.equal(paths(base, "x").codeReposFile, path.join(base, "agent", "registry", "code-repos.json"));
});

test("main: CODE_REPOS_FILE이 있는데 git이 없으면 지금처럼 시작하지 않는다", () => {
  const base = tmp(), file = path.join(base, "repos.json");
  fs.writeFileSync(file, "[]");
  const r = spawnSync(process.execPath, [MAIN], { env: { ...baseEnv(base, 65533, tmp()), CODE_REPOS_FILE: file }, encoding: "utf8", timeout: 20_000 });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /CODE_REPOS_FILE is set but git is not available/);
});
