import { TOOL, headline, parseSpec, resultOf } from "./confirm-card.ts";
import type { CardLine } from "./confirm-card.ts";

// err: a failed tool's message (from history, or the live tool_end event). card: a confirmation card (text is its headline); see confirm-card.ts
export type Line = { role: "user" | "assistant" | "tool" | "card"; text: string; cmd?: string; err?: string; at?: number; usage?: { input: number; output: number }; card?: CardLine };

// Strings must match src/agent-server/session-runner.ts (the message guide and the lot summary prepended to each prompt).
const HEADS = ["[메시지 지침]\n", "[lot 현황 요약]\n"], REQUEST_MARK = "\n\n[요청]\n";
const stripHead = (t: string) => {
  const i = HEADS.some((h) => t.startsWith(h)) ? t.indexOf(REQUEST_MARK) : -1;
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

// Inverse of attachNote: the text a user typed and the file names it listed. Text without our note comes back whole.
export function splitAttach(t: string): { message: string; files: string[] } {
  const m = /\n\n첨부: ([^\n]*)$/.exec(t);
  return m ? { message: t.slice(0, m.index), files: m[1]!.split(", ") } : { message: t, files: [] };
}

// What a tool call ran, as one string: the shell command itself, or the arguments as JSON.
export function toolCmd(args: unknown): string | undefined {
  if (args === undefined || args === null) return undefined;
  if (typeof args === "string") return args || undefined; // a replayed call whose arguments were over the cap arrive as cut JSON text
  const c = (args as { command?: unknown }).command;
  if (typeof c === "string") return c;
  const j = JSON.stringify(args);
  return j === "{}" ? undefined : j;
}

// A tool result's text parts (Pi puts a thrown error's message there); errOf cuts them for the screen, a card's result is read whole.
const ERR_MAX = 2000;
const textOf = (content: unknown): string => (Array.isArray(content) ? content.map((p) => (p?.type === "text" && typeof p.text === "string" ? p.text : "")).join("\n").trim() : "");
const errOf = (content: unknown): string => {
  const t = textOf(content);
  return t.length > ERR_MAX ? `${t.slice(0, ERR_MAX)}…` : t;
};

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
// Pi message fields read defensively (unconfirmed against real Pi): timestamp in ms, assistant usage { input, output, cacheRead, cacheWrite }.
const stampOf = (r: { timestamp?: unknown }) => (num(r.timestamp) ? { at: r.timestamp } : {});
const tokensOf = (u: unknown): { input: number; output: number } | undefined => {
  const x = u as { input?: unknown; output?: unknown; cacheRead?: unknown; cacheWrite?: unknown } | null;
  if (!x || !num(x.input) || !num(x.output)) return undefined;
  return { input: x.input + (num(x.cacheRead) ? x.cacheRead : 0) + (num(x.cacheWrite) ? x.cacheWrite : 0), output: x.output };
};

// Pi history items: content is a string (fake Pi) or parts [{type:"text"|"thinking"|"toolCall"...}] (real Pi). Unknown items are skipped.
export function toChat(history: unknown[]): Line[] {
  const out: Line[] = [];
  let sum: { input: number; output: number } | undefined, answer = -1; // this turn's tokens, and its last answer line (where they are shown)
  const cards = new Map<string, number>(); // an ask_user call's id -> its card line, so its result closes it
  const calls = new Map<string, number>(); // a tool call's id -> its line, so its result marks it done or failed
  const marked = new Set<string>(); // calls whose line has its state
  const flush = () => { if (sum && answer >= 0) out[answer] = { ...out[answer]!, usage: sum }; sum = undefined; answer = -1; };
  for (const m of history) {
    const r = m as { role?: unknown; content?: unknown; stopReason?: unknown; isError?: unknown; toolName?: unknown; toolCallId?: unknown; timestamp?: unknown; usage?: unknown } | null;
    if (!r) continue;
    if (r.role === "user") flush();
    const u = r.role === "assistant" ? tokensOf(r.usage) : undefined;
    if (u) sum = { input: (sum?.input ?? 0) + u.input, output: (sum?.output ?? 0) + u.output };
    if (r.role === "compactionSummary") { out.push({ role: "assistant", text: "(이전 대화 요약됨)" }); continue; }
    if (r.role === "toolResult") {
      const cid = r.toolCallId, ci = typeof cid === "string" ? cards.get(cid) : undefined;
      if (ci !== undefined) {
        const res = resultOf(textOf(r.content), r.isError === true); // whole: two long typed answers pass the screen's 2,000 characters
        // neither an outcome nor "cancelled" (a refused call): no card, the failure line instead
        if (res) out[ci] = { ...out[ci]!, card: { ...out[ci]!.card!, result: res } };
        else if (r.isError === true) { const err = errOf(r.content); out[ci] = { role: "tool", text: `${TOOL} 실패`, ...(err ? { err } : {}) }; }
        cards.delete(cid as string);
        continue;
      }
      const failed = r.isError === true, err = failed ? errOf(r.content) : "";
      const id = typeof r.toolCallId === "string" ? r.toolCallId : undefined, i = id === undefined ? undefined : calls.get(id);
      if (id !== undefined && marked.has(id)) continue; // a second result of one call: its line already has its state
      if (i !== undefined) { marked.add(id!); out[i] = { ...out[i]!, text: `${out[i]!.text} ${failed ? "실패" : "완료"}`, ...(err ? { err } : {}) }; }
      else if (failed) out.push({ role: "tool", text: `${typeof r.toolName === "string" ? r.toolName : "도구"} 실패`, ...(err ? { err } : {}) });
      continue;
    }
    if (r.role !== "user" && r.role !== "assistant") continue;
    const role = r.role;
    const add = (text: string) => {
      if (!text) return;
      if (role === "assistant") answer = out.length;
      out.push({ role, text: role === "user" ? showAttach(stripHead(text)) : text, ...stampOf(r) });
    };
    if (typeof r.content === "string") add(r.content);
    else if (Array.isArray(r.content)) {
      let text = "";
      for (const p of r.content as Array<{ type?: string; text?: unknown; name?: unknown; id?: unknown; arguments?: unknown }>) {
        if (p?.type === "text" && typeof p.text === "string") text += p.text;
        else if (p?.type === "toolCall" && typeof p.name === "string") {
          add(text); text = "";
          const spec = p.name === TOOL ? parseSpec(p.arguments) : undefined;
          if (spec) { // a card, redrawn from the call and its result; a call that does not fit stays a tool line
            const id = typeof p.id === "string" ? p.id : "";
            if (id) cards.set(id, out.length);
            out.push({ role: "card", text: headline(spec), card: { id, spec } });
            continue;
          }
          const cmd = toolCmd(p.arguments);
          if (typeof p.id === "string") { calls.set(p.id, out.length); marked.delete(p.id); } // a provider may reuse an id in a later call
          out.push({ role: "tool", text: p.name, ...(cmd === undefined ? {} : { cmd }) });
        }
      }
      add(text);
    }
    if (role === "assistant" && (r.stopReason === "error" || r.stopReason === "aborted"))
      out.push({ role: "assistant", text: r.stopReason === "error" ? "(응답 실패)" : "(중단됨)" });
  }
  flush();
  return out;
}
