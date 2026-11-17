import { useCallback, useEffect, useState } from "react";
import { api, errText } from "./api.ts";

export type SessionMeta = { id: string; profile: string; kind: "base" | "copy" | "plain"; owner: string; lot?: string; source?: string; name?: string; createdAt: string; lastUsedAt: string };

const label = (s: SessionMeta) => s.name || s.lot || s.id.slice(0, 8);

export function Sessions({ profile, canWriteBase, admin, selected, onSelect }: { profile: string; canWriteBase: boolean; admin: boolean; selected: SessionMeta | null; onSelect: (s: SessionMeta | null) => void }) {
  const [lot, setLot] = useState("");
  const [list, setList] = useState<SessionMeta[]>([]);
  const [err, setErr] = useState("");
  const [newLot, setNewLot] = useState("");
  const [asBase, setAsBase] = useState(false);
  const [confirmId, setConfirmId] = useState("");
  const q = `/v1/sessions?profile=${encodeURIComponent(profile)}${lot ? `&lot=${encodeURIComponent(lot)}` : ""}`;
  const reload = useCallback(() => { api<SessionMeta[]>(q).then((l) => { setList(l); setErr(""); }, (e) => setErr(errText(e))); }, [q]);
  useEffect(reload, [reload]);
  const run = async (f: () => Promise<SessionMeta | void>) => {
    try { const s = await f(); reload(); if (s) onSelect(s); } catch (e) { setErr(errText(e)); }
  };
  const create = () => run(() => api<SessionMeta>("/v1/sessions", { method: "POST", body: { profile, ...(newLot ? { lot: newLot } : {}), ...(asBase ? { base: true } : {}) } }).then((s) => { setNewLot(""); return s; }));
  const copy = (s: SessionMeta) => run(() => api<SessionMeta>(`/v1/sessions/${s.profile}/${s.id}/copy`, { method: "POST", body: {} }));
  const del = (s: SessionMeta) => run(async () => {
    await api(`/v1/sessions/${s.profile}/${s.id}`, { method: "DELETE" });
    setConfirmId("");
    if (selected?.id === s.id) onSelect(null);
  });
  const item = (s: SessionMeta, deletable: boolean) => (
    <li key={s.id} className={selected?.id === s.id ? "sel" : ""}>
      <button className="link" onClick={() => onSelect(s)}>{label(s)}</button>
      {s.kind === "base" && <button title="복사" aria-label="복사" onClick={() => copy(s)}>⧉</button>}
      {deletable && (confirmId === s.id
        ? <span> 삭제할까요? <button onClick={() => del(s)}>예</button><button onClick={() => setConfirmId("")}>아니오</button></span>
        : <button title="삭제" aria-label="삭제" onClick={() => setConfirmId(s.id)}>✕</button>)}
    </li>
  );
  const bases = list.filter((s) => s.kind === "base"), mine = list.filter((s) => s.kind !== "base");
  return (
    <div>
      <input placeholder="lot 검색" value={lot} onChange={(e) => setLot(e.target.value)} />
      {err && <p role="alert" className="err">{err}</p>}
      <h3>기준 세션</h3>
      <ul>{bases.map((s) => item(s, admin))}{!bases.length && <li className="muted">없음</li>}</ul>
      <h3>내 세션</h3>
      <ul>{mine.map((s) => item(s, true))}{!mine.length && <li className="muted">없음</li>}</ul>
      <div className="new">
        <input placeholder="lot (선택)" value={newLot} onChange={(e) => setNewLot(e.target.value)} />
        {canWriteBase && <label><input type="checkbox" checked={asBase} onChange={(e) => setAsBase(e.target.checked)} /> 기준</label>}
        <button onClick={create}>+ 새 세션</button>
      </div>
    </div>
  );
}
