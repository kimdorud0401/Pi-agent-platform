// Pure helpers for the library screens (wiki addresses and the admin registry form).
export type RawCategory = { name: string; source?: string; description?: string; wiki?: boolean; guide?: string; profiles?: string[] };
export type Row = { name: string; source: string; description: string; wiki: boolean; guide: string; profiles: string; fresh?: boolean }; // fresh: added in this form, so the name may still change

export const LOT = "lot";
export const MAX_DESCRIPTION = 200, MAX_GUIDE = 4000, MAX_CATEGORIES = 50;

const enc = (p: string) => p.split("/").map(encodeURIComponent).join("/");
export const wikiUrl = (category: string, item: string, path?: string) =>
  `/v1/library/${encodeURIComponent(category)}/${encodeURIComponent(item)}/wiki${path ? `/${enc(path)}` : ""}`;
export const wikiTitle = (category: string, item: string) => category === LOT ? `${item} 위키` : `${category} / ${item} 위키`;

export const parseProfiles = (t: string): string[] => [...new Set(t.split(",").map((x) => x.trim()).filter(Boolean))];

const rowOf = (c: RawCategory | undefined, name: string): Row => {
  const lot = name === LOT;
  return { name, source: c?.source ?? "", description: c?.description ?? "", wiki: c?.wiki ?? lot, guide: c?.guide ?? "", profiles: (c?.profiles ?? []).join(", ") };
};

// The built-in lot always comes first, even when the file has no entry for it.
export const rowsOf = (cats: RawCategory[]): Row[] => [
  rowOf(cats.find((c) => c.name === LOT), LOT),
  ...cats.filter((c) => c.name !== LOT).map((c) => rowOf(c, c.name)),
];

export const rawBody = (rows: Row[]): RawCategory[] => rows.flatMap((r): RawCategory[] => {
  const name = r.name.trim(), description = r.description.trim(), guide = r.guide.trim();
  if (name === LOT) {
    // Defaults (no description, wiki on, no guide) are left out so the file stays minimal.
    if (!description && r.wiki && !guide) return [];
    return [{ name, ...(description ? { description } : {}), ...(r.wiki ? {} : { wiki: false }), ...(guide ? { guide } : {}) }];
  }
  const profiles = parseProfiles(r.profiles);
  return [{ name, source: r.source.trim(), description, wiki: r.wiki, ...(guide ? { guide } : {}), ...(profiles.length ? { profiles } : {}) }];
});

// Quick checks only; the server's 400 message is the final word.
export function checkRows(rows: Row[]): string {
  const seen = new Set<string>();
  for (const r of rows) {
    const n = r.name.trim();
    if (!n) return "이름이 비어 있는 카테고리가 있습니다";
    if (seen.has(n)) return `카테고리 이름이 중복됩니다: ${n}`;
    seen.add(n);
    if (n === LOT) continue;
    if (!r.source.trim()) return `${n}: 자료 위치를 입력하세요`;
    if (!r.description.trim()) return `${n}: 설명을 입력하세요`;
  }
  return "";
}

const wikiOn = (saved: RawCategory[], name: string) => { const c = saved.find((x) => x.name === name); return c ? (c.wiki ?? name === LOT) : name === LOT; };
export const newlyWikiOn = (saved: RawCategory[], rows: Row[]): string[] =>
  rows.filter((r) => r.wiki && !wikiOn(saved, r.name.trim())).map((r) => r.name.trim());
export const deletedNames = (saved: RawCategory[], rows: Row[]): string[] =>
  saved.filter((c) => c.name !== LOT && !rows.some((r) => r.name.trim() === c.name)).map((c) => c.name);
