import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { StartSpec } from "../../src/agent-server/adapter.ts";
import {
  cleanupContainers, containerArgs, containerName, hash8, parseContainerEnv, removeContainer, RUN_PATH_SH, type ContainerConfig, type Mount,
} from "../../src/agent-server/container.ts";
import { piEnv } from "../../src/agent-server/pi-adapter.ts";
import type { Profile } from "../../src/shared/profile.ts";

const FAKE_RUNTIME = path.resolve("test/fixtures/fake-runtime.mjs");
const cfg: ContainerConfig = {
  runtime: ["docker"], image: "img", network: "agent-net", user: "1000:1000", memory: "1g", pids: 256, extraArgs: [], serverTag: hash8("srv"),
};
const profile: Profile = {
  name: "p", agent: "pi", runtimeVersion: "1", model: "internal/m", tools: ["read"], isolation: "container",
  allowShellWithoutContainer: false, attachLotSummary: true, piContextFiles: true, piMcp: true, piExtensions: true, mcpTools: [], extraPaths: [], allowSessionPaths: false, codePullRequests: false, sessionWorkspace: false, codeRepos: [], scripts: [], extensions: [], skills: [], free: false, confirmCards: true, orchestrate: false, subscriptionRefs: [], env: {}, pathDirs: [], idleTimeoutSec: 600, agentDir: "/a",
};
const mkSpec = (mounts: Mount[], config = cfg): StartSpec => ({
  profile, cliPath: "/rt/cli.js", agentDir: "/a", sessionDir: "/s", sessionId: "s1", cwd: "/s/pi",
  allowedRoots: ["/s/pi"], guardPath: "/g.ts", container: { config, mounts },
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("containerArgs: 전체 형태", () => {
  const c = { ...cfg, extraArgs: ["--userns=keep-id"] };
  const spec = mkSpec([{ path: "/rt", readOnly: true }, { path: "/s/pi", readOnly: false }], c);
  const args = containerArgs(spec, c, { A: "1", PATH: "/bin", B: "x y" }, ["node", "/rt/cli.js", "--mode", "rpc"]);
  assert.deepEqual(args, [
    "run", "-i", "--rm", "--name", "N", "--label", `agent-server=${c.serverTag}`, "--init", "--stop-timeout", "0", "--user", "1000:1000", "--network", "agent-net",
    "--read-only", "--tmpfs", "/tmp", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--memory", "1g", "--pids-limit", "256",
    "-v", "/rt:/rt:ro", "-v", "/s/pi:/s/pi", "--userns=keep-id", "-w", "/s/pi", "-e", "HOME=/tmp", "-e", "A=1", "-e", "B=x y",
    "img", "node", "/rt/cli.js", "--mode", "rpc",
  ].map((x) => (x === "N" ? containerName(c, "p", "s1") : x)));
  assert.ok(!args.some((a) => a.startsWith("PATH=")));
});

test("containerArgs: profile env as NAME=VALUE, secrets as a bare -e NAME, run paths through sh with the folders as an argument", () => {
  const spec = { ...mkSpec([]), profile: { ...profile, env: { HTTP_PROXY: "http://p:3128" } }, secretEnv: { GH_TOKEN: "ghp-made-up-secret" }, pathDirs: ["/opt/a b", '/opt/q"$x'] };
  const env = piEnv(spec);
  const args = containerArgs(spec, cfg, env, ["node", "/rt/cli.js", "--mode", "rpc"]);
  assert.ok(!args.join("\n").includes("ghp-made-up-secret"), "no secret value on the command line");
  assert.equal(args[args.indexOf("GH_TOKEN") - 1], "-e");
  assert.ok(args.includes("HTTP_PROXY=http://p:3128"));
  assert.ok(!args.some((a) => a.startsWith("PATH=")));
  assert.deepEqual(args.slice(args.indexOf("img")), ["img", "sh", "-c", RUN_PATH_SH, "sh", '/opt/a b:/opt/q"$x', "node", "/rt/cli.js", "--mode", "rpc"]);
  // A secret wins over a plain variable of the same name (only a hand-edited profile.json can have both): one bare -e.
  const both = { ...spec, profile: { ...spec.profile, env: { GH_TOKEN: "plain" } } };
  const b = containerArgs(both, cfg, piEnv(both), ["node"]);
  assert.deepEqual(b.filter((a) => a.startsWith("GH_TOKEN")), ["GH_TOKEN"]);
});

test("containerArgs: no env, secrets or run paths: the very list from before the feature", () => {
  const spec = mkSpec([{ path: "/rt", readOnly: true }]);
  const before = (env: Record<string, string>, command: string[]) => [ // the list as containerArgs built it before profile env
    "run", "-i", "--rm", "--name", containerName(cfg, "p", "s1"), "--label", `agent-server=${cfg.serverTag}`, "--init", "--stop-timeout", "0", "--user", cfg.user, "--network", cfg.network,
    "--read-only", "--tmpfs", "/tmp", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--memory", cfg.memory, "--pids-limit", String(cfg.pids),
    "-v", "/rt:/rt:ro", "-w", spec.cwd, "-e", "HOME=/tmp", ...Object.entries(env).filter(([k]) => k !== "PATH").flatMap(([k, v]) => ["-e", `${k}=${v}`]), cfg.image, ...command,
  ];
  for (const s of [spec, { ...spec, secretEnv: undefined, pathDirs: [] }]) assert.deepEqual(containerArgs(s, cfg, piEnv(s), ["node", "x"]), before(piEnv(spec), ["node", "x"]));
});

// The wrapper as the image's sh runs it (skipped where no sh is on PATH, e.g. Windows without Git Bash on PATH).
const hasSh = spawnSync("sh", ["-c", "exit 0"]).status === 0;
test("RUN_PATH_SH: run paths first on PATH, a folder name with a quote, $ and a space stays a name, the command keeps its own program", { skip: !hasSh }, () => {
  const d = mkdtempSync(path.join(tmpdir(), "rp-")), dir = path.join(d, "q'$x y");
  mkdirSync(dir);
  writeFileSync(path.join(dir, "mytool"), "#!/bin/sh\necho mytool-ran\n", { mode: 0o755 });
  writeFileSync(path.join(dir, "sh"), "#!/bin/sh\necho FAKE\n", { mode: 0o755 });
  try {
    const shDir = process.platform === "win32" ? String(spawnSync("sh", ["-c", 'cygpath -u "$1"', "sh", dir]).stdout).trim() : dir; // Git Bash's PATH form
    const r = spawnSync("sh", ["-c", RUN_PATH_SH, "sh", shDir, "sh", "-c", 'echo "${PATH%%:*}"; mytool'], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.stdout.trim().split(/\r?\n/), [shDir, "mytool-ran"]); // "sh" ran the image's sh, not the run path's "FAKE"
    assert.equal(spawnSync("sh", ["-c", RUN_PATH_SH, "sh", shDir, "no-such-program-x"]).status, 127);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("containerArgs: 서버 환경변수는 들어가지 않음", () => {
  process.env.SECRET_X = "leak-me";
  try {
    const spec = mkSpec([]);
    assert.ok(!containerArgs(spec, cfg, piEnv(spec), ["node", "x"]).join(" ").includes("leak-me"));
  } finally {
    delete process.env.SECRET_X;
  }
});

test("이름과 이름표", () => {
  assert.match(hash8("srv"), /^[0-9a-f]{8}$/);
  assert.equal(containerName(cfg, "p1", "abc"), `agent-${hash8("srv")}-p1-${hash8("abc")}`);
  const other = { ...cfg, serverTag: hash8("srv2") };
  assert.notEqual(containerName(other, "p1", "abc"), containerName(cfg, "p1", "abc"));
  assert.equal(hash8("srv"), "5e12afea"); // sha256: a different hash would orphan the containers labelled by an older server
});

test("parseContainerEnv", () => {
  const base = { CONTAINER_RUNTIME: "podman", CONTAINER_IMAGE: "i", CONTAINER_NETWORK: "n", CONTAINER_USER: "5:6" };
  const miss = parseContainerEnv({}, "srv");
  assert.ok("missing" in miss);
  for (const k of ["CONTAINER_RUNTIME", "CONTAINER_IMAGE", "CONTAINER_NETWORK"]) assert.ok((miss as any).missing.includes(k));
  assert.deepEqual(parseContainerEnv(base, "srv"), {
    runtime: ["podman"], image: "i", network: "n", user: "5:6", memory: "1g", pids: 256, extraArgs: [], serverTag: hash8("srv"),
  });
  assert.deepEqual((parseContainerEnv({ ...base, CONTAINER_RUNTIME: '["node","/a b/f.mjs"]' }, "srv") as ContainerConfig).runtime, ["node", "/a b/f.mjs"]);
  // More than one element is a wrapper (its client may not see this server's environment): marked; one element is not.
  assert.equal((parseContainerEnv({ ...base, CONTAINER_RUNTIME: '["sudo","-n","podman"]' }, "srv") as ContainerConfig).wrapped, true);
  assert.equal((parseContainerEnv({ ...base, CONTAINER_RUNTIME: '["podman"]' }, "srv") as ContainerConfig).wrapped, undefined);
  const bad: Record<string, string>[] = [
    { CONTAINER_RUNTIME: "[1]" }, { CONTAINER_RUNTIME: "[]" }, { CONTAINER_RUNTIME: "[oops" },
    { CONTAINER_EXTRA_ARGS: "--x" }, { CONTAINER_EXTRA_ARGS: "[1]" },
    { CONTAINER_PIDS: "many" }, { CONTAINER_PIDS: "0" }, { CONTAINER_USER: "root" }, { CONTAINER_MEMORY: "lots" },
  ];
  for (const b of bad) assert.throws(() => parseContainerEnv({ ...base, ...b }, "srv"), new RegExp(Object.keys(b)[0]));
  // format errors are reported even when other settings are missing
  assert.throws(() => parseContainerEnv({ CONTAINER_PIDS: "many" }, "srv"), /CONTAINER_PIDS/);
});

test("가짜 런타임으로 정리", async () => {
  const state = mkdtempSync(path.join(tmpdir(), "fake-rt-"));
  const c: ContainerConfig = { ...cfg, runtime: [process.execPath, FAKE_RUNTIME, state], image: "test-image" };
  const run = (name: string, tag: string) =>
    spawn(process.execPath, [FAKE_RUNTIME, state, "run", "--name", name, "--label", `agent-server=${tag}`, "test-image", "node", "-e", "setInterval(()=>{},1000)"], { stdio: "ignore" });
  const procs = [run("a", c.serverTag), run("b", "other")];
  const pidOf = async (n: string) => {
    for (let i = 0; i < 100; i++) {
      const f = path.join(state, `${n}.json`);
      if (existsSync(f)) {
        try {
          return JSON.parse(readFileSync(f, "utf8")).pid as number;
        } catch {}
      }
      await sleep(50);
    }
    throw new Error("no state file");
  };
  const [pa, pb] = [await pidOf("a"), await pidOf("b")];
  try {
    assert.equal(await cleanupContainers(c), 1);
    await sleep(300);
    assert.ok(!alive(pa));
    assert.ok(alive(pb));
    const calls = readFileSync(path.join(state, "calls.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual(calls.filter((x) => x[0] !== "run"), [["ps", "-aq", "--filter", `label=agent-server=${c.serverTag}`], ["rm", "-f", "a"]]);
    assert.equal(await removeContainer(c, ["없는이름"]), undefined);
  } finally {
    for (const p of procs) p.kill();
    try {
      process.kill(pb);
    } catch {}
  }
});

test("런타임이 실행되지 않으면 cleanupContainers는 reject, removeContainer는 한도 안에 끝남", async () => {
  await assert.rejects(cleanupContainers({ ...cfg, runtime: ["no-such-runtime-xyz"] }), /container runtime check failed/);
  const t0 = Date.now();
  const w = await removeContainer({ ...cfg, runtime: [process.execPath, "-e", "setInterval(()=>{},1000)"] }, ["x"], 300);
  assert.ok(Date.now() - t0 < 2000);
  assert.equal(w, "container rm x failed: timed out after 300 ms");
  assert.match((await removeContainer({ ...cfg, runtime: ["no-such-runtime-xyz"] }, ["x"]))!, /^container rm x failed: .*ENOENT/);
  const bad = await removeContainer({ ...cfg, runtime: [process.execPath, "-e", "console.error('boom');process.exit(2)"] }, ["x"]);
  assert.equal(bad, "container rm x failed: exit code 2: boom");
});

for (const mode of ["inprogress", "nosuch", "failkeep"]) {
  test(`removeContainer: rm -f이 docker처럼 rc=1을 내면(${mode}) ${mode === "failkeep" ? "컨테이너가 남아 있을 때만 경고" : "성공으로 본다"}`, async () => {
    const state = mkdtempSync(path.join(tmpdir(), "fake-rt-"));
    const c: ContainerConfig = { ...cfg, runtime: [process.execPath, FAKE_RUNTIME, state], image: "test-image" };
    const child = spawn(process.execPath, [FAKE_RUNTIME, state, "run", "--name", "a", "--label", "agent-server=x", "test-image", "node", "-e", "setInterval(()=>{},1000)"], { stdio: "ignore" });
    try {
      for (let i = 0; i < 100 && !existsSync(path.join(state, "a.json")); i++) await sleep(50);
      writeFileSync(path.join(state, "rm-mode"), mode);
      const w = await removeContainer(c, ["a"]);
      if (mode === "failkeep") assert.equal(w, "container rm a failed: exit code 1: Error response from daemon: cannot remove container a: device busy");
      else assert.equal(w, undefined);
      assert.equal(existsSync(path.join(state, "a.json")), mode === "failkeep");
    } finally {
      child.kill();
      try { process.kill(JSON.parse(readFileSync(path.join(state, "a.json"), "utf8")).pid); } catch {}
    }
  });
}

test("removeContainer: ID로 호출해도(cleanupContainers처럼) 남은 컨테이너의 경고를 지키고, 사라졌으면 조용함", async () => {
  const state = mkdtempSync(path.join(tmpdir(), "fake-rt-"));
  const c: ContainerConfig = { ...cfg, runtime: [process.execPath, FAKE_RUNTIME, state], image: "test-image" };
  const child = spawn(process.execPath, [FAKE_RUNTIME, state, "run", "--name", "a", "--label", "agent-server=x", "test-image", "node", "-e", "setInterval(()=>{},1000)"], { stdio: "ignore" });
  try {
    for (let i = 0; i < 100 && !existsSync(path.join(state, "a.json")); i++) await sleep(50);
    writeFileSync(path.join(state, "rm-mode"), "failkeep");
    assert.match((await removeContainer(c, ["id-a"]))!, /^container rm id-a failed: exit code 1: .*device busy/);
    assert.equal(await removeContainer(c, ["id-gone"]), undefined); // not there at all
  } finally {
    child.kill();
    try { process.kill(JSON.parse(readFileSync(path.join(state, "a.json"), "utf8")).pid); } catch {}
  }
});
