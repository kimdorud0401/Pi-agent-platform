import assert from "node:assert/strict";
import { test } from "node:test";
import { plainText } from "../../desktop/web/src/plain-text.ts";

const fence = (lang: string, body: string) => "```" + lang + "\n" + body + "\n```";

test("제목·강조·인라인 코드의 기호를 빼고, 문단 사이는 빈 줄", () => {
  assert.equal(plainText("# 제목 **굵게**\n\n문단 *기울임* ~~취소~~ `code`"), "제목 굵게\n\n문단 기울임 취소 code");
});

test("링크는 '글 (주소)', 주소 그대로인 링크는 주소만", () => {
  assert.equal(plainText("[문서](https://a.example/d) <https://b.example> https://c.example"), "문서 (https://a.example/d) https://b.example https://c.example");
  assert.equal(plainText("[**굵은** 링크](/x)"), "굵은 링크 (/x)");
});

test("목록은 '- '와 번호를 유지하고, 안쪽 목록은 들여 쓴다", () => {
  assert.equal(plainText("- 하나\n- 둘\n  1. 가\n  2. 나\n- [x] 끝\n- [ ] 남음"), "- 하나\n- 둘\n  1. 가\n  2. 나\n- [x] 끝\n- [ ] 남음");
  assert.equal(plainText("3. 셋\n4. 넷"), "3. 셋\n4. 넷");
});

test("표는 줄마다 칸을 탭으로 잇는다", () => {
  assert.equal(plainText("| a | b |\n|---|---|\n| 1 | **2** |\n| [x](https://e.example) | `y` |"), "a\tb\n1\t2\nx (https://e.example)\ty");
});

test("코드 블록은 울타리 없이 코드 그대로", () => {
  assert.equal(plainText("앞\n\n" + fence("js", "let a = 1;\n  b();") + "\n\n뒤"), "앞\n\nlet a = 1;\n  b();\n\n뒤");
});

test("시각 요소는 표시로 바뀐다", () => {
  assert.equal(plainText(fence("mermaid", "graph TD\n A-->B")), "[Mermaid 다이어그램]");
  assert.equal(plainText(fence("SVG", "<svg/>")), "[SVG 그림]");
  assert.equal(plainText(fence("html", "<p>x</p>")), "[HTML 문서]");
  assert.equal(plainText("![차트](out/chart.png) ![](dir/b.png) ![](https://x.example/c.png)"), "[이미지: 차트] [이미지: b.png] [이미지: c.png]");
});

test("겹친 경우: 인용 안의 목록, 링크 안의 이미지, 목록 안의 코드", () => {
  assert.equal(plainText("> 인용 **굵게**\n>\n> - a\n> - b"), "인용 굵게\n\n- a\n- b");
  assert.equal(plainText("[![로고](logo.png)](https://x.example)"), "[이미지: 로고] (https://x.example)");
  assert.equal(plainText("- 항목\n\n  ```\n  x\n  ```"), "- 항목\n\n  x");
});

test("구분선과 링크 정의는 빠지고 문장 사이의 HTML 태그는 글자 그대로", () => {
  assert.equal(plainText("a\n\n---\n\n[r]: https://x.example\n\nb <b>c</b>"), "a\n\nb <b>c</b>");
});
