import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { loadProfile } from "../../src/shared/profile.ts";
import { paths } from "../../src/shared/paths.ts";
import { rmTree } from "../../src/gateway/skills.ts";
// @ts-expect-error plain JS modules without type declarations
import { pickPorts } from "../../desktop/lib/ports.mjs";
// @ts-expect-error
import { waitReady } from "../../desktop/lib/readiness.mjs";
// @ts-expect-error
import { startRunner } from "../../desktop/lib/runner.mjs";
// @ts-expect-error
import { ownedSettings, setKeys } from "../../desktop/lib/settings.mjs";

const repo = path.resolve(import.meta.dirname, "../..");
const dirs: string[] = [];
after(async () => { for (const d of dirs) await rmTree(d); }); // the skill library inside holds read-only folders: rm alone fails on Linux

function fakePi(root: string) {
  const pkg = path.join(root, "pi", "node_modules", "@earendil-works", "pi-coding-agent");
  mkdirSync(path.join(pkg, "dist", "bundle"), { recursive: true });
  writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ version: "1.5.2" }));
  writeFileSync(path.join(pkg, "dist", "bundle", "cli.js"), "");
  return path.join(root, "pi");
}
const connects = (host: string, port: number) => new Promise<boolean>((resolve) => {
  const s = net.connect({ host, port, timeout: 2000 });
  s.once("connect", () => { s.destroy(); resolve(true); });
  s.once("error", () => resolve(false));
  s.once("timeout", () => { s.destroy(); resolve(false); });
});

test("앱이 띄우는 방식 그대로 실행기를 띄우면: 준비되고, 기본 프로파일 둘이 생기고, 이 PC 안에서만 듣고, stop에 끝남", async () => {
  const data = mkdtempSync(path.join(tmpdir(), "cowork-data-"));
  dirs.push(data);
  const { gateway, agent } = await pickPorts(0, 0);
  const envFile = path.join(data, "cowork.env");
  writeFileSync(envFile, setKeys(readFileSync(path.join(repo, "single-node.env.example"), "utf8"), ownedSettings(data, gateway, agent)));
  const logFile = path.join(data, "logs", "runner.log");
  const runner = startRunner({ nodeExe: process.execPath, platformDir: repo, envFile, logFile, cwd: data, env: { ...process.env, SINGLE_NODE_PI_SRC: fakePi(data) } });
  try {
    assert.equal(await waitReady({ gatewayPort: gateway, agentPort: agent, timeoutMs: 60_000, runnerGone: () => runner.exit() != null }), "ready", readFileSync(logFile, "utf8"));
    assert.equal((await fetch(`http://127.0.0.1:${gateway}/healthz`)).status, 200);

    const nfs = path.join(data, "nfs");
    for (const name of ["default", "free"]) {
      const p = await loadProfile(paths(nfs, path.join(data, "lot-logs")), name);
      assert.equal(p.free, name === "free");
    }
    assert.match(readFileSync(envFile, "utf8"), /^INTERNAL_TOKEN=\S{40,}$/m); // the runner filled the secrets

    const external = Object.values(networkInterfaces()).flat().find((i) => i && i.family === "IPv4" && !i.internal)?.address;
    for (const port of [gateway, agent]) {
      assert.equal(await connects("::1", port), false);
      if (external) assert.equal(await connects(external, port), false);
    }
  } finally {
    const exit = await runner.stop();
    assert.deepEqual(exit, { code: 0, signal: null });
  }
  assert.equal(await connects("127.0.0.1", gateway), false);
  assert.equal(await connects("127.0.0.1", agent), false);
  assert.ok(existsSync(logFile));
});

// Windows ends the tree with taskkill; Linux ends the runner's process group.
test("실행기가 stop을 듣지 못하면 기한 뒤에 실행기와 서비스가 모두 끝남", { skip: process.platform === "win32" ? "SIGSTOP은 Linux에서만" : false }, async () => {
  const data = mkdtempSync(path.join(tmpdir(), "cowork-data-"));
  dirs.push(data);
  const { gateway, agent } = await pickPorts(0, 0);
  const envFile = path.join(data, "cowork.env"), logFile = path.join(data, "logs", "runner.log");
  writeFileSync(envFile, setKeys(readFileSync(path.join(repo, "single-node.env.example"), "utf8"), ownedSettings(data, gateway, agent)));
  const runner = startRunner({ nodeExe: process.execPath, platformDir: repo, envFile, logFile, cwd: data, env: { ...process.env, SINGLE_NODE_PI_SRC: fakePi(data) } });
  assert.equal(await waitReady({ gatewayPort: gateway, agentPort: agent, timeoutMs: 60_000, runnerGone: () => runner.exit() != null }), "ready", readFileSync(logFile, "utf8"));
  process.kill(runner.pid, "SIGSTOP");
  assert.deepEqual(await runner.stop(300), { code: null, signal: "SIGKILL" });
  for (let i = 0; i < 50 && ((await connects("127.0.0.1", gateway)) || (await connects("127.0.0.1", agent))); i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(await connects("127.0.0.1", gateway), false);
  assert.equal(await connects("127.0.0.1", agent), false);
});

test("실행기를 못 띄우면(node.exe가 없음) exit가 채워지고 stop은 바로 돌아옴", async () => {
  const data = mkdtempSync(path.join(tmpdir(), "cowork-data-"));
  dirs.push(data);
  const runner = startRunner({ nodeExe: path.join(data, "no-such-node.exe"), platformDir: repo, envFile: path.join(data, "cowork.env"), logFile: path.join(data, "logs", "runner.log"), cwd: data });
  const exit = await runner.exited;
  assert.equal(exit.code, null);
  assert.match(exit.signal, /ENOENT/);
  assert.equal(await runner.stop(), exit);
  assert.equal(await waitReady({ gatewayPort: 1, agentPort: 1, timeoutMs: 5000, runnerGone: () => runner.exit() != null }), "runnerExit");
});
