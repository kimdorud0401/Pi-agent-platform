import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const css = readFileSync(new URL("../../desktop/web/src/style.css", import.meta.url), "utf8");

function block(open: string): string {
  const start = css.indexOf(open);
  assert.ok(start >= 0, `missing ${open}`);
  return css.slice(start, css.indexOf("\n}", start));
}

function hexVars(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of text.matchAll(/(--[\w-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) out[m[1]] = m[2];
  return out;
}

const dark = hexVars(block(":root {"));
// Light only overrides some tokens; the rest fall through to :root.
const light = { ...dark, ...hexVars(block(':root[data-theme="light"] {')) };

function lum(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function ratio(a: string, b: string): number {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const pairs: [string, string][] = [
  ["--text", "--bg"], ["--text-muted", "--bg"], ["--text-muted", "--surface"],
  ["--text-subtle", "--bg"], ["--accent-text", "--bg"], ["--on-accent", "--accent"],
  ["--on-accent", "--accent-hover"],
  ["--danger", "--bg"], ["--success", "--bg"], ["--warn", "--bg"],
];

for (const [name, vars] of [["dark", dark], ["light", light]] as const) {
  test(`${name} theme text contrast is at least 4.5:1`, () => {
    for (const [fg, bg] of pairs) {
      assert.ok(vars[fg] && vars[bg], `${name}: ${fg} or ${bg} missing`);
      const r = ratio(vars[fg], vars[bg]);
      assert.ok(r >= 4.5, `${name}: ${fg} ${vars[fg]} on ${bg} ${vars[bg]} = ${r.toFixed(2)}`);
    }
  });
}

// docs/superpowers/specs/2026-11-23-web-console-theme-design.md: 청록 강조색. Hue within 20° of cyan (180°), and not grey.
test("dark accent is cyan", () => {
  const h = dark["--accent"];
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  assert.ok(d > 60, `--accent ${h} is not saturated`);
  const hue = max === r ? (60 * (g - b) / d + 360) % 360 : max === g ? 60 * (b - r) / d + 120 : 60 * (r - g) / d + 240;
  assert.ok(hue >= 160 && hue <= 200, `--accent ${h} hue ${hue.toFixed(0)} is not cyan`);
});
