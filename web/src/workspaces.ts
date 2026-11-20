import { joinUnder } from "./extra-paths.ts";

export type Group<T> = { path: string; name: string; sessions: T[] };

// Same folder = same path after \ -> /, no trailing /, and a drive-letter path compared lowercase.
const key = (p: string) => { const k = p.replace(/\\/g, "/").replace(/\/+$/, ""); return /^[A-Za-z]:/.test(k) ? k.toLowerCase() : k; };

export function groupByWorkspace<T extends { workspace?: string }>(list: T[]): { loose: T[]; groups: Group<T>[] } {
  const loose: T[] = [], by = new Map<string, Group<T>>();
  for (const s of list) {
    if (!s.workspace) { loose.push(s); continue; }
    const k = key(s.workspace), last = s.workspace.replace(/\\/g, "/").replace(/\/+$/, "").split("/").pop() ?? "";
    let g = by.get(k);
    if (!g) by.set(k, g = { path: s.workspace, name: last && !/^[A-Za-z]:$/.test(last) ? last : s.workspace, sessions: [] });
    g.sessions.push(s);
  }
  return { loose, groups: [...by.values()] };
}

// An empty sub path sends the root as given: joinUnder would turn "D:\\" into "D:" and "/" into "".
export const workspacePath = (root: string, sub: string): string | null => (sub.trim() ? joinUnder(root, sub.trim()) : root);
