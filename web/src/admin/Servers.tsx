import { useCallback, useEffect, useState } from "react";
import { api, errText } from "../api.ts";
import { PageHeader } from "../ui.tsx";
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
          <thead><tr><th>주소</th><th className="num">활성 세션</th><th className="num">최대</th><th>상태</th></tr></thead>
          <tbody>
            {(list ?? []).map((s) => (
              <tr key={s.addr}>
                <td className="mono">{s.addr}</td><td className="num">{s.active}</td><td className="num">{s.max ?? "-"}</td>
                <td>{s.stale ? <span className="badge err">중단됨</span> : s.ok ? <span className="badge success">정상</span> : <span className="badge err">응답 없음</span>}</td>
              </tr>))}
            {list && !list.length && <tr><td colSpan={4} className="none">살아 있는 에이전트 서버가 없습니다</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
