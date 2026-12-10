import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { freePort } from "../gateway/env.ts";

const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(path.join(os.tmpdir(), "review-main-")); dirs.push(d); return d; };

const MAIN = "src/review-bridge/main.ts";
const run = (env: Record<string, string>) => spawnSync(process.execPath, [MAIN], {
  env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env }, encoding: "utf8", timeout: 10_000,
});
const OK = (repos = '[{"github":"team/repo","repo":"repo","profile":"rev"}]') => {
  const d = tmp(), file = path.join(d, "repos.json");
  writeFileSync(file, repos);
  return {
    GATEWAY_URL: "http://127.0.0.1:1", REVIEW_KEY: "k", NFS_ROOT: d, REVIEW_REPOS_FILE: file,
    GITHUB_API_URL: "http://127.0.0.1:1", GITHUB_TOKEN: "ghp_x", REVIEW_TRIGGER_KEY: "t".repeat(32),
  };
};

describe("review-bridge main", () => {
  it("필수 변수가 빠지면 이름을 알리고 종료", () => {
    const r = run({});
    assert.equal(r.status, 1);
    assert.match(r.stderr, /missing required environment variables/);
    for (const name of ["GATEWAY_URL", "REVIEW_KEY", "GITHUB_TOKEN"]) assert.match(r.stderr, new RegExp(name));
  });

  it("목록 파일이 틀리거나 없으면 종료", () => {
    const bad = run(OK("[1]"));
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /REVIEW_REPOS_FILE: item 0/);
    const missing = run({ ...OK(), REVIEW_REPOS_FILE: path.join(tmp(), "none.json") });
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /REVIEW_REPOS_FILE: cannot read/);
    assert.doesNotMatch(missing.stderr, /none\.json/);
  });

  it("REVIEW_REPOS_FILE이 없으면 등록부(없음)로 시작해 /health가 답하고 registry (0 items)를 남긴다", async () => {
    const port = await freePort(), { REVIEW_REPOS_FILE, ...env } = OK();
    const child = spawn(process.execPath, [MAIN], { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env, PORT: String(port) } });
    let out = "";
    child.stdout.on("data", (b) => { out += b; });
    const exited = new Promise((res) => child.on("exit", res));
    try {
      const deadline = Date.now() + 5000;
      while (!out.includes("review repositories: registry (0 items)") && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
      assert.match(out, /review repositories: registry \(0 items\)/);
      const status = await new Promise<number>((res) => { const req = http.get({ host: "127.0.0.1", port, path: "/health" }, (r) => { r.resume(); res(r.statusCode ?? 0); }); req.on("error", () => res(0)); });
      assert.equal(status, 200);
    } finally {
      child.kill("SIGTERM");
      await exited;
    }
  });

  // On Windows kill() terminates the process at once (exit null/"SIGTERM" even with a handler), so the graceful stop is checked on POSIX only.
  it("정상 기동 후 /health가 답하고, SIGTERM이면 코드 0으로 끝남(Windows에서는 종료만 확인)", async () => {
    const port = await freePort();
    const child = spawn(process.execPath, [MAIN], { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...OK(), PORT: String(port) } });
    const exited = new Promise<[number | null, string | null]>((res) => child.on("exit", (code, signal) => res([code, signal])));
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
    const end = await exited;
    if (process.platform !== "win32") assert.deepEqual(end, [0, null], "the SIGTERM handler closed the server and exited 0");
  });
});
