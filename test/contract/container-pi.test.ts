// Real-runtime contract tests: container isolation with real Pi (needs CONTAINER_TEST_RUNTIME, CONTAINER_TEST_IMAGE, PI_CLI; not on Windows).
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { createCodeRepos } from "../../src/agent-server/code-repos.ts";
import type { CodeRepos } from "../../src/agent-server/code-repos.ts";
import { containerName, parseContainerEnv } from "../../src/agent-server/container.ts";
import type { ContainerConfig } from "../../src/agent-server/container.ts";
import { piAdapter } from "../../src/agent-server/pi-adapter.ts";
import { SessionManager } from "../../src/agent-server/session-manager.ts";
import { createLibrary } from "../../src/shared/library.ts";
import type { Library } from "../../src/shared/library.ts";
import { createGeneration } from "../../src/shared/lease.ts";
import { paths } from "../../src/shared/paths.ts";
import { startFakeModel } from "../fixtures/fake-model.mjs";

const skip = !process.env.CONTAINER_TEST_RUNTIME || !process.env.CONTAINER_TEST_IMAGE || !process.env.PI_CLI || process.platform === "win32";
const T = { skip, timeout: 90_000 };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PROFILE = { agent: "pi", runtimeVersion: "1", model: "internal/fake", isolation: "container", tools: ["read", "bash"] };

const managers: SessionManager[] = [];
const closers: (() => Promise<unknown>)[] = [];
const dirs: string[] = [];
after(async () => {
  await Promise.all(managers.map((m) => m.stop().catch(() => {})));
  await Promise.all(closers.map((c) => c().catch(() => {})));
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

type Extras = { profile?: object; codeRepos?: CodeRepos; library?: Library };
// `extras` gets the temp root and the paths helper so a test can build a CodeRepos or Library that lives beside the manager.
async function setup(network = process.env.CONTAINER_TEST_NETWORK ?? "host", extras?: (c: { root: string; nfsRoot: string; logRoot: string; p: ReturnType<typeof paths> }) => Extras) {
  const serverId = `ct-${Math.random().toString(36).slice(2)}`;
  const setup = parseContainerEnv({
    CONTAINER_RUNTIME: process.env.CONTAINER_TEST_RUNTIME, CONTAINER_IMAGE: process.env.CONTAINER_TEST_IMAGE,
    CONTAINER_NETWORK: network, CONTAINER_EXTRA_ARGS: process.env.CONTAINER_TEST_EXTRA_ARGS,
  }, serverId);
  assert.ok(!("missing" in setup), JSON.stringify(setup));
  const cfg = setup as ContainerConfig;
  const model = await startFakeModel();
  closers.push(() => model.close());
  const root = mkdtempSync(path.join(process.env.CONTAINER_TEST_TMP ?? tmpdir(), "cpi-"));
  dirs.push(root);
  const nfsRoot = path.join(root, "nfs"), logRoot = path.join(root, "logs");
  const p = paths(nfsRoot, logRoot);
  const ex = extras?.({ root, nfsRoot, logRoot, p }) ?? {};
  mkdirSync(path.join(p.profileDir("p"), "agent"), { recursive: true });
  writeFileSync(path.join(p.profileDir("p"), "profile.json"), JSON.stringify({ ...PROFILE, ...ex.profile }));
  writeFileSync(path.join(p.profileDir("p"), "agent", "models.json"),
    JSON.stringify({ providers: { internal: { baseUrl: model.baseUrl, api: "openai-completions", apiKey: "dummy", models: [{ id: "fake" }] } } }));
  const logs: string[] = [];
  const m = new SessionManager({ scriptRoot: "/no-scripts",
    nfsRoot, logRoot, serverId, addr: "s:1", maxActive: 10, extraPathRoots: [], localRunDir: path.join(root, "local"), adapters: { pi: piAdapter },
    cliPathFor: () => process.env.PI_CLI!, container: cfg, leaseTtlMs: 5000, renewMs: 300, log: (w) => logs.push(w),
    ...(ex.codeRepos ? { codeRepos: ex.codeRepos } : {}), ...(ex.library ? { library: ex.library } : {}),
  });
  managers.push(m);
  await m.start();
  const rt = (...args: string[]) => spawnSync(cfg.runtime[0], [...cfg.runtime.slice(1), ...args], { encoding: "utf8" }).stdout.trim();
  const sessionDir = async (lot?: string) => {
    const s = await m.create({ profile: "p", owner: "u1", ...(lot ? { lot } : {}) });
    return { id: s.id, dir: p.sessionDir("p", s.id) };
  };
  // Queues one bash call and returns what the model got back as the tool result.
  const sh = async (id: string, command: string): Promise<string> => {
    model.queueToolCall("bash", { command });
    await m.send("p", id, "go");
    const msgs = (model.lastBody().messages ?? []).filter((x: any) => x.role === "tool");
    assert.ok(msgs.length > 0, "model received a tool result");
    return JSON.stringify(msgs.map((x: any) => x.content));
  };
  // Queues the given tool calls (in order, after any already queued) and sends once; returns the tool results and the first request the model saw.
  const run = async (id: string, calls: { tool: string; args: object }[]) => {
    for (const c of calls) model.queueToolCall(c.tool, c.args);
    await m.send("p", id, "go");
    const tools: string[] = (model.lastBody().messages ?? []).filter((x: any) => x.role === "tool").map((x: any) => String(x.content));
    return { tools, first: JSON.stringify(model.bodies()[0]) };
  };
  return { m, p, cfg, rt, sh, run, sessionDir, nfsRoot, logs, root };
}

test("컨테이너: pi/ 쓰기는 성공하고 소유자는 서버 계정", T, async () => {
  const { sh, sessionDir } = await setup();
  const s = await sessionDir();
  const f = path.join(s.dir, "pi", "w.txt");
  const out = await sh(s.id, `echo ok > ${f}; cat ${f}`);
  assert.ok(out.includes("ok"), out);
  assert.ok(existsSync(f));
  assert.equal(statSync(f).uid, process.getuid!());
});

test("컨테이너: meta.json과 임대 파일은 바꿀 수 없음", T, async () => {
  const { sh, sessionDir } = await setup();
  const s = await sessionDir();
  // send() rewrites meta.json itself (lastUsedAt, the auto name, contextPct), so compare the parsed content without those fields instead of a raw hash.
  const meta = () => { const { lastUsedAt, name, contextPct, ...rest } = JSON.parse(readFileSync(path.join(s.dir, "meta.json"), "utf8")); return rest; };
  const before = meta();
  const out = await sh(s.id, `echo x >> ${s.dir}/meta.json; touch ${s.dir}/lease.json.99; echo rc=$?`);
  assert.match(out, /rc=[1-9]/);
  assert.deepEqual(meta(), before); // also throws if the file got a stray line appended
  assert.ok(!existsSync(path.join(s.dir, "lease.json.99")));
});

test("컨테이너: 다른 lot의 산출물과 원본 로그는 읽기만 되고 lots/와 LOG_ROOT에는 쓸 수 없음", T, async () => {
  const { sh, sessionDir, p } = await setup();
  mkdirSync(p.lotOut("L1"), { recursive: true });
  mkdirSync(p.lotLogs("L1"), { recursive: true });
  writeFileSync(path.join(p.lotOut("L1"), "summary.md"), "sum-L1");
  writeFileSync(path.join(p.lotLogs("L1"), "x.log"), "log-L1");
  for (const lot of [undefined, "L2"]) {
    const s = await sessionDir(lot);
    const out = await sh(s.id, `cat ${p.lotOut("L1")}/summary.md ${p.lotLogs("L1")}/x.log; ` +
      `touch ${p.lotOut("L1")}/x; echo rc1=$?; touch ${p.lotsRoot}/y; echo rc2=$?; touch ${p.lotLogs("L1")}/x; echo rc3=$?; touch ${p.logRoot}/y; echo rc4=$?`);
    assert.ok(out.includes("sum-L1") && out.includes("log-L1"), out);
    for (const n of [1, 2, 3, 4]) assert.match(out, new RegExp(`rc${n}=[1-9]`), out);
    for (const f of [path.join(p.lotOut("L1"), "x"), path.join(p.lotsRoot, "y"), path.join(p.lotLogs("L1"), "x"), path.join(p.logRoot, "y")]) assert.ok(!existsSync(f), f);
  }
});

test("컨테이너: 다른 세션과 auth/는 보이지 않음", T, async () => {
  const { sh, sessionDir, p } = await setup();
  const other = await sessionDir();
  writeFileSync(path.join(other.dir, "pi", "marker-other.txt"), "x");
  mkdirSync(p.authDir, { recursive: true });
  writeFileSync(path.join(p.authDir, "keys.json"), "{}");
  const s = await sessionDir();
  const out = await sh(s.id, `ls -R ${p.sessionsRoot("p")} ${p.authDir} 2>&1; echo done`);
  assert.ok(out.includes("done"), out);
  assert.ok(!out.includes("marker-other.txt") && !out.includes("keys.json"), out);
});

test("컨테이너: 서버 환경변수는 들어가지 않음", T, async () => {
  process.env.CONTAINER_SECRET_PROBE = "s3cr3t-probe";
  try {
    const { sh, sessionDir } = await setup();
    const s = await sessionDir();
    const out = await sh(s.id, "env");
    assert.ok(!out.includes("s3cr3t-probe"), "secret leaked");
    assert.ok(out.includes("PI_OFFLINE=1"), out);
  } finally {
    delete process.env.CONTAINER_SECRET_PROBE;
  }
});

test("컨테이너: 임대를 잃으면 컨테이너가 사라짐", T, async () => {
  const { cfg, rt, sh, sessionDir, logs } = await setup();
  const s = await sessionDir();
  await sh(s.id, "echo hi");
  const name = containerName(cfg, "p", s.id);
  assert.notEqual(rt("ps", "-q", "--filter", `name=${name}`), "");
  // Another server takes the next generation (as after an expiry); our next renew then returns false and the lost path runs.
  const top = Math.max(...readdirSync(s.dir).map((f) => Number(/^lease\.json\.(\d+)$/.exec(f)?.[1] ?? 0)));
  assert.ok(await createGeneration(path.join(s.dir, "lease.json"), top + 1, { owner: "other", addr: "o:1", expiresAt: Date.now() + 60_000 }));
  // Monotonic clock: WSL2 steps the wall clock forward by ~3 s every ~35 s, which this measurement must not count.
  const t = performance.now();
  while (rt("ps", "-q", "--filter", `name=${name}`) !== "" && performance.now() - t < 10_000) await sleep(100);
  const took = Math.round(performance.now() - t);
  assert.equal(rt("ps", "-q", "--filter", `name=${name}`), "");
  console.log(`# container gone ${took} ms after the takeover`);
  assert.ok(took < 4000, `${took} ms`); // the default fence leaves about 4 s before the lease expires
  assert.deepEqual(logs, []);
});

test("컨테이너: 네트워크 none이면 send가 오류로 끝남", T, async () => {
  const { m, sessionDir } = await setup("none");
  const s = await sessionDir();
  const t = Date.now();
  await assert.rejects(m.send("p", s.id, "go"));
  assert.ok(Date.now() - t < 60_000);
});

test("컨테이너: stop() 뒤 이 서버의 컨테이너가 남지 않음", T, async () => {
  const { m, cfg, rt, sh, sessionDir } = await setup();
  const s = await sessionDir();
  await sh(s.id, "echo hi");
  assert.notEqual(rt("ps", "-aq", "--filter", `label=agent-server=${cfg.serverTag}`), "");
  await m.stop();
  assert.equal(rt("ps", "-aq", "--filter", `label=agent-server=${cfg.serverTag}`), "");
});

// A temp git origin with one commit on branch "release"; returns a real CodeRepos over it and the commit folder code_at will hand out.
function codeFixture(root: string, codeRoot: string) {
  const origin = path.join(root, "origin");
  mkdirSync(origin);
  const g = (args: string[]) => execFileSync("git", args, { cwd: origin, encoding: "utf8" }).trim();
  g(["init", "-b", "release"]); g(["config", "user.name", "t"]); g(["config", "user.email", "t@example.com"]); g(["config", "core.autocrlf", "false"]);
  writeFileSync(path.join(origin, "a.txt"), "code-v3");
  g(["add", "."]); g(["commit", "-m", "c1"]);
  const file = path.join(root, "repos.json");
  writeFileSync(file, JSON.stringify([{ name: "r1", url: origin, branch: "release" }]));
  const repos = createCodeRepos({ file, root: codeRoot, fetchSec: 60, keepDays: 7, timeoutSec: 60, now: Date.now, log: () => {} });
  return { repos, at: path.join(repos.atDir("r1"), g(["rev-parse", "HEAD"])), git: path.join(path.dirname(repos.atDir("r1")), "repo.git") };
}

test("컨테이너: code_at으로 받은 폴더는 read와 bash로 읽히고 쓸 수 없으며 repo.git은 보이지 않음", T, async () => {
  let fx!: ReturnType<typeof codeFixture>;
  const { run, sessionDir } = await setup(undefined, ({ root, p }) => {
    fx = codeFixture(root, p.codeRoot);
    return { profile: { codeRepos: ["r1"], runtimeVersion: "1.5.0" }, codeRepos: fx.repos };
  });
  const s = await sessionDir();
  const r = await run(s.id, [
    { tool: "code_at", args: { repo: "r1" } },
    { tool: "read", args: { path: path.join(fx.at, "a.txt") } },
    { tool: "bash", args: { command: `cat ${fx.at}/a.txt; touch ${fx.at}/w; echo rc_write=$?; ls ${fx.git}; echo rc_git=$?` } },
  ]);
  const all = r.tools.join("\n");
  assert.ok(r.tools.some((t) => t.includes("code-v3") && !t.includes("rc_write")), `read tool: ${all}`);
  const bash = r.tools.find((t) => t.includes("rc_write"))!;
  assert.ok(bash.includes("code-v3"), `bash cat: ${bash}`);
  assert.match(bash, /rc_write=[1-9]/);
  assert.match(bash, /rc_git=[1-9]/);
  assert.ok(!existsSync(path.join(fx.at, "w")));
  assert.ok(!bash.includes("HEAD"), bash); // no listing of repo.git
});

test("컨테이너: 라이브러리는 보이는 분류의 원본과 산출물을 읽기만 하고 제한된 분류는 보이지 않음", T, async () => {
  const dirs = { ext: "", srcA: "", srcB: "", outA: "", outB: "" };
  const { run, sessionDir } = await setup(undefined, ({ root, nfsRoot, logRoot, p }) => {
    dirs.ext = path.join(root, "ext");
    dirs.srcA = path.join(dirs.ext, "a"); dirs.srcB = path.join(dirs.ext, "b");
    dirs.outA = path.join(p.libraryRoot, "A"); dirs.outB = path.join(p.libraryRoot, "B");
    for (const d of [dirs.srcA, path.join(dirs.srcA, "i1"), dirs.srcB, path.join(dirs.srcB, "i1"), path.join(dirs.outA, "i1"), path.join(dirs.outB, "i1")]) mkdirSync(d, { recursive: true });
    writeFileSync(path.join(dirs.srcA, "i1", "raw.txt"), "srcA-content");
    writeFileSync(path.join(dirs.outA, "i1", "state.json"), "outA-content");
    writeFileSync(path.join(dirs.srcB, "i1", "raw.txt"), "srcB-secret");
    writeFileSync(path.join(dirs.outB, "i1", "state.json"), "outB-secret");
    mkdirSync(path.dirname(p.libraryFile), { recursive: true });
    writeFileSync(p.libraryFile, JSON.stringify([
      { name: "A", description: "visible category", source: dirs.srcA },
      { name: "B", description: "restricted category", source: dirs.srcB, profiles: ["other"] },
    ]));
    return { profile: { runtimeVersion: "1.5.0" }, library: createLibrary({ nfsRoot, logRoot, roots: [dirs.ext], forbidden: [], log: () => {} }) };
  });
  const s = await sessionDir();
  const r = await run(s.id, [{ tool: "bash", args: { command:
    `cat ${dirs.srcA}/i1/raw.txt ${dirs.outA}/i1/state.json; echo; touch ${dirs.srcA}/w; echo rc_srcw=$?; touch ${dirs.outA}/i1/w; echo rc_outw=$?; ` +
    `ls ${dirs.srcB}; echo rc_srcB=$?; ls ${dirs.outB}; echo rc_outB=$?; cat ${dirs.srcB}/i1/raw.txt; echo rc_catB=$?` } }]);
  const out = r.tools.join("\n");
  assert.ok(out.includes("srcA-content") && out.includes("outA-content"), out);
  for (const n of ["srcw", "outw", "srcB", "outB", "catB"]) assert.match(out, new RegExp(`rc_${n}=[1-9]`), out);
  assert.ok(!out.includes("srcB-secret") && !out.includes("outB-secret"), out);
  assert.ok(!existsSync(path.join(dirs.srcA, "w")) && !existsSync(path.join(dirs.outA, "i1", "w")));
});

test("컨테이너: 첫 요청의 시스템 프롬프트에 [자료 라이브러리]와 [코드] 블록이 있음", T, async () => {
  const { run, sessionDir } = await setup(undefined, ({ root, nfsRoot, logRoot, p }) => {
    const fx = codeFixture(root, p.codeRoot);
    const ext = path.join(root, "ext");
    mkdirSync(path.join(ext, "a"), { recursive: true });
    mkdirSync(path.dirname(p.libraryFile), { recursive: true });
    writeFileSync(p.libraryFile, JSON.stringify([{ name: "A", description: "visible category", source: path.join(ext, "a") }]));
    return { profile: { codeRepos: ["r1"], runtimeVersion: "1.5.0" }, codeRepos: fx.repos, library: createLibrary({ nfsRoot, logRoot, roots: [ext], forbidden: [], log: () => {} }) };
  });
  const s = await sessionDir();
  const r = await run(s.id, [{ tool: "__text__", args: {} }]);
  assert.ok(r.first.includes("[자료 라이브러리]") && r.first.includes("visible category"), r.first.slice(0, 600));
  assert.ok(r.first.includes("[코드]") && r.first.includes("r1"), r.first.slice(0, 600));
  assert.ok(r.first.includes("code_at"), "code_at tool offered");
});
