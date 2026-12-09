import type { Image, Nodes } from "mdast";
import type { Line } from "./history.ts";
import { mdTree } from "./plain-text.ts";
import { fileName, imageKind, toDataUrl } from "./visual.ts";

const NOTES = new Set(["(응답 실패)", "(중단됨)", "(이전 대화 요약됨)"]);

export const exportName = (s: { name?: string; lot?: string; id: string }) =>
  `${(s.name || s.lot || s.id).replace(/[\/:*?"<>|]/g, "_")}.md`;

export function toMarkdown(s: { name?: string; profile: string; lot?: string; id: string }, lines: Line[], now = new Date()): string {
  const out = [`# ${s.name || s.lot || s.id}`, "", `- 프로파일: ${s.profile}`, ...(s.lot ? [`- lot: ${s.lot}`] : []), `- 내보낸 시각: ${now.toISOString()}`];
  for (const l of lines) {
    if (l.role === "tool") out.push("", `> 도구: ${(l.cmd ? `${l.text.split(" ")[0]} ${l.cmd}` : l.text).replace(/\s*\n\s*/g, " ")}`);
    else if (l.role === "assistant" && NOTES.has(l.text)) out.push("", `*${l.text.slice(1, -1)}*`);
    else out.push("", l.role === "user" ? "## 사용자" : "## 에이전트", "", l.text);
  }
  return out.join("\n") + "\n";
}

export const EXPORT_IMAGES_MAX = 20 * 1024 * 1024;
const IMAGE_TYPE = /^image\/(?:png|jpeg|gif|webp|svg\+xml)$/;

// Session file images in the answers become data: images, in order, up to `max` bytes in all; the rest (too much, unreadable) "이미지: <파일 이름>".
export async function withImages(lines: Line[], load: (path: string) => Promise<Blob | null>, max = EXPORT_IMAGES_MAX): Promise<Line[]> {
  let left = max;
  const out: Line[] = [];
  for (const l of lines) {
    const found: Image[] = [];
    const walk = (n: Nodes) => { if (n.type === "image" && imageKind(n.url) === "file") found.push(n); else if ("children" in n) (n.children as Nodes[]).forEach(walk); };
    if (l.role === "assistant") walk(mdTree(l.text));
    const parts: [number, number, string][] = [];
    for (const n of found) {
      const blob = await load(n.url).catch(() => null);
      const ok = blob && IMAGE_TYPE.test(blob.type) && blob.size <= left;
      if (ok) left -= blob.size;
      parts.push([n.position!.start.offset!, n.position!.end.offset!, ok ? `![${(n.alt ?? "").replace(/[\[\]]/g, "\$&")}](${await toDataUrl(blob)})` : `이미지: ${fileName(n.url)}`]);
    }
    let text = l.text;
    for (const [a, b, s] of parts.reverse()) text = text.slice(0, a) + s + text.slice(b);
    out.push(found.length ? { ...l, text } : l);
  }
  return out;
}
