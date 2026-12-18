import { test } from "node:test";
import assert from "node:assert/strict";
import { fingerprints, problems, readBaseline, referenceTexts } from "../../tools/prompts/fingerprints.ts";
import { PROMPT_VERSIONS, promptTag } from "../../src/shared/prompt-versions.ts";

test("프롬프트 지문: 고정 글이 기준선과 같다 (글을 고쳤으면 버전을 올리고 npm run prompts:record)", () => {
  assert.deepEqual(problems(fingerprints(), readBaseline()), []);
});

test("프롬프트 지문: 모든 이름에 기준 글이 있고, 묶음은 제 머리로 시작한다", () => {
  const t = referenceTexts();
  assert.deepEqual(Object.keys(t).sort(), Object.keys(PROMPT_VERSIONS).sort());
  for (const [n, text] of Object.entries(t)) assert.ok(text.length > 40, n);
  const heads = { lot: "[lot 자료]", library: "[자료 라이브러리]", code: "[코드]", script: "[스크립트]", extraPaths: "[추가 경로]", material: "[자료와 도구]", delegate: "[일 나눠 맡기기]", task: "[맡은 태스크]" };
  for (const [n, h] of Object.entries(heads)) assert.ok(t[n as keyof typeof heads].startsWith(`\n${h}\n`), n);
  // every wording branch is in the reference, so a change in any of them moves the fingerprint
  assert.ok(t.library.includes("(index.md부터 읽는다)") && t.library.includes("(갱신 중지)") && t.library.includes("(위키 없음)"));
  assert.ok(t.code.includes("code_pr 도구에") && t.extraPaths.includes("(읽기와 쓰기)") && t.extraPaths.includes("(읽기 전용)"));
  assert.ok(t.wiki.includes("[lot] REF") && t.wiki.includes("[카테고리] manuals") && t.wiki.includes("[교체된 로그]") && t.wiki.includes("[교체된 자료]") && t.wiki.includes("[파일 간 시간순 사건]"));
  for (const name of ["ask_user: ", "delegate: ", "run_script: ", "code_at: ", "code_pr: "]) assert.ok(t.tools.includes(name), name);
  assert.ok(t.tools.includes("ask_user의 결과가 rejected나 no_answer면") && t.tools.includes("ask_user.questions[].options: ") && t.tools.includes("사용자가 승인하지 않았다."));
});

test("프롬프트 지문: 어긋난 까닭마다 할 일을 한 줄로 말한다", () => {
  const base = { a: { version: 2, sha256: "x" } };
  assert.deepEqual(problems({ a: { version: 2, sha256: "x" } }, base), []);
  assert.match(problems({ a: { version: 2, sha256: "y" } }, base)[0]!, /^a: the text changed but its version is still 2\. Raise a in src\/shared\/prompt-versions\.ts/);
  assert.match(problems({ a: { version: 3, sha256: "y" } }, base)[0]!, /^a: version 3 is not recorded yet \(baseline has 2\)/);
  assert.match(problems({ a: { version: 1, sha256: "y" } }, base)[0]!, /^a: version 1 is below the recorded 2/);
  assert.match(problems({ a: { version: 3, sha256: "x" } }, base)[0]!, /^a: version 3 but the text is the one recorded as 2/);
  assert.match(problems({ a: { version: 2, sha256: "x" }, b: { version: 1, sha256: "z" } }, base)[0]!, /^b: not in the baseline/);
  assert.match(problems({}, base)[0]!, /^a: in the baseline but no longer a prompt/);
});

test("promptTag: 준 순서대로 이름@버전", () => {
  assert.equal(promptTag(["lot", "material"]), `lot@${PROMPT_VERSIONS.lot};material@${PROMPT_VERSIONS.material}`);
  assert.equal(promptTag([]), "");
});
