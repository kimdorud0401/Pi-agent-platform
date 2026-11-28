// The small header at the top of a wiki page ("---", key: value lines, "---"). Pages are written by an agent from untrusted logs,
// so this reads only plain `key: value` lines and no YAML; a header that never closes is no header.
export type PageHead = { type?: string; title?: string; description?: string };

const HEAD = /^---[ \t]*\r?\n((?:.*\r?\n)*?)---[ \t]*(?:\r?\n|$)/;
const KEYS = new Set(["type", "title", "description"]);

// body: the page without a leading BOM and without the header.
export function pageHead(text: string): { head: PageHead; body: string } {
  const t = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const m = HEAD.exec(t);
  if (!m) return { head: {}, body: t };
  const head: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z]+):[ \t]*(.*?)\s*$/.exec(line);
    if (!kv || !KEYS.has(kv[1])) continue;
    head[kv[1]] = kv[2].replace(/^(["'])(.*)\1$/, "$2");
  }
  return { head, body: t.slice(m[0].length) };
}

// The header's title, else the first "# " line after it, else the file name.
export function pageTitle(text: string, path: string): string {
  const { head, body } = pageHead(text);
  return head.title?.trim() || /^# +(.+?)\s*$/m.exec(body)?.[1] || path.split("/").pop()!.replace(/\.md$/, "");
}
