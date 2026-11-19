// Resolves a link found in wiki page `current` ("issues/a.md") to a page path inside the same wiki, or null
// for anything else (external, absolute, anchor-only, escaping the root, not .md).
export function resolveWikiLink(current: string, href: string): string | null {
  const h = href.split(/[#?]/)[0];
  if (!h || h.startsWith("/") || h.includes("\\") || /^[a-z][a-z0-9+.-]*:/i.test(h)) return null;
  let rel: string;
  try { rel = decodeURIComponent(h); } catch { return null; }
  const out = current.split("/").slice(0, -1);
  for (const s of rel.split("/")) {
    if (s === "..") { if (!out.pop()) return null; } else if (s && s !== ".") out.push(s);
  }
  const p = out.join("/");
  return p.endsWith(".md") ? p : null;
}

// The page opened first: index.md, else overview.md, else the first one; log.md (service record) never counts.
export const firstPage = (all: string[]): string | undefined => {
  const paths = all.filter((p) => p !== "log.md");
  return ["index.md", "overview.md"].find((p) => paths.includes(p)) ?? paths[0];
};
