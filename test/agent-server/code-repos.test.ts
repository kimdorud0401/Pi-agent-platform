import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { acquireLease, releaseLease } from "../../src/shared/lease.ts";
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

const setup = (o: { fetchSec?: number; timeoutSec?: number; keepDays?: number } = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "code-repos-"));
  const origin = makeOrigin(dir);
  const file = path.join(dir, "repos.json");
  fs.writeFileSync(file, JSON.stringify([{ name: "r1", url: origin, branch: "release" }]));
  const root = path.join(dir, "code");
  const logs: string[] = [];
  let now = NOW;
  const repos = createCodeRepos({ file, root, instanceId: "i1", fetchSec: o.fetchSec ?? 60, keepDays: o.keepDays ?? 7, timeoutSec: o.timeoutSec ?? 60, now: () => now, log: (m) => logs.push(m) });
  const ask = (time?: string, extra: Record<string, unknown> = {}) => repos.resolve({ repo: "r1", time, allowed: ["r1"], mayCreate: true, ...extra });
  return { dir, root, repos, ask, logs, file, origin: path.join(dir, "origin"), setNow: (t: number) => { now = t; }, now: () => now };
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

const addCommit = (origin: string, text: string, date: string) => {
  fs.writeFileSync(path.join(origin, "a.txt"), text);
  const env = { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
  execFileSync("git", ["add", "."], { cwd: origin, env });
  execFileSync("git", ["commit", "-m", text], { cwd: origin, env });
};
const DAY = 86_400_000;
const leaseOf = (root: string) => path.join(root, "r1", "lease.json");

test("fetchSec 안에서는 받아 오지 않고, 지나면 받아 온다(time 요청도)", async () => {
  const { ask, origin, setNow } = setup({ fetchSec: 60 });
  assert.equal(read((await ask()).path), "v3");
  addCommit(origin, "v4", "2026-05-01T00:00:00Z");
  setNow(NOW + 30_000);
  assert.equal(read((await ask()).path), "v3");
  setNow(NOW + 61_000);
  assert.equal(read((await ask("2026-05-02T00:00:00Z")).path), "v4");
  assert.equal(read((await ask()).path), "v4");
});

test("받아 오기 실패: 가진 사본으로 답하고 알린다, 사본이 없으면 repository not available", async () => {
  const { ask, origin, setNow, repos, file, dir } = setup();
  await ask();
  fs.rmSync(origin, { recursive: true, force: true });
  setNow(NOW + 120_000);
  const r = await ask();
  assert.equal(read(r.path), "v3");
  assert.ok(r.text.includes("받아 오지 못해"));
  fs.writeFileSync(file, JSON.stringify([{ name: "r2", url: path.join(dir, "missing"), branch: "release" }]));
  await rejects(repos.resolve({ repo: "r2", allowed: ["r2"], mayCreate: true }), "repository not available");
});

test("origin.json과 설정이 다르면 repository not available", async () => {
  const { ask, file, origin, logs } = setup();
  await ask();
  fs.writeFileSync(file, JSON.stringify([{ name: "r1", url: origin, branch: "other" }]));
  await rejects(ask(), "repository not available");
  assert.ok(logs.some((l) => l.includes("origin.json")));
});

test("설정 파일을 다시 읽고, 깨지면 직전 내용을 유지한다", async () => {
  const { repos, file, origin, logs } = setup();
  fs.writeFileSync(file, JSON.stringify([{ name: "r1", url: origin, branch: "release" }, { name: "r2", url: origin, branch: "release" }]));
  assert.deepEqual(await repos.names(), ["r1", "r2"]);
  fs.writeFileSync(file, "{broken");
  const before = logs.length;
  assert.deepEqual(await repos.names(), ["r1", "r2"]);
  assert.equal(logs.length, before + 1);
});

test("같은 요청 10개를 동시에 보내도 모두 성공한다", async () => {
  const { ask, root } = setup();
  const rs = await Promise.all(Array.from({ length: 10 }, () => ask("2026-02-10T00:00:00Z")));
  assert.equal(new Set(rs.map((r) => r.path)).size, 1);
  assert.ok(rs.filter((r) => r.created).length <= 1);
  assert.equal(read(rs[0].path), "v2");
  assert.deepEqual(fs.readdirSync(path.join(root, "r1", "tmp")), []);
});

test("다른 소유자의 임대가 풀리면 기다리던 요청이 끝난다", async () => {
  const { ask, origin, setNow, root } = setup();
  await ask();
  addCommit(origin, "v4", "2026-05-01T00:00:00Z");
  setNow(NOW + 120_000);
  assert.ok(await acquireLease(leaseOf(root), "other", "other", 60_000));
  let done = false;
  const p = ask().then((r) => { done = true; return r; });
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(done, false);
  await releaseLease(leaseOf(root), "other");
  assert.equal(read((await p).path), "v4");
});

test("임대가 안 풀리면 timeoutSec 뒤 timed out", async () => {
  const { ask, setNow, root } = setup({ timeoutSec: 1 });
  await ask();
  setNow(NOW + 120_000);
  assert.ok(await acquireLease(leaseOf(root), "other", "other", 60_000));
  try { await rejects(ask(), "timed out"); } finally { await releaseLease(leaseOf(root), "other"); }
});

test("기다리는 중 abort하면 곧 timed out으로 거절된다", async () => {
  const { ask, setNow, root } = setup({ timeoutSec: 30 });
  await ask();
  setNow(NOW + 120_000);
  assert.ok(await acquireLease(leaseOf(root), "other", "other", 60_000));
  const ac = new AbortController();
  const t0 = Date.now();
  const p = ask(undefined, { signal: ac.signal });
  setTimeout(() => ac.abort(), 100);
  try { await rejects(p, "timed out"); assert.ok(Date.now() - t0 < 2000); } finally { await releaseLease(leaseOf(root), "other"); }
});

test("정리: 오래된 커밋 폴더와 하루 넘은 tmp만 지우고 브랜치 맨 앞은 남긴다", async () => {
  const { ask, origin, setNow, root, now } = setup({ keepDays: 7, fetchSec: 60 });
  const v2 = await ask("2026-02-10T00:00:00Z");
  const v3 = await ask();
  const stale = path.join(root, "r1", "tmp", "stale"), fresh = path.join(root, "r1", "tmp", "fresh");
  fs.mkdirSync(stale);
  fs.mkdirSync(fresh);
  fs.utimesSync(stale, (NOW - 2 * DAY) / 1000, (NOW - 2 * DAY) / 1000);
  setNow(NOW + 8 * DAY);
  fs.utimesSync(fresh, now() / 1000, now() / 1000);
  addCommit(origin, "v4", "2026-05-01T00:00:00Z");
  const v4 = await ask();
  assert.equal(read(v4.path), "v4");
  assert.ok(!fs.existsSync(v2.path) && !fs.existsSync(`${v2.path}.used`));
  assert.ok(!fs.existsSync(v3.path));
  assert.ok(fs.existsSync(v4.path));
  assert.deepEqual(fs.readdirSync(path.join(root, "r1", "tmp")).sort(), ["fresh"]);
  // The head stays however old it gets.
  setNow(NOW + 40 * DAY);
  await ask();
  assert.ok(fs.existsSync(v4.path));
});

test("warm: repo.git이 생기고, 틀린 주소는 던지지 않고 log에 남긴다", async () => {
  const { repos, root, file, logs, dir } = setup();
  repos.warm();
  for (let i = 0; i < 50 && !fs.existsSync(path.join(root, "r1", "repo.git")); i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(fs.existsSync(path.join(root, "r1", "repo.git")));
  fs.writeFileSync(file, JSON.stringify([{ name: "bad", url: path.join(dir, "nowhere"), branch: "release" }]));
  repos.warm();
  for (let i = 0; i < 50 && !logs.some((l) => l.includes("warm failed")); i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(logs.some((l) => l.includes("warm failed")));
});
