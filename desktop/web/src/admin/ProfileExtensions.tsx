import { useEffect, useState } from "react";
import { api, errText } from "../api.ts";

type E = { source: string; kind: "npm" | "git" | "local"; installed: boolean | null; warning?: "relative" | "missing" };
type R = { autoLoad: boolean; files: { name: string; kind: string }[]; packages: E[]; extensions: E[] };
const WARN = { relative: "상대 경로는 세션이 agent 폴더를 복사하면 깨집니다. 절대 경로로 적으세요", missing: "오프라인 모드라 자동 설치되지 않습니다" };

// Read-only list of this profile's Pi packages/extensions (settings.json + agent/extensions/).
export function ProfileExtensions({ base }: { base: string }) {
  const [r, setR] = useState<R | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => { api<R>(`${base}/extensions`).then(setR, (e) => setErr(errText(e))); }, [base]);
  const rows = (title: string, list: E[]) => (
    <>
      <h5>{title}</h5>
      {list.length === 0 ? <p className="muted">없음</p> : (
        <div className="table-wrap"><table>
          <thead><tr><th>출처</th><th>종류</th><th>상태</th></tr></thead>
          <tbody>{list.map((x, i) => (
            <tr key={i}>
              <td>{x.source}</td><td>{x.kind}</td>
              <td>{x.installed === true ? "설치됨" : x.installed === false ? "미설치" : "확인 불가"}{(x.warning || x.installed === false) && <p className="muted" role="alert">{WARN[x.warning ?? "missing"]}</p>}</td>
            </tr>))}</tbody>
        </table></div>)}
    </>
  );
  return (
    <section className="editor" aria-label="확장 목록">
      <h4>확장 목록</h4>
      <p className="muted">읽기 전용입니다. 바꾸려면 NFS의 settings.json을 고칩니다.</p>
      {err && <p role="alert" className="alert">{err}</p>}
      {r && (
        <>
          {!r.autoLoad && <p role="alert" className="alert">확장 자동 로드가 꺼져 있어 아래 항목은 읽히지 않습니다</p>}
          {rows("패키지", r.packages)}
          {rows("확장 경로", r.extensions)}
          <h5>agent/extensions 폴더</h5>
          {r.files.length === 0 ? <p className="muted">없음</p> : <ul className="list">{r.files.map((f) => <li key={f.name}>{f.name} <span className="muted">({f.kind})</span></li>)}</ul>}
        </>)}
    </section>
  );
}
