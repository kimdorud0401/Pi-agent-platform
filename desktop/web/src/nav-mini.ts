// Collapsed left menu (icon rail) is kept in localStorage; expanded is the default. Defaults resolve inside the functions so importing needs no DOM.
export function loadNavMini(s?: Pick<Storage, "getItem">): boolean {
  try { return (s ?? localStorage).getItem("navMini") === "1"; } catch { return false; }
}
export function saveNavMini(on: boolean, s?: Pick<Storage, "setItem" | "removeItem">): void {
  try { const st = s ?? localStorage; if (on) st.setItem("navMini", "1"); else st.removeItem("navMini"); } catch { /* not kept */ }
}
