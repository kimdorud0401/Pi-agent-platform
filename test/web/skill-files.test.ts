import assert from "node:assert/strict";
import { test } from "node:test";
import { b64, toSkillPayload } from "../../web/src/admin/skill-files.ts";

const f = (relPath: string, text = "x") => ({ relPath, bytes: new TextEncoder().encode(text) });

test("최상위 폴더 이름이 스킬 이름, 경로는 폴더 안쪽 기준", () => {
  const r = toSkillPayload([f("my-skill/SKILL.md"), f("my-skill\\scripts/run.sh")]);
  assert.ok("name" in r);
  assert.equal(r.name, "my-skill");
  assert.deepEqual(r.files.map((x) => x.path), ["SKILL.md", "scripts/run.sh"]);
  assert.deepEqual(toSkillPayload([f("SKILL.md")]), { error: "스킬 이름을 소문자·숫자·하이픈으로 입력하세요" });
  const n = toSkillPayload([f("SKILL.md")], "named");
  assert.ok("name" in n && n.name === "named");
  assert.ok("error" in toSkillPayload([f("My_Skill/SKILL.md")]));
  assert.ok("error" in toSkillPayload([f("s/readme.md")]));
});

test("한도 초과는 오류", () => {
  const many = Array.from({ length: 50 }, (_, i) => f(`s/f${i}`));
  assert.ok("error" in toSkillPayload([f("s/SKILL.md"), ...many]));
  assert.ok("error" in toSkillPayload([f("s/SKILL.md"), { relPath: "s/big", bytes: new Uint8Array(1_048_577) }]));
  assert.ok("error" in toSkillPayload([f("s/SKILL.md"), { relPath: "s/a", bytes: new Uint8Array(1_048_576) }, { relPath: "s/b", bytes: new Uint8Array(1_048_576) }]));
  assert.ok("error" in toSkillPayload([f("s/SKILL.md"), f("s/a b")]));
});

test("base64 왕복 (1MiB도 스택 오류 없이)", () => {
  const bytes = new Uint8Array(1_048_576).map((_, i) => i % 251);
  assert.deepEqual(new Uint8Array(Buffer.from(b64(bytes), "base64")), bytes);
  assert.equal(b64(new TextEncoder().encode("한글")), Buffer.from("한글").toString("base64"));
});

test("서버 규칙 사전 검사: 장치 이름, 끝의 점, 대소문자 중복, 파일/폴더 겹침", () => {
  for (const bad of [[f("s/SKILL.md"), f("s/nul.txt")], [f("s/SKILL.md"), f("s/x.")], [f("s/SKILL.md"), f("s/A"), f("s/a")], [f("s/SKILL.md"), f("s/d"), f("s/d/e")]])
    assert.ok("error" in toSkillPayload(bad));
});

test("장치 이름으로 시작만 하는 파일(config.json, console.md)은 받는다", () => {
  assert.ok(!("error" in toSkillPayload([f("s/SKILL.md"), f("s/config.json"), f("s/console.md"), f("s/auxiliary")])));
  assert.ok("error" in toSkillPayload([f("s/SKILL.md"), f("s/con.txt")]));
  assert.ok("error" in toSkillPayload([f("s/SKILL.md"), f("s/CON")]));
});
