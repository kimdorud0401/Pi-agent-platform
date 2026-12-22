import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
// @ts-expect-error plain JS module without type declarations
import { lockProblem as appLock, npmArgs as appArgs, npmEnv as appEnv, PI_PKG } from "../../desktop/lib/pi-versions.mjs";
import { lockProblem, npmArgs, npmEnv } from "../../src/gateway/npm-install.ts";
import { parseRegistry } from "../../src/shared/registry-url.ts";

// The gateway keeps its own copy of the app's npm isolation (src may not import desktop/lib): both must build the same command line,
// the same environment and the same lock verdicts. The intended differences are pinned here, nothing else may differ.
const R = "http://127.0.0.1:9/";

test("npmArgs: 앱과 같은 인자에 --legacy-peer-deps 하나만 더한다", () => {
  for (const o of [{ npmCli: "/n/npm-cli.js", registry: R, work: "/w" }, { npmCli: "C:\\n\\npm-cli.js", registry: "https://registry.npmjs.org/", work: "C:\\w", retryMs: 50 }]) {
    const mine = npmArgs(o);
    assert.equal(mine.filter((a) => a === "--legacy-peer-deps").length, 1);
    assert.deepEqual(mine.filter((a) => a !== "--legacy-peer-deps"), appArgs(o));
  }
});

test("npmEnv: 앱과 같은 환경에 TMPDIR 하나만 더한다(Linux의 임시 폴더)", () => {
  const base = { SystemRoot: "C:\\Windows", windir: "C:\\Windows", Path: "C:\\x", NODE_OPTIONS: "--require evil", npm_config_registry: "http://evil/", HTTPS_PROXY: "http://p", HOME: "/root", OS: "Windows_NT", comspec: "cmd" };
  const { TMPDIR, ...rest } = npmEnv(base, "/h");
  assert.equal(TMPDIR, path.join("/h", "tmp"));
  assert.deepEqual(rest, appEnv(base, "/h"));
  assert.deepEqual(npmEnv({ PATH: "/usr/bin", LANG: "C" }, "/h").HOME, "/h");
});

const reg = (p: string) => `${R}${p}/-/${p.split("/").pop()}-1.0.0.tgz`;
const ok = (key: string, extra = {}) => ({ [key]: { version: "1.0.0", resolved: reg(key.split("node_modules/").pop()!), integrity: "sha512-x", ...extra } });
const lock = (packages: object) => JSON.stringify({ packages: { "": {}, ...packages } });
const PI = `node_modules/${PI_PKG}`;
const corpus: [string, string | null][] = [
  ["unreadable", null], ["not JSON", "{"], ["no packages", "{}"], ["packages not object", JSON.stringify({ packages: 5 })],
  ["good", lock({ ...ok(PI), ...ok("node_modules/a") })],
  ["missing package entry", lock({ ...ok("node_modules/a") })],
  ["wrong version", lock({ [PI]: { version: "2.0.0", resolved: reg(PI_PKG), integrity: "sha512-x" } })],
  ["outside registry", lock({ ...ok(PI), "node_modules/a": { version: "1", resolved: "http://evil.example/a.tgz", integrity: "sha512-x" } })],
  ["registry prefix trick", lock({ ...ok(PI), "node_modules/a": { version: "1", resolved: "http://127.0.0.1:9.evil/a.tgz", integrity: "sha512-x" } })],
  ["no integrity", lock({ ...ok(PI), "node_modules/a": { version: "1", resolved: reg("a") } })],
  ["link", lock({ ...ok(PI), "node_modules/a": { link: true, resolved: "../a" } })],
  ["bundled under passed parent", lock({ ...ok(PI), ...ok("node_modules/a"), "node_modules/a/node_modules/b": { inBundle: true } })],
  ["bundled without parent", lock({ ...ok(PI), "node_modules/z/node_modules/b": { inBundle: true } })],
  ["optional without resolved", lock({ ...ok(PI), "node_modules/o": { optional: true, version: "1" } })],
  ["peer entry from the registry", lock({ ...ok(PI), ...ok("node_modules/p", { peer: true }) })],
];

for (const [name, text] of corpus) {
  test(`lockProblem: 앱과 같게 판단한다 (${name})`, () => {
    const app = appLock(text, R, "1.0.0"), mine = lockProblem(text, R, PI_PKG, "1.0.0");
    assert.equal(mine === "", app === "", `app: ${app} / gateway: ${mine}`);
  });
}

test("lockProblem: 패키지 이름을 받는다(앱은 Pi 패키지로 고정)", () => {
  assert.equal(lockProblem(lock({ ...ok("node_modules/@s/ext") }), R, "@s/ext", "1.0.0"), "");
  assert.notEqual(lockProblem(lock({ ...ok("node_modules/@s/ext") }), R, "@s/other", "1.0.0"), "");
});

test("parseRegistry: http(s)만, 끝에 / 를 붙이고 계정·질의·조각은 거절", () => {
  assert.equal(parseRegistry("https://registry.npmjs.org"), "https://registry.npmjs.org/");
  assert.equal(parseRegistry("http://10.0.0.1:4873/npm/"), "http://10.0.0.1:4873/npm/");
  for (const bad of ["ftp://x/", "https://u:p@x/", "https://x/?a=1", "https://x/#f", "x", ""]) assert.equal(parseRegistry(bad), null, bad);
});
