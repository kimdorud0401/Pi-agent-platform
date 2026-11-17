import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// WEB_DIST_DIR lets the check be pointed at a temp copy (to prove it can fail).
const dist = process.env.WEB_DIST_DIR ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "web", "dist");
// Strings that are never requested: XML namespaces and React error-help text, a library deprecation message (github.com/syntax-tree).
const ALLOWED = /^https?:\/\/(?:(?:www\.w3\.org|reactjs\.org|react\.dev)(?:\/|$)|github\.com\/syntax-tree\/)/;
const EXT = String.raw`(?:https?:)?\/\/`;
const REFS: [string, RegExp][] = [
  ["script src", new RegExp(String.raw`<script\b[^>]*\bsrc\s*=\s*["']?\s*${EXT}`, "i")],
  ["link href", new RegExp(String.raw`<link\b[^>]*\bhref\s*=\s*["']?\s*${EXT}`, "i")],
  ["css url()", new RegExp(String.raw`url\(\s*["']?\s*${EXT}`, "i")],
  ["@import", new RegExp(String.raw`@import\s*(?:url\(\s*)?["']?\s*${EXT}`, "i")],
];

const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));

test("built web app references no external URLs", { skip: existsSync(dist) ? false : `web/dist missing (${dist}); run npm run build:web` }, () => {
  const problems: string[] = [];
  for (const f of walk(dist).filter((p) => /\.(html|js|css)$/.test(p))) {
    const text = readFileSync(f, "utf8");
    const rel = path.relative(dist, f);
    for (const [what, re] of REFS) if (re.test(text)) problems.push(`${rel}: external ${what}`);
    for (const m of text.matchAll(/https?:\/\/[^\s"'`)<>\\]+/g)) if (!ALLOWED.test(m[0])) problems.push(`${rel}: ${m[0]}`);
  }
  assert.deepEqual(problems, []);
});
