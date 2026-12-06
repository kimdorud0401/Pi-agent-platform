export type SessionGroup = { id: string; name: string; workspace?: string };

// 세션 묶음 view of one user's sessions: ungrouped first, then the groups by name. A session whose group id is not in the list
// (the group was deleted) is ungrouped. An empty group shows, except while searching (the list is then the search result).
export function groupSessions<T extends { group?: string }>(sessions: T[], groups: SessionGroup[], searching: boolean): { loose: T[]; groups: { group: SessionGroup; sessions: T[] }[] } {
  const by = new Map(groups.map((g) => [g.id, { group: g, sessions: [] as T[] }]));
  const loose: T[] = [];
  for (const s of sessions) {
    const g = s.group !== undefined ? by.get(s.group) : undefined;
    if (g) g.sessions.push(s); else loose.push(s);
  }
  const sorted = [...by.values()].sort((a, b) => a.group.name.localeCompare(b.group.name) || a.group.id.localeCompare(b.group.id));
  return { loose, groups: searching ? sorted.filter((g) => g.sessions.length) : sorted };
}

// A child session (parent set) right under its parent, in the order given. Only a session whose parent is in this same list and is not a child itself
// nests; anything else (parent missing, in another group, a loop) stays an ordinary entry, so nothing disappears.
export function nestChildren<T extends { id: string; parent?: string }>(list: T[]): { s: T; child: boolean }[] {
  const ids = new Set(list.map((s) => s.id));
  const roots = new Set(list.filter((s) => !s.parent || !ids.has(s.parent)).map((s) => s.id));
  const isChild = (s: T) => s.parent !== undefined && roots.has(s.parent) && !roots.has(s.id);
  return list.filter((s) => !isChild(s)).flatMap((s) => [{ s, child: false }, ...list.filter((c) => isChild(c) && c.parent === s.id).map((c) => ({ s: c, child: true }))]);
}
