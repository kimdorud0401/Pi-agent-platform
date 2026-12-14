import assert from "node:assert/strict";
import { test } from "node:test";
import { b64, toSkillPayload } from "../../desktop/web/src/admin/skill-files.ts";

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

const MiB = 1_048_576;
test("한도 초과는 오류: 2000개, 한 파일 20MiB, 합계 50MiB", () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => f(`s/f${i}`));
  assert.ok(!("error" in toSkillPayload([f("s/SKILL.md"), ...many(1999)])));
  assert.deepEqual(toSkillPayload([f("s/SKILL.md"), ...many(2000)]), { error: "파일은 2000개까지입니다" });
  assert.ok(!("error" in toSkillPayload([f("s/SKILL.md"), { relPath: "s/big", bytes: new Uint8Array(20 * MiB) }])));
  assert.deepEqual(toSkillPayload([f("s/SKILL.md"), { relPath: "s/big", bytes: new Uint8Array(20 * MiB + 1) }]), { error: "파일이 20MiB를 넘습니다: big" });
  const b = (n: string) => ({ relPath: `s/${n}`, bytes: new Uint8Array(18 * MiB) });
  assert.ok(!("error" in toSkillPayload([f("s/SKILL.md"), b("a"), b("b")])));
  assert.deepEqual(toSkillPayload([f("s/SKILL.md"), b("a"), b("b"), b("c")]), { error: "합계가 50MiB를 넘습니다" });
});

test("경로: 깊이 제한이 없고 200자가 한도", () => {
  assert.ok(!("error" in toSkillPayload([f("s/SKILL.md"), f("s/a/b/c/d/e/f/g.txt")]))); // 7단계
  const long = `${"a/".repeat(100)}b`; // 201자
  assert.deepEqual(toSkillPayload([f("s/SKILL.md"), f(`s/${long}`)]), { error: `쓸 수 없는 경로입니다: ${long}` });
});

test("base64 왕복 (1MiB도 스택 오류 없이)", () => {
  const bytes = new Uint8Array(1_048_576).map((_, i) => i % 251);
  assert.deepEqual(new Uint8Array(Buffer.from(b64(bytes), "base64")), bytes);
  assert.equal(b64(new TextEncoder().encode("한글")), Buffer.from("한글").toString("base64"));
});

test("서버 규칙 사전 검사: 공백, 장치 이름, 끝의 점, 대소문자 중복, 파일/폴더 겹침", () => {
  for (const bad of [[f("s/SKILL.md"), f("s/a b")], [f("s/SKILL.md"), f("s/nul.txt")], [f("s/SKILL.md"), f("s/x.")], [f("s/SKILL.md"), f("s/A"), f("s/a")], [f("s/SKILL.md"), f("s/d"), f("s/d/e")]])
    assert.ok("error" in toSkillPayload(bad));
});

test("장치 이름으로 시작만 하는 파일(config.json, console.md)은 받는다", () => {
  assert.ok(!("error" in toSkillPayload([f("s/SKILL.md"), f("s/config.json"), f("s/console.md"), f("s/auxiliary")])));
  assert.ok("error" in toSkillPayload([f("s/SKILL.md"), f("s/con.txt")]));
  assert.ok("error" in toSkillPayload([f("s/SKILL.md"), f("s/CON")]));
});
