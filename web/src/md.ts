import { createElement, useEffect, useState } from "react";
import type { ReactNode } from "react";
import Markdown from "react-markdown";
import type { Components } from "react-markdown";
import remarkGfm from "remark-gfm";

// Images stay blocked (also for GFM syntax); tables scroll via `.md table` in style.css.
// ```svg and ```mermaid blocks become pictures, always as a data: <img> so no script or markup reaches the page.
// `components` lets a caller take over elements (the wiki viewer handles links).
export const Md = ({ text, components }: { text: string; components?: Components }) =>
  createElement(Markdown, { remarkPlugins: [remarkGfm], disallowedElements: ["img"], unwrapDisallowed: true, components: { pre: Pre, ...components } }, text);

const SVG_MAX = 256 * 1024, MERMAID_MAX = 50_000;
const SVG_START = /^\s*(?:<\?xml[^>]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg(?=[\s>])/i;
const svgUri = (svg: string) => "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
// An <img> shows an SVG only with the SVG namespace on the root element.
const withNs = (svg: string) => svg.replace(/<svg(?=[\s>])([^>]*)>/i, (all, attrs: string) => (/\sxmlns\s*=/.test(attrs) ? all : `<svg xmlns="http://www.w3.org/2000/svg"${attrs}>`));

type Hast = { type: string; tagName?: string; value?: string; properties?: { className?: unknown }; children?: Hast[] };
function block(node: Hast | undefined): { lang: string; code: string } | null {
  const c = node?.children?.[0];
  if (c?.tagName !== "code" || !Array.isArray(c.properties?.className)) return null;
  const cls = (c.properties.className as unknown[]).map(String).find((x) => x.startsWith("language-"));
  return cls ? { lang: cls.slice(9).toLowerCase(), code: (c.children ?? []).map((x) => x.value ?? "").join("").replace(/\n$/, "") } : null;
}

function Pre({ node, children, ...rest }: { node?: Hast; children?: ReactNode }) {
  const plain = createElement("pre", rest, children);
  const b = block(node);
  // Only a closed <svg>: a streaming answer would otherwise flip between code and a broken image on every token.
  if (b?.lang === "svg" && b.code.length <= SVG_MAX && SVG_START.test(b.code) && /<\/svg>\s*$/i.test(b.code)) return createElement(Picture, { svg: withNs(b.code), alt: "SVG 그림", cls: "diagram svg", fallback: plain });
  if (b?.lang === "mermaid" && b.code.trim() && b.code.length <= MERMAID_MAX) return createElement(Mermaid, { code: b.code, fallback: plain });
  return plain;
}

function Picture({ svg, alt, cls = "diagram", fallback }: { svg: string; alt: string; cls?: string; fallback: ReactNode }) {
  const [bad, setBad] = useState(false);
  useEffect(() => setBad(false), [svg]);
  if (bad) return fallback;
  const max = /<svg[^>]*\bstyle="[^"]*max-width:\s*([\d.]+)px/i.exec(svg)?.[1]; // mermaid sizes its svg this way
  return createElement("img", { className: cls, alt, src: svgUri(svg), style: max ? { width: "100%", maxWidth: `${max}px` } : undefined, onError: () => setBad(true) });
}

let mermaid: Promise<typeof import("mermaid").default> | undefined;
let seq = 0;
async function renderMermaid(code: string): Promise<string> {
  // shortcut: the theme follows the colour scheme at first use only; reload after switching light/dark.
  mermaid ??= import("mermaid").then((m) => {
    const light = matchMedia("(prefers-color-scheme: light)").matches;
    m.default.initialize({ startOnLoad: false, securityLevel: "strict", htmlLabels: false, suppressErrorRendering: true, theme: light ? "default" : "dark" });
    return m.default;
  }, (e) => { mermaid = undefined; throw e; });
  return withNs((await (await mermaid).render(`mmd-${++seq}`, code)).svg);
}

// Waits for the text to settle (answers stream in), shows the code until a picture is ready or when the source does not parse.
function Mermaid({ code, fallback }: { code: string; fallback: ReactNode }) {
  const [svg, setSvg] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => renderMermaid(code).then((s) => { if (live) setSvg(s); }, () => { if (live) setSvg(null); }), 300);
    return () => { live = false; clearTimeout(t); };
  }, [code]);
  return svg ? createElement(Picture, { svg, alt: "Mermaid 다이어그램", fallback }) : fallback;
}
