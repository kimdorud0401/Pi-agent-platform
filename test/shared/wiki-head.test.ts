import assert from "node:assert/strict";
import { test } from "node:test";
import { pageHead, pageTitle } from "../../src/shared/wiki-head.ts";

test("pageHead: 머리 있음, 없음, 닫히지 않음, BOM, CRLF, 따옴표", () => {
  assert.deepEqual(pageHead("---\ntype: issue\ntitle: 진공 누설\ndescription: EQ1 압력 초과. 씰 교체 후 해결.\n---\n# 진공 누설\n본문\n"),
    { head: { type: "issue", title: "진공 누설", description: "EQ1 압력 초과. 씰 교체 후 해결." }, body: "# 진공 누설\n본문\n" });
  assert.deepEqual(pageHead("# 제목\n---\ntitle: x\n---\n"), { head: {}, body: "# 제목\n---\ntitle: x\n---\n" }); // not on the first line
  assert.deepEqual(pageHead("---\ntitle: x\n# 제목\n"), { head: {}, body: "---\ntitle: x\n# 제목\n" }); // never closes
  assert.deepEqual(pageHead("\uFEFF---\ntitle: x\n---\n# 제목"), { head: { title: "x" }, body: "# 제목" });
  assert.deepEqual(pageHead("---\r\ntype: topic\r\ntitle: 디스크\r\n---\r\n# 디스크\r\n"), { head: { type: "topic", title: "디스크" }, body: "# 디스크\r\n" });
  assert.deepEqual(pageHead("---\ntitle: \"따옴표: 있음\"\ndescription: 'a'\nother: z\n- list\n---"), { head: { title: "따옴표: 있음", description: "a" }, body: "" });
  assert.deepEqual(pageHead("\uFEFF본문"), { head: {}, body: "본문" });
});

test("pageTitle: 머리의 title, 없으면 머리 다음 첫 # 줄, 그것도 없으면 파일 이름", () => {
  assert.equal(pageTitle("---\ntitle: 진공 누설\n---\n# 다른 제목\n", "issues/a.md"), "진공 누설");
  assert.equal(pageTitle("---\ntype: issue\n---\n앞줄\n# 첫 제목  \n", "issues/a.md"), "첫 제목");
  assert.equal(pageTitle("---\ntitle:  \n---\n본문", "issues/vacuum-leak.md"), "vacuum-leak");
  assert.equal(pageTitle("\uFEFF# 개요\n", "overview.md"), "개요");
});
