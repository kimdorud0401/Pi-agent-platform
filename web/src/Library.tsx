import { useEffect, useRef, useState } from "react";
import { api, errText } from "./api.ts";
import { fmt } from "./admin/time.ts";
import { inMonth, LIST_CAP, monthGroups, pickMonth } from "./library.ts";
import { MonthPick } from "./MonthPick.tsx";
import { PageHeader } from "./ui.tsx";
import { WikiDialog } from "./Wiki.tsx";

type Category = { name: string; description: string; kind: "lot" | "library" | "code"; wiki: boolean };
type Item = { name: string; pages: number | null; wikiUpdatedAt: string | null };

export function Library() {
  const [cats, setCats] = useState<Category[] | null>(null);
  const [sel, setSel] = useState("");
  const [items, setItems] = useState<Item[] | null>(null);
  const [err, setErr] = useState("");
  const [month, setMonth] = useState(""); // "" = the newest month
  const [wiki, setWiki] = useState<{ category: string; item: string } | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => { api<{ categories: Category[] }>("/v1/library").then((r) => { setErr(""); setCats(r.categories); setSel(r.categories[0]?.name ?? ""); }, (e) => { setErr(errText(e)); setCats([]); }); }, []);
  const cat = cats?.find((c) => c.name === sel);
  const needsItems = !!cat && (cat.wiki || cat.kind === "code");
  useEffect(() => {
    setItems(null); setErr(""); setMonth(""); // an items error belongs to the category that failed
    if (!cat || !needsItems) return;
    let live = true;
    api<{ items: Item[] }>(`/v1/library/${encodeURIComponent(cat.name)}/items`).then((r) => { if (live) { setErr(""); setItems(r.items); } }, (e) => { if (live) { setErr(errText(e)); setItems([]); } });
    return () => { live = false; };
  }, [cat?.name, needsItems]);
  const closeWiki = () => { setWiki(null); opener.current?.focus(); };
  const onlyLot = !!cats && cats.length === 1 && cats[0].kind === "lot";
  const names = (items ?? []).map((i) => i.name);
  const shown = pickMonth(monthGroups(names), month);
  return (
    <>
      <PageHeader title="라이브러리" desc="정리된 자료를 카테고리별로 봅니다. 위키가 있는 항목은 눌러서 읽습니다." />
      {err && <p role="alert" className="alert">{err}</p>}
      {!cats && !err && <p className="muted">불러오는 중…</p>}
      {!!cats?.length && <div className="split">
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
          {cat.kind !== "code" && !cat.wiki && <p className="muted">이 카테고리는 원본만 있습니다. 세션에서 읽을 수 있습니다.</p>}
          {cat.kind !== "code" && cat.wiki && !items && <p className="muted">불러오는 중…</p>}
          {cat.kind !== "code" && cat.wiki && !!items && !items.length && <p className="muted">{onlyLot ? "아직 자료가 없습니다. 관리자가 카테고리를 등록하면 여기에 나타납니다." : "아직 정제된 항목이 없습니다."}</p>}
          {cat.kind !== "code" && cat.wiki && !!items?.length && <div className="toolbar">
            <MonthPick names={names} value={month} onChange={setMonth} />
            {items.length >= LIST_CAP && <span className="muted">이름순으로 {LIST_CAP}개까지만 불러옵니다. 그 뒤의 항목은 여기에 나오지 않습니다.</span>}
          </div>}
          {cat.kind !== "code" && cat.wiki && !!items?.length && <div className="table-wrap">
            <table className="data">
              <thead><tr><th>이름</th><th className="num">페이지 수</th><th>마지막 갱신</th></tr></thead>
              <tbody>{items.filter((i) => inMonth(i.name, shown)).map((i) => <tr key={i.name}>
                <td><button type="button" className="sm" onClick={(e) => { opener.current = e.currentTarget; setWiki({ category: cat.name, item: i.name }); }}>{i.name}</button></td>
                <td className="num">{i.pages === null ? "알 수 없음" : i.pages}</td>
                <td className="nowrap" title={i.wikiUpdatedAt ?? undefined}>{fmt(i.wikiUpdatedAt ?? undefined)}</td>
              </tr>)}</tbody>
            </table>
          </div>}
        </section>}
      </div>}
      {wiki && <WikiDialog category={wiki.category} item={wiki.item} onClose={closeWiki} />}
    </>
  );
}
