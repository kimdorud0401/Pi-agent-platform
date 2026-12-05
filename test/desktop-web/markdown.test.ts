import assert from "node:assert/strict";
import { test } from "node:test";
import { mdHtml as html } from "../../desktop/web/src/md-html.ts";

test("GFM table renders as <table>", () => {
  const out = html("| a | b |\n|---|---|\n| 1 | 2 |");
  assert.match(out, /<table>/);
  assert.match(out, /<th>a<\/th>/);
});

test("images in markdown, reference and footnote-adjacent syntax never render <img>", () => {
  assert.doesNotMatch(html("![alt](https://x.example/p.png)"), /<img/);
  assert.doesNotMatch(html("![alt][r]\n\n[r]: https://x.example/p.png\n\nnote[^1]\n\n[^1]: ![x](https://x.example/q.png)"), /<img/);
  assert.doesNotMatch(html("| a |\n|---|\n| ![x](https://x.example/p.png) |"), /<img/);
});
