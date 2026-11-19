import { useCallback, useEffect, useRef, useState } from "react";
import { api, errText } from "../api.ts";
import { fmt } from "./time.ts";
import { PageHeader } from "../ui.tsx";

type Lot = { lot: string; summaryUpdatedAt: string | null; entries: number | null; unprocessed: number | null; truncated?: boolean; backlogBytes: number | null };
type Bridge = { conversations: number; seen: number; lastActivityAt: string | null };
const size = (b: number | null) => b === null ? "알 수 없음" : b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${(b / 1024).toFixed(1)} KB`;

export function Status() {
  const [lots, setLots] = useState<Lot[] | null>(null);
  const [bridge, setBridge] = useState<Bridge | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const load = useCallback(() => { if (running.current) return Promise.resolve(); running.current = true; setBusy(true); return Promise.all([
    api<Lot[]>("/v1/admin/lots").then((l) => { setLots(l); return ""; }, errText),
    api<Bridge>("/v1/admin/bridge").then((b) => { setBridge(b); return ""; }, errText),
  ]).then(([a, b]) => setErr(a || b)).finally(() => { running.current = false; setBusy(false); }); }, []);
  useEffect(() => {
    load();
    const t = setInterval(() => { if (!document.hidden) load(); }, 30000);
    return () => clearInterval(t);
  }, [load]);
  return (
    <>
      <PageHeader title="현황"><button disabled={busy} onClick={load}>새로고침</button></PageHeader>
      {err && <p role="alert" className="alert">{err}</p>}
      <section className="card" aria-label="로그 구조화 (lot)">
        <h3>로그 구조화 (lot)</h3>
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th>lot</th><th>요약 갱신</th><th className="num">항목 수</th><th className="num">미처리</th><th className="num">남은 로그</th></tr></thead>
            <tbody>
              {(lots ?? []).map((l) => <tr key={l.lot}>
                <td>{l.lot}</td><td className="nowrap" title={l.summaryUpdatedAt ?? undefined}>{fmt(l.summaryUpdatedAt ?? undefined)}</td><td className="num">{l.entries === null ? "알 수 없음" : `${l.truncated ? "≥ " : ""}${l.entries}`}</td>
                <td className="num">{l.unprocessed === null ? "알 수 없음" : l.unprocessed > 0 ? <span className="badge warn">{l.truncated ? "≥ " : ""}{l.unprocessed}</span> : l.unprocessed}</td><td className="num">{size(l.backlogBytes)}</td>
              </tr>)}
              {lots && !lots.length && <tr><td colSpan={5} className="none">lot이 없습니다</td></tr>}
              {!lots && <tr><td colSpan={5} className="none">불러오는 중…</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
      <section className="card" aria-label="메신저 연결">
        <h3>메신저 연결</h3>
        {bridge
          ? <p>대화방 수 {bridge.conversations} · 처리한 메시지(최근 7일) {bridge.seen} · 마지막 활동 <span title={bridge.lastActivityAt ?? undefined}>{fmt(bridge.lastActivityAt ?? undefined)}</span></p>
          : <p className="muted">불러오는 중…</p>}
      </section>
    </>
  );
}
