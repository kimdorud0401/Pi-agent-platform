import type { Line } from "./history.ts";

const NOTES = new Set(["(응답 실패)", "(중단됨)", "(이전 대화 요약됨)"]);

export const exportName = (s: { name?: string; lot?: string; id: string }) =>
  `${(s.name || s.lot || s.id).replace(/[\\/:*?"<>|]/g, "_")}.md`;

export function toMarkdown(s: { name?: string; profile: string; lot?: string; id: string }, lines: Line[], now = new Date()): string {
  const out = [`# ${s.name || s.lot || s.id}`, "", `- 프로파일: ${s.profile}`, ...(s.lot ? [`- lot: ${s.lot}`] : []), `- 내보낸 시각: ${now.toISOString()}`];
  for (const l of lines) {
    if (l.role === "tool") out.push("", `> 도구: ${(l.cmd ? `${l.text.split(" ")[0]} ${l.cmd}` : l.text).replace(/\s*\n\s*/g, " ")}`);
    else if (l.role === "assistant" && NOTES.has(l.text)) out.push("", `*${l.text.slice(1, -1)}*`);
    else out.push("", l.role === "user" ? "## 사용자" : "## 에이전트", "", l.text);
  }
  return out.join("\n") + "\n";
}
