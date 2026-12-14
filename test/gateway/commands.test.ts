import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { addProfile, mkEnv } from "./env.ts";

const U = "/v1/profiles/m/commands";
const skill = (n: string) => `---\nname: ${n}\ndescription: Does ${n}\n---\nbody`;

test("명령 목록: 템플릿+스킬(본문 없음), 잘못된 스킬·심볼릭 링크 제외, 권한·버전", async (t) => {
  const e = await mkEnv();
  addProfile(e, "m", { runtimeVersion: "1.5.2" });
  const ag = path.join(e.p.profileDir("m"), "agent");
  mkdirSync(path.join(ag, "prompts"), { recursive: true });
  writeFileSync(path.join(ag, "prompts", "hi.md"), "---\ndescription: Say hi\n---\nSecret body");
  for (const n of ["good", "bad"]) mkdirSync(path.join(ag, "skills", n), { recursive: true });
  writeFileSync(path.join(ag, "skills", "good", "SKILL.md"), skill("good"));
  writeFileSync(path.join(ag, "skills", "bad", "SKILL.md"), "no front matter");
  let linked = true;
  try {
    symlinkSync(path.join(ag, "skills", "good"), path.join(ag, "skills", "link"), "junction");
    symlinkSync(path.join(ag, "prompts", "hi.md"), path.join(ag, "prompts", "ln.md"));
  } catch { linked = false; t.diagnostic("symlink not permitted: link case skipped"); }
  const r = await e.call("GET", U, e.k.admin);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, [{ name: "hi", description: "Say hi", kind: "prompt" }, { name: "skill:good", description: "Does good", kind: "skill" }], linked ? "links excluded" : "");
  assert.equal((await e.call("GET", "/v1/profiles/p2/commands", e.k.alice)).status, 403);
  addProfile(e, "old", { runtimeVersion: "1.4.0" });
  assert.deepEqual((await e.call("GET", "/v1/profiles/old/commands", e.k.admin)).json, []);
});

test("명령 목록: 로컬 경로 패키지의 스킬(문자열·객체·manifest·관례 폴더), 링크·잘못된 항목·비로컬 제외, 프로파일 스킬 우선, 관리자 응답", async (t) => {
  const e = await mkEnv();
  addProfile(e, "m", { runtimeVersion: "1.5.2" });
  const ag = path.join(e.p.profileDir("m"), "agent");
  const put = (f: string, text: string) => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, text); };
  const tmp = path.join(e.p.profileDir("m"), "..", "pkgs");
  const conv = path.join(tmp, "conv"), man = path.join(tmp, "man"), off = path.join(tmp, "off"), junk = path.join(tmp, "junk");
  put(path.join(ag, "skills", "mine", "SKILL.md"), skill("mine"));
  put(path.join(conv, "skills", "alpha", "SKILL.md"), skill("alpha"));
  put(path.join(conv, "skills", "mine", "SKILL.md"), skill("mine")); // profile's own wins
  put(path.join(conv, "skills", "broken", "SKILL.md"), "nope");
  put(path.join(conv, "skills", ".hidden", "SKILL.md"), skill("hidden"));
  put(path.join(man, "package.json"), JSON.stringify({ name: "manpkg", pi: { skills: ["./res/s", "../out", "./g/*"] } }));
  put(path.join(man, "res", "s", "beta", "SKILL.md"), skill("beta"));
  put(path.join(man, "skills", "ignored", "SKILL.md"), skill("ignored")); // not in the manifest
  put(path.join(man, "res", "s", "alpha", "SKILL.md"), skill("alpha")); // listed once
  put(path.join(off, "skills", "gone", "SKILL.md"), skill("gone"));
  put(path.join(junk, "package.json"), "{ not json");
  put(path.join(junk, "skills", "gamma", "SKILL.md"), skill("gamma"));
  put(path.join(tmp, "elsewhere", "viaLink", "SKILL.md"), skill("viaLink"));
  try { symlinkSync(path.join(tmp, "elsewhere"), path.join(conv, "skills", "linked"), "junction"); } catch { t.diagnostic("symlink not permitted: link case skipped"); }
  const mf = path.join(tmp, "mf"), aoff = path.join(tmp, "aoff"), unc = "\\\\localhost\\nope\\pkg";
  put(path.join(mf, "package.json"), JSON.stringify({ name: "mf", pi: { extensions: ["./x.js"] } }));
  put(path.join(mf, "skills", "noload", "SKILL.md"), skill("noload")); // string entry: manifest without pi.skills loads none
  put(path.join(aoff, "skills", "autooff", "SKILL.md"), skill("autooff"));
  const mfo = path.join(tmp, "mfo");
  put(path.join(mfo, "package.json"), JSON.stringify({ name: "mfo", pi: { prompts: ["./p"] } }));
  put(path.join(mfo, "skills", "objfallback", "SKILL.md"), skill("objfallback")); // object entry keeps the skills/ fallback
  put(path.join(ag, "settings.json"), JSON.stringify({ packages: [conv, mf, { source: mfo }, { source: aoff, autoload: false }, unc, "//localhost/nope/pkg", { source: man }, { source: off, skills: [] }, junk, path.join(tmp, "missing"), "npm:foo", "git:github.com/a/b", "https://x.y/z", "./rel", 5, null] }));
  const r = await e.call("GET", U, e.k.admin);
  assert.deepEqual(r.json.map((c: any) => c.name), ["skill:mine", "skill:alpha", "skill:objfallback", "skill:beta", "skill:gamma"]); // no viaLink (junction not followed), noload, autooff
  assert.deepEqual(r.json[1], { name: "skill:alpha", description: "Does alpha", kind: "skill" });
  const adm = (await e.call("GET", "/v1/admin/profiles/m", e.k.admin)).json;
  assert.deepEqual(adm.packageSkills, [{ name: "alpha", description: "Does alpha", package: "conv" }, { name: "objfallback", description: "Does objfallback", package: "mfo" }, { name: "beta", description: "Does beta", package: "manpkg" }, { name: "gamma", description: "Does gamma", package: "junk" }]);
  assert.equal((await e.call("GET", "/v1/profiles/p2/commands", e.k.alice)).status, 403);
  addProfile(e, "ct", { runtimeVersion: "1.5.2", isolation: "container" });
  put(path.join(e.p.profileDir("ct"), "agent", "settings.json"), JSON.stringify({ packages: [conv] }));
  assert.deepEqual((await e.call("GET", "/v1/profiles/ct/commands", e.k.admin)).json, []);
  assert.deepEqual((await e.call("GET", "/v1/admin/profiles/ct", e.k.admin)).json.packageSkills, []);
  put(path.join(ag, "settings.json"), "{ bad json");
  assert.deepEqual((await e.call("GET", U, e.k.admin)).json.map((c: any) => c.name), ["skill:mine"]);
});

test("명령 목록: 패키지의 skills 거르기가 평범한 폴더 경로면 그 스킬만, 패턴이 있으면 하나도 나오지 않는다", async () => {
  const e = await mkEnv();
  addProfile(e, "m", { runtimeVersion: "1.5.2" });
  const ag = path.join(e.p.profileDir("m"), "agent"), pkg = path.join(e.p.profileDir("m"), "..", "fpkg");
  for (const n of ["one", "two"]) { mkdirSync(path.join(pkg, "skills", n), { recursive: true }); writeFileSync(path.join(pkg, "skills", n, "SKILL.md"), skill(n)); }
  const names = async () => (await e.call("GET", U, e.k.admin)).json.map((c: any) => c.name);
  writeFileSync(path.join(ag, "settings.json"), JSON.stringify({ packages: [{ source: pkg, skills: ["skills/two"] }] }));
  assert.deepEqual(await names(), ["skill:two"]);
  writeFileSync(path.join(ag, "settings.json"), JSON.stringify({ packages: [{ source: pkg, skills: ["skills/two", "!skills/one"] }] }));
  assert.deepEqual(await names(), []);
});

test("명령 목록: 배정된 스킬은 보관함에서 읽고, 같은 이름의 남은 사본은 쓰지 않으며, 손으로 둔 스킬은 그대로 나온다", async () => {
  const e = await mkEnv();
  addProfile(e, "m", { runtimeVersion: "1.5.2", skills: ["s1", "gone"] });
  const ag = path.join(e.p.profileDir("m"), "agent");
  const put = (f: string, text: string) => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, text); };
  put(path.join(e.p.skillLibrary, "s1", "SKILL.md"), "---\nname: s1\ndescription: from library\n---\n");
  put(path.join(ag, "skills", "s1", "SKILL.md"), "---\nname: s1\ndescription: old copy\n---\n");
  put(path.join(ag, "skills", "local", "SKILL.md"), skill("local"));
  const skills = (await e.call("GET", U, e.k.admin)).json.filter((c: any) => c.kind === "skill");
  assert.deepEqual(skills, [{ name: "skill:local", description: "Does local", kind: "skill" }, { name: "skill:s1", description: "from library", kind: "skill" }]);
});

test("명령 목록: 배정된 스킬과 이름이 같은 패키지의 스킬은 한 번만 나온다", async () => {
  const e = await mkEnv();
  addProfile(e, "m", { runtimeVersion: "1.5.2", skills: ["s1"] });
  const ag = path.join(e.p.profileDir("m"), "agent");
  const put = (f: string, text: string) => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, text); };
  const pkg = path.join(e.p.profileDir("m"), "..", "pkg");
  put(path.join(e.p.skillLibrary, "s1", "SKILL.md"), "---\nname: s1\ndescription: from library\n---\n");
  put(path.join(pkg, "skills", "s1", "SKILL.md"), skill("s1"));
  put(path.join(ag, "settings.json"), JSON.stringify({ packages: [pkg] }));
  assert.deepEqual((await e.call("GET", U, e.k.admin)).json, [{ name: "skill:s1", description: "from library", kind: "skill" }]);
});

test("명령 목록: 보관함의 스킬 폴더가 링크면 세션이 읽지 않으므로 목록에도 없다", async () => {
  const e = await mkEnv();
  addProfile(e, "m", { runtimeVersion: "1.5.2", skills: ["real", "link"] });
  const put = (f: string, text: string) => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, text); };
  put(path.join(e.p.skillLibrary, "real", "SKILL.md"), "---\nname: real\ndescription: d\n---\n");
  put(path.join(e.p.skillLibrary, "target", "SKILL.md"), "---\nname: link\ndescription: d\n---\n");
  symlinkSync(path.join(e.p.skillLibrary, "target"), path.join(e.p.skillLibrary, "link"), "junction");
  const skills = (await e.call("GET", U, e.k.admin)).json.filter((c: any) => c.kind === "skill");
  assert.deepEqual(skills.map((c: any) => c.name), ["skill:real"]);
});
