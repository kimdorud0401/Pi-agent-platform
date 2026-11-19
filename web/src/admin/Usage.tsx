import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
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
      <Limits />
    </>
  );
}

type L = { tokens?: number; cost?: number };
type Doc = { userDefault?: L; users?: Record<string, L>; profiles?: Record<string, L> };
type LRow = { kind: "user" | "profile"; key: string; tokens: string; cost: string };
const toRow = (kind: LRow["kind"], key: string, l: L = {}): LRow => ({ kind, key, tokens: l.tokens?.toString() ?? "", cost: l.cost?.toString() ?? "" });
// Empty inputs are left out; a row with no number at all means "no limit" and is not saved.
const toL = (r: { tokens: string; cost: string }): L | null => {
  const l: L = { ...(r.tokens.trim() ? { tokens: Number(r.tokens) } : {}), ...(r.cost.trim() ? { cost: Number(r.cost) } : {}) };
  return Object.keys(l).length ? l : null;
};

function Limits() {
  const [def, setDef] = useState(toRow("user", ""));
  const [rows, setRows] = useState<LRow[]>([]);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const show = (d: Doc) => { setDef(toRow("user", "", d.userDefault)); setRows([...Object.entries(d.profiles ?? {}).map(([k, l]) => toRow("profile", k, l)), ...Object.entries(d.users ?? {}).map(([k, l]) => toRow("user", k, l))]); };
  const [loaded, setLoaded] = useState(false); // PUT replaces the whole document: never save over a document we could not read
  useEffect(() => { api<Doc>("/v1/admin/limits").then((d) => { show(d); setLoaded(true); }, (e) => setErr(errText(e))); }, []);
  const set = (i: number, patch: Partial<LRow>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const save = (e: FormEvent) => {
    e.preventDefault();
    const doc: Doc = {};
    const d = toL(def);
    if (d) doc.userDefault = d;
    for (const r of rows) {
      const l = toL(r);
      if (!l || !r.key.trim()) continue;
      const m = r.kind === "user" ? (doc.users ??= {}) : (doc.profiles ??= {});
      m[r.key.trim()] = l;
    }
    setBusy(true); setMsg(""); setErr("");
    api<Doc>("/v1/admin/limits", { method: "PUT", body: doc }).then((r) => { show(r); setMsg("저장했습니다"); }, (x) => setErr(errText(x))).finally(() => setBusy(false));
  };
  const num = (v: string, on: (v: string) => void, label: string, int: boolean) =>
    <input type="number" min={int ? 1 : 0} step={int ? 1 : "any"} aria-label={label} placeholder="무제한" value={v} onChange={(e) => on(e.target.value)} />;
  return (
    <form className="card" aria-label="하루 한도" onSubmit={save}>
      <h3>하루 한도</h3>
      <p className="muted">UTC 기준 하루. 진행 중인 턴이 끝난 뒤 집계되므로 조금 넘을 수 있습니다. 토큰은 입력+출력, 비용은 USD입니다. 빈 칸은 무제한이고, 사용자별 행이 있으면 그 사용자에게는 기본 사용자 한도 대신 그 행만 씁니다.</p>
      {err && <p role="alert" className="alert">{err}</p>}
      <div className="form-row">
        <span>기본 사용자 한도</span>
        <label className="check">토큰 {num(def.tokens, (tokens) => setDef({ ...def, tokens }), "기본 사용자 토큰 한도", true)}</label>
        <label className="check">비용(USD) {num(def.cost, (cost) => setDef({ ...def, cost }), "기본 사용자 비용 한도", false)}</label>
      </div>
      <div className="table-wrap">
        <table className="data">
          <thead><tr><th>종류</th><th>이름</th><th>토큰</th><th>비용(USD)</th><th><span className="sr-only">작업</span></th></tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                <td><select aria-label="종류" value={r.kind} onChange={(e) => set(i, { kind: e.target.value as LRow["kind"] })}><option value="profile">프로파일</option><option value="user">사용자</option></select></td>
                <td><input required aria-label="이름" placeholder={r.kind === "user" ? "사번" : "프로파일 이름"} maxLength={200} value={r.key} onChange={(e) => set(i, { key: e.target.value })} /></td>
                <td>{num(r.tokens, (tokens) => set(i, { tokens }), "토큰 한도", true)}</td>
                <td>{num(r.cost, (cost) => set(i, { cost }), "비용 한도", false)}</td>
                <td><button type="button" className="danger sm" onClick={() => setRows(rows.filter((_, j) => j !== i))}>삭제</button></td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={5} className="none">프로파일별·사용자별 한도가 없습니다</td></tr>}
          </tbody>
        </table>
      </div>
      <div className="actions">
        <button type="button" onClick={() => setRows([...rows, toRow("profile", "")])}>행 추가</button>
        <button className="primary" disabled={busy || !loaded}>{busy ? "저장 중…" : "저장"}</button>
        {msg && <span role="status" className="muted">{msg}</span>}
      </div>
    </form>
  );
}
