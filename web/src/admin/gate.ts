// Same rule as runtimeAtLeast15 on the server: leading "major.minor"; a name without digits (custom folder) counts as supported; "1" is 1.0.
export const PI15 = "이 기능은 Pi 1.5 이상 프로파일에서만 쓸 수 있습니다";
export function atLeast15(v: string): boolean {
  if (typeof v !== "string" || v === "") return false;
  const m = /^(\d+)(?:\.(\d+))?/.exec(v);
  if (!m) return true;
  const major = Number(m[1]);
  return major > 1 || (major === 1 && Number(m[2] ?? 0) >= 5);
}
// E5-1 (Pi 1.5.2): a SYSTEM.md replaces Pi's default prompt text but the skills list, AGENTS.md files and cwd stay. MCP notes under replace: re-check in P7.
export const REPLACE_DROPS_SKILLS = false;
/** Whether a profile's library save button (skills, extensions) is locked: until both reads succeeded (the empty start would detach
 *  everything), while a save runs, below Pi 1.5 unless the list is emptied, and (extensions) when nothing changed. Skills pass
 *  needDirty=false: saving unchanged copies the library's skills into the profile again (recovers a hand-deleted agent/skills folder). */
export const saveLocked = (x: { loaded: boolean; dirty: boolean; saving: boolean; pi15: boolean; count: number }, needDirty = true) => !x.loaded || (needDirty && !x.dirty) || x.saving || (!x.pi15 && x.count > 0);
