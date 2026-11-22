// Collapsed left menu (icon rail) is kept in localStorage; expanded is the default. Defaults resolve inside the functions so importing needs no DOM.
export function loadNavMini(s: Pick<Storage, "getItem"> = localStorage): boolean {
  try { return s.getItem("navMini") === "1"; } catch { return false; }
}
export function saveNavMini(on: boolean, s: Pick<Storage, "setItem" | "removeItem"> = localStorage): void {
  try { if (on) s.setItem("navMini", "1"); else s.removeItem("navMini"); } catch { /* not kept */ }
}
