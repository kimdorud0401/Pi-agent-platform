import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import type { ListItem, Nodes, Root } from "mdast";
import { fileName, htmlFits, isSvg } from "./visual.ts";

// The same parser react-markdown runs (remark-parse + GFM), used without rendering.
const parser = unified().use(remarkParse).use(remarkGfm);
// Reference links and images ([a][r], ![a][r] with "[r]: url") become plain ones, as the screen draws them; the first definition wins.
export const mdTree = (text: string): Root => {
  const tree = parser.parse(text), urls = new Map<string, string>();
  const each = (n: Nodes, f: (n: Nodes) => void) => { f(n); if ("children" in n) (n.children as Nodes[]).forEach((c) => each(c, f)); };
  each(tree, (n) => { if (n.type === "definition" && !urls.has(n.identifier)) urls.set(n.identifier, n.url); });
  each(tree, (n) => { if ((n.type === "linkReference" || n.type === "imageReference") && urls.has(n.identifier)) Object.assign(n, { type: n.type === "linkReference" ? "link" : "image", url: urls.get(n.identifier) }); });
  return tree;
};

const VISUAL: Record<string, string> = { mermaid: "[Mermaid 다이어그램]", svg: "[SVG 그림]", html: "[HTML 문서]" };

const kids = (n: Nodes): string => ("children" in n ? (n.children as Nodes[]).map(inline).join("") : "");
function inline(n: Nodes): string {
  switch (n.type) {
    case "text": case "inlineCode": case "html": return n.value;
    case "break": return "\n";
    case "image": { const name = n.alt || (/^\s*data:/i.test(n.url) ? "" : fileName(n.url)); return name ? `[이미지: ${name}]` : "[이미지]"; } // a data: address has no name
    // An autolink (a@b.co, www.x.example) keeps the text as written, without the mailto: or http:// the parser added.
    case "link": { const t = kids(n); return !t ? n.url : t === n.url || t === n.url.replace(/^(?:mailto:|http:\/\/)/, "") ? t : `${t} (${n.url})`; }
    case "footnoteReference": return `[${n.label ?? n.identifier}]`;
    default: return kids(n);
  }
}

function item(it: ListItem, mark: string): string {
  const body = (it.checked == null ? "" : it.checked ? "[x] " : "[ ] ") + it.children.map(block).filter(Boolean).join(it.spread ? "\n\n" : "\n");
  return mark + body.split("\n").map((l, i) => (i && l ? " ".repeat(mark.length) + l : l)).join("\n");
}

function block(n: Nodes): string {
  switch (n.type) {
    case "code": { // a block the screen would not draw (not an <svg>, over the limit) stays code
      const lang = (n.lang ?? "").toLowerCase();
      return (lang === "svg" && !isSvg(n.value)) || (lang === "html" && !htmlFits(n.value)) ? n.value : VISUAL[lang] ?? n.value;
    }
    case "blockquote": return blocks(n.children);
    case "list": return n.children.map((it, i) => item(it, n.ordered ? `${(n.start ?? 1) + i}. ` : "- ")).join(n.spread ? "\n\n" : "\n");
    case "table": return n.children.map((r) => r.children.map(kids).join("\t")).join("\n");
    case "footnoteDefinition": return `[${n.label ?? n.identifier}] ${blocks(n.children)}`;
    case "thematicBreak": case "definition": return "";
    default: return inline(n);
  }
}
const blocks = (l: Nodes[]) => l.map(block).filter(Boolean).join("\n\n");

// "글 복사": the answer as text without markdown marks (headings, emphasis, fences), links as "글 (주소)", table rows tab-separated.
export const plainText = (md: string) => blocks(mdTree(md).children);
