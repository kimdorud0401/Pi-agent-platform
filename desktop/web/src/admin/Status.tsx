import { useCallback, useEffect, useRef, useState } from "react";
import { api, errText } from "../api.ts";
import { serverWarnings } from "./server-warnings.ts";
import type { ServerRow } from "./server-warnings.ts";
import { fmt } from "./time.ts";
import { inMonth, LIST_CAP, monthGroups, pickMonth } from "../library.ts";
import { MonthPick } from "../MonthPick.tsx";
import { PageHeader } from "../ui.tsx";
import { WikiDialog } from "../Wiki.tsx";

type Lot = { lot: string; pages: number | null; wikiUpdatedAt: string | null; unprocessed: number | null; backlogBytes: number | null; replaceWarnings: number | null; replaceWarningFiles: { at: string; file: string }[] };
type CatStatus = { category: string; kind: "lot" | "library"; wiki: boolean; items: number | null; pages: number | null; unprocessed: number | null; backlogBytes: number | null; replaceWarnings: number | null; wikiUpdatedAt: string | null; overlapsScriptRoot: boolean };
type Bridge = { conversations: number; seen: number; lastActivityAt: string | null };
const REPLACED = "교체된 로그를 정제하는 동안 이전 로그의 위키 페이지가 바뀌었습니다. 서비스는 되돌리지 않습니다. 내용은 위키 overview.md 맨 위에 있습니다";
const size = (b: number | null) => b === null ? "알 수 없음" : b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${(b / 1024).toFixed(1)} KB`;

export function Status() {
  const [lots, setLots] = useState<Lot[] | null>(null);
  const [cats, setCats] = useState<CatStatus[] | null>(null);
  const [bridge, setBridge] = useState<Bridge | null>(null);
  const [servers, setServers] = useState<ServerRow[] | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [month, setMonth] = useState(""); // "" = the newest month; kept across the 30 s reloads
  const running = useRef(false);
  const [wiki, setWiki] = useState<{ category: string; item: string } | null>(null);
  const opener = useRef<HTMLElement | null>(null); // the table re-renders every 30 s, so focus is restored by hand
  const closeWiki = () => { setWiki(null); opener.current?.focus(); };
  const load = useCallback(() => { if (running.current) return Promise.resolve(); running.current = true; setBusy(true); return Promise.all([
    api<Lot[]>("/v1/admin/lots").then((l) => { setLots(l); return ""; }, errText),
    api<{ status: CatStatus[] }>("/v1/admin/library").then((l) => { setCats(l.status); return ""; }, errText),
    api<Bridge>("/v1/admin/bridge").then((b) => { setBridge(b); return ""; }, errText),
    api<ServerRow[]>("/v1/admin/servers").then((s) => { setServers(s); return ""; }, errText),
  ]).then(([a, l, b, c]) => setErr(a || l || b || c)).finally(() => { running.current = false; setBusy(false); }); }, []);
  useEffect(() => {
    load();
    const t = setInterval(() => { if (!document.hidden) load(); }, 30000);
    return () => clearInterval(t);
  }, [load]);
  const names = (lots ?? []).map((l) => l.lot);
  const shown = pickMonth(monthGroups(names), month);
  // Trouble in the months not shown must stay visible.
  const hidden = (lots ?? []).filter((l) => !inMonth(l.lot, shown) && ((l.unprocessed ?? 0) > 0 || (l.backlogBytes ?? 0) > 0 || (l.replaceWarnings ?? 0) > 0)).length;
  return (
    <>
      <PageHeader title="현황"><button disabled={busy} onClick={load}>새로고침</button></PageHeader>
      {err && <p role="alert" className="alert">{err}</p>}
      <section className="card" aria-label="경고">
        <h3>경고</h3>
        {servers
          ? serverWarnings(servers).length
            ? <ul>{serverWarnings(servers).map((w) => <li key={w}><span className="badge warn">경고</span> {w}</li>)}</ul>
            : <p className="muted">이상 없음</p>
          : <p className="muted">불러오는 중…</p>}
      </section>
      <section className="card" aria-label="라이브러리 카테고리">
        <h3>라이브러리 카테고리</h3>
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th>카테고리</th><th className="num">항목 수</th><th className="num">위키 페이지</th><th className="num">미처리</th><th className="num">밀린 양</th><th>마지막 갱신</th></tr></thead>
            <tbody>
              {(cats ?? []).map((c) => <tr key={c.category}>
                <td>{c.category}{!c.wiki && <> <span className="badge">위키 꺼짐</span></>}{c.overlapsScriptRoot && <> <span className="badge warn" title="원본이 스크립트 뿌리(SCRIPT_ROOT)와 겹칩니다. 이미 만들어진 위키 폴더는 남아 있으니 운영자가 지웁니다">스크립트 뿌리와 겹쳐 정제 중지</span></>}{(c.replaceWarnings ?? 0) > 0 && <> <span className="badge warn" title={`항목들의 교체 경고 합계(항목마다 최근 5건). ${REPLACED}`}>교체 경고 {c.replaceWarnings}</span></>}</td>
                <td className="num">{c.items === null ? "알 수 없음" : c.items}</td><td className="num">{c.pages === null ? "알 수 없음" : c.pages}</td>
                <td className="num">{c.unprocessed === null ? "알 수 없음" : c.unprocessed > 0 ? <span className="badge warn">{c.unprocessed}</span> : c.unprocessed}</td><td className="num">{size(c.backlogBytes)}</td>
                <td className="nowrap" title={c.wikiUpdatedAt ?? undefined}>{fmt(c.wikiUpdatedAt ?? undefined)}</td>
              </tr>)}
              {!cats && <tr><td colSpan={6} className="none">불러오는 중…</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
      <section className="card" aria-label="로그 구조화 (lot)">
        <h3>로그 구조화 (lot)</h3>
        {!!lots?.length && <div className="toolbar">
          <MonthPick names={names} value={month} onChange={setMonth} />
          {hidden > 0 && <span><span className="badge warn">주의</span> 다른 기간에 미처리·교체 경고나 남은 로그가 있는 lot {hidden}개 <button type="button" className="sm" onClick={() => setMonth("all")}>전체 보기</button></span>}
          {lots.length >= LIST_CAP && <span className="muted">이름순으로 {LIST_CAP}개까지만 불러옵니다. 그 뒤의 lot은 여기에 나오지 않습니다.</span>}
        </div>}
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th>lot</th><th className="num">위키 페이지</th><th>마지막 반영</th><th className="num">미처리</th><th className="num">남은 로그</th></tr></thead>
            <tbody>
              {(lots ?? []).filter((l) => inMonth(l.lot, shown)).map((l) => <tr key={l.lot}>
                <td><button type="button" className="sm" onClick={(e) => { opener.current = e.currentTarget; setWiki({ category: "lot", item: l.lot }); }}>{l.lot}</button>{(l.replaceWarnings ?? 0) > 0 && <> <span className="badge warn" title={[REPLACED, ...l.replaceWarningFiles.map((w) => `${fmt(w.at)} ${w.file}`)].join("\n")}>교체 경고 {l.replaceWarnings}</span></>}</td>
                <td className="num">{l.pages === null ? "알 수 없음" : l.pages}</td><td className="nowrap" title={l.wikiUpdatedAt ?? undefined}>{fmt(l.wikiUpdatedAt ?? undefined)}</td>
                <td className="num">{l.unprocessed === null ? "알 수 없음" : l.unprocessed > 0 ? <span className="badge warn">{l.unprocessed}</span> : l.unprocessed}</td><td className="num">{size(l.backlogBytes)}</td>
              </tr>)}
              {lots && !lots.length && <tr><td colSpan={5} className="none">lot이 없습니다</td></tr>}
              {!lots && <tr><td colSpan={5} className="none">불러오는 중…</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
      {wiki && <WikiDialog category={wiki.category} item={wiki.item} onClose={closeWiki} />}
      <section className="card" aria-label="메신저 연결">
        <h3>메신저 연결</h3>
        {bridge
          ? <p>대화방 수 {bridge.conversations} · 처리한 메시지(최근 7일) {bridge.seen} · 마지막 활동 <span title={bridge.lastActivityAt ?? undefined}>{fmt(bridge.lastActivityAt ?? undefined)}</span></p>
          : <p className="muted">불러오는 중…</p>}
      </section>
    </>
  );
}
