// A wiki page as the viewer shows it: the page header ("---", key: value lines, "---") taken off, its description as one paragraph
// under the first heading (at the top when there is none). Same reading as src/shared/wiki-head.ts; the web imports nothing from src/shared.
export function wikiView(text: string): string {
  const t = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const m = /^---[ \t]*\r?\n((?:.*\r?\n)*?)---[ \t]*(?:\r?\n|$)/.exec(t);
  if (!m) return t;
  const body = t.slice(m[0].length);
  const d = /^description:[ \t]*(.*?)\s*$/m.exec(m[1])?.[1].replace(/^(["'])(.*)\1$/, "$2");
  if (!d) return body;
  const h = /^# .*$/m.exec(body);
  if (!h) return `${d}\n\n${body}`;
  const at = h.index + h[0].length;
  return `${body.slice(0, at)}\n\n${d}\n\n${body.slice(at).replace(/^\r?\n/, "")}`;
}
