import { useCallback, useEffect, useState } from "react";
import { api, errText } from "./api.ts";
import { Icon } from "./icons.tsx";

export type SessionMeta = { id: string; profile: string; owner: string; lot?: string; name?: string; model?: string; contextPct?: number; createdAt: string; lastUsedAt: string };

const label = (s: SessionMeta) => s.name || s.lot || s.id.slice(0, 8);

export function Sessions({ profile, subject, selected, onSelect }: { profile: string; subject: string; selected: SessionMeta | null; onSelect: (s: SessionMeta | null) => void }) {
  const [lot, setLot] = useState("");
  const [list, setList] = useState<SessionMeta[]>([]);
  const [err, setErr] = useState("");
  const [newLot, setNewLot] = useState("");
  const [confirmId, setConfirmId] = useState("");
  const [editId, setEditId] = useState("");
  const [editName, setEditName] = useState("");
  const q = `/v1/sessions?profile=${encodeURIComponent(profile)}${lot ? `&lot=${encodeURIComponent(lot)}` : ""}`;
  const reload = useCallback(() => { api<SessionMeta[]>(q).then((l) => { setList(l); setErr(""); }, (e) => setErr(errText(e))); }, [q]);
  useEffect(reload, [reload]);
  // The chat updates the selected session's meta (model switch); keep the list entry in step so reselecting it shows the same.
  useEffect(() => { if (selected) setList((l) => l.map((x) => (x.id === selected.id ? selected : x))); }, [selected]);
  const run = async (f: () => Promise<SessionMeta | void>) => {
    try { const s = await f(); reload(); if (s) onSelect(s); } catch (e) { setErr(errText(e)); }
  };
  const create = () => run(() => api<SessionMeta>("/v1/sessions", { method: "POST", body: { profile, ...(newLot ? { lot: newLot } : {}), } }).then((s) => { setNewLot(""); return s; }));
  const del = (s: SessionMeta) => run(async () => {
    await api(`/v1/sessions/${s.profile}/${s.id}`, { method: "DELETE" });
    setConfirmId("");
    if (selected?.id === s.id) onSelect(null);
  });
  const startEdit = (s: SessionMeta) => { setEditId(s.id); setEditName(label(s)); setConfirmId(""); };
  // Saves the new name; only a selected session is reselected, so renaming another one does not switch the chat.
  const rename = (s: SessionMeta) => run(async () => {
    const m = await api<SessionMeta>(`/v1/sessions/${s.profile}/${s.id}/name`, { method: "PUT", body: { name: editName.trim() } });
    setEditId("");
    if (selected?.id === s.id) return m;
  });
  const item = (s: SessionMeta) => {
    const sel = selected?.id === s.id;
    if (editId === s.id) return (
      <li key={s.id} className={sel ? "sel" : ""}>
        <input className="rename" aria-label="세션 이름" maxLength={100} autoFocus value={editName} onChange={(e) => setEditName(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing && editName.trim()) void rename(s); else if (e.key === "Escape") setEditId(""); }} />
        <button className="sm" disabled={!editName.trim()} onClick={() => void rename(s)}>저장</button>
        <button className="sm" onClick={() => setEditId("")}>취소</button>
      </li>
    );
    return (
      <li key={s.id} className={sel ? "sel" : ""}>
        <button className="pick" aria-current={sel ? "true" : undefined} onClick={() => onSelect(s)}>
          <span className="name">{label(s)}</span>
          {s.lot && s.lot !== label(s) && <span className="badge">{s.lot}</span>}
          {s.owner !== subject && <span className="badge" title="소유자">{s.owner}</span>}
        </button>
        {confirmId === s.id
          ? <span className="confirm">삭제할까요? <button className="danger sm" onClick={() => del(s)}>예</button><button className="sm" onClick={() => setConfirmId("")}>아니오</button></span>
          : <>
              <button className="ghost icon" title="이름 바꾸기" aria-label="이름 바꾸기" onClick={() => startEdit(s)}><Icon name="edit" /></button>
              <button className="ghost icon" title="삭제" aria-label="삭제" onClick={() => setConfirmId(s.id)}><Icon name="trash" /></button>
            </>}
      </li>
    );
  };
  const mine = list.filter((s) => s.owner === subject), others = list.filter((s) => s.owner !== subject);
  return (
    <>
      <input type="search" aria-label="lot 검색" placeholder="lot 검색" value={lot} onChange={(e) => setLot(e.target.value)} />
      {err && <p role="alert" className="alert">{err}</p>}
      <section aria-labelledby="h-mine">
        <h3 id="h-mine">내 세션</h3>
        <ul className="list">{mine.map((s) => item(s))}{!mine.length && <li className="none">없음</li>}</ul>
      </section>
      {others.length > 0 && (
        <section aria-labelledby="h-others">
          <h3 id="h-others">다른 사용자 세션</h3>
          <ul className="list">{others.map((s) => item(s))}</ul>
        </section>
      )}
      <div className="new">
        <input aria-label="새 세션 lot (선택)" placeholder="lot (선택)" value={newLot} onChange={(e) => setNewLot(e.target.value)} />
        <div className="new-row"><span />
          <button className="primary" onClick={create}><Icon name="plus" />새 세션</button>
        </div>
      </div>
    </>
  );
}
