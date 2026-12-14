import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { assignedSkills, handSkills, readSkill, withoutSkills } from "../../src/shared/skill-library.ts";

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

test("handSkills: 진짜 폴더일 때만 경로", async () => {
  const withFolder = path.join(root, "hand1"), withoutFolder = path.join(root, "hand2"), skillsIsFile = path.join(root, "hand3");
  mkdirSync(path.join(withFolder, "skills"), { recursive: true });
  mkdirSync(withoutFolder, { recursive: true });
  put("hand3/skills");
  assert.equal(await handSkills(withFolder), path.join(withFolder, "skills"));
  assert.equal(await handSkills(withoutFolder), null);
  assert.equal(await handSkills(skillsIsFile), null);
});
