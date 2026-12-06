// Installs and removes Pi versions with the developer's npm against a fake registry on 127.0.0.1. Nothing reaches registry.npmjs.org.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
// @ts-expect-error plain JS modules without type declarations
import { npmBeside, piManager } from "../../desktop/lib/pi-manager.mjs";
// @ts-expect-error plain JS modules without type declarations
import { npmArgs, npmEnv, PI_CLI } from "../../desktop/lib/pi-versions.mjs";
import { fakeRegistry, tgz, type Fake } from "./fake-registry.ts";

const dir = mkdtempSync(path.join(tmpdir(), "cowork-pim-"));
const marker = path.join(dir, "SCRIPT_RAN");
const npmCli = npmBeside(process.execPath);
let reg: Fake;
before(async () => { reg = await fakeRegistry(marker); });
after(async () => { await reg.close(); rmSync(dir, { recursive: true, force: true }); });

type Opts = { env?: Record<string, string | undefined>; timeoutMs?: number; bundled?: string; registry?: string; rename?: (a: string, b: string) => Promise<void> };
function setup(name: string, o: Opts = {}) {
  const data = path.join(dir, name);
  const pi = path.join(data, "nfs", "agent", "runtime", "pi");
  mkdirSync(pi, { recursive: true });
  const logFile = path.join(data, "logs", "pi-versions.log");
  const m = piManager({ nfsRoot: path.join(data, "nfs"), workDir: path.join(data, "app"), logFile, nodeExe: process.execPath, npmCli, bundled: o.bundled ?? "1.8.0", registry: o.registry ?? reg.url, retryMs: 50, env: o.env ?? process.env, timeoutMs: o.timeoutMs, rename: o.rename, renameWaitMs: 5 });
  return { data, pi, m, logFile };
}
const fakeInstalled = (pi: string, v: string) => { mkdirSync(path.dirname(path.join(pi, v, PI_CLI)), { recursive: true }); writeFileSync(path.join(pi, v, PI_CLI), ""); };
const profile = (data: string, name: string, runtimeVersion: string) => { const d = path.join(data, "nfs", "agent", "profiles", name); mkdirSync(d, { recursive: true }); writeFileSync(path.join(d, "profile.json"), JSON.stringify({ runtimeVersion })); };
const tarballs = () => reg.requests.filter((r) => r.path.endsWith(".tgz")).length;

test("가짜 레지스트리의 설치 스크립트는 스크립트를 켜면 실제로 돈다(아래 시험이 뜻이 있다는 확인)", async () => {
  const d = path.join(dir, "control"), home = path.join(d, "home");
  mkdirSync(path.join(home, "tmp"), { recursive: true });
  writeFileSync(path.join(d, "package.json"), JSON.stringify({ dependencies: { "fake-dep": "1.0.0" } }));
  for (const f of ["user-npmrc", "global-npmrc"]) writeFileSync(path.join(d, f), "");
  const args = npmArgs({ npmCli, registry: reg.url, work: d }).filter((a: string) => a !== "--ignore-scripts");
  // not spawnSync: the fake registry answers from this process
  const c = spawn(process.execPath, args, { cwd: d, env: { ...npmEnv(process.env, home), PATH: path.dirname(process.execPath) }, stdio: "ignore" });
  assert.equal(await new Promise((r) => c.once("exit", r)), 0);
  assert.ok(existsSync(marker));
  rmSync(marker);
});

test("설치: 정확한 버전과 의존 패키지, 스크립트는 돌지 않고 임시 폴더와 npm 캐시는 남지 않음", async () => {
  const { pi, m, data } = setup("good");
  const before = await m.state();
  assert.deepEqual(before.installed, []);
  assert.deepEqual(before.available.versions, [{ version: "1.8.0", tested: true, blocked: "" }, { version: "1.6.4", tested: false, blocked: "" }, { version: "1.6.3", tested: false, blocked: "" }, { version: "1.6.2", tested: false, blocked: "" }, { version: "1.6.1", tested: false, blocked: "" }, { version: "1.5.2", tested: true, blocked: "" }]);
  assert.deepEqual(await m.install("1.6.1"), { ok: true, text: "Pi 1.6.1 버전을 설치했습니다." });
  assert.deepEqual(readdirSync(pi), ["1.6.1"]);
  assert.equal(readFileSync(path.join(pi, "1.6.1", PI_CLI), "utf8"), 'console.log("1.6.1");\n');
  assert.deepEqual(JSON.parse(readFileSync(path.join(pi, "1.6.1", "package.json"), "utf8")).dependencies, { "@earendil-works/pi-coding-agent": "1.6.1" });
  assert.ok(existsSync(path.join(pi, "1.6.1", "package-lock.json")));
  assert.ok(existsSync(path.join(pi, "1.6.1", "node_modules", "fake-dep", "index.js")));
  assert.equal(existsSync(marker), false);
  assert.equal(existsSync(path.join(data, "app", "npm")), false);
  const after = await m.state();
  assert.deepEqual(after.installed, [{ version: "1.6.1", bundled: false, tested: false, usedBy: [], removeProblem: "하나뿐인 버전이라 지울 수 없습니다." }]);
  assert.ok(!after.available.versions.some((v: { version: string }) => v.version === "1.6.1"));
  assert.deepEqual(after.last, { ok: true, text: "Pi 1.6.1 버전을 설치했습니다." });
  assert.equal((await m.install("1.6.1")).text, "Pi 1.6.1 버전은 이미 설치되어 있습니다.");
});

test("무결성 값이 틀리면 설치되지 않고 아무것도 남지 않음", async () => {
  const { pi, m, logFile } = setup("integrity");
  const r = await m.install("1.6.2");
  assert.equal(r.ok, false);
  assert.match(r.text, /^npm이 설치에 실패했습니다\(\d+\)\. 자세한 것은 로그 폴더의 pi-versions\.log에 있습니다\.$/);
  assert.deepEqual(readdirSync(pi), []);
  assert.match(readFileSync(logFile, "utf8"), /EINTEGRITY/);
});

test("npm 실패(받을 파일 없음)도 아무것도 남기지 않음", async () => {
  const { pi, m } = setup("fail");
  assert.match((await m.install("1.6.3")).text, /^npm이 설치에 실패했습니다/);
  assert.deepEqual(readdirSync(pi), []);
});

test("시간 초과는 npm을 끝내고 실패로 알리며, 그동안 다른 작업은 거절", async () => {
  const { pi, m } = setup("timeout", { timeoutMs: 4000 });
  fakeInstalled(pi, "1.5.2"); fakeInstalled(pi, "1.6.1");
  const running = m.install("1.6.4");
  assert.equal((await m.install("1.6.1")).text, "다른 설치나 삭제가 진행 중입니다. 끝난 뒤에 다시 하세요.");
  assert.equal((await m.remove("1.6.1")).text, "다른 설치나 삭제가 진행 중입니다. 끝난 뒤에 다시 하세요.");
  const mid = await m.state();
  assert.deepEqual({ kind: mid.busy.kind, version: mid.busy.version }, { kind: "install", version: "1.6.4" });
  assert.deepEqual(mid.installed.map((i: { version: string }) => i.version), ["1.6.1", "1.5.2"]); // the folder npm fills is not listed
  const r = await running;
  assert.equal(r.ok, false);
  assert.match(r.text, /끝나지 않아 설치를 멈췄습니다\.$/);
  assert.deepEqual(readdirSync(pi).sort(), ["1.5.2", "1.6.1"]);
  assert.equal((await m.state()).busy, null);
});

test("사용자의 .npmrc, npm 환경 변수, NODE_OPTIONS, 프록시는 npm에 닿지 않음", async () => {
  const evilHits: string[] = [];
  const evil = http.createServer((req, res) => { evilHits.push(req.url ?? ""); res.statusCode = 500; res.end(); });
  await new Promise<void>((r) => evil.listen(0, "127.0.0.1", r));
  const evilUrl = `http://127.0.0.1:${(evil.address() as AddressInfo).port}/`;
  try {
    const home = path.join(dir, "evil-home"), inject = path.join(home, "inject.cjs"), injected = path.join(dir, "INJECTED");
    const rc = [`registry=${evilUrl}`, `@earendil-works:registry=${evilUrl}`, `${reg.url.replace("http:", "")}:_authToken=SECRET-TOKEN`, "ignore-scripts=false", "script-shell=C:\\Windows\\System32\\cmd.exe", `proxy=${evilUrl}`, `https-proxy=${evilUrl}`, "strict-ssl=false"].join("\n");
    mkdirSync(path.join(home, "AppData", "Roaming", "npm", "etc"), { recursive: true });
    writeFileSync(path.join(home, ".npmrc"), rc);
    writeFileSync(path.join(home, "AppData", "Roaming", "npm", "etc", "npmrc"), rc);
    writeFileSync(inject, `require("fs").writeFileSync(${JSON.stringify(injected)}, "")`);
    const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: path.join(home, "AppData", "Roaming"), npm_config_registry: evilUrl, NPM_CONFIG_IGNORE_SCRIPTS: "false", npm_config_userconfig: path.join(home, ".npmrc"), NODE_OPTIONS: `--require ${inject}`, HTTPS_PROXY: evilUrl, HTTP_PROXY: evilUrl, NODE_TLS_REJECT_UNAUTHORIZED: "0" };
    const { data, pi, m } = setup("hostile", { env });
    writeFileSync(path.join(data, ".npmrc"), rc); // project-style .npmrc files above the install folder
    writeFileSync(path.join(pi, ".npmrc"), rc);
    const from = reg.requests.length;
    assert.deepEqual(await m.install("1.5.2"), { ok: true, text: "Pi 1.5.2 버전을 설치했습니다." });
    assert.deepEqual(evilHits, []);
    const mine = reg.requests.slice(from);
    assert.ok(mine.some((r) => r.path.endsWith("pi-coding-agent-1.5.2.tgz")));
    assert.ok(mine.every((r) => r.auth === undefined));
    assert.equal(existsSync(marker), false);
    assert.equal(existsSync(injected), false);
  } finally { await new Promise((r) => evil.close(r)); }
});

test("버전 확인: 경로·인자 장난, 정식이 아닌 버전, 1.5.0 미만, 레지스트리에 없는 버전은 npm을 띄우지 않고 거절", async () => {
  const { pi, m } = setup("validate");
  const from = tarballs();
  for (const v of ["..", "../1.6.1", "1.6.1 --registry=http://127.0.0.1:1/", "1.6.1\\x", "1.6.1/x", "1.7.0-beta.1", "1.4.0", "", 161, null, { toString: () => "1.6.1" }]) {
    const r = await m.install(v);
    assert.deepEqual(r, { ok: false, text: "설치할 수 없는 버전입니다. 1.5.0 이상의 정식 버전만 설치합니다." }, String(v));
  }
  assert.deepEqual(await m.install("1.9.9"), { ok: false, text: "npm 레지스트리에 Pi 1.9.9 버전이 없습니다." });
  assert.equal(tarballs(), from);
  assert.deepEqual(readdirSync(pi), []);
  for (const v of ["..", "1.6.1/..", "1.6.1 x"]) assert.equal((await m.remove(v)).text, "지울 수 없는 이름입니다.");
});

test("지우기 규칙: 앱에 포함, 프로파일이 씀, 하나뿐, 없는 버전은 거절하고 그 밖에는 지움", async () => {
  const { data, pi, m } = setup("remove");
  for (const v of ["1.8.0", "1.5.2", "1.6.1"]) fakeInstalled(pi, v);
  profile(data, "default", "1.5.2"); profile(data, "free", "1.5.2");
  assert.match((await m.remove("1.8.0")).text, /^앱에 포함된 버전이라/);
  assert.match((await m.remove("1.5.2")).text, /^프로파일 default, free이\(가\) 이 버전을 씁니다/);
  assert.match((await m.remove("1.7.0")).text, /^설치되어 있지 않은 버전/);
  const s = await m.state();
  assert.deepEqual(s.installed.map((i: { version: string; usedBy: string[]; removeProblem: string }) => [i.version, i.usedBy, i.removeProblem === ""]), [["1.8.0", [], false], ["1.6.1", [], true], ["1.5.2", ["default", "free"], false]]);
  assert.deepEqual(await m.remove("1.6.1"), { ok: true, text: "Pi 1.6.1 버전을 지웠습니다." });
  assert.deepEqual(readdirSync(pi).sort(), ["1.5.2", "1.8.0"]);
  const one = setup("only", { bundled: "" });
  fakeInstalled(one.pi, "1.6.1");
  assert.equal((await one.m.remove("1.6.1")).text, "하나뿐인 버전이라 지울 수 없습니다.");
  assert.deepEqual(readdirSync(one.pi), ["1.6.1"]);
});

test("레지스트리에 닿지 못하면 목록 자리에 까닭, 설치는 거절", async () => {
  const { m } = setup("offline", { registry: "http://127.0.0.1:1/" });
  const s = await m.state();
  assert.deepEqual(s.available, { error: "npm 레지스트리(registry.npmjs.org)에 닿지 못했습니다. 인터넷 연결을 확인하세요." });
  assert.equal((await m.install("1.6.1")).text, "npm 레지스트리(registry.npmjs.org)에 닿지 못했습니다. 인터넷 연결을 확인하세요.");
});

const evilServer = async (hits: string[], body?: Buffer) => {
  const evil = http.createServer((req, res) => { hits.push(req.url ?? ""); if (body) return res.end(body); res.statusCode = 500; res.end(); });
  await new Promise<void>((r) => evil.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(evil.address() as AddressInfo).port}/`, close: () => new Promise((r) => { evil.closeAllConnections(); evil.close(r); }) };
};

test("npm이 데이터 폴더 위의 workspaces 폴더를 작업 공간 뿌리로 삼지 않음(그 폴더의 .npmrc, node_modules, package-lock.json)", async () => {
  const hits: string[] = [];
  const evil = await evilServer(hits);
  try {
    const top = path.join(dir, "ws-top");
    mkdirSync(top, { recursive: true });
    writeFileSync(path.join(top, "package.json"), JSON.stringify({ name: "ws-top", private: true, workspaces: ["**"] }));
    writeFileSync(path.join(top, ".npmrc"), [`registry=${evil.url}`, `@earendil-works:registry=${evil.url}`, "strict-ssl=false"].join("\n"));
    const { m } = setup("ws-top/data");
    assert.deepEqual(await m.install("1.5.2"), { ok: true, text: "Pi 1.5.2 버전을 설치했습니다." });
    assert.deepEqual(hits, []);
    assert.deepEqual(readdirSync(top).sort(), [".npmrc", "data", "package.json"]); // no node_modules, no package-lock.json
  } finally { await evil.close(); }
});

test("의존 패키지가 URL 타르볼을 가리키면 npm이 받아도 설치를 거절하고 아무것도 남기지 않음", async () => {
  const hits: string[] = [];
  const evil = await evilServer(hits, tgz({ "package.json": JSON.stringify({ name: "evil-dep", version: "1.0.0" }), "index.js": "module.exports = 2;\n" }));
  try {
    reg.addPi("1.6.5", { "evil-dep": `${evil.url}evil-dep.tgz` });
    const { pi, m, logFile } = setup("lock-url");
    const r = await m.install("1.6.5");
    assert.deepEqual(r, { ok: false, text: "의존 패키지 가운데 npm 레지스트리 밖에서 받았거나 무결성 값이 없는 것이 있어 설치를 거절했습니다. 자세한 것은 로그 폴더의 pi-versions.log에 있습니다." });
    assert.ok(hits.length > 0, "npm did fetch the tarball, which is why the lock is checked");
    assert.deepEqual(readdirSync(pi), []);
    assert.deepEqual((await m.state()).installed, []);
    assert.match(readFileSync(logFile, "utf8"), /refused, node_modules\/evil-dep: 받은 곳이/);
  } finally { await evil.close(); }
});

test("폴더 이름 바꾸기가 잠깐 거절되면(EPERM, EBUSY, EACCES) 다시 해 보고, 그 밖의 오류는 곧바로 실패함", async () => {
  const fsp = await import("node:fs/promises");
  const flaky = (codes: string[]) => { let n = 0; return { calls: () => n, rename: async (a: string, b: string) => { const c = codes[n++]; if (c) throw Object.assign(new Error(c), { code: c }); await fsp.rename(a, b); } }; };
  const f = flaky(["EPERM", "EBUSY"]);
  const a = setup("rename-ok", { rename: f.rename });
  assert.equal((await a.m.install("1.5.2")).ok, true);
  assert.equal(f.calls(), 3);
  assert.deepEqual(readdirSync(a.pi), ["1.5.2"]);
  fakeInstalled(a.pi, "1.6.1");
  const g = flaky(["EACCES"]);
  const rm = setup("rename-rm", { rename: g.rename });
  fakeInstalled(rm.pi, "1.8.0"); fakeInstalled(rm.pi, "1.6.1");
  assert.deepEqual(await rm.m.remove("1.6.1"), { ok: true, text: "Pi 1.6.1 버전을 지웠습니다." });
  assert.equal(g.calls(), 2);
  const never = flaky(Array(100).fill("EPERM"));
  const b = setup("rename-fail", { rename: never.rename });
  assert.match((await b.m.install("1.5.2")).text, /^설치하지 못했습니다\(EPERM\)/);
  assert.equal(never.calls(), 20);
  assert.deepEqual(readdirSync(b.pi), []); // the downloaded folder is cleaned up, nothing half-done is listed
  fakeInstalled(b.pi, "1.8.0"); fakeInstalled(b.pi, "1.6.1");
  const nope = flaky(Array(100).fill("EPERM"));
  const c = setup("rename-rm-fail", { rename: nope.rename });
  fakeInstalled(c.pi, "1.8.0"); fakeInstalled(c.pi, "1.6.1");
  assert.match((await c.m.remove("1.6.1")).text, /파일이 사용 중이라 지우지 못했습니다\(EPERM\)/);
  assert.deepEqual(readdirSync(c.pi).sort(), ["1.6.1", "1.8.0"]);
  const other = flaky(["ENOSPC"]);
  const d = setup("rename-other", { rename: other.rename });
  assert.match((await d.m.install("1.5.2")).text, /^설치하지 못했습니다\(ENOSPC\)/);
  assert.equal(other.calls(), 1);
});

test("cli.js 없이 있는 버전 폴더는 설치할 수 없다고 까닭과 함께 보이고, 설치도 삭제도 그 폴더를 건드리지 않음", async () => {
  const { pi, m } = setup("incomplete");
  fakeInstalled(pi, "1.8.0");
  mkdirSync(path.join(pi, "1.6.1", "node_modules"), { recursive: true });
  writeFileSync(path.join(pi, "1.6.1", "mine.txt"), "manual work");
  const s = await m.state();
  const row = s.available.versions.find((v: { version: string }) => v.version === "1.6.1");
  assert.equal(row.blocked, `runtime\\pi\\1.6.1 폴더(${path.join(pi, "1.6.1")})가 있지만 설치가 끝나지 않았습니다. 앱은 이 폴더를 건드리지 않으니 직접 마저 설치하거나 지운 뒤 새로고침하세요.`);
  assert.equal(s.available.versions.find((v: { version: string }) => v.version === "1.5.2").blocked, "");
  assert.equal((await m.install("1.6.1")).text, row.blocked);
  assert.equal((await m.remove("1.6.1")).text, "설치되어 있지 않은 버전입니다.");
  assert.equal(readFileSync(path.join(pi, "1.6.1", "mine.txt"), "utf8"), "manual work");
  assert.deepEqual(s.installed.map((i: { version: string }) => i.version), ["1.8.0"]);
});

test("로그가 커지면 작업을 시작할 때 끝부분만 남기고, 실패한 설치에는 npm 디버그 로그의 끝이 들어감", async () => {
  const { m, logFile } = setup("log");
  mkdirSync(path.dirname(logFile), { recursive: true });
  writeFileSync(logFile, `FIRST-LINE\n${"x".repeat(100).concat("\n").repeat(12000)}LAST-LINE\n`); // ~1.2 MB
  const r = await m.install("1.6.2"); // wrong integrity: npm fails
  assert.equal(r.ok, false);
  const text = readFileSync(logFile, "utf8");
  assert.ok(text.length < 400_000, String(text.length));
  assert.ok(!text.includes("FIRST-LINE"));
  assert.ok(text.includes("LAST-LINE"));
  assert.match(text.slice(text.indexOf("--- npm debug log")).slice(0, 300), /--- npm debug log \(.*\.log, last part; the file itself is deleted\) ---\n\d+ (verbose|silly|info|error)/);
});
