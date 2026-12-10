import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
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

const setup = (local = false) => {
  const dir = tmp(), file = path.join(dir, "registry", "code-repos.json"), logs: string[] = [];
  const repos = createCodeRepos({ file, root: path.join(dir, "code"), registry: { local }, fetchSec: 60, keepDays: 7, timeoutSec: 60, now: Date.now, log: (m) => logs.push(m) });
  const write = (v: unknown) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof v === "string" ? v : JSON.stringify(v)); };
  return { repos, logs, write };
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
  } finally { c.kill(); await new Promise((r) => c.once("exit", r)); }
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
