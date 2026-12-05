import type { Cmd } from "./composer.ts";

export const SLASH_ID = "slash-menu";
// Listbox above the composer; focus stays in the textarea (its aria-activedescendant points at the active option).
export function SlashMenu({ matches, active, onPick }: { matches: Cmd[]; active: number; onPick: (c: Cmd) => void }) {
  return (
    <ul className="slash-menu" id={SLASH_ID} role="listbox" aria-label="명령 목록">
      {matches.map((c, i) => (
        <li key={c.name} id={`${SLASH_ID}-${i}`} role="option" aria-selected={i === active} className={i === active ? "on" : ""}
          onMouseDown={(e) => { e.preventDefault(); onPick(c); }}>
          <b>/{c.name}</b>{c.description && <span>{c.description}</span>}
        </li>
      ))}
    </ul>
  );
}
