import assert from "node:assert/strict";
import { test } from "node:test";
import { attachLocked, carriesText, defaultFileName, defaultPackageName, deleteBlock, fileProblem, installConfirm, installText, packageProblem, poll, toolsHint } from "../../desktop/web/src/admin/extension-form.ts";
import { fmt } from "../../desktop/web/src/admin/time.ts";

test("기본 이름: 파일은 확장자를 떼고, 패키지는 @와 /를 하이픈으로, 이름 규칙에 맞춤", () => {
  assert.equal(defaultFileName("My_Ext.v2.ts"), "my-ext-v2");
  assert.equal(defaultFileName("hello.mjs"), "hello");
  assert.equal(defaultFileName("한글.ts"), "");
  assert.equal(defaultPackageName("@scope/pi-ext"), "scope-pi-ext");
  assert.equal(defaultPackageName("pi.tools_x"), "pi-tools-x");
  assert.equal(defaultPackageName("a".repeat(80)).length, 64);
  assert.equal(defaultPackageName(""), "");
});

test("파일 검사: 확장자, 장치 이름, 10MiB, 이름 규칙", () => {
  assert.equal(fileProblem({ name: "a.ts", size: 10 }, "a"), null);
  assert.equal(fileProblem({ name: "a.mjs", size: 10_485_760 }, "a-b"), null);
  assert.ok(fileProblem(null, "a"));
  assert.ok(fileProblem({ name: "a.json", size: 1 }, "a"));
  assert.ok(fileProblem({ name: "a b.ts", size: 1 }, "a"));
  assert.ok(fileProblem({ name: "con.ts", size: 1 }, "a"));
  assert.equal(fileProblem({ name: "a.ts", size: 10_485_761 }, "a"), "파일이 10MiB를 넘습니다");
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

test("보관함 이름: Windows 장치 이름은 화면에서도 거절하고 까닭을 말함", () => {
  const dev = "con, nul, aux, prn, com0~9, lpt0~9 같은 Windows 장치 이름은 보관함 이름으로 쓸 수 없습니다";
  for (const n of ["con", "nul", "aux", "prn", "com1", "lpt9"]) {
    assert.equal(fileProblem({ name: "a.ts", size: 1 }, n), dev, n);
    assert.equal(packageProblem("pkg", "1.0.0", n), dev, n);
  }
  assert.equal(fileProblem({ name: "a.ts", size: 1 }, "con-x"), null);
});

test("설치 상태 문구: 끝난 설치는 끝난 시각을 함께 보여 줌(오류 앞), 끝난 시각이 없으면 뺌", () => {
  const base = { name: "n", package: "p", version: "1.0.0", startedAt: "t" }, at = "2026-12-06T01:02:03.000Z";
  assert.equal(installText({ ...base, state: "done", endedAt: at }), `설치했습니다: n (p@1.0.0) (끝난 시각 ${fmt(at)})`);
  assert.equal(installText({ ...base, state: "failed", endedAt: at, error: "e" }), `설치하지 못했습니다: n (p@1.0.0) (끝난 시각 ${fmt(at)}) — e`);
  assert.equal(installText({ ...base, state: "failed", error: "e" }), "설치하지 못했습니다: n (p@1.0.0) — e");
});

test("도구 안내: 자유 프로파일은 바로 켜지고, 그 밖에는 원본 편집기의 tools를 가리킴", () => {
  assert.equal(toolsHint(true), "자유 프로파일은 모든 도구를 쓰므로 확장이 만든 도구가 바로 켜집니다.");
  assert.ok(toolsHint(false).includes("“고급: profile.json 직접 편집”의 tools"));
});

test("붙이기 칸: Pi 1.5 미만은 새로 붙이지 못하지만 떼기와 원래 붙어 있던 것을 다시 켜기는 됨", () => {
  assert.equal(attachLocked({ on: false, valid: true, attached: false, pi15: true }), false);
  assert.equal(attachLocked({ on: false, valid: true, attached: false, pi15: false }), true);
  assert.equal(attachLocked({ on: true, valid: true, attached: true, pi15: false }), false);
  assert.equal(attachLocked({ on: false, valid: true, attached: true, pi15: false }), false);
  assert.equal(attachLocked({ on: true, valid: false, attached: true, pi15: true }), false);
  assert.equal(attachLocked({ on: false, valid: false, attached: true, pi15: true }), true);
});

test("poll: 한 번 실패해도 다음 조회를 하고, 멈추면 더 부르지 않음", async () => {
  let n = 0;
  const stop = poll(async () => { n++; if (n === 1) throw new Error("blip"); }, 5);
  for (let i = 0; i < 100 && n < 3; i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(n >= 3, String(n));
  stop();
  const at = n;
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(n, at);
});
