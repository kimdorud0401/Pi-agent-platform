import assert from "node:assert/strict";
import { test } from "node:test";
import { mdHtml as html } from "../../desktop/web/src/md-html.ts";

const fence = (lang: string, body: string) => "```" + lang + "\n" + body + "\n```";
const src = (out: string) => decodeURIComponent(/src="data:image\/svg\+xml;charset=utf-8,([^"]*)"/.exec(out)?.[1] ?? "");

test("svg 코드 블록은 data: 이미지로만 그린다(스크립트·원본 태그가 문서에 들어가지 않음)", () => {
  const out = html(fence("svg", '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><script>alert(1)</script><rect width="5" height="5"/></svg>'));
  assert.match(out, /<img[^>]*class="diagram svg"/);
  assert.doesNotMatch(out, /<svg|<script|<pre/);
  assert.match(src(out), /<rect width="5"/);
});

test("xmlns가 없는 svg에는 붙여 준다(없으면 이미지로 안 보임)", () => {
  assert.match(src(html(fence("svg", '<svg viewBox="0 0 10 10"><circle r="3"/></svg>'))), /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox/);
  assert.match(src(html(fence("SVG", '<?xml version="1.0"?>\n<svg width="4"></svg>'))), /<svg xmlns=/);
});

test("svg가 아니거나 너무 크면 원래 코드 블록 그대로", () => {
  assert.match(html(fence("svg", "<div>not svg</div>")), /<pre><code class="language-svg">/);
  assert.match(html(fence("svg", "<svg>" + "x".repeat(300 * 1024) + "</svg>")), /<pre>/);
  assert.match(html(fence("svg", "")), /<pre>/);
  assert.match(html("```svg\n<svg viewBox=\"0 0 9 9\"><rect/>"), /<pre>/); // still streaming

});

test("mermaid 블록은 서버 렌더(그리기 전)에서 원래 코드를 보여 준다", () => {
  const out = html(fence("mermaid", "graph TD\n  A-->B"));
  assert.match(out, /<pre><code class="language-mermaid">graph TD/);
});

test("다른 언어 코드 블록과 인라인 코드는 그대로", () => {
  assert.match(html(fence("js", "let a = 1")), /<pre><code class="hljs language-js"><span class="hljs-keyword">let<\/span> a = /);
  assert.match(html("`<svg>`"), /<code>&lt;svg&gt;<\/code>/);
  assert.doesNotMatch(html("`<svg>`"), /<img/);
});
