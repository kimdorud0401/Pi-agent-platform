import { createContext, createElement, useContext, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import Markdown, { defaultUrlTransform } from "react-markdown";
import type { Components, UrlTransform } from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
import { copyText } from "./clipboard.ts";
import { currentTheme } from "./theme.ts";
import { fileName, filePath, frameProps, htmlDoc, htmlFits, imageKind, isSvg, selfLinks, svgOfData } from "./visual.ts";

// Tables scroll via `.md table` in style.css.
// ```svg and ```mermaid blocks become pictures, always as a data: <img> so no script or markup reaches the page; ```html goes into a sandboxed frame.
// Images (visual.ts imageKind): allowed data: images, and session files only when `files` (path -> URL) is given; never a remote address.
// `components` lets a caller take over elements (the wiki viewer handles links).
const Files = createContext<((path: string) => string) | undefined>(undefined);
export const Md = ({ text, components, files }: { text: string; components?: Components; files?: (path: string) => string }) =>
  createElement(Files.Provider, { value: files }, createElement(Markdown, { remarkPlugins: [remarkGfm], rehypePlugins: [[rehypeHighlight, { detect: false, plainText: ["svg", "mermaid"] }]], urlTransform, components: { pre: Pre, img: Img, ...components } }, text));

// The image source reaches Img as written (Img decides); every other URL gets the default sanitising.
const urlTransform: UrlTransform = (url, key, node) => (node.tagName === "img" && key === "src" ? url : defaultUrlTransform(url));

const MERMAID_MAX = 50_000;
const svgUri = (svg: string) => "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
// An <img> shows an SVG only with the SVG namespace on the root element.
const withNs = (svg: string) => svg.replace(/<svg(?=[\s>])([^>]*)>/i, (all, attrs: string) => (/\sxmlns\s*=/.test(attrs) ? all : `<svg xmlns="http://www.w3.org/2000/svg"${attrs}>`));

type Hast = { type: string; tagName?: string; value?: string; properties?: { className?: unknown }; children?: Hast[] };
// Highlighting nests spans inside <code>, so the source text is gathered recursively.
const textOf = (n: Hast): string => n.value ?? (n.children ?? []).map(textOf).join("");
export function block(node: Hast | undefined): { lang: string; code: string } | null {
  const c = node?.children?.[0];
  if (c?.tagName !== "code") return null;
  const cls = Array.isArray(c.properties?.className) ? (c.properties.className as unknown[]).map(String).find((x) => x.startsWith("language-")) : undefined;
  return { lang: cls ? cls.slice(9).toLowerCase() : "", code: textOf(c).replace(/\n$/, "") };
}

function CodeBlock({ code, children }: { code: string; children?: ReactNode }) {
  const [note, setNote] = useState("");
  const copy = () => copyText(code).then((ok) => { setNote(ok ? "복사됨" : "실패"); setTimeout(() => setNote(""), 2000); });
  return createElement("div", { className: "code" }, createElement("pre", null, children),
    createElement("button", { type: "button", className: "code-copy", "aria-label": "코드 복사", onClick: copy }, note || "복사"));
}

function Pre({ node, children, ...rest }: { node?: Hast; children?: ReactNode }) {
  const b = block(node);
  const plain = b ? createElement(CodeBlock, { code: b.code }, children) : createElement("pre", rest, children);
  // Only a closed <svg>: a streaming answer would otherwise flip between code and a broken image on every token.
  if (b?.lang === "svg" && isSvg(b.code)) return svgVisual(withNs(b.code), plain);
  if (b?.lang === "mermaid" && b.code.trim() && b.code.length <= MERMAID_MAX) return createElement(Mermaid, { code: b.code, fallback: plain });
  if (b?.lang === "html" && htmlFits(b.code)) return createElement(Html, { code: b.code, fallback: plain });
  return plain;
}

const svgVisual = (svg: string, code: ReactNode, inline = false) =>
  createElement(Visual, { label: "SVG 그림", inline, code, save: { name: "image.svg", text: svg, type: "image/svg+xml" } }, createElement(Picture, { svg, alt: "SVG 그림", cls: "diagram svg", fallback: code }));

function Picture({ svg, alt, cls = "diagram", fallback }: { svg: string; alt: string; cls?: string; fallback: ReactNode }) {
  const [bad, setBad] = useState(false);
  useEffect(() => setBad(false), [svg]);
  if (bad) return fallback;
  // Mermaid sizes its svg this way. The root tag is cut out first: one pattern tried at every "<svg" takes quadratic time.
  const max = /\bstyle="[^"]*max-width:\s*([\d.]+)px/i.exec(/<svg[^>]*>/i.exec(svg)?.[0] ?? "")?.[1];
  return createElement("img", { className: cls, alt, src: svgUri(svg), style: max ? { width: "100%", maxWidth: `${max}px` } : undefined, onError: () => setBad(true) });
}

type Save = { name: string; href?: string; text?: string; type?: string };
function save({ name, href, text, type }: Save) {
  const a = document.createElement("a");
  a.href = href ?? URL.createObjectURL(new Blob([text ?? ""], { type }));
  a.download = name; a.click();
  if (!href) setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// The tool row over every visual element: code or picture, a large view (native <dialog>: Esc closes, focus goes back), download.
// Images sit inside a paragraph, so theirs is built from phrasing elements (span, code).
function Visual({ label, code, save: file, inline = false, children }: { label: string; code: ReactNode; save?: Save; inline?: boolean; children?: ReactNode }) {
  const [src, setSrc] = useState(false), [big, setBig] = useState(false);
  const opener = useRef<HTMLButtonElement>(null), dlg = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = dlg.current; if (big && d && !d.open) d.showModal(); }, [big]);
  // preventDefault: an image inside a link must not follow the link when a tool button is pressed.
  const btn = (text: string, name: string, act: () => void, ref?: typeof opener) =>
    createElement("button", { type: "button", className: "sm", "aria-label": `${label} ${name}`, onClick: (e: { preventDefault(): void }) => { e.preventDefault(); act(); }, ref }, text);
  return createElement(inline ? "span" : "div", { className: "visual" },
    createElement("span", { className: "visual-bar", role: "toolbar", "aria-label": label },
      btn(src ? "그림 보기" : "코드 보기", src ? "그림 보기" : "코드 보기", () => setSrc(!src)),
      btn("크게 보기", "크게 보기", () => setBig(true), opener),
      file && btn("내려받기", "내려받기", () => save(file))),
    src ? code : children,
    big && createPortal(createElement("dialog", { ref: dlg, className: "wiki-dialog visual-big", "aria-label": label, onClose: () => { setBig(false); opener.current?.focus(); } },
      createElement("header", null, createElement("h3", null, label), createElement("button", { type: "button", onClick: () => dlg.current?.close() }, "닫기")),
      createElement("div", { className: "visual-big-body" }, children)), document.body));
}

function Img({ src = "", alt = "" }: { src?: string; alt?: string }) {
  const files = useContext(Files);
  const kind = imageKind(src), file = filePath(src);
  // A data: address is shown by its type and size only: the rest can be megabytes of base64.
  const s = src.trim(), c = s.indexOf(",");
  const shown = file ?? (/^data:/i.test(s) ? `${s.slice(0, c < 0 ? 64 : Math.min(c, 64))},… (${Math.round(s.length * 3 / 4 / 1024)} KB)` : src);
  const label = alt ? `이미지: ${alt}` : "이미지";
  const code = createElement("code", null, shown);
  if (kind === "data") return createElement(Visual, { label, inline: true, code, save: { name: `image.${/^data:image\/(\w+)/i.exec(src)![1]!.toLowerCase()}`, href: src } }, createElement("img", { className: "picture", alt, src }));
  if (kind === "svg") { const svg = svgOfData(src); if (svg && isSvg(svg)) return svgVisual(withNs(svg), code, true); }
  // A path that is remote or holds a NUL once decoded is never requested.
  if (kind === "file" && files) return file ? createElement(FileImg, { path: file, url: files(file), alt, label, code }) : createElement("span", { className: "img-error" }, `이미지를 불러올 수 없습니다: ${src}`);
  const text = `${label} (${shown})`;
  // Its own target: the wiki viewer's link rule (components.a) does not reach a link made here.
  return kind === "link" ? createElement("a", { href: src, target: "_blank", rel: "noopener noreferrer" }, text) : createElement("span", null, text);
}

function FileImg({ path, url, alt, label, code }: { path: string; url: string; alt: string; label: string; code: ReactNode }) {
  const [bad, setBad] = useState(false);
  useEffect(() => setBad(false), [url]);
  if (bad) return createElement("span", { className: "img-error" }, `이미지를 불러올 수 없습니다: ${path}`);
  return createElement(Visual, { label, inline: true, code, save: { name: fileName(path), href: url } }, createElement("img", { className: "picture", alt, src: url, onError: () => setBad(true) }));
}

// The frame gets the page's colours; a document with links that would navigate the frame itself stays code.
function frameDoc(code: string): string | null {
  const css = getComputedStyle(document.documentElement), v = (n: string) => css.getPropertyValue(n).trim().replace(/[^#\w(),.% -]/g, "");
  const doc = htmlDoc(code, { fg: v("--text"), bg: v("--bg"), light: currentTheme() === "light" });
  return selfLinks(new DOMParser().parseFromString(doc, "text/html")) ? null : doc;
}

// Like Mermaid: drawn once the text settles (answers stream in), code before that and on the server render.
function Html({ code, fallback }: { code: string; fallback: ReactNode }) {
  const [doc, setDoc] = useState<string | null>(null);
  useEffect(() => { const t = setTimeout(() => setDoc(frameDoc(code)), 300); return () => clearTimeout(t); }, [code]);
  return doc ? createElement(Visual, { label: "HTML 문서", code: fallback, save: { name: "document.html", text: doc, type: "text/html" } }, createElement("iframe", frameProps(doc))) : fallback;
}

let mermaid: Promise<typeof import("mermaid").default> | undefined;
let seq = 0;
async function renderMermaid(code: string): Promise<string> {
  // shortcut: theme is read at first use only; reload after switching.
  mermaid ??= import("mermaid").then((m) => {
    const light = currentTheme() === "light";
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
  return svg ? createElement(Visual, { label: "Mermaid 다이어그램", code: fallback, save: { name: "diagram.svg", text: svg, type: "image/svg+xml" } }, createElement(Picture, { svg, alt: "Mermaid 다이어그램", fallback })) : fallback;
}
