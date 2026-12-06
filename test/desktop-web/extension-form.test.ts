import assert from "node:assert/strict";
import { test } from "node:test";
import { carriesText, defaultFileName, defaultPackageName, deleteBlock, fileProblem, installConfirm, installText, packageProblem } from "../../desktop/web/src/admin/extension-form.ts";

test("기본 이름: 파일은 확장자를 떼고, 패키지는 @와 /를 하이픈으로, 이름 규칙에 맞춤", () => {
  assert.equal(defaultFileName("My_Ext.v2.ts"), "my-ext-v2");
  assert.equal(defaultFileName("hello.mjs"), "hello");
  assert.equal(defaultFileName("한글.ts"), "");
  assert.equal(defaultPackageName("@scope/pi-ext"), "scope-pi-ext");
  assert.equal(defaultPackageName("pi.tools_x"), "pi-tools-x");
  assert.equal(defaultPackageName("a".repeat(80)).length, 64);
  assert.equal(defaultPackageName(""), "");
});

test("파일 검사: 확장자, 장치 이름, 1MiB, 이름 규칙", () => {
  assert.equal(fileProblem({ name: "a.ts", size: 10 }, "a"), null);
  assert.equal(fileProblem({ name: "a.mjs", size: 1_048_576 }, "a-b"), null);
  assert.ok(fileProblem(null, "a"));
  assert.ok(fileProblem({ name: "a.json", size: 1 }, "a"));
  assert.ok(fileProblem({ name: "a b.ts", size: 1 }, "a"));
  assert.ok(fileProblem({ name: "con.ts", size: 1 }, "a"));
  assert.ok(fileProblem({ name: "a.ts", size: 1_048_577 }, "a"));
  for (const n of ["", "A", "a_b", "-a", "a-", "a--b", "a".repeat(65)]) assert.ok(fileProblem({ name: "a.ts", size: 1 }, n), n);
});

test("패키지 검사: 정확한 버전만, 범위와 태그는 거절", () => {
  assert.equal(packageProblem("@s/pkg", "1.2.3", "s-pkg"), null);
  assert.equal(packageProblem("pkg", "1.0.0-beta.1", "pkg"), null);
  for (const v of ["^1.0.0", "latest", "1.0", "1.x", "", "01.0.0", "1.0.0+b"]) assert.ok(packageProblem("pkg", v, "pkg"), v);
  for (const p of ["", "Pkg", "@s", "a b", "../x"]) assert.ok(packageProblem(p, "1.0.0", "x"), p);
  assert.ok(packageProblem("pkg", "1.0.0", ""));
});

test("확인 문구: 경고, npm은 스킬·프롬프트, 같은 이름은 교체", () => {
  const warn = "확장은 경로 차단 밖에서 코드로 실행됩니다. 믿을 수 있는 것만 설치하세요.";
  const f = installConfirm("file", "a", false);
  assert.ok(f.startsWith(warn));
  assert.ok(!f.includes("스킬과 프롬프트") && !f.includes("교체"));
  assert.ok(installConfirm("npm", "a", false).includes("패키지에 든 스킬과 프롬프트도 함께 읽힙니다."));
  assert.ok(installConfirm("file", "a", true).includes("이미 있어 교체됩니다"));
});

test("설치 상태 문구와 목록 문구", () => {
  const base = { name: "n", package: "p", version: "1.0.0", startedAt: "t" };
  assert.equal(installText({ state: "idle" }), null);
  assert.ok(installText({ ...base, state: "running" })!.includes("설치하는 중"));
  assert.ok(installText({ ...base, state: "done" })!.includes("설치했습니다"));
  assert.ok(installText({ ...base, state: "failed", error: "npm이 설치에 실패했습니다(1)." })!.endsWith("— npm이 설치에 실패했습니다(1)."));
  assert.equal(carriesText({ skills: true, prompts: true }), "스킬, 프롬프트");
  assert.equal(carriesText({ skills: false, prompts: false }), "-");
  assert.equal(deleteBlock([]), null);
  assert.ok(deleteBlock(["a", "b"])!.includes("a, b"));
});
