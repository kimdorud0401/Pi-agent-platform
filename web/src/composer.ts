// Enter sends, Shift+Enter adds a newline, and Enter that confirms an IME composition (e.g. Korean) never sends.
export type ComposerKey = { key: string; shiftKey: boolean; isComposing?: boolean; keyCode?: number };
export const sendsOnKey = (e: ComposerKey) => e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229;
