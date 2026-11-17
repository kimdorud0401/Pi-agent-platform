import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { freePort } from "../gateway/env.ts";

const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const nfsRoot = () => { const d = mkdtempSync(path.join(os.tmpdir(), "bridge-main-")); dirs.push(d); return d; };

const MAIN = "src/messenger-bridge/main.ts";
const run = (env: Record<string, string>) => spawnSync(process.execPath, [MAIN], {
  env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env }, encoding: "utf8", timeout: 10_000,
});
const OK = () => ({
  GATEWAY_URL: "http://127.0.0.1:1", BRIDGE_KEY: "k", NFS_ROOT: nfsRoot(),
  BRIDGE_WEBHOOK_SECRET: "s".repeat(32), BRIDGE_REPLY_URL: "http://127.0.0.1:1/r",
});

describe("messenger-bridge main", () => {
  it("필수 변수가 빠지면 이름을 알리고 종료", () => {
    const r = run({});
    assert.equal(r.status, 1);
    for (const name of ["GATEWAY_URL", "BRIDGE_KEY", "NFS_ROOT"]) assert.match(r.stderr, new RegExp(name));
  });

  it("짧은 비밀값", () => {
    const r = run({ ...OK(), BRIDGE_WEBHOOK_SECRET: "short" });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /at least 32 bytes/);
  });

  it("모르는 연결부", () => {
    const r = run({ ...OK(), BRIDGE_ADAPTER: "kakao" });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /unknown BRIDGE_ADAPTER: kakao/);
  });

  it("잘못된 숫자와 프로파일", () => {
    const bad: [string, string][] = [["PORT", "0"], ["MAX_REPLY_CHARS", "1"], ["REPLY_TIMEOUT_SEC", "4000"], ["DEFAULT_PROFILE", "../x"]];
    for (const [name, value] of bad) {
      const r = run({ ...OK(), [name]: value });
      assert.equal(r.status, 1, name);
      assert.match(r.stderr, new RegExp(name), name);
    }
  });

  it("정상 기동 후 /health가 답하고 SIGTERM으로 끝남", async () => {
    const port = await freePort();
    const child = spawn(process.execPath, [MAIN], {
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...OK(), PORT: String(port) },
    });
    const exited = new Promise<void>((res) => child.on("exit", () => res())); // Windows kill() has no exit code to check
    try {
      const deadline = Date.now() + 5000;
      let status = 0;
      while (status !== 200 && Date.now() < deadline) {
        status = await new Promise<number>((res) => {
          const req = http.get({ host: "127.0.0.1", port, path: "/health" }, (r) => { r.resume(); res(r.statusCode ?? 0); });
          req.on("error", () => res(0));
        });
        if (status !== 200) await new Promise((r) => setTimeout(r, 100));
      }
      assert.equal(status, 200);
    } finally {
      child.kill("SIGTERM");
    }
    await exited;
  });
});
