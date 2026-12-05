import { after, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// WEB_DIST_DIR lets the check be pointed at a temp copy (to prove it can fail).
const dist = process.env.WEB_DIST_DIR ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "desktop", "web", "dist");
// Strings that are never requested: XML namespaces and React error-help text, one library deprecation message (exact URL).
// Mermaid (lazy chunks) adds error-help links of its parsers and ELK's EMF namespace names; CSP connect-src 'self' backs this up.
const ALLOWED = new RegExp([
  String.raw`^https?:\/\/(?:(?:www\.w3\.org|reactjs\.org|react\.dev)(?:\/|$)|github\.com\/syntax-tree\/hast-util-to-jsx-runtime$)`,
  String.raw`^https:\/\/(?:chevrotain\.io\/docs\/|langium\.org\/docs\/|rolldown\.rs\/in-depth\/|en\.wikipedia\.org\/wiki\/LL_parser|github\.com\/(?:mermaid-js\/mermaid\/(?:issues|releases\/tag\/)|chevrotain\/chevrotain\/issues|markedjs\/marked\.?$|highlightjs\/highlight\.js\/(?:issues\/2277|wiki\/security)$))`,
  String.raw`^http:\/\/(?:www\.eclipse\.org\/(?:emf|elk)\/|\/org\/eclipse\/emf\/)`,
].join("|"));
const EXT = String.raw`(?:(?:https?|wss?):)?\/\/`;
const REFS: [string, RegExp][] = [
  ["script src", new RegExp(String.raw`<script\b[^>]*\bsrc\s*=\s*["']?\s*${EXT}`, "i")],
  ["link href", new RegExp(String.raw`<link\b[^>]*\bhref\s*=\s*["']?\s*${EXT}`, "i")],
  ["css url()", new RegExp(String.raw`url\(\s*["']?\s*${EXT}`, "i")],
  ["@import", new RegExp(String.raw`@import\s*(?:url\(\s*)?["']?\s*${EXT}`, "i")],
  ["protocol-relative src/href", /\b(?:src|href)\s*=\s*["']?\s*\/\/[^\s/"'>]/i],
];
const FILES = /\.(?:html|js|mjs|css|svg|json|webmanifest)$/i;

const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
function scan(dir: string): string[] {
  const problems: string[] = [];
  for (const f of walk(dir).filter((p) => FILES.test(p))) {
    const text = readFileSync(f, "utf8");
    const rel = path.relative(dir, f);
    for (const [what, re] of REFS) if (re.test(text)) problems.push(`${rel}: external ${what}`);
    for (const m of text.matchAll(/\b(?:https?|wss?):\/\/[^\s"'`)<>\\]+/gi)) if (!ALLOWED.test(m[0])) problems.push(`${rel}: ${m[0]}`);
  }
  return problems;
}

const tmp: string[] = [];
after(() => { for (const d of tmp) rmSync(d, { recursive: true, force: true }); });
const scanOne = (name: string, body: string) => {
  const d = mkdtempSync(path.join(tmpdir(), "no-external-"));
  tmp.push(d);
  writeFileSync(path.join(d, name), body);
  return scan(d);
};

test("검사가 잡아야 하는 것: 대문자, wss, 프로토콜 상대 src/href, svg·mjs, 넓은 syntax-tree 경로", () => {
  for (const [name, body] of [
    ["a.mjs", 'fetch("HTTPS://X.EXAMPLE/a")'],
    ["a.svg", '<svg><script>new WebSocket("wss://x.example/s")</script></svg>'],
    ["a.js", 'e.innerHTML=\'<img src="//x.example/p.png">\''],
    ["a.html", "<a href=//x.example/>x</a>"],
    ["a.js", '"https://github.com/syntax-tree/../../evil"'],
    ["a.js", '"https://github.com/syntax-tree/hast-util-to-jsx-runtime/x"'],
    ["a.css", "a{background:url(wss://x.example/f)}"],
  ]) assert.notDeepEqual(scanOne(name, body), [], `${name}: ${body}`);
});

test("검사가 통과시키는 것: 허용 문자열, 같은 출처 경로, 주석의 //", () => {
  assert.deepEqual(scanOne("a.js", 'x="http://www.w3.org/2000/svg";y="https://react.dev/errors/1";z=`https://github.com/syntax-tree/hast-util-to-jsx-runtime`; // c\na.src="/assets/x.js"'), []);
});

test("built web app references no external URLs", { skip: existsSync(dist) ? false : `desktop/web/dist missing (${dist}); run npm run build:app-web` }, () => {
  assert.deepEqual(scan(dist), []);
});
