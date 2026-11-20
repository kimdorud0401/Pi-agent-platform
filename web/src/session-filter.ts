// 세션 이름 검색: 이름·lot·ID에 검색어가 소문자로 부분 일치하는 세션만 남긴다 (AllSessions와 같은 식).
export function matchSession<T extends { id: string; name?: string; lot?: string; workspace?: string }>(list: T[], q: string): T[] {
  const needle = q.trim().toLowerCase();
  return needle ? list.filter((s) => [s.name, s.lot, s.id, s.workspace].some((x) => x?.toLowerCase().includes(needle))) : list;
}
