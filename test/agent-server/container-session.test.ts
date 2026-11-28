import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { StartSpec } from "../../src/agent-server/adapter.ts";
import { containerName, hash8 } from "../../src/agent-server/container.ts";
import type { ContainerSetup } from "../../src/agent-server/container.ts";
import { CODE_TOOL_PATH, SCRIPT_TOOL_PATH, piAdapter } from "../../src/agent-server/pi-adapter.ts";
import { SessionManager } from "../../src/agent-server/session-manager.ts";
import type { ManagerConfig } from "../../src/agent-server/session-manager.ts";
import { createGeneration, readLease } from "../../src/shared/lease.ts";
import { paths } from "../../src/shared/paths.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const FAKE_PI = path.resolve(import.meta.dirname, "../fixtures/fake-pi.mjs");
const FAKE_RUNTIME = path.resolve(import.meta.dirname, "../fixtures/fake-runtime.mjs");
const GUARD = path.resolve(import.meta.dirname, "../../src/agent-server/path-guard.ts");
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(cond: () => boolean, ms = 5000) {
  const t = Date.now();
  while (!cond()) {
    if (Date.now() - t > ms) throw new Error("timeout waiting for condition");
    await sleep(25);
  }
}
const sha = (f: string) => createHash("sha256").update(readFileSync(f)).digest("hex");

const managers: SessionManager[] = [];
const dirs: string[] = [];
after(async () => {
  await Promise.all(managers.map((m) => m.stop().catch(() => {})));
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const PROFILE = { agent: "pi", runtimeVersion: "1.5.2", model: "internal/fake", isolation: "container", tools: ["read", "bash"] };

function setup(profile: object = PROFILE) {
  const root = mkdtempSync(path.join(tmpdir(), "cs-test-"));
  dirs.push(root);
  const state = path.join(root, "rt-state");
  const nfsRoot = path.join(root, "nfs"), logRoot = path.join(root, "logs"), localRunDir = path.join(root, "local");
  const p = paths(nfsRoot, logRoot);
  for (const [name, body] of [["p1", profile], ["p2", { agent: "pi", runtimeVersion: "1.5.2", model: "internal/fake" }]] as const) {
    mkdirSync(path.join(p.profileDir(name), "agent", "skills"), { recursive: true });
    writeFileSync(path.join(p.profileDir(name), "profile.json"), JSON.stringify(body));
  }
  const cfg = {
    runtime: [process.execPath, FAKE_RUNTIME, state], image: "test-image", network: "agent-net", user: "1000:1000", memory: "1g", pids: 256,
    extraArgs: [], serverTag: hash8("s1"),
  };
  const logs: string[] = [];
  const mk = (over: Partial<ManagerConfig> = {}, container: ContainerSetup | null = cfg) => {
    const m = new SessionManager({
      nfsRoot, logRoot, serverId: "s1", addr: "s1:1", maxActive: 50, extraPathRoots: [], localRunDir, adapters: { pi: piAdapter }, cliPathFor: () => FAKE_PI,
      leaseTtlMs: 3000, renewMs: 300, log: (w) => logs.push(w), ...(container ? { container } : {}), ...over,
    });
    managers.push(m);
    return m;
  };
  const calls = (): string[][] =>
    existsSync(path.join(state, "calls.jsonl")) ? readFileSync(path.join(state, "calls.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
  const runs = () => calls().filter((c) => c[0] === "run");
  return { p, mk, cfg, state, logs, calls, runs, nfsRoot, localRunDir };
}
const mount = (c: string[], p: string) => c.flatMap((a, i) => (c[i - 1] === "-v" && (a === `${p}:${p}` || a === `${p}:${p}:ro`) ? [a] : []))[0];
const mkSession = (m: SessionManager, profile = "p1", lot?: string) => m.create({ profile, owner: "u1", ...(lot ? { lot } : {}) });
const jsonls = (d: string) => (existsSync(d) ? readdirSync(d).filter((f) => f.endsWith(".jsonl")) : []);
const pidOfState = (state: string, name: string) => JSON.parse(readFileSync(path.join(state, `${name}.json`), "utf8")).pid as number;

test("기동과 메시지", async () => {
  const { mk, p, cfg, runs, calls } = setup();
  const m = mk();
  await m.start();
  const s = await mkSession(m);
  const r = await m.send("p1", s.id, "hi");
  assert.equal(r.text, "echo: hi");
  assert.equal(runs().length, 1);
  const c = runs()[0];
  const dir = p.sessionDir("p1", s.id), files = path.join(dir, "pi");
  const val = (f: string) => c[c.indexOf(f) + 1];
  assert.equal(val("--network"), "agent-net");
  assert.equal(val("--name"), containerName(cfg, "p1", s.id));
  assert.equal(val("-w"), files);
  assert.equal(mount(c, files), `${files}:${files}`);
  assert.equal(mount(c, GUARD), `${GUARD}:${GUARD}:ro`);
  const rt = path.dirname(FAKE_PI);
  assert.equal(mount(c, rt), `${rt}:${rt}:ro`);
  const vs = c.flatMap((a, i) => (c[i - 1] === "-v" ? [a] : []));
  assert.ok(!vs.some((v) => v.startsWith(`${dir}:`) || v.includes(`${path.sep}auth`) || v.includes(`${path.sep}servers`)), vs.join("\n"));
  assert.ok(!c.some((a) => a.startsWith("PATH=")));
  assert.equal(jsonls(files).length, 1);
  const i = calls().findIndex((x) => x[0] === "run");
  assert.deepEqual(calls()[i - 1], ["rm", "-f", containerName(cfg, "p1", s.id)]);
});

test("서버 환경변수가 명령에 없음", async () => {
  process.env.SECRET_Y = "leak-y";
  try {
    const { mk, calls } = setup();
    const m = mk();
    await m.start();
    const s = await mkSession(m);
    await m.send("p1", s.id, "hi");
    assert.ok(!JSON.stringify(calls()).includes("leak-y"));
  } finally {
    delete process.env.SECRET_Y;
  }
});

test("모든 세션은 모든 lot의 산출물과 원본 로그를 읽기 전용으로 봄, 작업 폴더는 자기 lot", async () => {
  const { mk, p, runs } = setup();
  const specs: StartSpec[] = [];
  const m = mk({ adapters: { pi: { ...piAdapter, start: async (s: StartSpec) => { specs.push(s); return piAdapter.start(s); } } } });
  await m.start();
  mkdirSync(p.lotLogs("L1"), { recursive: true });
  mkdirSync(p.lotOut("L1"), { recursive: true });
  const roots = [p.lotsRoot, p.logRoot];
  const check = (c: string[], label: string) => {
    for (const r of roots) assert.equal(mount(c, r), `${r}:${r}:ro`, `${label}: ${r}`);
    for (const x of [p.lotOut("L2"), p.lotLogs("L2"), p.lotOut("L1"), p.lotLogs("L1")]) assert.equal(mount(c, x), undefined, `${label}: per-lot mount ${x}`);
    assert.equal(c.filter((a, i) => c[i - 1] === "-v" && !a.endsWith(":ro")).length, 2, `${label}: only agent copy and pi are writable`);
  };
  const plain = await mkSession(m);
  await m.send("p1", plain.id, "x");
  check(runs()[0], "non-lot");
  const lot = await mkSession(m, "p1", "L2"); // another lot than the one with files
  await m.send("p1", lot.id, "x");
  const c = runs()[1];
  check(c, "lot L2");
  assert.equal(c[c.indexOf("-w") + 1], p.lotOut("L2"));
  for (const s of specs) for (const r of roots) assert.ok(s.allowedRoots.includes(r), `${s.sessionId}: ${r}`);
  // account isolation (profile p2) gets the same roots
  const acct = await mkSession(m, "p2", "L2");
  await m.send("p2", acct.id, "x");
  const roots2 = specs.at(-1)!.allowedRoots;
  assert.ok(roots.every((r) => roots2.includes(r)) && roots2.includes(p.lotOut("L2")));
  assert.ok(!roots2.includes(p.lotLogs("L2")));
  // write/edit: only the session's own folder, never the lot folder (the wiki builder is its only writer)
  for (const s of specs) assert.deepEqual(s.fileWriteRoots, [s.container ? s.sessionDir : p.sessionDir(s.profile.name, s.sessionId)], s.sessionId);
});

test("없는 lots/ 와 LOG_ROOT는 마운트하지 않음", async () => {
  const { mk, p, runs } = setup();
  const m = mk();
  await m.start();
  const s = await mkSession(m);
  await m.send("p1", s.id, "x");
  const c = runs()[0];
  assert.equal(mount(c, p.lotsRoot), undefined);
  assert.equal(mount(c, p.logRoot), undefined);
});

test("중단", async () => {
  const { mk } = setup();
  const m = mk();
  await m.start();
  const s = await mkSession(m);
  const settled = m.send("p1", s.id, "__hang__").then(() => null, (e) => e);
  await sleep(800);
  await m.abort("p1", s.id);
  const e = await settled;
  assert.equal(e?.statusCode, 502);
  assert.equal((await m.send("p1", s.id, "next")).text, "echo: next");
});

// Another server takes the next generation, the way a real takeover after expiry does (no race with our renew).
async function takeOver(p: ReturnType<typeof paths>, id: string) {
  const dir = p.sessionDir("p1", id);
  const top = Math.max(...readdirSync(dir).map((f) => Number(/^lease\.json\.(\d+)$/.exec(f)?.[1] ?? 0)));
  assert.ok(await createGeneration(path.join(dir, "lease.json"), top + 1, { owner: "other", addr: "o:1", expiresAt: Date.now() + 60_000 }));
}

test("임대를 잃으면 rm -f로 내림", async () => {
  const { mk, p, cfg, state, calls, logs } = setup();
  const m = mk();
  await m.start();
  const s = await mkSession(m);
  await m.send("p1", s.id, "x");
  const name = containerName(cfg, "p1", s.id);
  const pid = pidOfState(state, name);
  await takeOver(p, s.id);
  await until(() => m.activeCount === 0);
  await until(() => !alive(pid));
  const all = calls();
  const ri = all.findIndex((x) => x[0] === "run");
  assert.ok(all.slice(ri + 1).some((x) => x[0] === "rm" && x[2] === name));
  assert.deepEqual(logs, []);
});

for (const mode of ["fail", "hang"]) {
  test(`임대를 잃었을 때 rm이 ${mode === "fail" ? "실패" : "멈춤"}하면 한도 안에 끝나고 로그를 남김`, async () => {
    const { mk, p, state, logs } = setup();
    const m = mk();
    await m.start();
    const s = await mkSession(m);
    await m.send("p1", s.id, "x");
    writeFileSync(path.join(state, "rm-mode"), mode);
    const t0 = performance.now(); // monotonic: a wall-clock step (WSL2, ~3 s) once made a 2.4 s run read as 5.3 s
    await takeOver(p, s.id);
    await until(() => m.activeCount === 0 && logs.length > 0, 8000);
    assert.ok(performance.now() - t0 < 4000, `${Math.round(performance.now() - t0)} ms`); // renew notices within ~300 ms; forced rm is capped at 2 s
    assert.match(logs.join("\n"), mode === "fail" ? /container rm agent-\S+ failed: exit code 3: daemon not reachable/ : /failed: timed out after 2000 ms/);
    rmSync(path.join(state, "rm-mode"));
  });
}

test("기동 정리의 rm 실패는 로그에 남고 start()는 계속", async () => {
  const { mk, cfg, state, logs } = setup();
  const run = spawn(process.execPath, [FAKE_RUNTIME, state, "run", "--name", "a", "--label", `agent-server=${cfg.serverTag}`, "test-image", "node", "-e", "setInterval(()=>{},1000)"], { stdio: "ignore" });
  try {
    await until(() => existsSync(path.join(state, "a.json")));
    writeFileSync(path.join(state, "rm-mode"), "fail");
    await mk().start();
    assert.match(logs.join("\n"), /container rm a failed: exit code 3/);
  } finally {
    run.kill();
    try { process.kill(pidOfState(state, "a")); } catch {}
  }
});

test("기동 시 남은 컨테이너 정리", async () => {
  const { mk, cfg, state, calls } = setup();
  const run = (name: string, tag: string) =>
    spawn(process.execPath, [FAKE_RUNTIME, state, "run", "--name", name, "--label", `agent-server=${tag}`, "test-image", "node", "-e", "setInterval(()=>{},1000)"], { stdio: "ignore" });
  const procs = [run("a", cfg.serverTag), run("b", "other")];
  try {
    await until(() => existsSync(path.join(state, "a.json")) && existsSync(path.join(state, "b.json")));
    await sleep(100);
    const [pa, pb] = [pidOfState(state, "a"), pidOfState(state, "b")];
    await mk().start();
    await until(() => !alive(pa));
    assert.ok(alive(pb));
    assert.ok(calls().some((x) => x[0] === "ps"));
    try { process.kill(pb); } catch {}
  } finally {
    for (const q of procs) q.kill();
  }
});

test("런타임이 실행되지 않으면 start()가 실패", async () => {
  const { mk, cfg } = setup();
  await assert.rejects(mk({}, { ...cfg, runtime: ["no-such-runtime-xyz"] }).start(), /container runtime check failed/);
});

test("설정이 없으면 422", async () => {
  for (const container of [null, { missing: ["CONTAINER_IMAGE"] }] as (ContainerSetup | null)[]) {
    const { mk, p, logs, runs } = setup();
    const m = mk({}, container);
    await m.start();
    const s = await mkSession(m);
    await assert.rejects(m.send("p1", s.id, "x"), (e: any) => e.statusCode === 422 && e.message === "container runtime not configured");
    assert.ok(logs.some((l) => l.includes(container ? "CONTAINER_IMAGE" : "CONTAINER_RUNTIME, CONTAINER_IMAGE, CONTAINER_NETWORK")), logs.join("|"));
    assert.equal(runs().length, 0);
    assert.equal(await readLease(path.join(p.sessionDir("p1", s.id), "lease.json")), null);
  }
});

test("옛 구조 세션은 컨테이너 프로파일에서 422", async () => {
  const { mk, p, runs } = setup();
  const m = mk();
  await m.start();
  const dir = p.sessionDir("p1", "old1");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "meta.json"), JSON.stringify({ id: "old1", profile: "p1", kind: "copy", source: "x", owner: "u1", createdAt: "2026-01-01T00:00:00Z", lastUsedAt: "2026-01-01T00:00:00Z" }));
  writeFileSync(path.join(dir, "1_old1.jsonl"), '{"role":"user","content":"old"}\n');
  const msg = "session predates container isolation; create a new session";
  await assert.rejects(m.send("p1", "old1", "x"), (e: any) => e.statusCode === 422 && e.message === msg);
  await assert.rejects(m.history("p1", "old1"), (e: any) => e.statusCode === 422 && e.message === msg);
});

test("account 프로파일은 런타임을 부르지 않음", async () => {
  const { mk, p, runs } = setup();
  const m = mk();
  await m.start();
  const s = await mkSession(m, "p2");
  assert.equal((await m.send("p2", s.id, "hi")).text, "echo: hi");
  assert.equal(runs().length, 0);
  assert.equal(jsonls(path.join(p.sessionDir("p2", s.id), "pi")).length, 1);
});

test("container 프로파일은 allowShell 경고를 내지 않음", async () => {
  const { mk, logs } = setup({ ...PROFILE, allowShellWithoutContainer: true });
  const m = mk();
  await m.start();
  const s = await mkSession(m);
  await m.send("p1", s.id, "hi");
  assert.equal(logs.length, 0);
});

test("추가 경로: 읽기 전용은 :ro, 쓰기는 쓰기 마운트, 이미 마운트된 경로는 한 번만(읽기 전용이면 쓰기로 올림)", async () => {
  const ext = mkdtempSync(path.join(tmpdir(), "cs-extra-"));
  dirs.push(ext);
  const [A, B] = ["a", "b"].map((n) => { mkdirSync(path.join(ext, n)); return realpathSync.native(path.join(ext, n)); });
  // A copy of the fake CLI in a temp folder (the repo folder is forbidden); its folder is already mounted read-only as the runtime folder.
  mkdirSync(path.join(ext, "rt"));
  const cli = path.join(ext, "rt", "fake-pi.mjs");
  copyFileSync(FAKE_PI, cli);
  const rt = realpathSync.native(path.dirname(cli));
  const { mk, runs } = setup({ ...PROFILE, extraPaths: [{ path: A }, { path: B, write: true }, { path: rt }] });
  const m = mk({ extraPathRoots: [ext], cliPathFor: () => cli });
  await m.start();
  await m.send("p1", (await mkSession(m)).id, "hi");
  const c = runs()[0];
  assert.equal(mount(c, A), `${A}:${A}:ro`);
  assert.equal(mount(c, B), `${B}:${B}`);
  assert.equal(c.filter((a) => a === `${rt}:${rt}:ro`).length, 1);
  const w = setup({ ...PROFILE, extraPaths: [{ path: rt, write: true }] });
  const m2 = w.mk({ extraPathRoots: [ext], cliPathFor: () => cli });
  await m2.start();
  await m2.send("p1", (await mkSession(m2)).id, "hi");
  const vs = w.runs()[0].flatMap((a, i, all) => (all[i - 1] === "-v" && a.startsWith(`${rt}:`) ? [a] : []));
  assert.deepEqual(vs, [`${rt}:${rt}`]);
});

test("워크스페이스: 쓰기 마운트 한 번, cwd가 그 경로", async () => {
  const ext = mkdtempSync(path.join(tmpdir(), "cs-ws-"));
  dirs.push(ext);
  mkdirSync(path.join(ext, "w"));
  const W = realpathSync.native(path.join(ext, "w"));
  const { mk, runs } = setup({ ...PROFILE, sessionWorkspace: true, extraPaths: [{ path: W }] });
  const m = mk({ extraPathRoots: [ext] });
  await m.start();
  const s = await m.create({ profile: "p1", owner: "u1", workspace: W });
  await m.send("p1", s.id, "hi");
  const c = runs()[0];
  assert.equal(c.filter((a) => a.startsWith(`${W}:`)).length, 1);
  assert.equal(mount(c, W), `${W}:${W}`);
  assert.equal(c[c.indexOf("-w") + 1], W);
});

test("code_at: 컨테이너 세션은 at 폴더와 도구 확장을 읽기 전용으로 붙이고 repo.git은 붙이지 않는다", async () => {
  const { mk, runs } = setup({ ...PROFILE, codeRepos: ["r1"] });
  const at = mkdtempSync(path.join(tmpdir(), "cs-code-")); dirs.push(at);
  const m = mk({ codeRepos: { names: async () => ["r1"], atDir: () => path.join(at, "r1", "at"), prDir: () => "", resolvePr: async () => { throw new Error("x"); }, warm() {}, resolve: async () => { throw new Error("x"); } } });
  await m.start();
  await m.send("p1", (await mkSession(m)).id, "hi");
  const c = runs()[0];
  assert.equal(mount(c, path.join(at, "r1", "at")), `${path.join(at, "r1", "at")}:${path.join(at, "r1", "at")}:ro`);
  assert.equal(mount(c, CODE_TOOL_PATH), `${CODE_TOOL_PATH}:${CODE_TOOL_PATH}:ro`);
  assert.ok(!c.some((a) => a.includes("repo.git")));
});

test("run_script: 컨테이너 세션은 도구 확장만 읽기 전용으로 붙이고 스크립트 뿌리는 붙이지 않는다", async () => {
  const { mk, runs } = setup({ ...PROFILE, scripts: ["b1"] });
  const root = mkdtempSync(path.join(tmpdir(), "cs-scripts-")); dirs.push(root);
  mkdirSync(path.join(root, "b1"));
  writeFileSync(path.join(root, "b1", "a.mjs"), "");
  const m = mk({ scriptRoot: root });
  await m.start();
  await m.send("p1", (await mkSession(m)).id, "hi");
  const c = runs()[0];
  assert.equal(mount(c, SCRIPT_TOOL_PATH), `${SCRIPT_TOOL_PATH}:${SCRIPT_TOOL_PATH}:ro`);
  assert.ok(!c.some((a) => a.includes(root) || a.includes(realpathSync.native(root))), String(c));
});

test("library: 볼 수 있는 카테고리의 원본과 결과 폴더는 읽기 전용으로 붙고, 볼 수 없는 것은 붙지 않는다", async () => {
  const { mk, runs, nfsRoot } = setup();
  const base = mkdtempSync(path.join(tmpdir(), "cs-lib-")); dirs.push(base);
  const [S1, S2] = ["a", "b"].map((n) => { mkdirSync(path.join(base, n)); return path.join(base, n); });
  const out = (n: string) => path.join(nfsRoot, "agent", "library", n);
  const cat = (name: string, sourceRoot: string, profiles: string[] = []) => ({ name, description: "d", wiki: false, profiles, builtin: false, sourceRoot, outRoot: out(name) });
  const m = mk({ library: { categories: async () => [cat("sc", S1), cat("secret", S2, ["other"])], sources: async () => [] } });
  await m.start();
  await m.send("p1", (await mkSession(m)).id, "hi");
  const c = runs()[0];
  assert.equal(mount(c, S1), `${S1}:${S1}:ro`);
  assert.equal(mount(c, out("sc")), `${out("sc")}:${out("sc")}:ro`);
  assert.equal(mount(c, S2), undefined);
  assert.equal(mount(c, out("secret")), undefined);
});
