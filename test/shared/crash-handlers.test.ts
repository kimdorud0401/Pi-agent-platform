import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

const mod = pathToFileURL(path.resolve(import.meta.dirname, "../../src/shared/crash-handlers.ts")).href;
const run = (body: string) => spawnSync(process.execPath, ["--input-type=module", "-e", `import { installCrashHandlers } from ${JSON.stringify(mod)}; installCrashHandlers("t"); ${body}`], { encoding: "utf8" });

test("처리 안 된 Promise 거부는 로그만 남기고 계속 돎", () => {
  const r = run(`Promise.reject(new Error("stray")); setTimeout(() => console.log("still running"), 100);`);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /still running/);
  assert.match(r.stderr, /unhandled rejection \(continuing\).*stray/);
});

test("처리 안 된 예외는 로그를 남기고 종료 코드 1", () => {
  const r = run(`setTimeout(() => { throw new Error("bug"); }, 10); setTimeout(() => console.log("still running"), 300);`);
  assert.equal(r.status, 1);
  assert.doesNotMatch(r.stdout, /still running/);
  assert.match(r.stderr, /uncaught exception \(exiting\).*bug/);
});

test("시작 중 실패(최상위 await 거부)는 계속 돌지 않고 종료 코드 1", () => {
  const r = run(`await Promise.reject(new Error("startup")); console.log("still running");`);
  assert.equal(r.status, 1);
  assert.doesNotMatch(r.stdout, /still running/);
  assert.match(r.stderr, /startup/);
});
