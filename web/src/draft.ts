// Unsent text survives a reload (sessionStorage, per session). Storage can be missing or throw: then nothing is kept.
const k = (key: string) => `draft:${key}`;
export function loadDraft(key: string, s: Pick<Storage, "getItem"> = sessionStorage): string {
  try { return s.getItem(k(key)) ?? ""; } catch { return ""; }
}
export function saveDraft(key: string, text: string, s: Pick<Storage, "setItem" | "removeItem"> = sessionStorage): void {
  try { if (text) s.setItem(k(key), text); else s.removeItem(k(key)); } catch { /* not kept */ }
}
