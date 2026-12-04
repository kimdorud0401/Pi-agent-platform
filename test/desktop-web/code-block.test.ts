import assert from "node:assert/strict";
import { test } from "node:test";
import { block } from "../../desktop/web/src/md.ts";
import { mdHtml as html } from "../../desktop/web/src/md-html.ts";

const fence = (lang: string, body: string) => "```" + lang + "\n" + body + "\n```";

test("코드 블록은 div.code로 감싸고 복사 버튼을 단다", () => {
  const out = html(fence("js", "const a = 1;"));
  assert.match(out, /<div class="code"><pre><code class="hljs language-js">/);
  assert.match(out, /<button[^>]*class="code-copy"[^>]*aria-label="코드 복사"[^>]*>복사<\/button>/);
  assert.match(out, /class="hljs-keyword">const<\/span>/);
});

test("언어 없는 블록도 복사 버튼은 있고 강조는 없다", () => {
  const out = html(fence("", "const a = 1;"));
  assert.match(out, /code-copy/);
  assert.doesNotMatch(out, /hljs-keyword/);
});

test("모르는 언어는 오류 없이 그대로 둔다", () => {
  const out = html(fence("nosuchlang", "a <b> c"));
  assert.match(out, /a &lt;b&gt; c/);
  assert.doesNotMatch(out, /hljs-/);
});

test("svg·mermaid 원본 블록은 강조하지 않는다", () => {
  assert.doesNotMatch(html(fence("svg", "<div>not svg</div>")), /hljs-/);
  assert.doesNotMatch(html(fence("mermaid", "graph TD\n  A-->B")), /hljs-/);
  // highlight.js has no mermaid grammar, so a mermaid block left to it gets no spans either, only the "hljs" class.
  for (const lang of ["svg", "mermaid"]) assert.match(html(fence(lang, "x")), new RegExp(`<code class="language-${lang}">`));
});

test("복사할 글은 강조 span을 걷어낸 원본이다", () => {
  const span = (value: string) => ({ type: "element", tagName: "span", children: [{ type: "text", value }] });
  const pre = { type: "element", tagName: "pre", children: [{ type: "element", tagName: "code", properties: { className: ["hljs", "language-js"] }, children: [span("const"), { type: "text", value: " a = 1;\n" }] }] };
  assert.deepEqual(block(pre), { lang: "js", code: "const a = 1;" });
});

test("그림이 된 svg에는 복사 버튼이 없다", () => {
  assert.doesNotMatch(html(fence("svg", '<svg viewBox="0 0 9 9"><rect/></svg>')), /code-copy/);
});
