import { useCallback, useEffect, useRef, useState } from "react";
import { api, errText } from "../api.ts";
import { fmt } from "./time.ts";
import { PageHeader } from "../ui.tsx";
import { alongText, childCount } from "../session-groups.ts";

type S = { id: string; profile: string; owner: string; lot?: string; name?: string; parent?: string; createdAt: string; lastUsedAt: string };
const label = (s: S) => s.name || s.lot || s.id.slice(0, 8);

export function AllSessions() {
  const [profiles, setProfiles] = useState<string[] | null>(null);
  const [profile, setProfile] = useState("");
  const [list, setList] = useState<S[] | null>(null);
  const [q, setQ] = useState("");
  const [days, setDays] = useState("");
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const cur = useRef(profile); // a response for a profile that is no longer selected is dropped
  cur.current = profile;
  useEffect(() => { api<{ name: string }[]>("/v1/admin/profiles").then((l) => { const n = l.map((p) => p.name); setProfiles(n); setProfile((c) => c || n[0] || ""); }, (e) => { setErr(errText(e)); setProfiles([]); }); }, []);
  // Resolves after the list loaded; returns the load error so callers can set it last.
  const reload = useCallback(() => profile
    ? api<S[]>(`/v1/sessions?profile=${encodeURIComponent(profile)}`).then((l) => { if (cur.current !== profile) return ""; setList(l.filter((s) => s.profile === profile).sort((a, b) => +new Date(a.lastUsedAt) - +new Date(b.lastUsedAt))); return ""; }, (e) => { if (cur.current !== profile) return ""; setList([]); return errText(e); })
    : Promise.resolve(""), [profile]);
  useEffect(() => { setList(null); setSel(new Set()); setAsk(false); setErr(""); reload().then((m) => { if (m) setErr(m); }); }, [reload]);
  const needle = q.trim().toLowerCase(), d = Number(days);
  const shown = (list ?? []).filter((s) =>
    (!needle || [s.owner, s.name, s.lot, s.id].some((x) => x?.toLowerCase().includes(needle))) &&
    (!days || !(d >= 0) || Date.now() - +new Date(s.lastUsedAt) > d * 86400000));
  const picked = shown.filter((s) => sel.has(s.id)); // only visible rows are deleted
  // A picked parent takes its delegated sessions with it: those are not sent again (a second DELETE would be 404), the rest are counted for the question.
  const sent = picked.filter((s) => !(s.parent && picked.some((x) => x.id === s.parent)));
  const along = sent.reduce((n, s) => n + childCount((list ?? []).filter((c) => !picked.includes(c)), s.id), 0);
  const toggle = (s: S, on: boolean) => setSel((p) => { const n = new Set(p); if (on) n.add(s.id); else n.delete(s.id); return n; });
  const allShown = shown.length > 0 && shown.every((s) => sel.has(s.id));
  const selectAll = () => setSel(allShown ? new Set([...sel].filter((k) => !shown.some((s) => s.id === k))) : new Set([...sel, ...shown.map((s) => s.id)]));
  const remove = async () => {
    setBusy(true); setErr("");
    let m = "";
    try { for (const s of sent) await api(`/v1/sessions/${encodeURIComponent(s.profile)}/${encodeURIComponent(s.id)}`, { method: "DELETE" }); }
    catch (e) { m = errText(e); }
    const l = await reload();
    setSel(new Set()); setAsk(false); setBusy(false); setErr(m || l);
  };
  return (
    <>
      <PageHeader title="세션" />
      {err && <p role="alert" className="alert">{err}</p>}
      {profiles && !profiles.length ? <p className="empty-state">프로파일이 없습니다</p> : (
        <>
          <div className="toolbar">
            <select aria-label="프로파일" disabled={busy} value={profile} onChange={(e) => setProfile(e.target.value)}>{(profiles ?? []).map((n) => <option key={n}>{n}</option>)}</select>
            <input type="search" aria-label="검색" placeholder="검색 (소유자·이름·lot·ID)" value={q} onChange={(e) => setQ(e.target.value)} />
            <label className="check"><input type="number" min={0} aria-label="안 쓴 일수" value={days} onChange={(e) => setDays(e.target.value)} /> 일 넘게 안 쓴 것만</label>
            <button disabled={!shown.length} onClick={selectAll}>{allShown ? "선택 해제" : "전체 선택"}</button>
            {ask
              ? <span className="confirm">{picked.length}개를 지울까요? 되돌릴 수 없습니다.{along ? ` ${alongText(along)}` : ""}<button className="danger sm" disabled={busy} onClick={remove}>예</button><button className="sm" disabled={busy} onClick={() => setAsk(false)}>아니오</button></span>
              : <button className="danger" disabled={!picked.length} onClick={() => setAsk(true)}>선택한 세션 삭제 ({picked.length})</button>}
          </div>
          <div className="table-wrap scroll">
            <table className="data">
              <thead><tr><th><span className="sr-only">선택</span></th><th>이름</th><th>소유자</th><th>lot</th><th>만든 시각</th><th>마지막 사용</th></tr></thead>
              <tbody>
                {shown.map((s) => <tr key={s.id}>
                  <td><input type="checkbox" aria-label={`${label(s)} 선택`} checked={sel.has(s.id)} onChange={(e) => toggle(s, e.target.checked)} /></td>
                  <td>{label(s)}</td>
                  <td>{s.owner}</td><td>{s.lot ?? "-"}</td>
                  <td className="nowrap" title={s.createdAt}>{fmt(s.createdAt)}</td><td className="nowrap" title={s.lastUsedAt}>{fmt(s.lastUsedAt)}</td>
                </tr>)}
                {list && !shown.length && <tr><td colSpan={6} className="none">{list.length ? "조건에 맞는 세션이 없습니다" : "세션이 없습니다"}</td></tr>}
                {!list && profile && <tr><td colSpan={6} className="none">불러오는 중…</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}
