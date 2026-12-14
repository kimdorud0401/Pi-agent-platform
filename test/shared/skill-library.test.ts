import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { assignedSkills, handSkills, packageSkillRoots, readSkill, withoutSkills } from "../../src/shared/skill-library.ts";

const root = mkdtempSync(path.join(tmpdir(), "skill-lib-"));
after(() => rmSync(root, { recursive: true, force: true }));
const lib = path.join(root, "lib");
const put = (rel: string, text = "x") => { mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); writeFileSync(path.join(root, rel), text); };

test("readSkill: 폴더와 SKILL.md가 있으면 그 폴더 경로", async () => {
  put("lib/good/SKILL.md");
  assert.deepEqual(await readSkill(lib, "good"), { ok: true, path: path.join(lib, "good") });
});

test("readSkill: 없음, 파일, 링크, SKILL.md 없음, SKILL.md가 폴더, 틀린 이름", async (t) => {
  put("lib/a-file");
  put("lib/no-md/other.txt");
  mkdirSync(path.join(lib, "md-dir", "SKILL.md"), { recursive: true });
  put("outside/SKILL.md");
  assert.deepEqual(await readSkill(lib, "missing"), { ok: false, error: "보관함에 없습니다" });
  assert.deepEqual(await readSkill(lib, "a-file"), { ok: false, error: "보관함의 스킬이 폴더가 아닙니다(링크나 파일은 쓰지 않습니다)" });
  assert.deepEqual(await readSkill(lib, "no-md"), { ok: false, error: "SKILL.md가 없습니다" });
  assert.deepEqual(await readSkill(lib, "md-dir"), { ok: false, error: "SKILL.md가 일반 파일이 아닙니다(링크는 쓰지 않습니다)" });
  assert.deepEqual(await readSkill(lib, "../x"), { ok: false, error: "스킬 이름이 규칙에 맞지 않습니다" });
  try { symlinkSync(path.join(root, "outside"), path.join(lib, "a-link"), "junction"); } catch { return t.skip("symlink not permitted"); }
  assert.deepEqual(await readSkill(lib, "a-link"), { ok: false, error: "보관함의 스킬이 폴더가 아닙니다(링크나 파일은 쓰지 않습니다)" });
});

test("assignedSkills: 1.5 이상만", () => {
  assert.deepEqual(assignedSkills({ runtimeVersion: "1.8.0", skills: ["a"] }), ["a"]);
  assert.deepEqual(assignedSkills({ runtimeVersion: "1.4.9", skills: ["a"] }), []);
});

test("withoutSkills: 배정된 이름의 폴더와 그 아래만 뺀다", () => {
  const agentDir = path.join(root, "agent");
  const f = withoutSkills(agentDir, ["a"]);
  assert.equal(f(path.join(agentDir, "skills", "a")), false);
  assert.equal(f(path.join(agentDir, "skills", "a", "x", "y.md")), false);
  assert.equal(f(path.join(agentDir, "skills", "ab")), true); // 이름이 앞부분만 같은 것은 복사
  assert.equal(f(path.join(agentDir, "skills", "local")), true);
  assert.equal(f(path.join(agentDir, "skills")), true);
  assert.equal(f(path.join(agentDir, "extensions", "a")), true);
  assert.equal(f(agentDir), true);
});

test("packageSkillRoots: settings.json의 로컬 패키지에서 packageSkills와 같은 뿌리를 고른다(문자열·객체·manifest·관례 폴더, 링크·비로컬 제외)", async (t) => {
  const agentDir = path.join(root, "pkgprof", "agent"), tmp = path.join(root, "pkgs");
  const at = (rel: string, text = "x") => { mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true }); writeFileSync(path.join(tmp, rel), text); };
  at("conv/skills/a/SKILL.md");
  at("man/package.json", JSON.stringify({ name: "manpkg", pi: { skills: ["./res/s", "../out", "./g/*"] } }));
  at("man/res/s/b/SKILL.md");
  at("mf/package.json", JSON.stringify({ name: "mf", pi: { extensions: ["./x.js"] } })); // string entry: a manifest without pi.skills loads none
  at("mfo/package.json", JSON.stringify({ name: "mfo", pi: { prompts: ["./p"] } })); // object entry keeps the skills/ fallback
  at("mfo/skills/c/SKILL.md");
  at("off/skills/d/SKILL.md");
  at("aoff/skills/e/SKILL.md");
  at("elsewhere/skills/f/SKILL.md");
  let linked = true;
  try { symlinkSync(path.join(tmp, "elsewhere"), path.join(tmp, "lnk"), "junction"); } catch { linked = false; t.diagnostic("symlink not permitted: link case skipped"); }
  mkdirSync(path.join(tmp, "lnkroot"), { recursive: true });
  if (linked) symlinkSync(path.join(tmp, "elsewhere", "skills"), path.join(tmp, "lnkroot", "skills"), "junction");
  mkdirSync(agentDir, { recursive: true });
  const j = (n: string) => path.join(tmp, n);
  writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify({ packages: [j("conv"), j("mf"), { source: j("mfo") }, { source: j("aoff"), autoload: false }, "\\\\localhost\\nope\\pkg", { source: j("man") }, { source: j("off"), skills: [] }, j("lnkroot"), j("missing"), "npm:foo", "git:github.com/a/b", "./rel", 5, null] }));
  assert.deepEqual(await packageSkillRoots(agentDir), [
    { package: "conv", roots: [path.join(tmp, "conv", "skills")] },
    { package: "mfo", roots: [path.join(tmp, "mfo", "skills")] },
    { package: "manpkg", roots: [path.join(tmp, "man", "res", "s")] },
    { package: "lnkroot", roots: [] }, // its skills/ is a link (or absent): no root
  ]);
  writeFileSync(path.join(agentDir, "settings.json"), "{ bad json");
  assert.deepEqual(await packageSkillRoots(agentDir), []);
});

test("packageSkillRoots: 비어 있지 않은 skills 거르기는 패키지 기준 상대 폴더 경로만 따르고, 패턴이 있으면 그 패키지의 스킬을 싣지 않는다", async () => {
  const agentDir = path.join(root, "fltprof", "agent"), pkg = path.join(root, "flt");
  put("flt/skills/a/SKILL.md"); put("flt/skills/b/SKILL.md");
  mkdirSync(agentDir, { recursive: true });
  const roots = async () => (await packageSkillRoots(agentDir)).map((x) => [x.roots, x.note]);
  const set = (skills: string[]) => writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify({ packages: [{ source: pkg, skills }] }));
  set(["skills/a"]);
  assert.deepEqual(await roots(), [[[path.join(pkg, "skills", "a")], undefined]]);
  for (const bad of [["skills/*"], ["skills/a", "!skills/b"], ["+skills/a"], ["-skills/b"], ["skills/{a,b}"]]) {
    set(bad);
    const [[r, note]] = await roots() as [[string[], string]];
    assert.deepEqual(r, [], String(bad)); assert.match(note, /패턴/);
  }
  for (const odd of [["./skills/a"], ["skills/a/"], ["skills\\a"], ["a"], ["../x"], ["nope"], ["skills"], ["skills/a/SKILL.md"], [path.join(pkg, "skills", "a")]]) {
    set(odd);
    const [[r, note]] = await roots() as [[string[], string]];
    assert.deepEqual(r, [], String(odd)); assert.ok(note.includes(JSON.stringify(odd[0])), String(odd));
  }
  set(["skills/a", "a", "nope"]); // one note per package, naming only the entries not loaded
  assert.deepEqual(await roots(), [[[path.join(pkg, "skills", "a")], 'skills 거르기의 다음 항목은 스킬 폴더로 찾지 못해 싣지 않습니다: "a", "nope"']]);
  // an empty entry must not match the package folder itself when pi.skills is ["."]
  put("dot/SKILL.md"); writeFileSync(path.join(root, "dot", "package.json"), JSON.stringify({ pi: { skills: ["."] } }));
  writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify({ packages: [{ source: path.join(root, "dot"), skills: ["", "  "] }] }));
  assert.deepEqual(await roots(), [[[], 'skills 거르기의 다음 항목은 스킬 폴더로 찾지 못해 싣지 않습니다: "", "  "']]);
});

test("handSkills: 진짜 폴더일 때만 경로", async () => {
  const withFolder = path.join(root, "hand1"), withoutFolder = path.join(root, "hand2"), skillsIsFile = path.join(root, "hand3");
  mkdirSync(path.join(withFolder, "skills"), { recursive: true });
  mkdirSync(withoutFolder, { recursive: true });
  put("hand3/skills");
  assert.equal(await handSkills(withFolder), path.join(withFolder, "skills"));
  assert.equal(await handSkills(withoutFolder), null);
  assert.equal(await handSkills(skillsIsFile), null);
});
