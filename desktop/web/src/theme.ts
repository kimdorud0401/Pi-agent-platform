// Dark is the default; the user's pick is kept in localStorage. Defaults resolve inside the functions so importing needs no DOM.
export type Theme = "dark" | "light";
type El = { dataset: Record<string, string | undefined> };
// The default storage is read inside try: merely touching window.localStorage throws when site data is blocked.
export function loadTheme(s?: Pick<Storage, "getItem">): Theme {
  try { return (s ?? localStorage).getItem("theme") === "light" ? "light" : "dark"; } catch { return "dark"; }
}
export function saveTheme(t: Theme, s?: Pick<Storage, "setItem">): void {
  try { (s ?? localStorage).setItem("theme", t); } catch { /* not kept */ }
}
export function applyTheme(t: Theme, el: El = document.documentElement): void { el.dataset.theme = t; }
export function currentTheme(el: El = document.documentElement): Theme { return el.dataset.theme === "light" ? "light" : "dark"; }
