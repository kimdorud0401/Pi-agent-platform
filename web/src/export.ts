import type { Image, Nodes } from "mdast";
import type { Line } from "./history.ts";
import { collapsed, headline, kindLabel, oneLine } from "./confirm-card.ts";
import { mdTree } from "./plain-text.ts";
import { fileName, filePath, toDataUrl } from "./visual.ts";

const NOTES = new Set(["(응답 실패)", "(중단됨)", "(이전 대화 요약됨)"]);
// A card's text is the agent's plain text (the screen never renders it as Markdown): one line, Markdown's inline marks escaped, so
// an image, link, HTML or emphasis in it stays text in the exported file.
const plainMd = (s: string) => oneLine(s).replace(/[\\`*_[\]<>!&~|]/g, "\\$&");
// A card still waiting (a turn this screen follows but did not send) is written as waiting, not as cancelled.
const cardLines = (c: NonNullable<Line["card"]>) => (c.open ? [`${headline(c.spec)} — 답을 기다리는 중`] : collapsed(c.spec, c.result));

export const exportName = (s: { name?: string; lot?: string; id: string }) =>
  `${(s.name || s.lot || s.id).replace(/[\\/:*?"<>|]/g, "_")}.md`;

export function toMarkdown(s: { name?: string; profile: string; lot?: string; id: string }, lines: Line[], now = new Date()): string {
  const out = [`# ${s.name || s.lot || s.id}`, "", `- 프로파일: ${s.profile}`, ...(s.lot ? [`- lot: ${s.lot}`] : []), `- 내보낸 시각: ${now.toISOString()}`];
  for (const l of lines) {
    if (l.role === "tool") out.push("", `> 도구: ${(l.cmd ? `${l.text.split(" ")[0]} ${l.cmd}` : l.text).replace(/\s*\n\s*/g, " ")}`);
    else if (l.role === "card" && l.card) for (const t of cardLines(l.card)) out.push("", `> \\[${kindLabel(l.card.spec)}\\] ${plainMd(t)}`);
    else if (l.role === "assistant" && NOTES.has(l.text)) out.push("", `*${l.text.slice(1, -1)}*`);
    else out.push("", l.role === "user" ? "## 사용자" : "## 에이전트", "", l.text);
  }
  return out.join("\n") + "\n";
}

// The 내보내기 button: one export at a time (a press while one runs does nothing); `busy` drives the button.
export function oneAtATime(busy: (on: boolean) => void) {
  let on = false;
  return async (run: () => Promise<void>) => {
    if (on) return;
    on = true; busy(true);
    try { await run(); } finally { on = false; busy(false); }
  };
}

export const EXPORT_IMAGES_MAX = 20 * 1024 * 1024;
const IMAGE_TYPE = /^image\/(?:png|jpeg|gif|webp|svg\+xml)$/;
const NONE = Promise.resolve(null);

// Session file images in the answers become data: images, in order, up to `max` bytes in all; the rest (too much, unreadable) "이미지: <파일 이름>".
// Each path is loaded once (the same path the screen asks for, filePath) and every use counts; nothing is loaded once the budget is spent.
// shortcut: an image larger than what is left is still downloaded once (the gateway streams without a length); pass the budget to load if that matters.
export async function withImages(lines: Line[], load: (path: string) => Promise<Blob | null>, max = EXPORT_IMAGES_MAX): Promise<Line[]> {
  let left = max;
  const out: Line[] = [], loaded = new Map<string, Promise<Blob | null>>();
  for (const l of lines) {
    const found: [Image, string][] = [];
    const walk = (n: Nodes) => { const p = n.type === "image" && filePath(n.url); if (p) found.push([n as Image, p]); else if ("children" in n) (n.children as Nodes[]).forEach(walk); };
    if (l.role === "assistant") walk(mdTree(l.text));
    const parts: [number, number, string][] = [];
    for (const [n, p] of found) {
      if (left > 0 && !loaded.has(p)) loaded.set(p, load(p).catch(() => null));
      const blob = left > 0 ? await loaded.get(p)! : null;
      const ok = blob && IMAGE_TYPE.test(blob.type) && blob.size <= left;
      if (ok) left -= blob.size;
      else loaded.set(p, NONE); // the budget only shrinks: a refused image never fits later, so its Blob is not kept
      parts.push([n.position!.start.offset!, n.position!.end.offset!, ok ? `![${(n.alt ?? "").replace(/[\\[\]]/g, "\\$&")}](${await toDataUrl(blob)})` : `이미지: ${fileName(p)}`]);
    }
    let text = l.text;
    for (const [a, b, s] of parts.reverse()) text = text.slice(0, a) + s + text.slice(b);
    out.push(found.length ? { ...l, text } : l);
  }
  return out;
}
