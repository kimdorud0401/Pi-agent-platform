import { useEffect, useRef, useState } from "react";
import { api, errText } from "./api.ts";
import { fmt } from "./admin/time.ts";
import { inMonth, LIST_CAP, monthGroups, pickMonth, SEARCH_MAX, searchable, searchUrl, visibleCategories, visibleHits, wikiTitle } from "./library.ts";
import { MonthPick } from "./MonthPick.tsx";
import { PageHeader } from "./ui.tsx";
import { Source } from "./Source.tsx";
import { Wiki } from "./Wiki.tsx";

type Category = { name: string; description: string; kind: "lot" | "library" | "code"; wiki: boolean };
type Item = { name: string; pages: number | null; wikiUpdatedAt: string | null };
type Hit = { category: string; item: string; path: string; title: string; line: number; text: string };

export function Library() {
  const [cats, setCats] = useState<Category[] | null>(null);
  const [sel, setSel] = useState("");
  const [items, setItems] = useState<Item[] | null>(null);
  const [err, setErr] = useState("");
  const [month, setMonth] = useState(""); // "" = the newest month
  const [wiki, setWiki] = useState<{ category: string; item: string; page?: string } | null>(null);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<{ results: Hit[]; truncated: boolean; dropped: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [source, setSource] = useState<{ category: string; item: string } | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const pane = useRef<HTMLElement>(null);
  const side = useRef<HTMLDivElement>(null);
  useEffect(() => { api<{ categories: Category[] }>("/v1/library").then((r) => { setErr(""); const v = visibleCategories(r.categories); setCats(v); setSel(v[0]?.name ?? ""); }, (e) => { setErr(errText(e)); setCats([]); }); }, []);
  const cat = cats?.find((c) => c.name === sel);
  const needsItems = !!cat;
  const raw = cat?.kind === "library" && !cat.wiki;
  useEffect(() => {
    setItems(null); setErr(""); setMonth(""); // an items error belongs to the category that failed
    if (!cat || !needsItems) return;
    let live = true;
    api<{ items: Item[] }>(`/v1/library/${encodeURIComponent(cat.name)}/items`).then((r) => { if (live) { setErr(""); setItems(r.items); } }, (e) => { if (live) { setErr(errText(e)); setItems([]); } });
    return () => { live = false; };
  }, [cat?.name, needsItems]);
  // The viewer pane on the right shows one wiki or one source item; opening one replaces the other.
  const openWiki = (w: typeof wiki) => { setSource(null); setWiki(w); };
  const openSource = (s: typeof source) => { setWiki(null); setSource(s); };
  // Focus goes back to the button that opened the pane; when that button is gone (category switched, list reloaded) to the chosen category in the left column.
  const close = () => { setWiki(null); setSource(null); (opener.current?.isConnected ? opener.current : side.current?.querySelector<HTMLElement>("button[aria-current]"))?.focus(); };
  const viewTitle = wiki ? wikiTitle(wiki.category, wiki.item) : source ? `${source.category} / ${source.item} 원본` : "";
  useEffect(() => { if (viewTitle) pane.current?.focus(); }, [viewTitle]); // like the modal it replaced: focus moves into the viewer, so Esc closes it
  // Esc closes the open pane from anywhere on this screen, except while a field or select would use the key (IME composition, clearing a search, closing a list).
  const closeRef = useRef(close); closeRef.current = close;
  useEffect(() => {
    if (!viewTitle) return;
    const h = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      if ((e.target as Element | null)?.closest?.("input, textarea, select, dialog, [contenteditable]")) return;
      closeRef.current();
    };
    document.addEventListener("keydown", h);
    return () => document.removeEventListener("keydown", h);
  }, [viewTitle]);
  const search = () => {
    setBusy(true); setErr("");
    api<{ results: Hit[]; truncated: boolean }>(searchUrl(q)).then((r) => { const results = visibleHits(r.results); setHits({ results, truncated: r.truncated, dropped: results.length < r.results.length }); }, (e) => { setErr(errText(e)); setHits(null); }).finally(() => setBusy(false));
  };
  const names = (items ?? []).map((i) => i.name);
  const shown = pickMonth(monthGroups(names), month);
  return (
    <>
      <PageHeader title="라이브러리" />
      {!!cats?.length && <form className="toolbar" role="search" onSubmit={(e) => { e.preventDefault(); if (searchable(q)) search(); }}>
        <input type="search" aria-label="위키 검색" placeholder="위키에서 찾을 글 (2자 이상)" maxLength={SEARCH_MAX} value={q} onChange={(e) => setQ(e.target.value)} />
        <button type="submit" disabled={busy || !searchable(q)}>찾기</button>
        {hits && <button type="button" className="ghost" onClick={() => setHits(null)}>결과 닫기</button>}
      </form>}
      {err && <p role="alert" className="alert">{err}</p>}
      {hits && <section className="card" aria-label="위키 검색 결과">
        <h3>검색 결과 {hits.results.length}건</h3>
        {hits.truncated && <p className="muted">한도(50건, 한 페이지 5건, 페이지 2,000개, 3초)에 닿아 일부만 찾았습니다.{hits.dropped && " 한도에는 이 화면에 보이지 않는 결과도 셉니다."} 더 긴 글로 찾아 보세요.</p>}
        {!hits.results.length && !hits.truncated && <p className="muted">위키에서 찾지 못했습니다. 원본은 찾지 않습니다.</p>}
        {!!hits.results.length && <ul className="hits">{hits.results.map((h) => <li key={`${h.category}/${h.item}/${h.path}:${h.line}`}>
          <button type="button" className="sm" onClick={(e) => { opener.current = e.currentTarget; openWiki({ category: h.category, item: h.item, page: h.path }); }}>{h.category} / {h.item} / {h.title}</button>
          <small className="muted"> {h.path} {h.line}번째 줄</small>
          <div className="hit-text">{h.text}</div>
        </li>)}</ul>}
      </section>}
      {!cats && !err && <p className="muted">불러오는 중…</p>}
      {cats && !cats.length && !err && <p className="muted">아직 자료가 없습니다. 관리자가 카테고리를 등록하면 여기에 나타납니다.</p>}
      {!!cats?.length && <div className="lib">
        <div className="lib-side" ref={side}>
        <ul className="list card" aria-label="카테고리 목록">
          {cats.map((c) => (
            <li key={c.name} className={sel === c.name ? "sel" : ""}>
              <button className="pick" aria-current={sel === c.name ? "true" : undefined} onClick={() => setSel(c.name)} title={c.description}>
                <span className="name">{c.name}</span>
                <span className="badge">{c.wiki ? "위키 있음" : "위키 없음"}</span>
              </button>
            </li>))}
        </ul>
        {cat && <section className="card" aria-label={`${cat.name} 항목`}>
          <h3>{cat.name}</h3>
          <p className="muted">{cat.description}</p>
          {cat.kind === "code" && items && (items.length
            ? <><p>세션에서 code_at 도구로 읽습니다.</p><ul>{items.map((i) => <li key={i.name}>{i.name}</li>)}</ul></>
            : <p className="muted">세션에서 code_at 도구로 읽습니다. 쓸 수 있는 저장소가 없습니다.</p>)}
          {cat.kind !== "code" && !cat.wiki && (!raw || (!!items && !items.length)) && <p className="muted">이 카테고리는 원본만 있습니다. 세션에서 읽을 수 있습니다.</p>}
          {raw && !!items?.length && <p className="muted">위키가 없는 카테고리입니다. 항목을 누르면 원본 파일을 봅니다.</p>}
          {cat.kind !== "code" && needsItems && !items && <p className="muted">불러오는 중…</p>}
          {cat.kind !== "code" && cat.wiki && !!items && !items.length && <p className="muted">아직 정제된 항목이 없습니다.</p>}
          {cat.kind !== "code" && (cat.wiki || raw) && !!items?.length && <div className="toolbar">
            <MonthPick names={names} value={month} onChange={setMonth} />
            {items.length >= LIST_CAP && <span className="muted">이름순으로 {LIST_CAP}개까지만 불러옵니다. 그 뒤의 항목은 여기에 나오지 않습니다.</span>}
          </div>}
          {cat.kind !== "code" && cat.wiki && !!items?.length && <div className="table-wrap">
            <table className="data">
              <thead><tr><th>이름</th><th className="num">페이지 수</th><th>마지막 갱신</th></tr></thead>
              <tbody>{items.filter((i) => inMonth(i.name, shown)).map((i) => <tr key={i.name}>
                <td><button type="button" className="sm" onClick={(e) => { opener.current = e.currentTarget; openWiki({ category: cat.name, item: i.name }); }}>{i.name}</button></td>
                <td className="num">{i.pages === null ? "알 수 없음" : i.pages}</td>
                <td className="nowrap" title={i.wikiUpdatedAt ?? undefined}>{fmt(i.wikiUpdatedAt ?? undefined)}</td>
              </tr>)}</tbody>
            </table>
          </div>}
          {raw && !!items?.length && <ul className="source-items">{items.filter((i) => inMonth(i.name, shown)).map((i) => <li key={i.name}>
            <button type="button" className="sm" onClick={(e) => { opener.current = e.currentTarget; openSource({ category: cat.name, item: i.name }); }}>{i.name}</button>
          </li>)}</ul>}
        </section>}
        </div>
        {viewTitle
          ? <section ref={pane} tabIndex={-1} className="card lib-view" aria-label={viewTitle}>
            <header><h3>{viewTitle}</h3><button type="button" onClick={close}>닫기</button></header>
            {wiki && <Wiki key={`${wiki.category}/${wiki.item}`} category={wiki.category} item={wiki.item} page={wiki.page} />}
            {source && <Source key={`${source.category}/${source.item}`} category={source.category} item={source.item} />}
          </section>
          : <p className="empty-state lib-view">정리된 자료를 카테고리별로 봅니다. 위키가 있는 항목은 눌러서 읽고, 위키가 없는 카테고리는 원본 파일을 봅니다.</p>}
      </div>}
    </>
  );
}
