import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { CodeError, createCodeRepos, gitAvailable, parseCodeRepos } from "../../src/agent-server/code-repos.ts";

const NOW = Date.parse("2026-06-01T00:00:00Z");

// Origin with three commits on branch "release", one per month, a.txt = v1/v2/v3.
const makeOrigin = (dir: string) => {
  const origin = path.join(dir, "origin");
  fs.mkdirSync(origin, { recursive: true });
  const git = (args: string[], date?: string) =>
    execFileSync("git", args, { cwd: origin, stdio: "pipe", env: { ...process.env, ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}) } });
  git(["init", "-b", "release"]);
  git(["config", "user.name", "t"]);
  git(["config", "user.email", "t@example.com"]);
  git(["config", "core.autocrlf", "false"]);
  for (const [i, date] of ["2026-01-10T00:00:00Z", "2026-02-10T00:00:00Z", "2026-03-10T00:00:00Z"].entries()) {
    fs.writeFileSync(path.join(origin, "a.txt"), `v${i + 1}`);
    fs.writeFileSync(path.join(origin, "lf.txt"), "a\nb\n");
    git(["add", "."]);
    git(["commit", "-m", `c${i + 1}`], date);
  }
  return origin;
};

const setup = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "code-repos-"));
  const origin = makeOrigin(dir);
  const file = path.join(dir, "repos.json");
  fs.writeFileSync(file, JSON.stringify([{ name: "r1", url: origin, branch: "release" }]));
  const root = path.join(dir, "code");
  const logs: string[] = [];
  const repos = createCodeRepos({ file, root, instanceId: "i1", fetchSec: 60, keepDays: 7, timeoutSec: 60, now: () => NOW, log: (m) => logs.push(m) });
  const ask = (time?: string, extra: Record<string, unknown> = {}) => repos.resolve({ repo: "r1", time, allowed: ["r1"], mayCreate: true, ...extra });
  return { dir, root, repos, ask, logs };
};
const read = (p: string) => fs.readFileSync(path.join(p, "a.txt"), "utf8");
const rejects = (p: Promise<unknown>, message: string) => assert.rejects(p, (e: any) => e instanceof CodeError && e.message === message);

test("git이 있다", async () => assert.equal(await gitAvailable(), true));

test("parseCodeRepos: 올바른 배열과 잘못된 모양", () => {
  const ok = [{ name: "r1", url: "u", branch: "main" }];
  assert.deepEqual(parseCodeRepos(JSON.stringify(ok)), ok);
  for (const bad of [
    "{}", "not json", JSON.stringify([{ name: "../x", url: "u", branch: "b" }]), JSON.stringify([{ name: "r", url: "", branch: "b" }]),
    JSON.stringify([{ name: "r", url: "u", branch: "" }]), JSON.stringify([ok[0], ok[0]]),
  ]) assert.throws(() => parseCodeRepos(bad), /^Error: CODE_REPOS_FILE:/);
});

test("time 없이 최신 커밋 폴더를 만든다", async () => {
  const { root, repos, ask } = setup();
  assert.deepEqual(await repos.names(), ["r1"]);
  const r = await ask();
  assert.equal(read(r.path), "v3");
  assert.equal(r.created, true);
  assert.match(r.commit, /^[0-9a-f]{40}$/);
  assert.equal(r.path, path.join(repos.atDir("r1"), r.commit));
  assert.equal(repos.atDir("r1"), path.join(root, "r1", "at"));
  for (const s of [r.path, r.commit, "release"]) assert.ok(r.text.includes(s));
  assert.ok(!r.text.includes("추정"));
  assert.ok(!fs.existsSync(path.join(r.path, ".git")));
  const tmp = path.join(root, "r1", "tmp");
  assert.deepEqual(fs.existsSync(tmp) ? fs.readdirSync(tmp) : [], []);
  assert.ok(fs.existsSync(`${r.path}.used`));
});

test("time으로 커밋을 고른다", async () => {
  const { ask } = setup();
  for (const [time, want] of [["2026-02-10T00:00:00Z", "v2"], ["2026-02-09T23:59:59Z", "v1"], ["2026-02-20T09:00:00+09:00", "v2"]]) {
    const r = await ask(time);
    assert.equal(read(r.path), want, time);
    assert.ok(r.text.includes("추정") && r.text.includes(time));
  }
});

test("고정 오류 문구", async () => {
  const { repos, ask } = setup();
  await rejects(ask("2026-01-01T00:00:00Z"), "no commit on release at or before 2026-01-01T00:00:00Z");
  for (const t of ["2026-02-10 00:00:00", "어제"]) await rejects(ask(t), "time must be ISO 8601 with a time zone");
  await rejects(ask("2027-01-01T00:00:00Z"), "time is in the future");
  await rejects(repos.resolve({ repo: "nope", allowed: ["nope"], mayCreate: true }), "unknown repository");
  await rejects(repos.resolve({ repo: "r1", allowed: [], mayCreate: true }), "unknown repository");
});

test("같은 요청은 다시 만들지 않고, 한도는 새로 만들 때만 막는다", async () => {
  const { ask } = setup();
  await rejects(ask(undefined, { mayCreate: false }), "too many code versions in this session");
  const a = await ask();
  const b = await ask(undefined, { mayCreate: false });
  assert.equal(b.created, false);
  assert.equal(b.path, a.path);
});

test("동시에 같은 커밋을 만들어도 둘 다 성공한다", async () => {
  const { ask, root } = setup();
  const [a, b] = await Promise.all([ask(), ask()]);
  assert.equal(a.path, b.path);
  assert.equal(read(a.path), "v3");
  const tmp = path.join(root, "r1", "tmp");
  assert.deepEqual(fs.readdirSync(tmp), []);
});

test("호스트 git 설정과 상관없이 줄 끝이 그대로다", async () => {
  const { ask } = setup();
  const env = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.autocrlf", GIT_CONFIG_VALUE_0: "true" };
  Object.assign(process.env, env);
  try {
    const r = await ask();
    assert.equal(fs.readFileSync(path.join(r.path, "lf.txt"), "utf8"), "a\nb\n");
  } finally { for (const k of Object.keys(env)) delete process.env[k]; }
});

test("fetched.json이 없어진 저장소도 다음 요청에서 다시 쓰고 성공한다", async () => {
  const { ask, root } = setup();
  await ask();
  fs.rmSync(path.join(root, "r1", "fetched.json"));
  assert.equal(read((await ask("2026-02-10T00:00:00Z")).path), "v2");
  assert.ok(fs.existsSync(path.join(root, "r1", "fetched.json")));
  assert.deepEqual(fs.readdirSync(path.join(root, "r1", "tmp")), []);
});

test("resolve에서 새는 일반 오류는 repository not available로 바뀐다", async () => {
  const { repos, logs } = setup();
  fs.mkdirSync(path.join(repos.atDir("r1"), ".."), { recursive: true });
  fs.writeFileSync(repos.atDir("r1"), "file, not a folder");
  await rejects(repos.resolve({ repo: "r1", allowed: ["r1"], mayCreate: true }), "repository not available");
  assert.ok(logs.length > 0);
});
