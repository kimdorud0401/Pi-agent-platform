import { useCallback, useEffect, useState } from "react";
import { api, errText } from "../api.ts";
import { PageHeader } from "../ui.tsx";
import { CLOCK_WARN_MS } from "./server-warnings.ts";
import type { ServerRow as S } from "./server-warnings.ts";


export function Servers() {
  const [list, setList] = useState<S[] | null>(null);
  const [err, setErr] = useState("");
  const reload = useCallback(() => { api<S[]>("/v1/admin/servers").then((l) => { setList(l); setErr(""); }, (e) => setErr(errText(e))); }, []);
  useEffect(() => { reload(); const t = setInterval(reload, 10_000); return () => clearInterval(t); }, [reload]);
  return (
    <>
      <PageHeader title="서버"><button onClick={reload}>새로고침</button></PageHeader>
      {err && <p role="alert" className="alert">{err}</p>}
      <div className="table-wrap">
        <table className="data">
          <thead><tr><th>주소</th><th className="num">활성 세션</th><th className="num">최대</th><th className="num">시계 차이</th><th>상태</th></tr></thead>
          <tbody>
            {(list ?? []).map((s) => (
              <tr key={s.addr}>
                <td className="mono">{s.addr}</td><td className="num">{s.active}</td><td className="num">{s.max ?? "-"}</td>
                <td className="num">{typeof s.clockSkewMs === "number" ? <span className={Math.abs(s.clockSkewMs) > CLOCK_WARN_MS ? "badge err" : undefined}>{(s.clockSkewMs / 1000).toFixed(1)}초</span> : "-"}</td>
                <td>{s.stale ? <span className="badge err">중단됨</span> : !s.ok ? <span className="badge err">응답 없음</span> : s.draining ? <span className="badge">내리는 중</span> : <span className="badge success">정상</span>}</td>
              </tr>))}
            {list && !list.length && <tr><td colSpan={5} className="none">살아 있는 에이전트 서버가 없습니다</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
