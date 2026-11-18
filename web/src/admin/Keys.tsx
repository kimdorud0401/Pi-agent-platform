import { useCallback, useEffect, useState } from "react";
import { api, errText } from "../api.ts";
import { Icon } from "../icons.tsx";

const parseList = (s: string) => [...new Set(s.split(",").map((x) => x.trim()).filter(Boolean))];
const dayStr = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

type K = { id: string; subject: string; profiles: string[]; admin: boolean; canWriteBaseSession: boolean; expiresAt?: string; createdAt: string };

export function Keys() {
  const [list, setList] = useState<K[]>([]);
  const [err, setErr] = useState("");
  const [confirm, setConfirm] = useState("");
  const [issued, setIssued] = useState(""); // component state only: never persisted or logged; gone when the screen unmounts
  const [note, setNote] = useState("");
  const [f, setF] = useState({ subject: "", profiles: "", admin: false, base: false, expires: "" });
  const [badDate, setBadDate] = useState(false); // a partly typed date input reports value "" but badInput
  const [busy, setBusy] = useState(false);
  const reload = useCallback(() => { api<K[]>("/v1/admin/keys").then((l) => { setList(l); setErr(""); }, (e) => setErr(errText(e))); }, []);
  useEffect(reload, [reload]);
  const issue = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    let expiresAt: string | undefined;
    if (badDate) { setErr("만료일을 끝까지 입력하거나 비우세요"); return; }
    if (f.expires) {
      const [y, m, d] = f.expires.split("-").map(Number);
      if (f.expires < dayStr(new Date())) { setErr("만료일이 지났습니다"); return; }
      expiresAt = new Date(y, m - 1, d, 23, 59, 59, 999).toISOString(); // valid through the end of that local day
    }
    setBusy(true);
    try {
      const r = await api<{ id: string; key: string }>("/v1/admin/keys", { method: "POST", body: {
        subject: f.subject, profiles: parseList(f.profiles),
        ...(f.admin ? { admin: true } : {}), ...(f.base ? { canWriteBaseSession: true } : {}),
        ...(expiresAt ? { expiresAt } : {}),
      } });
      setIssued(r.key); setNote(""); setErr(""); setF({ subject: "", profiles: "", admin: false, base: false, expires: "" }); setBadDate(false); reload();
    } catch (x) { setErr(errText(x)); } finally { setBusy(false); }
  };
  // navigator.clipboard is missing on plain-http origins, so a sync throw must land in the same fallback
  const copy = () => Promise.resolve().then(() => navigator.clipboard.writeText(issued)).then(() => setNote("복사했습니다"), () => setNote("복사할 수 없습니다. 키를 직접 선택해 복사하세요."));
  const revoke = async (id: string) => { try { await api(`/v1/admin/keys/${encodeURIComponent(id)}`, { method: "DELETE" }); setConfirm(""); reload(); } catch (x) { setErr(errText(x)); } };
  return (
    <>
      <h2>인증키</h2>
      {err && <p role="alert" className="alert">{err}</p>}
      {issued && (
        <div className="issued" role="region" aria-label="발급된 키">
          <strong>키는 지금 한 번만 표시됩니다. 안전한 곳에 복사해 두세요.</strong>
          <div className="key-row">
            <input readOnly aria-label="발급된 키" value={issued} onFocus={(e) => e.target.select()} />
            <button className="primary" onClick={copy}><Icon name="copy" />복사</button>
            <button onClick={() => { setIssued(""); setNote(""); }}>닫기</button>
          </div>
          {note && <p role="status" className="muted">{note}</p>}
        </div>
      )}
      <form className="card form-row" onSubmit={issue} aria-label="새 키 발급">
        <input required aria-label="대상" placeholder="대상" value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} />
        <input aria-label="프로파일 (쉼표 구분)" placeholder="프로파일 (쉼표 구분)" value={f.profiles} onChange={(e) => setF({ ...f, profiles: e.target.value })} />
        <label className="check"><input type="checkbox" checked={f.admin} onChange={(e) => setF({ ...f, admin: e.target.checked })} /> 관리자</label>
        <label className="check"><input type="checkbox" checked={f.base} onChange={(e) => setF({ ...f, base: e.target.checked })} /> 기준 세션</label>
        <label className="check">만료 <input type="date" min={dayStr(new Date())} value={f.expires} onChange={(e) => { setBadDate(e.target.validity.badInput); setF({ ...f, expires: e.target.value }); }} /></label>
        <button className="primary" disabled={busy}>발급</button>
      </form>
      <div className="table-wrap">
        <table className="data">
          <thead><tr><th>ID</th><th>대상</th><th>프로파일</th><th>관리자</th><th>기준 세션</th><th>만료</th><th><span className="sr-only">작업</span></th></tr></thead>
          <tbody>{list.map((k) => (
            <tr key={k.id}>
              <td className="mono">{k.id}</td><td className="nowrap">{k.subject}</td><td>{k.profiles.join(", ")}</td><td>{k.admin ? <span className="badge accent">예</span> : ""}</td><td>{k.canWriteBaseSession ? <span className="badge">예</span> : ""}</td><td className="nowrap">{k.expiresAt ?? "-"}</td>
              <td className="nowrap">{confirm === k.id
                ? <span className="confirm">폐기할까요? <button className="danger sm" onClick={() => revoke(k.id)}>예</button><button className="sm" onClick={() => setConfirm("")}>아니오</button></span>
                : <button className="danger sm" onClick={() => setConfirm(k.id)}>폐기</button>}</td>
            </tr>))}
            {!list.length && <tr><td colSpan={7} className="none">발급된 키가 없습니다</td></tr>}</tbody>
        </table>
      </div>
    </>
  );
}
