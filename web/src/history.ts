export type Line = { role: "user" | "assistant" | "tool"; text: string };

// Strings must match src/agent-server/session-runner.ts (the lot summary prepended to each prompt).
const SUMMARY_HEAD = "[lot 현황 요약]\n", REQUEST_MARK = "\n\n[요청]\n";
const stripSummary = (t: string) => {
  const i = t.startsWith(SUMMARY_HEAD) ? t.indexOf(REQUEST_MARK) : -1;
  return i < 0 ? t : t.slice(i + REQUEST_MARK.length);
};

// The gateway appends ATTACH_MARK (src/shared/names.ts) and one absolute path per line; shown as file names only.
const ATTACH_MARK = "\n\n[첨부 파일]\n";
export const attachNote = (names: string[]) => `\n\n첨부: ${names.join(", ")}`;
export function showAttach(t: string): string {
  const i = t.lastIndexOf(ATTACH_MARK);
  if (i < 0) return t;
  const paths = t.slice(i + ATTACH_MARK.length).split("\n");
  if (!paths.every((p) => /[\\/][^\\/]+$/.test(p))) return t; // not our block: leave the text alone
  return t.slice(0, i) + attachNote(paths.map((p) => p.slice(Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\")) + 1)));
}

// Pi history items: content is a string (fake Pi) or parts [{type:"text"|"thinking"|"toolCall"...}] (real Pi). Unknown items are skipped.
export function toChat(history: unknown[]): Line[] {
  const out: Line[] = [];
  for (const m of history) {
    const r = m as { role?: unknown; content?: unknown; stopReason?: unknown; isError?: unknown; toolName?: unknown } | null;
    if (!r) continue;
    if (r.role === "compactionSummary") { out.push({ role: "assistant", text: "(이전 대화 요약됨)" }); continue; }
    if (r.role === "toolResult") {
      if (r.isError === true) out.push({ role: "tool", text: `${typeof r.toolName === "string" ? r.toolName : "도구"} 실패` });
      continue;
    }
    if (r.role !== "user" && r.role !== "assistant") continue;
    const role = r.role;
    const add = (text: string) => { if (text) out.push({ role, text: role === "user" ? showAttach(stripSummary(text)) : text }); };
    if (typeof r.content === "string") add(r.content);
    else if (Array.isArray(r.content)) {
      let text = "";
      for (const p of r.content as Array<{ type?: string; text?: unknown; name?: unknown; arguments?: unknown }>) {
        if (p?.type === "text" && typeof p.text === "string") text += p.text;
        else if (p?.type === "toolCall" && typeof p.name === "string") {
          add(text); text = "";
          out.push({ role: "tool", text: p.arguments === undefined ? p.name : `${p.name} ${JSON.stringify(p.arguments)}` });
        }
      }
      add(text);
    }
    if (role === "assistant" && (r.stopReason === "error" || r.stopReason === "aborted"))
      out.push({ role: "assistant", text: r.stopReason === "error" ? "(응답 실패)" : "(중단됨)" });
  }
  return out;
}
