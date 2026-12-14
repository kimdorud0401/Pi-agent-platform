import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { fork, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { loadProfile } from "../../src/shared/profile.ts";
import { DEFAULT_ADMIN } from "../../src/gateway/users.ts";
import { paths } from "../../src/shared/paths.ts";
import { rmTree } from "../../src/gateway/skills.ts";

const LAUNCHER = path.resolve(import.meta.dirname, "../../tools/single-node.mjs");
const dirs: string[] = [];
after(async () => { for (const d of dirs) await rmTree(d); }); // the skill library inside holds read-only folders: rm alone fails on Linux

const freePort = () => new Promise<number>((res) => {
  const s = net.createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); });
});
const status = (url: string) => fetch(url).then((r) => r.status, () => 0);
async function until(f: () => Promise<boolean>, ms = 20_000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 200))) if (await f()) return;
  throw new Error("timed out");
}
function launch(settings: string, piSrc = "") {
  const root = mkdtempSync(path.join(tmpdir(), "single-node-"));
  dirs.push(root);
  const file = path.join(root, "single-node.env");
  writeFileSync(file, `NFS_ROOT=${path.join(root, "nfs")}\nLOG_ROOT=${path.join(root, "logs")}\nRUN_LOG_DIR=${path.join(root, "run")}\n${settings}`);
  return relaunch(root, file, piSrc);
}
function relaunch(root: string, file: string, piSrc = "") {
  let out = "";
  const child = fork(LAUNCHER, [file], { stdio: ["ignore", "pipe", "pipe", "ipc"], env: { ...process.env, SINGLE_NODE_PI_SRC: piSrc || path.join(root, "no-pi") } });
  child.stdout!.on("data", (d) => (out += d));
  child.stderr!.on("data", (d) => (out += d));
  const exited = new Promise<number | null>((res) => child.on("exit", (c) => res(c)));
  return { root, file, child, exited, out: () => out };
}

test("단일 노드: 비밀값을 채우고 관문·에이전트 서버를 띄우며, stop이면 모두 끄고 0으로 끝남", async () => {
  const gw = await freePort(), agent = await freePort();
  const l = launch(`GATEWAY_PORT=${gw}\nAGENT_PORT=${agent}\nINTERNAL_TOKEN=\nCOOKIE_SECRET=\n`);
  try {
    await until(async () => (await status(`http://127.0.0.1:${gw}/auth/me`)) === 401);
    await until(async () => (await status(`http://127.0.0.1:${agent}/internal/health`)) !== 0);
    const saved = readFileSync(l.file, "utf8");
    assert.match(saved, /^INTERNAL_TOKEN=\S{40,}$/m);
    assert.match(saved, /^COOKIE_SECRET=\S{40,}$/m);
    assert.match(saved, /^BRIDGE_SEND_TOKEN=\S{40,}$/m);
    assert.ok(existsSync(path.join(l.root, "nfs", "agent", "servers")));
    assert.ok(existsSync(path.join(l.root, "run", "gateway.log")));
    assert.match(l.out(), /log-structurer not started \(profile "lot-wiki" not found/);
    assert.match(l.out(), /messenger-bridge not started/);
  } finally {
    l.child.send("stop");
  }
  assert.equal(await l.exited, 0);
  assert.equal(await status(`http://127.0.0.1:${gw}/auth/me`), 0);
  assert.equal(await status(`http://127.0.0.1:${agent}/internal/health`), 0);
});

test("단일 노드: 메신저 연결을 띄우면 관문(BRIDGE_URL 자동)과 메신저 연결이 파일의 BRIDGE_SEND_TOKEN을 받음", async () => {
  const gw = await freePort(), agent = await freePort(), bridge = await freePort();
  const l = launch(`GATEWAY_PORT=${gw}\nAGENT_PORT=${agent}\nBRIDGE_PORT=${bridge}\nINTERNAL_TOKEN=t\nCOOKIE_SECRET=${"c".repeat(40)}\nBRIDGE_KEY=k\nBRIDGE_WEBHOOK_SECRET=${"w".repeat(32)}\nBRIDGE_REPLY_URL=http://127.0.0.1:1/r\nBRIDGE_SEND_TOKEN=\n`);
  const send = (token: string) => fetch(`http://127.0.0.1:${bridge}/internal/send`, { method: "POST", headers: { "content-type": "application/json", "x-bridge-token": token }, body: "{}" }).then((r) => r.status, () => 0);
  try {
    // The gateway refuses to start with BRIDGE_URL and no BRIDGE_SEND_TOKEN, so its being up shows it got the value.
    await until(async () => (await status(`http://127.0.0.1:${gw}/auth/me`)) === 401);
    const token = /^BRIDGE_SEND_TOKEN=(\S+)$/m.exec(readFileSync(l.file, "utf8"))![1]!;
    await until(async () => (await send("t")) === 401);
    assert.equal(await send(token), 400); // past the token check: only the empty body is refused
  } finally {
    l.child.send("stop");
  }
  assert.equal(await l.exited, 0);
});

test("단일 노드: WIKI_PROFILE 프로파일이 있으면 로그 구조화 서비스도 띄움", async () => {
  const gw = await freePort(), agent = await freePort();
  const root = mkdtempSync(path.join(tmpdir(), "single-node-wiki-"));
  dirs.push(root);
  const prof = path.join(root, "nfs", "agent", "profiles", "my-wiki");
  mkdirSync(path.join(prof, "agent"), { recursive: true });
  writeFileSync(path.join(prof, "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.5.2", model: "internal/m" }));
  const l = launch(`NFS_ROOT=${path.join(root, "nfs")}\nWIKI_PROFILE=my-wiki\nWIKI_RUN_DIR=${path.join(root, "wiki-run")}\nGATEWAY_PORT=${gw}\nAGENT_PORT=${agent}\nINTERNAL_TOKEN=t\nCOOKIE_SECRET=${"c".repeat(40)}\n`);
  try {
    await until(async () => /\[log-structurer\] .*log structurer started/.test(l.out()));
    assert.ok(!/log-structurer not started/.test(l.out()));
  } finally {
    l.child.send("stop");
  }
  assert.equal(await l.exited, 0);
});

test("단일 노드: 서비스가 기동하자마자 죽으면(설정 오류) 전체를 멈추고 1로 끝남", async () => {
  const gw = await freePort(), agent = await freePort();
  const l = launch(`GATEWAY_PORT=${gw}\nAGENT_PORT=${agent}\nINTERNAL_TOKEN=t\nCOOKIE_SECRET=too-short\n`);
  assert.equal(await l.exited, 1);
  assert.match(l.out(), /COOKIE_SECRET must be at least 32 bytes/);
  assert.match(l.out(), /gateway exited at startup/);
  assert.equal(await status(`http://127.0.0.1:${agent}/internal/health`), 0);
});

// The launcher finds the example and resolves relative paths from its own folder, so a copy in a temp "repo" keeps every folder it makes
// inside that temp folder. The service scripts are missing there, so it exits 1 right after starting them. process.platform is set by a
// preload; on a Windows host the "win32" run is left out, because there C:/nfs is an absolute path outside the temp folder.
async function firstRun(platform: string) {
  const repo = mkdtempSync(path.join(tmpdir(), "single-node-repo-"));
  dirs.push(repo);
  mkdirSync(path.join(repo, "tools"));
  writeFileSync(path.join(repo, "tools", "single-node.mjs"), readFileSync(LAUNCHER));
  mkdirSync(path.join(repo, "src", "shared"), { recursive: true }); // the launcher imports the server file name from here
  writeFileSync(path.join(repo, "src", "shared", "paths.ts"), readFileSync(path.resolve(import.meta.dirname, "../../src/shared/paths.ts")));
  writeFileSync(path.join(repo, "single-node.env.example"), readFileSync(path.resolve(import.meta.dirname, "../../single-node.env.example")));
  const preload = "data:text/javascript," + encodeURIComponent(`Object.defineProperty(process, "platform", { value: ${JSON.stringify(platform)} });`);
  const child = fork(path.join(repo, "tools", "single-node.mjs"), [path.join(repo, "new.env")], { execArgv: [`--import=${preload}`], stdio: ["ignore", "pipe", "pipe", "ipc"],
    env: { ...process.env, SINGLE_NODE_PI_SRC: path.join(repo, "no-pi") } });
  let out = "";
  child.stdout!.on("data", (d) => (out += d));
  child.stderr!.on("data", (d) => (out += d));
  const code = await new Promise<number | null>((res) => child.on("exit", (c) => res(c)));
  return { repo, code, out, env: readFileSync(path.join(repo, "new.env"), "utf8") };
}

test("단일 노드: 예시 파일은 NFS_ROOT가 비어 있고, 실행기는 그 자리에 플랫폼 기본값(Windows C:/nfs, Linux data/nfs)을 적음", async () => {
  const example = readFileSync(path.resolve(import.meta.dirname, "../../single-node.env.example"), "utf8");
  assert.match(example, /^NFS_ROOT=$/m);
  assert.match(example, /^COOKIE_SECURE=$/m); // empty: an https PUBLIC_URL turns Secure cookies on (tools/single-node.mjs)
  const runs = process.platform === "win32" ? [["linux", "data/nfs"]] : [["linux", "data/nfs"], ["win32", "C:/nfs"]];
  for (const [platform, nfs] of runs) {
    const r = await firstRun(platform!);
    assert.match(r.env, new RegExp(`^NFS_ROOT=${nfs}$`, "m"), r.out);
    assert.equal(r.env.match(/^NFS_ROOT=/gm)!.length, 1);
    assert.ok(existsSync(path.join(r.repo, nfs!, "agent", "profiles")), r.out); // and the launcher uses it
    assert.equal(r.code, 1, r.out);
  }
  // shortcut: the Windows default is checked by text on Windows hosts, as a run there would create C:\nfs; the Linux run covers it.
  if (process.platform === "win32") assert.match(readFileSync(LAUNCHER, "utf8"), /process\.platform === "win32" \? "C:\/nfs" : "data\/nfs"/);
});

test("단일 노드: 설정 파일의 NFS_ROOT를 그대로 쓰고 시작 줄에 보여 줌", async () => {
  const gw = await freePort(), agent = await freePort();
  const l = launch(`GATEWAY_PORT=${gw}\nAGENT_PORT=${agent}\nINTERNAL_TOKEN=t\nCOOKIE_SECRET=${"c".repeat(40)}\n`);
  try {
    await until(async () => (await status(`http://127.0.0.1:${gw}/auth/me`)) === 401);
    assert.ok(l.out().includes(`NFS_ROOT: ${path.join(l.root, "nfs")}`), l.out());
    assert.ok(existsSync(path.join(l.root, "nfs", "agent", "profiles")));
  } finally {
    l.child.send("stop");
  }
  assert.equal(await l.exited, 0);
});

test("단일 노드: tools/pi-runtime의 Pi를 그 버전 폴더에 한 번 넣고, 있는 폴더(cli.js 없어도)는 건드리지 않음", async () => {
  const src = mkdtempSync(path.join(tmpdir(), "single-node-pi-"));
  dirs.push(src);
  const pkg = path.join(src, "node_modules", "@earendil-works", "pi-coding-agent");
  mkdirSync(path.join(pkg, "dist", "bundle"), { recursive: true });
  writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ version: "9.9.9" }));
  writeFileSync(path.join(pkg, "dist", "bundle", "cli.js"), "");
  writeFileSync(path.join(src, "node_modules", "dep.js"), "x");
  const bad = `GATEWAY_PORT=${await freePort()}\nAGENT_PORT=${await freePort()}\nINTERNAL_TOKEN=t\nCOOKIE_SECRET=too-short\n`; // exits right after seeding

  const first = launch(bad, src);
  assert.equal(await first.exited, 1);
  const dest = path.join(first.root, "nfs", "agent", "runtime", "pi", "9.9.9");
  assert.ok(existsSync(path.join(dest, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "bundle", "cli.js")));
  assert.equal(readFileSync(path.join(dest, "node_modules", "dep.js"), "utf8"), "x");
  assert.match(first.out(), /installed Pi 9\.9\.9 to /);

  const nfs = mkdtempSync(path.join(tmpdir(), "single-node-pi-nfs-"));
  dirs.push(nfs);
  const partial = path.join(nfs, "agent", "runtime", "pi", "9.9.9");
  mkdirSync(partial, { recursive: true });
  writeFileSync(path.join(partial, "mine.txt"), "keep");
  const second = launch(`NFS_ROOT=${nfs}\n${bad}`, src);
  assert.equal(await second.exited, 1);
  assert.equal(readFileSync(path.join(partial, "mine.txt"), "utf8"), "keep");
  assert.ok(!existsSync(path.join(partial, "node_modules")));
  assert.match(second.out(), /has no .*cli\.js: Pi 9\.9\.9 is not seeded/);
});

test("단일 노드: tools/pi-runtime이 없으면 안내 한 줄만 내고 계속 띄움", async () => {
  const l = launch(`GATEWAY_PORT=${await freePort()}\nAGENT_PORT=${await freePort()}\nINTERNAL_TOKEN=t\nCOOKIE_SECRET=too-short\n`);
  assert.equal(await l.exited, 1);
  assert.match(l.out(), /tools\/pi-runtime is not installed.*npm run setup:pi/);
  assert.match(l.out(), /gateway exited at startup/);
});

test("단일 노드: 잘못된 포트는 아무것도 띄우지 않고 1", async () => {
  const l = launch("GATEWAY_PORT=abc\nINTERNAL_TOKEN=t\nCOOKIE_SECRET=x\n");
  assert.equal(await l.exited, 1);
  assert.match(l.out(), /GATEWAY_PORT must be a port number/);
  // the short COOKIE_SECRET would also end the run with 1, but only after launching: nothing may have been created or started
  assert.equal(existsSync(path.join(l.root, "nfs")), false);
  assert.doesNotMatch(l.out(), /exited at startup/);
});

// A fake Pi of the given version; the run then exits 1 right after seeding (short COOKIE_SECRET), which is all these tests need.
function fakePi(version: string) {
  const src = mkdtempSync(path.join(tmpdir(), "single-node-pi-"));
  dirs.push(src);
  const pkg = path.join(src, "node_modules", "@earendil-works", "pi-coding-agent");
  mkdirSync(path.join(pkg, "dist", "bundle"), { recursive: true });
  writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ version }));
  writeFileSync(path.join(pkg, "dist", "bundle", "cli.js"), "");
  return src;
}
const badRun = async () => `GATEWAY_PORT=${await freePort()}\nAGENT_PORT=${await freePort()}\nINTERNAL_TOKEN=t\nCOOKIE_SECRET=too-short\n`;
const profileDirs = (nfs: string) => readdirSync(path.join(nfs, "agent", "profiles")).sort();

test("단일 노드: 처음 켜면 default 프로파일을 만들고 loadProfile로 읽힘, free는 ALLOW_FREE_PROFILES=1일 때만", async () => {
  const pi = fakePi("1.5.2");
  const a = launch(await badRun(), pi);
  assert.equal(await a.exited, 1);
  const nfs = path.join(a.root, "nfs");
  assert.deepEqual(profileDirs(nfs), ["default"]);
  assert.match(a.out(), /created profile default \(model internal\/unset/);
  const p = await loadProfile(paths(nfs, path.join(a.root, "logs")), "default");
  assert.equal(p.free, false);
  assert.equal(p.isolation, "account");
  assert.deepEqual(p.tools, ["read", "grep", "find", "ls"]);
  assert.equal(p.model, "internal/unset");
  assert.equal(p.runtimeVersion, "1.5.2");
  assert.equal(readFileSync(path.join(nfs, "agent", "profiles", "default", "agent", "SYSTEM.md"), "utf8"), "");

  const b = launch(`ALLOW_FREE_PROFILES=1\n${await badRun()}`, pi);
  assert.equal(await b.exited, 1);
  const nfsB = path.join(b.root, "nfs");
  assert.deepEqual(profileDirs(nfsB), ["default", "free"]);
  const f = await loadProfile(paths(nfsB, path.join(b.root, "logs")), "free");
  assert.equal(f.free, true);
});

test("단일 노드: 두 번째 실행은 아무것도 만들지 않고, 지운 프로파일은 되살아나지 않음; 프로파일이 이미 있으면 만들지 않음", async () => {
  const pi = fakePi("1.5.2");
  const first = launch(`ALLOW_FREE_PROFILES=1\n${await badRun()}`, pi);
  assert.equal(await first.exited, 1);
  const nfs = path.join(first.root, "nfs");
  const again = launch(`NFS_ROOT=${nfs}\nALLOW_FREE_PROFILES=1\n${await badRun()}`, pi);
  assert.equal(await again.exited, 1);
  assert.doesNotMatch(again.out(), /created profile/);
  rmSync(path.join(nfs, "agent", "profiles", "free"), { recursive: true });
  const third = launch(`NFS_ROOT=${nfs}\nALLOW_FREE_PROFILES=1\n${await badRun()}`, pi);
  assert.equal(await third.exited, 1);
  assert.deepEqual(profileDirs(nfs), ["default"]);
  rmSync(path.join(nfs, "agent", "profiles", "default"), { recursive: true });
  const fourth = launch(`NFS_ROOT=${nfs}\n${await badRun()}`, pi);
  assert.equal(await fourth.exited, 1);
  assert.deepEqual(profileDirs(nfs), []);

  // an admin's own profile means nothing is created, and the marker is written so later deletions stay deleted
  const root = mkdtempSync(path.join(tmpdir(), "single-node-own-"));
  dirs.push(root);
  const own = path.join(root, "nfs", "agent", "profiles", "mine");
  mkdirSync(own, { recursive: true });
  writeFileSync(path.join(own, "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.5.2", model: "internal/m" }));
  const l = launch(`NFS_ROOT=${path.join(root, "nfs")}\n${await badRun()}`, pi);
  assert.equal(await l.exited, 1);
  assert.deepEqual(profileDirs(path.join(root, "nfs")), ["mine"]);
  assert.ok(existsSync(path.join(root, "nfs", "agent", ".default-profiles")));
});

test("단일 노드: 새 Pi로 올린 뒤 켜면 새 판을 옛 판 옆에 넣고, 프로파일은 옛 판 그대로이며 새로 만들지 않음", async () => {
  const first = launch(`ALLOW_FREE_PROFILES=1\n${await badRun()}`, fakePi("1.5.2"));
  assert.equal(await first.exited, 1);
  const nfs = path.join(first.root, "nfs");
  const before = readFileSync(path.join(nfs, "agent", "profiles", "default", "profile.json"), "utf8");
  const next = launch(`NFS_ROOT=${nfs}\nALLOW_FREE_PROFILES=1\n${await badRun()}`, fakePi("1.8.0"));
  assert.equal(await next.exited, 1);
  assert.match(next.out(), /installed Pi 1\.8\.0 to /);
  assert.doesNotMatch(next.out(), /created profile/);
  assert.deepEqual(readdirSync(path.join(nfs, "agent", "runtime", "pi")).sort(), ["1.5.2", "1.8.0"]);
  assert.deepEqual(profileDirs(nfs), ["default", "free"]);
  assert.equal(readFileSync(path.join(nfs, "agent", "profiles", "default", "profile.json"), "utf8"), before);
});

test("단일 노드: 반쯤 만들다 멈춘 폴더(profile.json 없음)는 목록에 없고, 다시 켜면 채움", async () => {
  const pi = fakePi("1.5.2");
  const root = mkdtempSync(path.join(tmpdir(), "single-node-half-"));
  dirs.push(root);
  mkdirSync(path.join(root, "nfs", "agent", "profiles", "default", "agent"), { recursive: true });
  const l = launch(`NFS_ROOT=${path.join(root, "nfs")}\n${await badRun()}`, pi);
  assert.equal(await l.exited, 1);
  await loadProfile(paths(path.join(root, "nfs"), path.join(l.root, "logs")), "default");
});

test("단일 노드: Pi 런타임이 없으면 프로파일을 만들지 않음", async () => {
  const l = launch(await badRun());
  assert.equal(await l.exited, 1);
  assert.deepEqual(profileDirs(path.join(l.root, "nfs")), []);
});

test("단일 노드: IPC 통로가 끊기면 서비스를 모두 내리고 0으로 끝남", async () => {
  const gw = await freePort(), agent = await freePort();
  const l = launch(`GATEWAY_PORT=${gw}\nAGENT_PORT=${agent}\nINTERNAL_TOKEN=t\nCOOKIE_SECRET=${"c".repeat(40)}\n`);
  await until(async () => (await status(`http://127.0.0.1:${gw}/auth/me`)) === 401);
  l.child.disconnect();
  assert.equal(await l.exited, 0);
  assert.equal(await status(`http://127.0.0.1:${gw}/auth/me`), 0);
});

test("단일 노드: LISTEN_HOST=127.0.0.1이면 관문과 에이전트 서버가 이 PC 안에서만 받음", async () => {
  const gw = await freePort(), agent = await freePort();
  const l = launch(`LISTEN_HOST=127.0.0.1\nGATEWAY_PORT=${gw}\nAGENT_PORT=${agent}\nINTERNAL_TOKEN=t\nCOOKIE_SECRET=${"c".repeat(40)}\n`);
  try {
    await until(async () => (await status(`http://127.0.0.1:${gw}/auth/me`)) === 401);
    await until(async () => (await status(`http://127.0.0.1:${agent}/internal/health`)) !== 0);
    const external = Object.values(networkInterfaces()).flat().find((i) => i && i.family === "IPv4" && !i.internal)?.address;
    if (external) { // no such address (a host with only loopback): nothing more to check
      assert.equal(await status(`http://${external}:${gw}/auth/me`), 0);
      assert.equal(await status(`http://${external}:${agent}/internal/health`), 0);
    }
  } finally {
    l.child.send("stop");
  }
  assert.equal(await l.exited, 0);
});

test("단일 노드: LISTEN_HOST가 IP 주소가 아니면 서비스가 시작을 거절하고 전체가 1로 끝남", async () => {
  const l = launch(`LISTEN_HOST=localhost\n${await badRun().then((s) => s.replace("too-short", "c".repeat(40)))}`);
  assert.equal(await l.exited, 1);
  assert.match(l.out(), /invalid LISTEN_HOST/);
});

test("단일 노드: stop하면 자기 에이전트 서버의 서버 파일을 지우고, 바로 다시 켜도 쌍둥이 확인(20초)을 기다리지 않음", async () => {
  const gw = await freePort(), agent = await freePort();
  const l = launch(`GATEWAY_PORT=${gw}\nAGENT_PORT=${agent}\nINTERNAL_TOKEN=t\nCOOKIE_SECRET=${"c".repeat(40)}\n`);
  const servers = path.join(l.root, "nfs", "agent", "servers");
  const agentUp = async () => (await status(`http://127.0.0.1:${agent}/internal/health`)) !== 0;
  await until(agentUp);
  // the name the runner deletes is the one the agent server wrote
  assert.deepEqual(readdirSync(servers), [path.basename(paths(path.join(l.root, "nfs"), "").serverFile(`127.0.0.1:${agent}`))]);
  l.child.send("stop");
  assert.equal(await l.exited, 0);
  assert.deepEqual(readdirSync(servers), []);

  const again = relaunch(l.root, l.file);
  const t0 = Date.now();
  try {
    await until(agentUp);
    assert.ok(Date.now() - t0 < 10_000, `agent server ready after ${Date.now() - t0} ms`);
  } finally {
    again.child.send("stop");
  }
  assert.equal(await again.exited, 0);
});

test("단일 노드: 같은 주소의 에이전트 서버가 살아 있을 때 다른 실행기가 멈춰도 산 서버의 서버 파일은 지우지 않음", async () => {
  const gw = await freePort(), agent = await freePort();
  const first = launch(`GATEWAY_PORT=${gw}\nAGENT_PORT=${agent}\nINTERNAL_TOKEN=t\nCOOKIE_SECRET=${"c".repeat(40)}\n`);
  const nfs = path.join(first.root, "nfs");
  const file = paths(nfs, "").serverFile(`127.0.0.1:${agent}`);
  try {
    await until(async () => (await status(`http://127.0.0.1:${agent}/internal/health`)) !== 0);
    const pid = JSON.parse(readFileSync(file, "utf8")).pid;
    // same NFS_ROOT and agent address; its gateway cannot bind the busy port, so it stops while its agent server sits in the twin check
    const second = launch(`NFS_ROOT=${nfs}\nGATEWAY_PORT=${gw}\nAGENT_PORT=${agent}\nINTERNAL_TOKEN=t\nCOOKIE_SECRET=${"c".repeat(40)}\n`);
    assert.equal(await second.exited, 1, second.out());
    assert.equal(JSON.parse(readFileSync(file, "utf8")).pid, pid);
  } finally {
    first.child.send("stop");
  }
  assert.equal(await first.exited, 0);
});

test("단일 노드: 끊긴 Pi 복사 폴더(<판>.tmp-<pid>)는 그 pid가 끝났으면 지우고, 살아 있으면 둠", async () => {
  const nfs = mkdtempSync(path.join(tmpdir(), "single-node-tmp-nfs-"));
  dirs.push(nfs);
  const pi = path.join(nfs, "agent", "runtime", "pi");
  const deadPid = spawnSync(process.execPath, ["-e", ""]).pid;
  for (const pid of [deadPid, process.pid]) mkdirSync(path.join(pi, `9.9.9.tmp-${pid}`, "node_modules"), { recursive: true });
  const l = launch(`NFS_ROOT=${nfs}\n${await badRun()}`);
  assert.equal(await l.exited, 1);
  assert.deepEqual(readdirSync(pi), [`9.9.9.tmp-${process.pid}`]);
  assert.ok(l.out().includes(`removed 9.9.9.tmp-${deadPid} left by an interrupted Pi copy`), l.out());
});

// Restart on request. The gateway asks through its IPC channel (src/gateway); these tests send the runner the same "restart-settings"
// message themselves, as the runner accepts it from its own parent too.
const GOOD = (gw: number, agent: number, extra = "") => `GATEWAY_PORT=${gw}\nAGENT_PORT=${agent}\nINTERNAL_TOKEN=t\nCOOKIE_SECRET=${"c".repeat(40)}\n${extra}`;
const agentMax = (agent: number) => fetch(`http://127.0.0.1:${agent}/internal/health`, { headers: { "x-internal-token": "t" } }).then((r) => r.json() as Promise<{ max: number }>).then((b) => b.max, () => 0);
const healthy = async (gw: number) => (await status(`http://127.0.0.1:${gw}/healthz`)) === 200;
const edit = (file: string, from: string, to: string) => writeFileSync(file, readFileSync(file, "utf8").replace(from, to));

test("단일 노드: 다시 시작을 청하면 파일을 다시 읽어 새 값으로 띄움", async () => {
  const gw = await freePort(), agent = await freePort();
  const l = launch(GOOD(gw, agent, "MAX_ACTIVE=5\n"));
  try {
    await until(async () => (await agentMax(agent)) === 5);
    await until(() => healthy(gw));
    await new Promise((r) => setTimeout(r, 5500)); // a request is only taken once the first start has been proven
    edit(l.file, "MAX_ACTIVE=5", "MAX_ACTIVE=7");
    l.child.send("restart-settings");
    await until(async () => /restarting all services/.test(l.out()));
    await until(async () => (await agentMax(agent)) === 7);
    await until(() => healthy(gw));
  } finally {
    l.child.send("stop");
  }
  assert.equal(await l.exited, 0);
});

// The new file is saved, a restart is asked for, and the services refuse it: the runner puts the old file back and starts again.
async function rolledBack(bad: (file: string) => void, rejected: RegExp) {
  const gw = await freePort(), agent = await freePort();
  const l = launch(GOOD(gw, agent));
  let exited = false;
  void l.exited.then(() => { exited = true; });
  try {
    await until(() => healthy(gw));
    await new Promise((r) => setTimeout(r, 5500)); // the settings count as good once every service has stayed up 5 s
    const first = readFileSync(l.file, "utf8");
    bad(l.file);
    l.child.send("restart-settings");
    await until(async () => existsSync(`${l.file}.rolledback`), 40_000);
    await until(() => healthy(gw));
    assert.equal(exited, false, l.out());
    assert.equal(readFileSync(l.file, "utf8"), first);
    assert.match(readFileSync(`${l.file}.rejected`, "utf8"), rejected);
    assert.match(JSON.parse(readFileSync(`${l.file}.rolledback`, "utf8")).at, /^\d{4}-\d\d-\d\dT/);
    assert.match(l.out(), /settings rolled back: the saved settings did not start/);
    return { l, gw, agent };
  } catch (e) {
    l.child.send("stop");
    throw e;
  }
}

test("단일 노드: 다시 시작 뒤 서비스가 바로 죽으면 이전 설정으로 되돌리고 .rejected를 남김", async () => {
  const { l } = await rolledBack((f) => edit(f, "COOKIE_SECRET=", "LISTEN_HOST=nonsense\nCOOKIE_SECRET="), /^LISTEN_HOST=nonsense$/m);
  l.child.send("stop");
  assert.equal(await l.exited, 0);
});

test("단일 노드: 잘못된 포트로 다시 시작해도 되돌림", async () => {
  const { l } = await rolledBack((f) => edit(f, /GATEWAY_PORT=\d+/.exec(readFileSync(f, "utf8"))![0], "GATEWAY_PORT=0"), /^GATEWAY_PORT=0$/m);
  l.child.send("stop");
  assert.equal(await l.exited, 0);
});

test("단일 노드: 되돌린 뒤 제대로 된 설정으로 다시 시작하면 .rolledback을 지움", async () => {
  const { l } = await rolledBack((f) => edit(f, "COOKIE_SECRET=", "LISTEN_HOST=nonsense\nCOOKIE_SECRET="), /nonsense/);
  try {
    await new Promise((r) => setTimeout(r, 5500)); // a request is only taken once the start on the old settings has been proven
    edit(l.file, "AGENT_PORT=", "MAX_ACTIVE=9\nAGENT_PORT=");
    l.child.send("restart-settings");
    await until(async () => !existsSync(`${l.file}.rolledback`), 40_000);
  } finally {
    l.child.send("stop");
  }
  assert.equal(await l.exited, 0);
});

test("단일 노드: 설정 파일이 지워진 채 다시 시작하면 마지막으로 뜬 파일로 되돌려 띄움", async () => {
  const gw = await freePort(), agent = await freePort();
  const l = launch(GOOD(gw, agent));
  let exited = false;
  void l.exited.then(() => { exited = true; });
  try {
    await until(() => healthy(gw));
    await new Promise((r) => setTimeout(r, 5500)); // the settings count as good once every service has stayed up 5 s
    const first = readFileSync(l.file, "utf8");
    rmSync(l.file);
    l.child.send("restart-settings");
    await until(async () => existsSync(`${l.file}.rolledback`), 40_000);
    await until(() => healthy(gw));
    assert.equal(exited, false, l.out());
    assert.equal(readFileSync(l.file, "utf8"), first);
    assert.equal(existsSync(`${l.file}.rejected`), false);
  } finally {
    l.child.send("stop");
  }
  assert.equal(await l.exited, 0);
});

test("단일 노드: 다시 시작하는 동안과 시작을 확인하는 동안 온 요청은 무시하고 한 번만 다시 시작함", async () => {
  const gw = await freePort(), agent = await freePort();
  const l = launch(GOOD(gw, agent, "MAX_ACTIVE=5\n"));
  try {
    await until(async () => (await agentMax(agent)) === 5);
    await until(() => healthy(gw));
    await new Promise((r) => setTimeout(r, 5500));
    edit(l.file, "MAX_ACTIVE=5", "MAX_ACTIVE=7");
    l.child.send("restart-settings");
    l.child.send("restart-settings"); // while the services are being taken down
    await until(async () => (await agentMax(agent)) === 7);
    l.child.send("restart-settings"); // while the new start is being checked
    await until(async () => /restart request ignored: a start is still being checked/.test(l.out()));
    await until(() => healthy(gw));
    assert.equal(l.out().match(/restarting all services/g)?.length, 1, l.out());
  } finally {
    l.child.send("stop");
  }
  assert.equal(await l.exited, 0);
});

test("단일 노드: 관문은 SETTINGS_FILE과 SETTINGS_HASH를 받고 해시는 비밀 값을 채운 뒤의 것", async () => {
  const gw = await freePort(), agent = await freePort();
  const l = launch(`GATEWAY_PORT=${gw}\nAGENT_PORT=${agent}\nINTERNAL_TOKEN=\nCOOKIE_SECRET=\n`);
  try {
    await until(() => healthy(gw));
    const printed = /\[start\] settings hash (\w{12})/.exec(l.out())?.[1];
    assert.ok(printed, l.out());
    assert.equal(createHash("sha256").update(readFileSync(l.file)).digest("hex").slice(0, 12), printed);
  } finally {
    l.child.send("stop");
  }
  assert.equal(await l.exited, 0);
});

test("단일 노드: 화면의 저장과 다시 시작이 관문에서 실행기까지 이어짐", async () => {
  const gw = await freePort(), agent = await freePort();
  const l = launch(GOOD(gw, agent, "MAX_ACTIVE=5\n"));
  try {
    await until(async () => (await agentMax(agent)) === 5);
    await until(() => healthy(gw));
    await new Promise((r) => setTimeout(r, 5500)); // a restart request is only taken once the first start has been proven
    const origin = `http://localhost:${gw}`, base = `http://127.0.0.1:${gw}`;
    const login = await fetch(`${base}/auth/password-login`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ id: DEFAULT_ADMIN.id, password: DEFAULT_ADMIN.password }) });
    assert.equal(login.status, 204);
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    const call = (method: string, url: string, body?: unknown) => fetch(base + url, { method, headers: { origin, cookie, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const view = async () => (await call("GET", "/v1/admin/settings")).json() as Promise<{ managed: boolean; restartNeeded: boolean }>;
    assert.deepEqual(await view().then((v) => [v.managed, v.restartNeeded]), [true, false]);
    assert.equal((await call("PUT", "/v1/admin/settings", { values: { MAX_ACTIVE: "7" } })).status, 200);
    assert.equal((await view()).restartNeeded, true);
    assert.equal((await call("POST", "/v1/admin/settings/restart")).status, 202);
    await until(async () => (await agentMax(agent)) === 7);
    await until(() => healthy(gw));
    assert.equal((await view()).restartNeeded, false, l.out()); // the runner and the gateway hash the same bytes
  } finally {
    l.child.send("stop");
  }
  assert.equal(await l.exited, 0);
});
