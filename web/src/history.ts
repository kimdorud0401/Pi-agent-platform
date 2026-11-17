export type Line = { role: "user" | "assistant" | "tool"; text: string };

// Pi history items: content is a string (fake Pi) or parts [{type:"text"|"thinking"|"toolCall"...}] (real Pi). Unknown items are skipped.
export function toChat(history: unknown[]): Line[] {
  const out: Line[] = [];
  for (const m of history) {
    const r = m as { role?: unknown; content?: unknown } | null;
    if (!r || (r.role !== "user" && r.role !== "assistant")) continue;
    if (typeof r.content === "string") { if (r.content) out.push({ role: r.role, text: r.content }); continue; }
    if (!Array.isArray(r.content)) continue;
    let text = "";
    const flush = () => { if (text) out.push({ role: r.role as "user" | "assistant", text }); text = ""; };
    for (const p of r.content as Array<{ type?: string; text?: unknown; name?: unknown; arguments?: unknown }>) {
      if (p?.type === "text" && typeof p.text === "string") text += p.text;
      else if (p?.type === "toolCall" && typeof p.name === "string") {
        flush();
        out.push({ role: "tool", text: p.arguments === undefined ? p.name : `${p.name} ${JSON.stringify(p.arguments)}` });
      }
    }
    flush();
  }
  return out;
}
