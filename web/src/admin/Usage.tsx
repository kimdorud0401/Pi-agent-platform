import { useCallback, useEffect, useRef, useState } from "react";
import { api, errText } from "../api.ts";
import { PageHeader } from "../ui.tsx";

type Row = { key: string; turns: number; inputTokens: number; outputTokens: number; cost: number };
type R = { rows: Row[]; total: Omit<Row, "key">; truncated: boolean };
const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const n = (x: number) => x.toLocaleString("ko-KR");
const usd = (x: number) => `$${x.toFixed(x > 0 && x < 0.01 ? 6 : 2)}`;

export function Usage() {
  const [f, setF] = useState({ from: utcDay(Date.now() - 29 * 86_400_000), to: utcDay(Date.now()), groupBy: "profile" });
  const [res, setRes] = useState<R | null>(null);
  const [shownBy, setShownBy] = useState("profile");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const seq = useRef(0); // only the newest query may write the result
  const load = useCallback((x: typeof f) => {
    const my = ++seq.current;
    setBusy(true);
    api<R>(`/v1/admin/usage?${new URLSearchParams(x)}`).then((r) => { if (my !== seq.current) return; setRes(r); setShownBy(x.groupBy); setErr(""); }, (e) => { if (my !== seq.current) return; setRes(null); setErr(errText(e)); }).finally(() => { if (my === seq.current) setBusy(false); });
  }, []);
  useEffect(() => { load(f); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <PageHeader title="사용량" desc="채팅·API의 턴마다 토큰과 비용을 기록합니다(400일 보관). 토큰 수는 모델 서버가 스트리밍 응답에 사용량을 넣어 줄 때만 집계됩니다. 비용은 모델 서버 탭에서 단가를 넣은 모델만 계산됩니다. 입력 토큰에는 캐시 읽기·쓰기 토큰이 포함됩니다. 날짜는 UTC 기준입니다." />
      {err && <p role="alert" className="alert">{err}</p>}
      <form className="toolbar" onSubmit={(e) => { e.preventDefault(); load(f); }}>
        <label className="check">시작일(UTC) <input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></label>
        <label className="check">종료일(UTC) <input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></label>
        <label className="check">기준 <select value={f.groupBy} onChange={(e) => setF({ ...f, groupBy: e.target.value })}><option value="profile">프로파일</option><option value="subject">사용자</option></select></label>
        <button type="submit" disabled={busy || !f.from || !f.to}>{busy ? "조회 중…" : "조회"}</button>
      </form>
      {res?.truncated && <p className="alert info">일부만 집계했습니다 — 파일이 매우 크거나 이름이 5,000개를 넘었습니다(나머지는 "(기타)")</p>}
      <div className="table-wrap scroll">
        <table className="data">
          <thead><tr><th>{shownBy === "subject" ? "사용자" : "프로파일"}</th><th className="num">턴 수</th><th className="num">입력 토큰</th><th className="num">출력 토큰</th><th className="num">비용(USD)</th></tr></thead>
          <tbody>
            {(res?.rows ?? []).map((r) => <tr key={r.key}><td>{r.key}</td><td className="num">{n(r.turns)}</td><td className="num">{n(r.inputTokens)}</td><td className="num">{n(r.outputTokens)}</td><td className="num">{usd(r.cost)}</td></tr>)}
            {res && !res.rows.length && <tr><td colSpan={5} className="none">기록이 없습니다</td></tr>}
            {res && res.rows.length > 0 && <tr className="total"><th>합계</th><th className="num">{n(res.total.turns)}</th><th className="num">{n(res.total.inputTokens)}</th><th className="num">{n(res.total.outputTokens)}</th><th className="num">{usd(res.total.cost)}</th></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
