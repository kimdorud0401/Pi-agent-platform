import { useCallback, useEffect, useRef, useState } from "react";
import { api, errText } from "../api.ts";
import { fmt } from "./time.ts";
import { PageHeader } from "../ui.tsx";

type E = { at: string; subject: string; profile: string; id: string; rating: "up" | "down"; comment?: string; question?: string; answer?: string };
const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function Feedback() {
  const [f, setF] = useState({ from: utcDay(Date.now() - 29 * 86_400_000), to: utcDay(Date.now()), rating: "" });
  const [list, setList] = useState<E[] | null>(null);
  const [more, setMore] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const seq = useRef(0); // only the newest query may write the result
  const load = useCallback((x: typeof f) => {
    const q = new URLSearchParams({ from: x.from, to: x.to, limit: "1000" });
    if (x.rating) q.set("rating", x.rating);
    const my = ++seq.current;
    setBusy(true);
    api<{ entries: E[]; truncated: boolean }>(`/v1/admin/feedback?${q}`).then((r) => { if (my !== seq.current) return; setList(r.entries); setMore(r.truncated); setErr(""); }, (e) => { if (my !== seq.current) return; setList(null); setErr(errText(e)); }).finally(() => { if (my === seq.current) setBusy(false); });
  }, []);
  useEffect(() => { load(f); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const up = (list ?? []).filter((e) => e.rating === "up").length, down = (list ?? []).length - up;
  return (
    <>
      <PageHeader title="답 평가" desc="사용자가 채팅 답에 남긴 좋아요·싫어요입니다. 답은 앞 200자 발췌로 식별하고 400일 보관합니다. 조회 날짜는 UTC 기준입니다." />
      {err && <p role="alert" className="alert">{err}</p>}
      <form className="toolbar" onSubmit={(e) => { e.preventDefault(); load(f); }}>
        <label className="check">시작일(UTC) <input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></label>
        <label className="check">종료일(UTC) <input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></label>
        <label className="check">평가 <select value={f.rating} onChange={(e) => setF({ ...f, rating: e.target.value })}><option value="">전체</option><option value="up">좋아요</option><option value="down">싫어요</option></select></label>
        <button type="submit" disabled={busy || !f.from || !f.to}>{busy ? "조회 중…" : "조회"}</button>
      </form>
      {list && <p>좋아요 {up}건 · 싫어요 {down}건</p>}
      {more && <p className="alert info">더 있습니다 — 기간을 줄이세요</p>}
      <div className="table-wrap scroll">
        <table className="data">
          <thead><tr><th>시각</th><th>사용자</th><th>평가</th><th>의견</th><th>질문</th><th>답(발췌)</th><th>세션</th></tr></thead>
          <tbody>
            {(list ?? []).map((e, i) => (
              <tr key={i}>
                <td title={`UTC ${e.at}`}>{fmt(e.at)}</td><td>{e.subject}</td>
                <td><span className={e.rating === "down" ? "badge err" : "badge success"}>{e.rating === "up" ? "좋아요" : "싫어요"}</span></td>
                <td>{e.comment ?? "-"}</td><td>{e.question ?? "-"}</td><td>{e.answer ?? "-"}</td>
                <td className="mono">{e.profile} {e.id}</td>
              </tr>))}
            {list && !list.length && <tr><td colSpan={7} className="none">기록이 없습니다</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
