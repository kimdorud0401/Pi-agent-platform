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
  for (const m of text.matchAll(/(--[\w-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) out[m[1]] = m[2].toUpperCase();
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

// docs/superpowers/specs/2026-12-04-app-screen-design.md, "색": the table's values exactly.
const SPEC = {
  dark: { "--bg": "#17131A", "--card": "#201A24", "--raise": "#2A2230", "--line": "#3A2F40", "--text": "#ECE6EE", "--dim": "#A89BB0", "--acc": "#C2187A", "--acc-text": "#E86BB0", "--acc-ink": "#FFFFFF" },
  light: { "--bg": "#F6F2F5", "--card": "#FFFFFF", "--raise": "#F0E9EE", "--line": "#E2D8E0", "--text": "#241A26", "--dim": "#6F6272", "--acc": "#A8136A", "--acc-text": "#A8136A", "--acc-ink": "#FFFFFF" },
};

const SURFACES = ["--bg", "--card", "--raise"];
const on = (fgs: string[], bgs: string[]): [string, string][] => fgs.flatMap((f) => bgs.map((b): [string, string] => [f, b]));
// Body text: 4.5:1. Status and code colours sit on every surface (alerts, badges, code blocks on cards).
const TEXT: [string, string][] = [
  ...on(["--text", "--dim", "--acc-text", "--danger", "--success", "--warn", "--code-kw"], SURFACES),
  ["--acc-ink", "--acc"], ["--acc-ink", "--acc-hover"], ["--text", "--hover"],
];
// Control borders (inputs, buttons): 3:1 against what they sit on.
const EDGES = on(["--edge"], SURFACES);
// Divider lines are decoration: the spec's line colour gives about 1.25:1 (light) to 1.45:1 (dark); this pins that it stays visible.
const LINES = on(["--line"], ["--bg", "--card"]);

for (const [name, vars] of [["dark", dark], ["light", light]] as const) {
  test(`${name}: colours are the spec table's`, () => {
    for (const [k, v] of Object.entries(SPEC[name])) assert.equal(vars[k], v, `${name} ${k}`);
  });
  for (const [what, pairs, min] of [["text", TEXT, 4.5], ["control border", EDGES, 3], ["divider", LINES, 1.2]] as const) {
    test(`${name}: ${what} contrast is at least ${min}:1`, () => {
      for (const [fg, bg] of pairs) {
        assert.ok(vars[fg] && vars[bg], `${name}: ${fg} or ${bg} missing`);
        const r = ratio(vars[fg], vars[bg]);
        assert.ok(r >= min, `${name}: ${fg} ${vars[fg]} on ${bg} ${vars[bg]} = ${r.toFixed(2)}`);
      }
    });
  }
}
