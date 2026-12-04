import { useState } from "react";
import type { ReactNode } from "react";
import { Icon } from "./icons.tsx";
import { applyTheme, currentTheme, saveTheme } from "./theme.ts";

// Switches dark/light; the "themechange" event lets canvas consumers repaint.
export function ThemeToggle() {
  const [t, setT] = useState(currentTheme);
  const label = t === "dark" ? "밝은 테마로" : "어두운 테마로";
  const flip = () => { const n = t === "dark" ? "light" : "dark"; applyTheme(n); saveTheme(n); setT(n); window.dispatchEvent(new Event("themechange")); };
  return <button type="button" className="ghost icon theme-toggle" aria-label={label} title={label} onClick={flip}><Icon name={t === "dark" ? "sun" : "moon"} /></button>;
}

// Shared admin page header: title, optional one-line description, optional actions on the right.
export function PageHeader({ title, desc, children }: { title: string; desc?: string; children?: ReactNode }) {
  return (
    <header className="page-head">
      <div className="page-title"><h2>{title}</h2>{desc && <p className="muted">{desc}</p>}</div>
      {children && <div className="page-actions">{children}</div>}
    </header>
  );
}
