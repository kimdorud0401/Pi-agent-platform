// Unsent text survives a reload (sessionStorage, per session). Storage can be missing or throw: then nothing is kept.
const k = (key: string) => `draft:${key}`;
export function loadDraft(key: string, s?: Pick<Storage, "getItem">): string {
  try { return (s ?? sessionStorage).getItem(k(key)) ?? ""; } catch { return ""; }
}
export function saveDraft(key: string, text: string, s?: Pick<Storage, "setItem" | "removeItem">): void {
  try { const st = s ?? sessionStorage; if (text) st.setItem(k(key), text); else st.removeItem(k(key)); } catch { /* not kept */ }
}
