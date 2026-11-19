import type { ReactNode } from "react";

// Shared admin page header: title, optional one-line description, optional actions on the right.
export function PageHeader({ title, desc, children }: { title: string; desc?: string; children?: ReactNode }) {
  return (
    <header className="page-head">
      <div className="page-title"><h2>{title}</h2>{desc && <p className="muted">{desc}</p>}</div>
      {children && <div className="page-actions">{children}</div>}
    </header>
  );
}
