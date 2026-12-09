// Pure rules for the visual elements in an answer (images, ```html blocks); md.ts draws them.

export const DATA_MAX = 2 * 1024 * 1024, HTML_MAX = 256 * 1024;

// data: an allowed raster data: URI; svg: a data:image/svg+xml URI (drawn like a ```svg block);
// link: http(s), never loaded; file: a session file path; none: anything else (other schemes, UNC or protocol-relative paths, empty).
export type ImageKind = "data" | "svg" | "link" | "file" | "none";
export function imageKind(src: string): ImageKind {
  const s = src.trim();
  if (/^data:/i.test(s)) {
    if (/^data:image\/svg\+xml[;,]/i.test(s)) return "svg";
    const m = /^data:image\/(?:png|jpeg|gif|webp);base64,([a-z0-9+/=]*)$/i.exec(s);
    return m && (m[1]!.length * 3) / 4 <= DATA_MAX ? "data" : "none";
  }
  if (/^https?:/i.test(s)) return "link";
  // "//host/x" and "\\host\x" would reach another machine (a UNC read on Windows); "C:/x" is a drive path, not a scheme.
  if (!s || /^[\\/]{2}/.test(s) || (/^[a-z][a-z\d+.-]*:/i.test(s) && !/^[a-z]:[\\/]/i.test(s))) return "none";
  return "file";
}

export const fileName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

// The <img> src from react-markdown is URI-normalised (non-ASCII percent-encoded); the server wants the path as written.
export const pathOf = (src: string) => { try { return decodeURIComponent(src); } catch { return src; } };

export const HTML_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:";
export const FRAME_SANDBOX = "allow-popups allow-popups-to-escape-sandbox";

// Text-level, so no parser difference can undo it: an element needs a literal "<base" (etc.) and an attribute its literal name.
// <base> (target/href), <meta> (refresh, CSP) and <link> (prefetch) become <wbr>: void and invisible, so a usual <head> leaves no text behind.
// target and srcdoc (frame navigation, nested documents) get their last letter as a character reference: not decoded in attribute names,
// decoded in text and attribute values, so words like "target" still read the same.
export const neutralize = (html: string) =>
  html.replace(/<(?:base|meta|link)(?=[\t\n\f\r />])/gi, "<wbr").replace(/target|srcdoc/gi, (m) => m.slice(0, -1) + `&#${m.charCodeAt(5)};`);

// The page's CSP and <base target> come before any model content.
export const htmlDoc = (code: string, c: { fg: string; bg: string; light: boolean }) =>
  `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${HTML_CSP}"><meta http-equiv="x-dns-prefetch-control" content="off"><base target="_blank">` +
  `<style>:root{color-scheme:${c.light ? "light" : "dark"};color:${c.fg};background:${c.bg};font-family:system-ui,sans-serif}</style></head><body>${neutralize(code)}</body></html>`;

export const htmlFits = (code: string) => code.trim() !== "" && code.length <= HTML_MAX;

// No allow-scripts, allow-forms, allow-top-navigation or allow-same-origin: the height is fixed (CSS) because it cannot be measured from outside.
export const frameProps = (doc: string) => ({ sandbox: FRAME_SANDBOX, srcDoc: doc, title: "HTML 문서", referrerPolicy: "no-referrer" as const, className: "html-frame" });

// SVG and MathML links ignore <base target> and navigate the frame itself, so a document with one stays code.
type El = { namespaceURI: string | null; localName: string; hasAttribute(n: string): boolean };
export const selfLinks = (d: { querySelectorAll(s: string): Iterable<El> }) =>
  [...d.querySelectorAll("*")].some((e) => e.namespaceURI !== "http://www.w3.org/1999/xhtml" && (e.localName === "a" || (e.namespaceURI === "http://www.w3.org/1998/Math/MathML" && e.hasAttribute("href"))));

export const svgOfData = (src: string): string | null => {
  const i = src.indexOf(",");
  try {
    if (/;base64$/i.test(src.slice(0, i))) return new TextDecoder().decode(Uint8Array.from(atob(src.slice(i + 1)), (ch) => ch.charCodeAt(0)));
    return decodeURIComponent(src.slice(i + 1));
  } catch { return null; }
};

const b64 = (b: Uint8Array) => { let s = ""; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };
export const toDataUrl = async (blob: Blob) => `data:${blob.type};base64,${b64(new Uint8Array(await blob.arrayBuffer()))}`;
