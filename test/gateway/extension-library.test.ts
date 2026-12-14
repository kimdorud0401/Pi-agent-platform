import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { acquireLease } from "../../src/shared/lease.ts";
import { findNpm } from "../../src/gateway/npm-install.ts";
import { fakeRegistry, type Fake } from "../desktop/fake-registry.ts";
import { addProfile, dirs, mkEnv, sleep } from "./env.ts";

type Env = Awaited<ReturnType<typeof mkEnv>>;
const U = "/v1/admin/extensions";
const npmCli = findNpm(process.execPath);
const needsNpm = { skip: npmCli ? false : "이 node 옆에 npm이 없습니다", timeout: 120_000 };
const b64 = (t: string | Buffer) => Buffer.from(t).toString("base64");
const upload = (e: Env, name: string, file = "hello.ts", text = "export default function () {}\n") => e.call("PUT", `${U}/${name}`, e.k.admin, { file: { name: file, content: b64(text) } });
const pj = (e: Env, profile: string) => JSON.parse(readFileSync(path.join(e.p.profileDir(profile), "profile.json"), "utf8"));
const lib = (e: Env) => e.p.extensionLibrary;
const visible = (e: Env) => (existsSync(lib(e)) ? readdirSync(lib(e)).filter((n) => !n.startsWith(".")).sort() : []);

let reg: Fake, other: Fake, marker: string;
const PI = "@earendil-works/pi-coding-agent";
before(async () => {
  const d = path.join((await import("node:os")).tmpdir(), `ext-marker-${process.pid}`);
  mkdirSync(d, { recursive: true }); dirs.push(d);
  marker = path.join(d, "script-ran");
  reg = await fakeRegistry(marker); other = await fakeRegistry(marker);
  const script = `node -e "require('fs').writeFileSync('${marker.replaceAll("\\", "/")}', '')"`;
  const scripts = { preinstall: script, install: script, postinstall: script };
  // A package with skills in the conventional folder and a peer on Pi: the peer must not land on disk.
  reg.add("pi-ext-a", "1.0.0", { scripts, dependencies: { "fake-dep": "1.0.0" }, peerDependencies: { [PI]: "*" } }, { "index.ts": "export default function () {}\n", "skills/s1/SKILL.md": "---\nname: s1\ndescription: d\n---\n" });
  reg.add("@scope/ext-b", "2.0.0-beta.1", { pi: { extensions: ["./x.ts"], prompts: ["./p"] } }, { "x.ts": "export default function () {}\n", "p/a.md": "hi", "skills/ignored/SKILL.md": "x" });
  reg.add("slow-ext", "1.0.0", {}, { "index.ts": "" }, { hang: true });
  const evil = other.add("evil", "1.0.0", {}, { "index.js": "" });
  reg.add("bad-ext", "1.0.0", { dependencies: { evil } }, { "index.ts": "" });
  reg.add("big-ext", "1.0.0", {}, { "index.ts": "x".repeat(50_000) });
});
after(async () => { await reg?.close(); await other?.close(); });

const env = async (gw: object = {}) => { const e = await mkEnv({ gw: { extensionRegistry: reg.url, _extensions: { retryMs: 50 }, ...gw } }); addProfile(e, "m", { runtimeVersion: "1.5.2" }); return e; };
// The work folders go after the result is written: wait for them a moment.
async function incoming(e: Env) {
  const left = () => readdirSync(lib(e)).filter((n) => n.startsWith(".incoming"));
  for (let i = 0; i < 50 && left().length; i++) await sleep(100);
  return left();
}
async function settle(e: Env, ms = 90_000) {
  for (const end = Date.now() + ms; ; await sleep(100)) {
    const s = (await e.call("GET", U, e.k.admin)).json.install;
    if (s.state !== "running") return s;
    if (Date.now() > end) throw new Error("install did not end");
  }
}

test("파일 올리기: 목록·교체·크기·이름 검사, 10MiB 파일은 전역 한도를 넘어도 받는다", async () => {
  const e = await env();
  const g0 = (await e.call("GET", U, e.k.admin)).json;
  assert.deepEqual([g0.extensions, g0.install, g0.registry, g0.npm], [[], { state: "idle" }, reg.url, npmCli !== null]);
  const r = await upload(e, "my-ext");
  assert.deepEqual([r.status, r.json], [200, { ok: true, created: true }]);
  const l = (await e.call("GET", U, e.k.admin)).json.extensions;
  assert.equal(l.length, 1);
  const { updatedAt, ...rest } = l[0];
  assert.deepEqual(rest, { name: "my-ext", kind: "file", file: "hello.ts", size: 30, usedBy: [], carries: { skills: false, prompts: false }, valid: true });
  assert.ok(!Number.isNaN(Date.parse(updatedAt)));
  assert.deepEqual(JSON.parse(readFileSync(path.join(lib(e), "my-ext", "meta.json"), "utf8")).entry, "hello.ts");
  assert.deepEqual((await upload(e, "my-ext", "other.mjs", "x")).json, { ok: true, created: false });
  assert.deepEqual(readdirSync(path.join(lib(e), "my-ext")).sort(), ["meta.json", "other.mjs"]);
  for (const f of ["a.json", "../a.ts", "a/b.ts", ".a.ts", "con.ts", "a b.ts", "a.ts.exe"]) assert.equal((await upload(e, "my-ext", f)).status, 400, f);
  assert.equal((await e.call("PUT", `${U}/my-ext`, e.k.admin, { file: { name: "a.ts", content: "!!!!" } })).status, 400);
  assert.equal((await upload(e, "Bad_Name")).status, 400);
  const over = await upload(e, "big", "a.ts", "x".repeat(10_485_761));
  assert.deepEqual([over.status, over.json.error], [400, "파일이 10MiB를 넘습니다"]);
  assert.equal((await upload(e, "big", "a.ts", "x".repeat(10_485_760))).status, 200);
  const huge = await e.gw.inject({ method: "PUT", url: `${U}/big`, headers: { authorization: `Bearer ${e.k.admin}` }, payload: { file: { name: "a.ts", content: "x".repeat(15_800_000) } } });
  assert.equal(huge.statusCode, 413);
  assert.equal((await e.call("GET", U, e.k.alice)).status, 403);
  assert.equal((await upload(e, "x", "a.ts")).status, 200);
  const lines = await e.auditLines();
  assert.ok(lines.some((x) => x.method === "PUT" && x.route === "/v1/admin/extensions/:name" && x.target === "my-ext"), JSON.stringify(lines));
  assert.deepEqual(visible(e), ["big", "my-ext", "x"]);
});

test("붙이기: 없는 이름 422, Pi 1.5 미만 422, 원본 편집기로 못 바꿈, 상세에 나옴, 쓰는 동안 삭제 409", async () => {
  const e = await env();
  await upload(e, "e1");
  mkdirSync(path.join(lib(e), "broken"), { recursive: true });
  const put = (profile: string, extensions: string[]) => e.call("PUT", `/v1/admin/profiles/${profile}/extensions`, e.k.admin, { extensions });
  assert.deepEqual([(await put("m", ["nope"])).status, (await put("m", ["nope"])).json.error], [422, 'unknown extension "nope"']);
  assert.deepEqual((await put("m", ["broken"])).json, { error: 'extension "broken" is not usable: meta.json이 없습니다' });
  assert.equal((await put("p1", ["e1"])).status, 422); // runtimeVersion "1"
  assert.equal((await put("m", ["e1", "e1"])).status, 400);
  assert.equal((await put("none", ["e1"])).status, 404);
  assert.deepEqual((await put("m", ["e1"])).json, { ok: true });
  assert.deepEqual(pj(e, "m").extensions, ["e1"]);
  assert.deepEqual((await e.call("GET", "/v1/admin/profiles/m", e.k.admin)).json.extensions, ["e1"]);
  const raw = pj(e, "m");
  assert.equal((await e.call("PUT", "/v1/admin/profiles/m", e.k.admin, { profileJson: { ...raw, extensions: [] } })).status, 400);
  assert.equal((await e.call("PUT", "/v1/admin/profiles/m", e.k.admin, { profileJson: { ...raw, tools: ["read"] } })).status, 200);
  const l = (await e.call("GET", U, e.k.admin)).json.extensions;
  assert.deepEqual(l.map((x: any) => [x.name, x.valid, x.usedBy, x.error ?? ""]), [["broken", false, [], "meta.json이 없습니다"], ["e1", true, ["m"], ""]]);
  const d = await e.call("DELETE", `${U}/e1`, e.k.admin);
  assert.deepEqual([d.status, d.json], [409, { error: "extension in use", usedBy: ["m"] }]);
  writeFileSync(path.join(e.p.profileDir("p2"), "profile.json"), "{bad");
  assert.deepEqual((await e.call("DELETE", `${U}/broken`, e.k.admin)).json, { error: "profile.json unreadable in some profiles; fix them first", usedBy: [], skipped: ["p2"] });
  writeFileSync(path.join(e.p.profileDir("p2"), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1", model: "internal/fake" }));
  assert.deepEqual((await put("m", [])).json, { ok: true });
  assert.equal("extensions" in pj(e, "m"), false);
  assert.equal((await e.call("DELETE", `${U}/e1`, e.k.admin)).status, 204);
  assert.equal((await e.call("DELETE", `${U}/e1`, e.k.admin)).status, 404);
  assert.deepEqual(visible(e), ["broken"]);
  assert.ok((await e.auditLines()).some((x) => x.route === "/v1/admin/profiles/:name/extensions" && x.target === "m"));
});

test("npm 설치: 패키지·버전 검사(범위·태그 거절), npm이 없으면 설치만 503", async () => {
  const e = await env({ npmCliPath: path.join(dirs[0]!, "no-such-npm-cli.js") });
  const post = (name: string, body: object) => e.call("POST", `${U}/${name}/install`, e.k.admin, body);
  for (const [pkg, v] of [["Bad", "1.0.0"], ["a b", "1.0.0"], ["@s/", "1.0.0"], ["../x", "1.0.0"], ["a", "^1.0.0"], ["a", "latest"], ["a", "1.0"], ["a", "1.0.0+b"], ["a", "01.0.0"]]) {
    assert.equal((await post("x", { package: pkg, version: v })).status, 400, `${pkg}@${v}`);
  }
  assert.equal((await post("Bad", { package: "a", version: "1.0.0" })).status, 400);
  const r = await post("x", { package: "@s/a.b-c", version: "1.0.0-rc.1" });
  assert.deepEqual([r.status, r.json.error], [503, "npm not found on the gateway; set NPM_CLI_PATH"]);
  assert.equal((await e.call("GET", U, e.k.admin)).json.npm, false);
  assert.equal((await upload(e, "f")).status, 200);
});

test("npm 설치: 가짜 레지스트리에서 설치, 스크립트는 돌지 않고 peer(Pi)는 깔리지 않으며 스킬 포함이 표시됨", needsNpm, async () => {
  const e = await env();
  const stale = path.join(tmpdir(), `ext-npm-stale-${process.pid}`), fresh = path.join(tmpdir(), `ext-npm-fresh-${process.pid}`);
  mkdirSync(stale, { recursive: true }); mkdirSync(fresh, { recursive: true }); dirs.push(fresh);
  utimesSync(stale, new Date(Date.now() - 2 * 3_600_000), new Date(Date.now() - 2 * 3_600_000)); // a killed gateway's npm work folder
  const r = await e.call("POST", `${U}/ext-a/install`, e.k.admin, { package: "pi-ext-a", version: "1.0.0" });
  assert.equal(r.status, 202);
  assert.deepEqual({ ...r.json.install, startedAt: "" }, { state: "running", name: "ext-a", package: "pi-ext-a", version: "1.0.0", startedAt: "" });
  const s = await settle(e);
  assert.equal(s.state, "done", JSON.stringify(s));
  const x = (await e.call("GET", U, e.k.admin)).json.extensions.find((i: any) => i.name === "ext-a");
  assert.deepEqual([x.kind, x.package, x.version, x.valid, x.carries], ["npm", "pi-ext-a", "1.0.0", true, { skills: true, prompts: false }]);
  assert.ok(x.size > 0);
  const dir = path.join(lib(e), "ext-a");
  assert.equal(JSON.parse(readFileSync(path.join(dir, "meta.json"), "utf8")).entry, "node_modules/pi-ext-a");
  assert.ok(existsSync(path.join(dir, "node_modules", "fake-dep", "index.js")));
  assert.equal(existsSync(path.join(dir, "node_modules", "@earendil-works")), false, "the peer Pi package was installed");
  assert.equal(existsSync(marker), false, "an install script ran");
  assert.ok(!reg.requests.some((q) => q.path.includes("pi-coding-agent-")), "a Pi tarball was fetched");
  assert.deepEqual(await incoming(e), []);
  assert.deepEqual([existsSync(stale), existsSync(fresh)], [false, true], "an install clears ext-npm-* older than an hour");
  // A scoped prerelease whose manifest lists prompts only: its conventional skills folder does not count.
  await e.call("POST", `${U}/ext-b/install`, e.k.admin, { package: "@scope/ext-b", version: "2.0.0-beta.1" });
  assert.equal((await settle(e)).state, "done");
  const b = (await e.call("GET", U, e.k.admin)).json.extensions.find((i: any) => i.name === "ext-b");
  assert.deepEqual([b.package, b.carries], ["@scope/ext-b", { skills: false, prompts: true }]);
  const lines = await e.auditLines();
  assert.ok(lines.some((l) => l.event === "admin" && l.route === "/v1/admin/extensions/:name/install" && l.status === 202 && l.target === "ext-a"));
  assert.ok(lines.some((l) => l.event === "extension_install" && l.target === "ext-a pi-ext-a@1.0.0" && l.status === 200 && l.subject === "root"), JSON.stringify(lines));
});

test("npm 설치: 레지스트리 밖 의존은 잠금 검사로 버리고, 크기 한도를 넘으면 버리며, 없는 버전은 npm 오류", needsNpm, async () => {
  const e = await env({ _extensions: { retryMs: 50, maxBytes: 20_000 } });
  await upload(e, "bad");
  await e.call("POST", `${U}/bad/install`, e.k.admin, { package: "bad-ext", version: "1.0.0" });
  const s = await settle(e);
  assert.equal(s.state, "failed");
  assert.match(s.error, /레지스트리 밖에서 받았거나 무결성 값이 없는 패키지가 있어 설치를 거절했습니다: node_modules\/evil: 받은 곳이/);
  assert.deepEqual(readdirSync(path.join(lib(e), "bad")).sort(), ["hello.ts", "meta.json"], "the old folder stays");
  await e.call("POST", `${U}/big/install`, e.k.admin, { package: "big-ext", version: "1.0.0" });
  assert.match((await settle(e)).error, /설치 결과가 0 MiB를 넘어 설치를 거절했습니다/);
  await e.call("POST", `${U}/none/install`, e.k.admin, { package: "pi-ext-a", version: "9.9.9" });
  assert.match((await settle(e)).error, /^npm이 설치에 실패했습니다\(1\)/);
  assert.deepEqual(visible(e), ["bad"]);
  assert.deepEqual(await incoming(e), []);
  assert.ok((await e.auditLines()).some((l) => l.event === "extension_install_failed" && l.code === "lock" && l.target === "bad bad-ext@1.0.0"));
});

test("npm 설치: 한 번에 하나(같은 관문·다른 관문의 임대), 설치 중인 이름은 올리기·삭제 409, 관문이 멈추면 npm을 끝내고 실패로 적음", needsNpm, async () => {
  const e = await env();
  await upload(e, "slow");
  const r = await e.call("POST", `${U}/slow/install`, e.k.admin, { package: "slow-ext", version: "1.0.0" });
  assert.equal(r.status, 202);
  const again = await e.call("POST", `${U}/other/install`, e.k.admin, { package: "pi-ext-a", version: "1.0.0" });
  assert.deepEqual([again.status, again.json.error], [409, "an extension install is already running"]);
  assert.deepEqual([(await upload(e, "slow")).status, (await upload(e, "slow")).json.error], [409, "extension is being installed; wait until it ends"]);
  assert.deepEqual([(await e.call("DELETE", `${U}/slow`, e.k.admin)).status, (await e.call("DELETE", `${U}/slow`, e.k.admin)).json.error], [409, "extension is being installed; wait until it ends"]);
  for (let i = 0; i < 100 && !reg.requests.some((q) => q.path.includes("slow-ext-1.0.0.tgz")); i++) await sleep(100); // npm is waiting on the tarball
  const t0 = Date.now();
  await e.gw.close();
  assert.ok(Date.now() - t0 < 6000, `close took ${Date.now() - t0} ms`);
  const st = JSON.parse(readFileSync(path.join(lib(e), ".install.json"), "utf8"));
  assert.deepEqual([st.state, st.error], ["failed", "관문이 멈춰 설치를 멈췄습니다."]);
  assert.ok((await e.auditLines()).some((l) => l.event === "extension_install_failed" && l.code === "stopped" && l.target === "slow slow-ext@1.0.0"));
  assert.deepEqual(readdirSync(path.join(lib(e), "slow")).sort(), ["hello.ts", "meta.json"], "the uploaded file stays");
});

test("npm 설치: 다른 관문이 임대를 쥐면 409, 임대 없는 running 표시는 끊긴 설치로 보임, 시간 제한", needsNpm, async () => {
  const e = await env({ _extensions: { retryMs: 50, timeoutMs: 1500 } });
  mkdirSync(lib(e), { recursive: true });
  const lease = path.join(lib(e), ".install.lease.json");
  assert.equal(await acquireLease(lease, "other-gw", "10.0.0.1:1", 60_000), true);
  assert.equal((await e.call("POST", `${U}/a/install`, e.k.admin, { package: "pi-ext-a", version: "1.0.0" })).status, 409);
  const e2 = await env({ _extensions: { retryMs: 50, timeoutMs: 1500 } });
  mkdirSync(lib(e2), { recursive: true });
  writeFileSync(path.join(lib(e2), ".install.json"), JSON.stringify({ state: "running", name: "a", package: "p", version: "1.0.0", startedAt: "2026-01-01T00:00:00.000Z" }));
  const g = (await e2.call("GET", U, e2.k.admin)).json.install;
  assert.deepEqual([g.state, g.name], ["failed", "a"]);
  assert.match(g.error, /끊겼습니다/);
  await e2.call("POST", `${U}/slow/install`, e2.k.admin, { package: "slow-ext", version: "1.0.0" });
  const s = await settle(e2, 30_000);
  assert.deepEqual([s.state, s.error], ["failed", "1분 안에 끝나지 않아 설치를 멈췄습니다."]);
  assert.ok((await e2.auditLines()).some((l) => l.event === "extension_install_failed" && l.code === "timeout"));
});

test("겹친 삭제와 붙이기: 보관함 잠금으로 한 줄로 서서, 그사이 쓰이게 된 확장의 삭제는 409, 그사이 지워진 확장의 붙이기는 422", async () => {
  const e = await env();
  await upload(e, "e1");
  const lock = path.join(lib(e), ".library.lock"), pjFile = path.join(e.p.profileDir("m"), "profile.json");
  const base = pj(e, "m");
  mkdirSync(lock); // another request (or gateway) holds the library
  const d = e.call("DELETE", `${U}/e1`, e.k.admin);
  await sleep(300);
  writeFileSync(pjFile, JSON.stringify({ ...base, extensions: ["e1"] })); // an attach that got in first
  rmdirSync(lock);
  assert.deepEqual([(await d).status, (await d).json], [409, { error: "extension in use", usedBy: ["m"] }]);
  writeFileSync(pjFile, JSON.stringify(base));
  await upload(e, "e2");
  mkdirSync(lock);
  const a = e.call("PUT", "/v1/admin/profiles/m/extensions", e.k.admin, { extensions: ["e2"] });
  await sleep(300);
  rmSync(path.join(lib(e), "e2"), { recursive: true }); // a delete that got in first
  rmdirSync(lock);
  assert.deepEqual([(await a).status, (await a).json], [422, { error: 'unknown extension "e2"' }]);
  assert.equal("extensions" in pj(e, "m"), false);
});

test("보관함 개수 한도: 199개일 때 다른 이름 둘을 동시에 올리면 하나만 들어가고 하나는 409", async () => {
  const e = await env();
  for (let i = 0; i < 199; i++) mkdirSync(path.join(lib(e), `x${i}`), { recursive: true });
  const r = await Promise.all([upload(e, "a1"), upload(e, "a2")]);
  assert.deepEqual(r.map((x) => x.status).sort(), [200, 409]);
  assert.equal(visible(e).length, 200);
});

test("삭제: profile.json을 '없음' 말고 다른 이유로 못 읽는 프로파일이 있으면 409(그 프로파일이 쓰는지 모른다)", async () => {
  const e = await env();
  await upload(e, "e1");
  const f = path.join(e.p.profileDir("p2"), "profile.json");
  rmSync(f); mkdirSync(f); // EISDIR here; EACCES or EIO on a share
  const d = await e.call("DELETE", `${U}/e1`, e.k.admin);
  assert.deepEqual([d.status, d.json], [409, { error: "profile.json unreadable in some profiles; fix them first", usedBy: [], skipped: ["p2"] }]);
  rmSync(e.p.profileDir("p2"), { recursive: true });
  mkdirSync(e.p.profileDir("p2")); // a folder without profile.json is not a profile
  assert.equal((await e.call("DELETE", `${U}/e1`, e.k.admin)).status, 204);
});

test("보관함 이름: Windows 장치 이름은 400", async () => {
  const e = await env();
  for (const n of ["con", "nul", "com1", "lpt1"]) assert.equal((await upload(e, n)).status, 400, n);
  assert.equal((await e.call("POST", `${U}/aux/install`, e.k.admin, { package: "pi-ext-a", version: "1.0.0" })).status, 400);
});

test("교체에서 남은 .old- 폴더: 그 이름의 폴더가 없으면(되돌리기 실패) 한 시간이 지나도 지우지 않음", async () => {
  const e = await env();
  await upload(e, "has-me");
  const aged = `.old-${Date.now() - 2 * 3_600_000}-00000000-0000-0000-0000-000000000000`;
  for (const d of [`${aged}.keep-me`, `${aged}.has-me`, aged]) { mkdirSync(path.join(lib(e), d)); writeFileSync(path.join(lib(e), d, "x.ts"), ""); }
  assert.equal((await upload(e, "other")).status, 200); // an upload cleans the library first
  assert.deepEqual(readdirSync(lib(e)).filter((n) => n.startsWith(".old-")), [`${aged}.keep-me`]);
});

test("NPM_CLI_PATH: 상대 경로는 관문 시작 때 절대 경로로 바뀌고, 폴더나 없는 파일은 npm 없음", () => {
  assert.equal(findNpm(process.execPath, "package.json"), path.resolve("package.json")); // any file stands in for npm-cli.js here
  assert.equal(findNpm(process.execPath, dirs[0]!), null);
  assert.equal(findNpm(process.execPath, path.join(dirs[0]!, "none.js")), null);
  assert.equal(findNpm(process.execPath, "bad path"), null); // statSync throws on a NUL (like EACCES): the gateway still starts, without npm
});
