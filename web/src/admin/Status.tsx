import { useCallback, useEffect, useRef, useState } from "react";
import { api, errText } from "../api.ts";
import { compact, fillDays, hasLimits, lastDays, limitWarnings, scheduleWarnings, TREND_DAYS, usd, type Day, type Limits, type UsageRow } from "./dashboard.ts";
import type { StoredSchedule } from "./schedule-form.ts";
import { Trend } from "./Trend.tsx";
import { serverWarnings } from "./server-warnings.ts";
import type { ServerRow } from "./server-warnings.ts";
import { fmt } from "./time.ts";
import { inMonth, LIST_CAP, monthGroups, pickMonth } from "../library.ts";
import { upRate } from "../feedback-reasons.ts";
import { MonthPick } from "../MonthPick.tsx";
import { PageHeader } from "../ui.tsx";
import { WikiDialog } from "../Wiki.tsx";

type Lot = { lot: string; pages: number | null; wikiUpdatedAt: string | null; unprocessed: number | null; backlogBytes: number | null; replaceWarnings: number | null; replaceWarningFiles: { at: string; file: string }[] };
type CatStatus = { category: string; kind: "lot" | "library"; wiki: boolean; items: number | null; pages: number | null; unprocessed: number | null; backlogBytes: number | null; replaceWarnings: number | null; wikiUpdatedAt: string | null; overlapsScriptRoot: boolean };
type Bridge = { conversations: number; seen: number; lastActivityAt: string | null };
const REPLACED = "교체된 로그를 정제하는 동안 이전 로그의 위키 페이지가 바뀌었습니다. 서비스는 되돌리지 않습니다. 내용은 위키 overview.md 맨 위에 있습니다";
const size = (b: number | null) => b === null ? "알 수 없음" : b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${(b / 1024).toFixed(1)} KB`;

type Usage = { rows: UsageRow[]; truncated: boolean };
type Summary = { days: Day[] | null; cut: boolean; rate: { up: number; down: number } | null; limits: string[]; schedules: string[] };

export function Status() {
  const [sum, setSum] = useState<Summary | null>(null);
  const [sumErr, setSumErr] = useState("");
  const summing = useRef(false);
  // Each part on its own: one that fails leaves the others. Every call reads whole usage files, so this runs every 5 minutes, not every 30 s.
  const loadSum = useCallback(async () => {
    if (summing.current) return;
    summing.current = true;
    const errs: string[] = [], days = lastDays(TREND_DAYS, Date.now()), today = days.at(-1)!;
    const get = <T,>(url: string) => api<T>(url).catch((e) => { errs.push(errText(e)); return null; });
    const usage = (groupBy: string, from: string) => get<Usage>(`/v1/admin/usage?from=${from}&to=${today}&groupBy=${groupBy}`);
    const limitLines = async () => {
      const l = await get<Limits>("/v1/admin/limits");
      if (!l || !hasLimits(l)) return [];
      const [s, p] = await Promise.all([usage("subject", today), usage("profile", today)]);
      return limitWarnings(l, s?.rows ?? [], p?.rows ?? []);
    };
    const [u, f, limits, sch] = await Promise.all([
      usage("day", days[0]!), get<{ groups: { up: number; down: number }[] }>(`/v1/admin/feedback?from=${days.at(-7)}&to=${today}&limit=1`),
      limitLines(), get<{ schedules: StoredSchedule[] }>("/v1/admin/schedules"),
    ]);
    setSum({ days: u && fillDays(u.rows, days), cut: !!u?.truncated, limits, schedules: scheduleWarnings(sch?.schedules ?? []),
      rate: f && f.groups.reduce((t, g) => ({ up: t.up + g.up, down: t.down + g.down }), { up: 0, down: 0 }) });
    setSumErr(errs[0] ?? "");
    summing.current = false;
  }, []);
  useEffect(() => {
    void loadSum();
    const t = setInterval(() => { if (!document.hidden) void loadSum(); }, 300_000);
    return () => clearInterval(t);
  }, [loadSum]);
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
  const up = (servers ?? []).filter((s) => s.ok && !s.stale), max = up.reduce((n, s) => n + (s.max ?? 0), 0);
  const today = sum?.days?.at(-1), rate = sum?.rate && upRate(sum.rate);
  const warnings = [...(servers ? serverWarnings(servers) : []), ...(sum ? [...sum.schedules, ...sum.limits] : [])];
  const tile = (href: string, label: string, value: string | undefined, note = "") => <a className="tile" href={href}><span>{label}</span><b>{value ?? "-"}</b><small>{note}</small></a>;
  return (
    <>
      <PageHeader title="현황"><button disabled={busy} onClick={() => { void load(); void loadSum(); }}>새로고침</button></PageHeader>
      {(err || sumErr) && <p role="alert" className="alert">{err || sumErr}</p>}
      <section className="tiles" aria-label="요약">
        {tile("#servers", "정상 서버", servers ? `${up.length} / ${servers.length}` : undefined)}
        {tile("#sessions", "활성 세션", servers ? compact(up.reduce((n, s) => n + s.active, 0)) : undefined, max ? `최대 ${compact(max)}` : "")}
        {tile("#usage", "오늘 턴 수", today && compact(today.turns), "UTC 하루")}
        {tile("#usage", "오늘 토큰", today && compact(today.tokens), "입력+출력, UTC 하루")}
        {tile("#usage", "오늘 비용", today && usd(today.cost), "단가를 넣은 모델만")}
        {tile("#feedback", "좋아요 비율", rate ? rate.text : undefined, sum?.rate ? `최근 7일 평가 ${sum.rate.up + sum.rate.down}건${rate?.few ? " (표본 적음)" : ""}` : "")}
      </section>
      <section className="card" aria-label="경고">
        <h3>경고</h3>
        {warnings.length > 0 && <ul>{warnings.map((w, i) => <li key={i}><span className="badge warn">경고</span> {w}</li>)}</ul>}
        {err || sumErr
          ? <p className="muted">일부를 읽지 못해 확인하지 못했습니다</p>
          : !servers || !sum ? <p className="muted">불러오는 중…</p> : !warnings.length && <p className="muted">이상 없음</p>}
      </section>
      <section className="card" aria-label="사용 추이">
        <h3>최근 {TREND_DAYS}일 사용 추이 (UTC)</h3>
        {sum?.days
          ? <>
              {sum.cut && <p className="alert info">일부만 집계했습니다. 사용량 파일이 매우 큽니다.</p>}
              <div className="trends">
                <Trend title="턴 수" days={sum.days} value={(d) => d.turns} format={compact} />
                <Trend title="토큰 (입력+출력)" days={sum.days} value={(d) => d.tokens} format={compact} />
                {sum.days.some((d) => d.cost > 0) && <Trend title="비용 (USD)" days={sum.days} value={(d) => d.cost} format={usd} />}
              </div>
              <details><summary>표로 보기</summary>
                <div className="table-wrap"><table className="data">
                  <thead><tr><th>날짜</th><th className="num">턴 수</th><th className="num">토큰</th><th className="num">비용(USD)</th></tr></thead>
                  <tbody>{[...sum.days].reverse().map((d) => <tr key={d.day}><td>{d.day}</td><td className="num">{d.turns.toLocaleString("ko-KR")}</td><td className="num">{d.tokens.toLocaleString("ko-KR")}</td><td className="num">{usd(d.cost)}</td></tr>)}</tbody>
                </table></div>
              </details>
            </>
          : <p className="muted">{sum ? "불러오지 못했습니다" : "불러오는 중…"}</p>}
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
