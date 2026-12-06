import { useCallback, useEffect, useRef, useState } from "react";
import { api, errText } from "../api.ts";
import { fmt } from "./time.ts";
import { PageHeader } from "../ui.tsx";

type E = { at: string; event: string; subject: string; method: string; route: string; status: number; target?: string; command?: string; profile?: string; id?: string; lot?: string; extraWrite?: string[]; free?: string; code?: string };
const LABEL: Record<string, string> = { admin: "관리 변경", login: "로그인", login_failed: "로그인 실패", lockout: "로그인 잠금", password_change: "비밀번호 변경", password_change_failed: "비밀번호 변경 실패", key_reveal: "키 보기", upload: "파일 첨부", session_paths: "세션 쓰기 경로", extension_install: "확장 설치", extension_install_failed: "확장 설치 실패" };
const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function Audit() {
  const [f, setF] = useState({ from: utcDay(Date.now() - 6 * 86_400_000), to: utcDay(Date.now()), subject: "", limit: "200" });
  const [list, setList] = useState<E[] | null>(null);
  const [more, setMore] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const seq = useRef(0); // only the newest query may write the result
  const load = useCallback((x: typeof f) => {
    const q = new URLSearchParams({ from: x.from, to: x.to, limit: x.limit });
    if (x.subject.trim()) q.set("subject", x.subject.trim());
    const my = ++seq.current;
    setBusy(true);
    api<{ entries: E[]; truncated: boolean }>(`/v1/admin/audit?${q}`).then((r) => { if (my !== seq.current) return; setList(r.entries); setMore(r.truncated); setErr(""); }, (e) => { if (my !== seq.current) return; setList(null); setErr(errText(e)); }).finally(() => { if (my === seq.current) setBusy(false); });
  }, []);
  useEffect(() => { load(f); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <PageHeader title="감사 로그" desc="관리 변경, 로그인(성공·실패·잠금), 본인 비밀번호 변경, 인증키 보기를 기록합니다. 본문·키·비밀번호는 기록하지 않고 90일 보관합니다. 조회 날짜는 UTC 기준이고 시각은 이 PC의 시간대로 보입니다(마우스를 올리면 UTC)." />
      {err && <p role="alert" className="alert">{err}</p>}
      <form className="toolbar" onSubmit={(e) => { e.preventDefault(); load(f); }}>
        <label className="check">시작일(UTC) <input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></label>
        <label className="check">종료일(UTC) <input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></label>
        <label className="check">사용자 <input value={f.subject} placeholder="사용자 또는 대상" onChange={(e) => setF({ ...f, subject: e.target.value })} /></label>
        <label className="check">건수 <select value={f.limit} onChange={(e) => setF({ ...f, limit: e.target.value })}>{["100", "200", "500", "1000"].map((n) => <option key={n}>{n}</option>)}</select></label>
        <button type="submit" disabled={busy || !f.from || !f.to}>{busy ? "조회 중…" : "조회"}</button>
      </form>
      {more && <p className="alert info">더 있습니다 — 기간을 줄이거나 사용자를 지정하세요</p>}
      <div className="table-wrap scroll">
        <table className="data">
          <thead><tr><th>시각</th><th>사용자</th><th>동작</th><th>대상</th><th>결과</th></tr></thead>
          <tbody>
            {(list ?? []).map((e, i) => (
              <tr key={i}>
                <td title={`UTC ${e.at}`}>{fmt(e.at)}</td><td>{e.subject}</td>
                <td>{LABEL[e.event] ?? e.event} <span className="mono">{e.method} {e.route}</span></td>
                <td className="mono">{[e.target, e.command, e.profile, e.id, e.lot, e.extraWrite?.join(", "), e.free === "1" ? "자유 프로파일" : "", e.code ? `(까닭: ${e.code})` : ""].filter(Boolean).join(" ") || "-"}</td>
                <td><span className={e.status >= 400 ? "badge err" : "badge"}>{e.status}</span></td>
              </tr>))}
            {list && !list.length && <tr><td colSpan={5} className="none">기록이 없습니다</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
