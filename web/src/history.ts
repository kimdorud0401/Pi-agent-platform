export type Line = { role: "user" | "assistant" | "tool"; text: string };

// Strings must match src/agent-server/session-runner.ts (the lot summary prepended to each prompt).
const SUMMARY_HEAD = "[lot 현황 요약]\n", REQUEST_MARK = "\n\n[요청]\n";
const stripSummary = (t: string) => {
  const i = t.startsWith(SUMMARY_HEAD) ? t.indexOf(REQUEST_MARK) : -1;
  return i < 0 ? t : t.slice(i + REQUEST_MARK.length);
};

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
    const add = (text: string) => { if (text) out.push({ role, text: role === "user" ? stripSummary(text) : text }); };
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
