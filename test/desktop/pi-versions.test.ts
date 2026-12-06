import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
// @ts-expect-error plain JS modules without type declarations
import { compareVersions, eligible, eligibleVersions, installedVersions, lockProblem, npmArgs, npmEnv, parseVersion, PI_CLI, profilesByVersion, removalProblem, TESTED } from "../../desktop/lib/pi-versions.mjs";

const dir = mkdtempSync(path.join(tmpdir(), "cowork-piv-"));
after(() => rmSync(dir, { recursive: true, force: true }));

test("버전 이름: 앞에 0이 없는 x.y.z만", () => {
  assert.deepEqual(parseVersion("1.10.0"), [1, 10, 0]);
  for (const bad of ["..", "1.8", "1.8.0.1", "01.8.0", "1.8.0 --registry=http://x/", "1.8.0\\x", "1.8.0/..", "1.8.0-beta.1", " 1.8.0", "1.8.0\n", "", 180, null, undefined, ["1.8.0"], "1.8.9999999"]) assert.equal(parseVersion(bad), null, String(bad));
});

test("순서는 글자 순이 아니라 숫자 순, 1.5.0 이상만 설치 대상", () => {
  assert.ok(compareVersions("1.10.0", "1.9.9") > 0);
  assert.deepEqual(eligibleVersions(["1.4.9", "1.9.0", "1.10.0", "1.5.0", "1.7.0-rc.1", "2.0.0", "junk"]), ["2.0.0", "1.10.0", "1.9.0", "1.5.0"]);
  assert.equal(eligible("1.4.99"), false);
  assert.equal(eligible("1.5.0"), true);
  assert.deepEqual(TESTED, ["1.5.2", "1.8.0"]);
});

test("지우기 규칙: 설치되지 않음, 앱에 포함, 하나뿐, 프로파일이 씀", () => {
  const base = { installed: ["1.8.0", "1.6.1", "1.5.2"], bundled: "1.8.0", usedBy: [] };
  assert.match(removalProblem({ ...base, version: "1.7.0" }), /설치되어 있지 않은/);
  assert.match(removalProblem({ ...base, version: "1.8.0" }), /앱에 포함된 버전/);
  assert.match(removalProblem({ ...base, version: "1.6.1", installed: ["1.6.1"], bundled: "" }), /하나뿐인 버전/);
  assert.equal(removalProblem({ ...base, version: "1.5.2", usedBy: ["default", "free"] }), "프로파일 default, free이(가) 이 버전을 씁니다. 그 프로파일의 런타임 버전을 먼저 바꾸세요.");
  assert.equal(removalProblem({ ...base, version: "1.6.1" }), "");
});

test("npm 명령: 스크립트 끔, 레지스트리·캐시 고정, 사용자·전역 설정 파일은 빈 파일", () => {
  const a = npmArgs({ npmCli: "C:/n/npm-cli.js", registry: "https://registry.npmjs.org/", work: path.join("D:", "w") });
  assert.equal(a[0], "C:/n/npm-cli.js");
  assert.equal(a[1], "install");
  assert.ok(!a.some((x: string) => x.startsWith("--fetch-retry")), "the app keeps npm's retry waits");
  assert.deepEqual(npmArgs({ npmCli: "n", registry: "r", work: "w", retryMs: 50 }).slice(-2), ["--fetch-retry-mintimeout=50", "--fetch-retry-maxtimeout=50"]);
  for (const f of ["--ignore-scripts", "--no-audit", "--no-fund", "--omit=dev", "--workspaces=false", "--registry=https://registry.npmjs.org/", `--cache=${path.join("D:", "w", "cache")}`, `--userconfig=${path.join("D:", "w", "user-npmrc")}`, `--globalconfig=${path.join("D:", "w", "global-npmrc")}`]) assert.ok(a.includes(f), f);
});

test("npm 환경: 허용한 이름만 넘기고 집 폴더는 앱의 것", () => {
  const env = npmEnv({ SYSTEMROOT: "C:\\Windows", Path: "C:\\evil", NODE_OPTIONS: "--require x", npm_config_registry: "http://evil/", NPM_CONFIG_USERCONFIG: "x", HTTPS_PROXY: "http://u:p@proxy/", HOME: "C:\\Users\\me", USERPROFILE: "C:\\Users\\me", APPDATA: "C:\\Users\\me\\AppData\\Roaming", NODE_TLS_REJECT_UNAUTHORIZED: "0" }, "D:\\data\\npm\\home");
  assert.deepEqual(Object.keys(env).sort(), ["APPDATA", "HOME", "LOCALAPPDATA", "SystemRoot", "TEMP", "TMP", "USERPROFILE"]);
  assert.equal(env.SystemRoot, "C:\\Windows");
  for (const k of ["HOME", "USERPROFILE"]) assert.equal(env[k], "D:\\data\\npm\\home");
  assert.ok(env.APPDATA.startsWith("D:\\data\\npm\\home"));
});

test("설치된 버전은 cli.js가 있는 폴더, 프로파일은 runtimeVersion으로 묶음", () => {
  const pi = path.join(dir, "pi");
  for (const v of ["1.5.2", "1.10.0", "1.9.0"]) { mkdirSync(path.dirname(path.join(pi, v, PI_CLI)), { recursive: true }); writeFileSync(path.join(pi, v, PI_CLI), ""); }
  mkdirSync(path.join(pi, "1.7.0")); // no cli.js
  mkdirSync(path.dirname(path.join(pi, "1.6.1.tmp-99", "pkg", PI_CLI)), { recursive: true }); writeFileSync(path.join(pi, "1.6.1.tmp-99", "pkg", PI_CLI), ""); // an install in progress
  assert.deepEqual(installedVersions(pi), ["1.10.0", "1.9.0", "1.5.2"]);
  assert.deepEqual(installedVersions(path.join(dir, "none")), []);
  const prof = path.join(dir, "profiles");
  const put = (n: string, text: string) => { mkdirSync(path.join(prof, n), { recursive: true }); writeFileSync(path.join(prof, n, "profile.json"), text); };
  put("b", JSON.stringify({ runtimeVersion: "1.5.2" }));
  put("a", `\uFEFF${JSON.stringify({ runtimeVersion: "1.5.2" })}`);
  put("c", JSON.stringify({ runtimeVersion: "1.9.0" }));
  put("broken", "{");
  mkdirSync(path.join(prof, "empty"));
  assert.deepEqual([...profilesByVersion(prof)], [["1.5.2", ["a", "b"]], ["1.9.0", ["c"]]]);
});

test("프로파일 읽기(지우기 결정용): 읽지 못하는 프로파일과 폴더는 거절, 없는 폴더와 profile.json 없는 폴더는 프로파일이 아님", () => {
  const prof = path.join(dir, "profiles-strict");
  assert.deepEqual([...profilesByVersion(path.join(dir, "nowhere"), true)], []); // no profiles folder: none
  mkdirSync(path.join(prof, "empty"), { recursive: true }); // no profile.json: not a profile, as the gateway lists them
  mkdirSync(path.join(prof, "ok"), { recursive: true }); writeFileSync(path.join(prof, "ok", "profile.json"), JSON.stringify({ runtimeVersion: "1.5.2" }));
  writeFileSync(path.join(prof, "file.txt"), "x"); // a plain file is not a profile either
  assert.deepEqual([...profilesByVersion(prof, true)], [["1.5.2", ["ok"]]]);
  mkdirSync(path.join(prof, "bad"), { recursive: true }); writeFileSync(path.join(prof, "bad", "profile.json"), "{");
  assert.throws(() => profilesByVersion(prof, true), (e: Error) => e.message.includes(path.join(prof, "bad")) && /profile\.json을 읽지 못해/.test(e.message));
  assert.deepEqual([...profilesByVersion(prof)], [["1.5.2", ["ok"]]]); // the display skips it
  rmSync(path.join(prof, "bad", "profile.json")); mkdirSync(path.join(prof, "bad", "profile.json")); // a folder where the file should be: stat says it is no file
  assert.deepEqual([...profilesByVersion(prof, true)], [["1.5.2", ["ok"]]]);
  const file = path.join(dir, "profiles-is-a-file"); writeFileSync(file, "x"); // the profiles "folder" cannot be listed
  assert.throws(() => profilesByVersion(file, true), (e: Error) => e.message.includes(file) && /프로파일 폴더/.test(e.message));
  assert.deepEqual([...profilesByVersion(file)], []);
});

test("package-lock.json: Pi 항목이 있고, 레지스트리 주소와 무결성 값이 있는 것, 거친 항목 아래 묶음 안의 것, 뿌리만 받아들이고 나머지는 거절", () => {
  const R = "https://registry.npmjs.org/", V = "1.8.0", PI = "node_modules/@earendil-works/pi-coding-agent";
  const ok = { resolved: `${R}a/-/a-1.0.0.tgz`, integrity: "sha512-x" };
  const lock = (packages: object, pi: object | null = { version: V, ...ok }) => JSON.stringify({ lockfileVersion: 3, packages: { "": { name: "pi-runtime" }, ...(pi ? { [PI]: pi } : {}), ...packages } });
  assert.equal(lockProblem(lock({ "node_modules/a": ok, "node_modules/a/node_modules/b": { version: "1.0.0", inBundle: true }, "node_modules/a/node_modules/b/node_modules/c": { inBundle: true }, "node_modules/o": { ...ok, optional: true } }), R, V), "");
  assert.equal(lockProblem(lock({}), R, V), "");
  // the Pi entry itself is required, with the asked version
  assert.match(lockProblem(lock({}, null), R, V), /Pi 패키지 1\.8\.0 항목이 없습니다/);
  assert.match(lockProblem(lock({}, { version: "1.7.0", ...ok }), R, V), /항목이 없습니다/);
  assert.match(lockProblem(JSON.stringify({ packages: {} }), R, V), /항목이 없습니다/);
  assert.match(lockProblem(lock({}, { version: V, resolved: "https://evil.example/p.tgz", integrity: "sha512-x" }), R, V), /^node_modules\/@earendil-works\/pi-coding-agent: 받은 곳이/);
  // inBundle only below a parent that passed, never at the top or below a refused or missing parent
  assert.match(lockProblem(lock({ "node_modules/b": { inBundle: true } }), R, V), /^node_modules\/b: 묶음 안의 항목인데/);
  assert.match(lockProblem(lock({ "node_modules/a/node_modules/b": { inBundle: true } }), R, V), /^node_modules\/a\/node_modules\/b: 묶음 안의 항목인데/);
  assert.match(lockProblem(lock({ "node_modules/a": { resolved: "git+ssh://x/a.git" }, "node_modules/a/node_modules/b": { inBundle: true } }), R, V), /^node_modules\/a: 받은 곳이/);
  assert.match(lockProblem(lock({ "node_modules/a": { inBundle: true }, "node_modules/a/node_modules/b": { inBundle: true } }), R, V), /^node_modules\/a: 묶음 안의 항목인데/);
  assert.match(lockProblem(lock({ "node_modules/a": ok, "node_modules/a/node_modules/l": { inBundle: true, link: true, resolved: "../x" } }), R, V), /^node_modules\/a\/node_modules\/l: 다른 폴더/);
  assert.match(lockProblem(lock({ "node_modules/u": { resolved: "https://evil.example/u.tgz", integrity: "sha512-x" } }), R, V), /^node_modules\/u: 받은 곳이 .* 밖입니다/);
  assert.match(lockProblem(lock({ "node_modules/u": { resolved: "https://registry.npmjs.org.evil.example/u.tgz", integrity: "sha512-x" } }), R, V), /^node_modules\/u: 받은 곳/);
  assert.match(lockProblem(lock({ "node_modules/g": { resolved: "git+ssh://git@github.com/x/g.git#abc" } }), R, V), /^node_modules\/g: 받은 곳/);
  assert.match(lockProblem(lock({ "node_modules/n": { resolved: `${R}n/-/n-1.0.0.tgz` } }), R, V), /^node_modules\/n: 무결성 값이 없습니다/);
  assert.match(lockProblem(lock({ "node_modules/n": { ...ok, integrity: "" } }), R, V), /무결성 값이 없습니다/);
  assert.match(lockProblem(lock({ "node_modules/o": { version: "1.0.0", optional: true } }), R, V), /^node_modules\/o: 받은 곳/);
  assert.match(lockProblem(lock({ "node_modules/l": { resolved: "../x", link: true } }), R, V), /^node_modules\/l: 다른 폴더/);
  for (const bad of [null, "", "{", "{}", JSON.stringify({ packages: 1 })]) assert.ok(lockProblem(bad, R, V), String(bad));
});

test("package-lock.json: 거절 문구와 로그에는 주소의 방식·호스트·경로만 들어가고 계정, 질의, 조각은 들어가지 않음", () => {
  const lock = JSON.stringify({ packages: { "": {}, "node_modules/@earendil-works/pi-coding-agent": { version: "1.8.0", resolved: "https://registry.npmjs.org/p.tgz", integrity: "x" }, "node_modules/u": { resolved: "https://user:SECRET-PW@evil.example/u.tgz?token=SECRET-TOKEN#SECRET-FRAG", integrity: "x" } } });
  const text = lockProblem(lock, "https://registry.npmjs.org/", "1.8.0");
  assert.match(text, /^node_modules\/u: 받은 곳이 .* 밖입니다\(https:\/\/evil\.example\/u\.tgz\)\.$/);
  assert.doesNotMatch(text, /SECRET/);
  assert.match(lockProblem(JSON.stringify({ packages: { "": {}, "node_modules/@earendil-works/pi-coding-agent": { version: "1.8.0", resolved: "https://registry.npmjs.org/p.tgz", integrity: "x" }, "node_modules/g": { resolved: "git+ssh://git:SECRET-PW@github.com/x/g.git#SECRET-FRAG" } } }), "https://registry.npmjs.org/", "1.8.0"), /\(git\+ssh:\/\/github\.com\/x\/g\.git\)/);
});

test("출하하는 tools/pi-runtime/package-lock.json은 이 검사를 통과함", () => {
  const lock = readFileSync(path.join(import.meta.dirname, "..", "..", "tools", "pi-runtime", "package-lock.json"), "utf8");
  assert.equal(lockProblem(lock, "https://registry.npmjs.org/", "1.8.0"), "");
});
