import { useCallback, useEffect, useState } from "react";
import { api, errText } from "../api.ts";
import { Icon } from "../icons.tsx";
import { ProfilePicker } from "./ProfilePicker.tsx";
import { expired, fmt } from "./time.ts";

const dayStr = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

type K = { id: string; subject: string; profiles: string[]; admin: boolean; canWriteBaseSession: boolean; expiresAt?: string; createdAt: string; stored: boolean };

export function Keys() {
  const [list, setList] = useState<K[]>([]);
  const [err, setErr] = useState("");
  const [confirm, setConfirm] = useState("");
  const [issued, setIssued] = useState(""); // component state only: never persisted or logged; gone when the screen unmounts
  const [shownId, setShownId] = useState(""); // which row's key is in the panel; "" right after issuing
  const [note, setNote] = useState("");
  const [f, setF] = useState({ subject: "", profiles: [] as string[], admin: false, base: false, expires: "" });
  const [badDate, setBadDate] = useState(false); // a partly typed date input reports value "" but badInput
  const [busy, setBusy] = useState(false);
  const [known, setKnown] = useState<string[] | null>(null); // null: loading or failed
  const [knownErr, setKnownErr] = useState("");
  const [q, setQ] = useState("");
  useEffect(() => { api<{ name: string }[]>("/v1/admin/profiles").then((l) => setKnown(l.map((p) => p.name)), (e) => setKnownErr(errText(e))); }, []);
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
        subject: f.subject, profiles: f.profiles,
        ...(f.admin ? { admin: true } : {}), ...(f.base ? { canWriteBaseSession: true } : {}),
        ...(expiresAt ? { expiresAt } : {}),
      } });
      setIssued(r.key); setShownId(r.id); setNote(""); setErr(""); setF({ subject: "", profiles: [] as string[], admin: false, base: false, expires: "" }); setBadDate(false); reload();
    } catch (x) { setErr(errText(x)); } finally { setBusy(false); }
  };
  // navigator.clipboard is missing on plain-http origins, so a sync throw must land in the same fallback
  const copy = () => Promise.resolve().then(() => navigator.clipboard.writeText(issued)).then(() => setNote("복사했습니다"), () => setNote("복사할 수 없습니다. 키를 직접 선택해 복사하세요."));
  const revoke = async (id: string) => { try { await api(`/v1/admin/keys/${encodeURIComponent(id)}`, { method: "DELETE" }); setConfirm(""); if (id === shownId) setIssued(""); reload(); } catch (x) { setErr(errText(x)); } };
  const show = async (id: string) => {
    try { const r = await api<{ key: string }>(`/v1/admin/keys/${encodeURIComponent(id)}/key`); setIssued(r.key); setShownId(id); setNote(""); setErr(""); }
    catch (x) { setErr((x as { status?: number }).status === 404 ? "이 키는 원문이 저장돼 있지 않습니다" : errText(x)); }
  };
  const shown = list.filter((k) => `${k.subject}
${k.id}`.toLowerCase().includes(q.trim().toLowerCase()));
  const stored = list.find((k) => k.id === shownId)?.stored;
  return (
    <>
      <h2>인증키</h2>
      {err && <p role="alert" className="alert">{err}</p>}
      {knownErr && <p role="alert" className="alert">프로파일 목록: {knownErr}</p>}
      {issued && (
        <div className="issued" role="region" aria-label="발급된 키">
          <strong>{stored === false ? "키는 지금 한 번만 표시됩니다(COOKIE_SECRET이 없어 원문을 저장하지 않음). 안전한 곳에 복사해 두세요." : `키 ${shownId} · 이 목록의 '보기'로 다시 볼 수 있습니다.`}</strong>
          <div className="key-row">
            <input readOnly aria-label="발급된 키" value={issued} onFocus={(e) => e.target.select()} />
            <button className="primary" onClick={copy}><Icon name="copy" />복사</button>
            <button onClick={() => { setIssued(""); setShownId(""); setNote(""); }}>닫기</button>
          </div>
          {note && <p role="status" className="muted">{note}</p>}
        </div>
      )}
      <form className="card form-row" onSubmit={issue} aria-label="새 키 발급">
        <input required aria-label="대상" placeholder="대상" value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} />
        <ProfilePicker known={known} value={f.profiles} onChange={(profiles) => setF({ ...f, profiles })} />
        <label className="check"><input type="checkbox" checked={f.admin} onChange={(e) => setF({ ...f, admin: e.target.checked })} /> 관리자</label>
        <label className="check"><input type="checkbox" checked={f.base} onChange={(e) => setF({ ...f, base: e.target.checked })} /> 기준 세션</label>
        <label className="check">만료 <input type="date" min={dayStr(new Date())} value={f.expires} onChange={(e) => { setBadDate(e.target.validity.badInput); setF({ ...f, expires: e.target.value }); }} /></label>
        <button className="primary" disabled={busy}>발급</button>
      </form>
      <input type="search" aria-label="검색" placeholder="검색 (대상 또는 ID)" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="table-wrap">
        <table className="data">
          <thead><tr><th>ID</th><th>대상</th><th>프로파일</th><th>관리자</th><th>기준 세션</th><th>발급일</th><th>만료</th><th><span className="sr-only">작업</span></th></tr></thead>
          <tbody>{shown.map((k) => (
            <tr key={k.id}>
              <td className="mono">{k.id}</td><td className="nowrap">{k.subject}</td><td>{k.profiles.join(", ")}</td><td>{k.admin ? <span className="badge accent">예</span> : ""}</td><td>{k.canWriteBaseSession ? <span className="badge">예</span> : ""}</td><td className="nowrap" title={k.createdAt}>{fmt(k.createdAt)}</td><td className="nowrap" title={k.expiresAt}>{fmt(k.expiresAt)}{expired(k.expiresAt) && <> <span className="badge err">만료</span></>}</td>
              <td className="nowrap">{k.stored && <button className="sm" onClick={() => show(k.id)}>보기</button>} {confirm === k.id
                ? <span className="confirm">폐기할까요? <button className="danger sm" onClick={() => revoke(k.id)}>예</button><button className="sm" onClick={() => setConfirm("")}>아니오</button></span>
                : <button className="danger sm" onClick={() => setConfirm(k.id)}>폐기</button>}</td>
            </tr>))}
            {!shown.length && <tr><td colSpan={8} className="none">{list.length ? "검색 결과가 없습니다" : "발급된 키가 없습니다"}</td></tr>}</tbody>
        </table>
      </div>
    </>
  );
}
