// Pure helpers for the library screens (wiki addresses and the admin registry form).
export type RawCategory = { name: string; source?: string; description?: string; wiki?: boolean; guide?: string; profiles?: string[]; wikiProfile?: string; wikiMaxConcurrent?: number };
export type Row = { name: string; source: string; description: string; wiki: boolean; guide: string; profiles: string; wikiProfile: string; wikiMaxConcurrent: string; fresh?: boolean; lot?: boolean }; // fresh: added in this form, so the name may still change; lot: the built-in row (identity, never the typed name)

export const LOT = "lot";
export const MAX_DESCRIPTION = 200, MAX_GUIDE = 4000, MAX_CATEGORIES = 50;

const enc = (p: string) => p.split("/").map(encodeURIComponent).join("/");
export const wikiUrl = (category: string, item: string, path?: string) =>
  `/v1/library/${encodeURIComponent(category)}/${encodeURIComponent(item)}/wiki${path ? `/${enc(path)}` : ""}`;
export const filesUrl = (category: string, item: string, path?: string) =>
  `/v1/library/${encodeURIComponent(category)}/${encodeURIComponent(item)}/files${path ? `/${enc(path)}` : ""}`;
// What a failed source read means for the person looking; the gateway's text otherwise.
export const sourceError = (e: { status?: number; message?: string }) =>
  e.status === 415 ? "글 파일이 아니라 보여 줄 수 없습니다." : e.status === 404 && e.message === "source view is off" ? "이 관문은 원본 보기가 꺼져 있습니다. 세션에서 읽을 수 있습니다." : undefined;
export const searchUrl =(q: string) => `/v1/library/search?${new URLSearchParams({ q })}`;
export const SEARCH_MIN = 2, SEARCH_MAX = 100; // the server's bounds on q, in characters
export const searchable = (q: string) => [...q].length >= SEARCH_MIN && [...q].length <= SEARCH_MAX;
export const wikiTitle =(category: string, item: string) => category === LOT ? `${item} 위키` : `${category} / ${item} 위키`;

// The menu is for every user who may chat (chat, library) and for admins (all views).
export const showMenu = (me: { admin: boolean; chat: boolean }) => me.admin || me.chat;

export const parseProfiles = (t: string): string[] => [...new Set(t.split(",").map((x) => x.trim()).filter(Boolean))];

const rowOf = (c: RawCategory | undefined, name: string, lot = false): Row =>
  ({ name, source: c?.source ?? "", description: c?.description ?? "", wiki: c?.wiki ?? lot, guide: c?.guide ?? "", profiles: (c?.profiles ?? []).join(", "), wikiProfile: c?.wikiProfile ?? "", wikiMaxConcurrent: c?.wikiMaxConcurrent === undefined ? "" : String(c.wikiMaxConcurrent), ...(lot ? { lot: true } : {}) });

// The built-in lot always comes first, even when the file has no entry for it.
export const rowsOf = (cats: RawCategory[]): Row[] => [
  rowOf(cats.find((c) => c.name === LOT), LOT, true),
  ...cats.filter((c) => c.name !== LOT).map((c) => rowOf(c, c.name)),
];

// The app screen never shows the built-in lot category (by kind, not by name). The gateway still sends it.
export const visibleCategories = <T extends { kind: string }>(cats: T[]): T[] => cats.filter((c) => c.kind !== LOT);
// Search hits of the built-in lot category are dropped too: the server reserves the exact name "lot" for it, so the name identifies it.
export const visibleHits = <T extends { category: string }>(hits: T[]): T[] => hits.filter((h) => h.category !== LOT);
// rowsOf puts the built-in row first, so the first row the admin sees is at this index.
export const FIRST_SHOWN = 1;
// The admin view hides the built-in row, so it is sent back as it was received (nothing if the file had none), never rebuilt from the form.
export const saveBody = (saved: RawCategory[], rows: Row[]): RawCategory[] => [...saved.filter((c) => c.name === LOT), ...rawBody(rows.filter((r) => !r.lot))];

export const rawBody = (rows: Row[]): RawCategory[] => rows.flatMap((r): RawCategory[] => {
  const name = r.lot ? LOT : r.name.trim(), description = r.description.trim(), guide = r.guide.trim();
  const wikiProfile = r.wikiProfile.trim(), cap = r.wikiMaxConcurrent.trim();
  const wikiOpts = { ...(wikiProfile ? { wikiProfile } : {}), ...(cap ? { wikiMaxConcurrent: Number(cap) } : {}) };
  if (r.lot) {
    // Defaults (no description, wiki on, no guide, no profile or cap) are left out so the file stays minimal.
    if (!description && r.wiki && !guide && !wikiProfile && !cap) return [];
    return [{ name, ...(description ? { description } : {}), ...(r.wiki ? {} : { wiki: false }), ...(guide ? { guide } : {}), ...wikiOpts }];
  }
  const profiles = parseProfiles(r.profiles);
  return [{ name, source: r.source.trim(), description, wiki: r.wiki, ...(guide ? { guide } : {}), ...(profiles.length ? { profiles } : {}), ...wikiOpts }];
});

// Quick checks only; the server's 400 message is the final word.
export function checkRows(rows: Row[]): string {
  const seen = new Set<string>();
  for (const r of rows) {
    const n = r.name.trim();
    if (!n) return "이름이 비어 있는 카테고리가 있습니다";
    if (r.fresh && n === LOT) return "lot은 쓸 수 없는 이름입니다 (내장 카테고리의 이름)";
    if (seen.has(n)) return `카테고리 이름이 중복됩니다: ${n}`;
    seen.add(n);
    const cap = r.wikiMaxConcurrent.trim();
    if (cap && !(/^\d+$/.test(cap) && +cap >= 1 && +cap <= 100)) return `${n}: 위키 동시 실행 수는 1에서 100 사이의 정수여야 합니다`;
    if (r.lot) continue;
    if (!r.source.trim()) return `${n}: 자료 위치를 입력하세요`;
    if (!r.description.trim()) return `${n}: 설명을 입력하세요`;
  }
  return "";
}

const wikiOn = (saved: RawCategory[], name: string) => { const c = saved.find((x) => x.name === name); return c ? (c.wiki ?? name === LOT) : name === LOT; };
export const newlyWikiOn = (saved: RawCategory[], rows: Row[]): string[] =>
  rows.filter((r) => r.wiki && !wikiOn(saved, r.name.trim())).map((r) => r.name.trim());

// Item lists by year and month. Names like "AB261123001" carry the date after two characters (??YYMMDD???); null = no date there.
export const monthOf = (name: string): string | null => {
  const m = /^..(\d\d)(\d\d)(\d\d)/.exec(name);
  return m && +m[2] >= 1 && +m[2] <= 12 && +m[3] >= 1 && +m[3] <= 31 ? `20${m[1]}-${m[2]}` : null;
};
export const ALL_MONTHS = "all", NO_MONTH = "none", LIST_CAP = 500; // LIST_CAP: the server cuts item and lot lists here, in name order
export type MonthGroup = { key: string; count: number }; // key: "2026-11" or NO_MONTH
// Newest month first, names without a date last.
export function monthGroups(names: string[]): MonthGroup[] {
  const n = new Map<string, number>();
  for (const x of names) { const k = monthOf(x) ?? NO_MONTH; n.set(k, (n.get(k) ?? 0) + 1); }
  return [...n].map(([key, count]) => ({ key, count })).sort((a, b) => (a.key === NO_MONTH ? 1 : b.key === NO_MONTH ? -1 : a.key < b.key ? 1 : -1));
}
// The month shown: the user's choice while it still exists, else the newest month. Everything when there is nothing to choose between,
// or when most names carry no date (a list that is not dated must not open on the one name that happens to look like it).
export const pickMonth = (groups: MonthGroup[], chosen: string): string => {
  if (groups.length < 2) return ALL_MONTHS;
  if (chosen === ALL_MONTHS || groups.some((g) => g.key === chosen)) return chosen;
  const none = groups.find((g) => g.key === NO_MONTH)?.count ?? 0;
  return none > groups.reduce((n, g) => n + g.count, 0) - none ? ALL_MONTHS : groups[0].key;
};
export const inMonth = (name: string, key: string) => key === ALL_MONTHS || (monthOf(name) ?? NO_MONTH) === key;
