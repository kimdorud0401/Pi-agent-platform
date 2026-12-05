// Enter sends, Shift+Enter adds a newline, and Enter that confirms an IME composition (e.g. Korean) never sends.
export type ComposerKey = { key: string; shiftKey: boolean; isComposing?: boolean; keyCode?: number };
export const sendsOnKey = (e: ComposerKey) => e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229;

export type Cmd = { name: string; description: string; kind: "prompt" | "skill" };
// "/" menu: only while the input is one slash-word; prefix matches first, else substring, at most 8.
export function slashMatches(input: string, cmds: Cmd[]): Cmd[] {
  if (!input.startsWith("/") || /\s/.test(input)) return [];
  const q = input.slice(1).toLowerCase();
  const pre = cmds.filter((c) => c.name.toLowerCase().startsWith(q));
  return (pre.length ? pre : cmds.filter((c) => c.name.toLowerCase().includes(q))).slice(0, 8);
}
