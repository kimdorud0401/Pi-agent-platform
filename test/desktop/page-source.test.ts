import assert from "node:assert/strict";
import { test } from "node:test";
// @ts-expect-error plain JS modules without type declarations
import { pageSource } from "../../desktop/lib/page-source.mjs";

test("pageSource: 쓰기가 되면 파일, 던지면 스플래시 그림을 뺀 data: 주소", () => {
  const html = '<h1>x</h1><img class="splash" src="file:///a b.webp" alt=""><p>끝</p>';
  let written = "";
  assert.deepEqual(pageSource(html, (h: string) => { written = h; }), { file: true });
  assert.equal(written, html);
  const r = pageSource(html, () => { throw Object.assign(new Error("full"), { code: "ENOSPC" }); });
  assert.ok(r.url.startsWith("data:text/html;charset=utf-8,"));
  const back = decodeURIComponent(r.url.slice(r.url.indexOf(",") + 1));
  assert.equal(back, "<h1>x</h1><p>끝</p>");
});
