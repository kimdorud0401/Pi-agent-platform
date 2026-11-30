import { useCallback, useEffect, useRef, useState } from "react";
import { api, errText } from "./api.ts";
import { Icon } from "./icons.tsx";
import { MAX_EXTRA_PATHS, joinUnder, softIsolationWarning, withPath, type ExtraPath } from "./extra-paths.ts";
import { matchSession } from "./session-filter.ts";
import { groupByWorkspace, workspacePath } from "./workspaces.ts";

export type SessionMeta = { id: string; profile: string; owner: string; lot?: string; workspace?: string; name?: string; model?: string; contextPct?: number; createdAt: string; lastUsedAt: string };

const label = (s: SessionMeta) => s.name || s.lot || s.id.slice(0, 8);

export function Sessions({ profile, subject, selected, onSelect }: { profile: string; subject: string; selected: SessionMeta | null; onSelect: (s: SessionMeta | null) => void }) {
  const [q, setQ] = useState("");
  const [list, setList] = useState<SessionMeta[]>([]);
  const [err, setErr] = useState("");
  const [newLot, setNewLot] = useState("");
  const [xp, setXp] = useState<{ roots: string[]; sessionPaths: boolean; container: boolean; workspace: boolean; free: boolean } | null>(null);
  const [paths, setPaths] = useState<ExtraPath[]>([]);
  const [root, setRoot] = useState(""), [sub, setSub] = useState(""), [subW, setSubW] = useState(false), [pathErr, setPathErr] = useState("");
  useEffect(() => {
    let live = true;
    setPaths([]); setSub(""); setSubW(false); setPathErr(""); setXp(null); setRoot(""); setWsRoot(""); setWsSub(""); setWsErr("");
    api<{ roots: string[]; sessionPaths: boolean; container: boolean; workspace: boolean; free: boolean }>(`/v1/extra-paths?profile=${encodeURIComponent(profile)}`).then((x) => { if (live) { setXp(x); setRoot(x.roots[0] ?? ""); } }, () => { if (live) setXp(null); });
    return () => { live = false; };
  }, [profile]);
  const [wsRoot, setWsRoot] = useState(""), [wsSub, setWsSub] = useState(""), [wsErr, setWsErr] = useState("");
  // A free profile takes any absolute folder: typed whole, no root to pick.
  const free = !!xp?.free;
  const wsOn = !!xp?.workspace && (free || xp.roots.length > 0);
  const hasWs = wsOn && (free ? wsSub.trim() !== "" : wsRoot !== "");
  const isoWarn = xp && !free ? softIsolationWarning(xp.container, hasWs ? [{ path: wsRoot, write: true }, ...paths] : paths, false) : "";
  const addPath = () => {
    const full = joinUnder(root, sub);
    if (full === null) { setPathErr("하위 경로는 상대 경로여야 하고 ..를 쓸 수 없습니다"); return; }
    setPathErr(""); setPaths(withPath(paths, { path: full, ...(subW ? { write: true } : {}) })); setSub(""); setSubW(false);
  };
  const [confirmId, setConfirmId] = useState("");
  const [editId, setEditId] = useState("");
  const [editName, setEditName] = useState("");
  const url = `/v1/sessions?profile=${encodeURIComponent(profile)}`; // 검색은 아래에서 화면에서 거른다
  // Only the newest request may fill the list: a slow answer for the profile left behind must not replace this one's.
  const asked = useRef(0);
  const reload = useCallback(() => { const n = ++asked.current; api<SessionMeta[]>(url).then((l) => { if (n === asked.current) { setList(l); setErr(""); } }, (e) => { if (n === asked.current) setErr(errText(e)); }); }, [url]);
  useEffect(reload, [reload]);
  // The chat updates the selected session's meta (model switch); keep the list entry in step so reselecting it shows the same.
  useEffect(() => { if (selected) setList((l) => l.map((x) => (x.id === selected.id ? selected : x))); }, [selected]);
  const run = async (f: () => Promise<SessionMeta | void>) => {
    try { const s = await f(); reload(); if (s) onSelect(s); } catch (e) { setErr(errText(e)); }
  };
  const create = () => {
    const ws = !hasWs ? undefined : free ? wsSub.trim() : workspacePath(wsRoot, wsSub);
    if (ws === null) { setWsErr("하위 경로는 상대 경로여야 하고 ..를 쓸 수 없습니다"); return; }
    setWsErr("");
    return run(() => api<SessionMeta>("/v1/sessions", { method: "POST", body: { profile, ...(ws ? { workspace: ws } : newLot ? { lot: newLot } : {}), ...(paths.length ? { extraPaths: paths } : {}) } }).then((s) => { setNewLot(""); setPaths([]); setWsRoot(""); setWsSub(""); return s; }));
  };
  const createIn = (workspace: string) => run(() => api<SessionMeta>("/v1/sessions", { method: "POST", body: { profile, workspace } }));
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
  const item = (s: SessionMeta, nested = false) => {
    const sel = selected?.id === s.id;
    if (editId === s.id) return (
      <li key={s.id} className={(sel ? "sel" : "") + (nested ? " in" : "")}>
        <input className="rename" aria-label="세션 이름" maxLength={100} autoFocus value={editName} onChange={(e) => setEditName(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing && editName.trim()) void rename(s); else if (e.key === "Escape") setEditId(""); }} />
        <button className="sm" disabled={!editName.trim()} onClick={() => void rename(s)}>저장</button>
        <button className="sm" onClick={() => setEditId("")}>취소</button>
      </li>
    );
    return (
      <li key={s.id} className={(sel ? "sel" : "") + (nested ? " in" : "")}>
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
  const rows = (l: SessionMeta[], canAdd: boolean) => {
    const { loose, groups } = groupByWorkspace(l);
    return [
      ...loose.map((s) => item(s)),
      ...groups.flatMap((g) => [
        <li key={"ws:" + g.path} className="ws">
          <span className="name" title={g.path}>{g.name}</span>
          {canAdd && xp?.workspace && <button type="button" className="ghost icon" title={`${g.path}에 새 세션`} aria-label={`${g.path}에 새 세션`} onClick={() => void createIn(g.path)}><Icon name="plus" /></button>}
        </li>,
        ...g.sessions.map((s) => item(s, true)),
      ]),
    ];
  };
  const shown = matchSession(list, q);
  const mine = shown.filter((s) => s.owner === subject), others = shown.filter((s) => s.owner !== subject);
  return (
    <>
      <input type="search" aria-label="이름·lot·작업 폴더 검색" placeholder="이름·lot·작업 폴더 검색" value={q} onChange={(e) => setQ(e.target.value)} />
      {err && <p role="alert" className="alert">{err}</p>}
      <section aria-labelledby="h-mine">
        <h3 id="h-mine">내 세션</h3>
        <ul className="list">{rows(mine, true)}{!mine.length && <li className="none">없음</li>}</ul>
      </section>
      {others.length > 0 && (
        <section aria-labelledby="h-others">
          <h3 id="h-others">다른 사용자 세션</h3>
          <ul className="list">{rows(others, false)}</ul>
        </section>
      )}
      <div className="new">
        <input aria-label="새 세션 lot (선택)" placeholder="lot (선택)" disabled={hasWs} title={hasWs ? "작업 폴더 세션은 lot에 묶을 수 없습니다" : undefined} value={newLot} onChange={(e) => setNewLot(e.target.value)} />
        {wsOn && free && <input aria-label="작업 폴더 절대 경로" placeholder="작업 폴더 절대 경로 (선택)" value={wsSub} onChange={(e) => setWsSub(e.target.value)} />}
        {wsOn && !free && (
          <>
            <select aria-label="작업 폴더 상위 폴더" value={wsRoot} onChange={(e) => { setWsRoot(e.target.value); setWsErr(""); }}><option value="">작업 폴더 없음</option>{xp!.roots.map((r) => <option key={r}>{r}</option>)}</select>
            <input aria-label="작업 폴더 하위 경로" placeholder="작업 폴더 하위 경로 (선택)" disabled={!hasWs} value={wsSub} onChange={(e) => { setWsSub(e.target.value); setWsErr(""); }} />
            {wsErr && <p role="alert" className="alert">{wsErr}</p>}
          </>
        )}
        {xp?.sessionPaths && xp.roots.length > 0 && (
          <>
            {paths.length > 0 && <ul className="list">{paths.map((x, i) => (
              <li key={i}><span>{x.path}</span> <span className="badge">{x.write ? "쓰기" : "읽기"}</span>
                <button type="button" className="sm" aria-label={`추가 경로 ${x.path} 지우기`} onClick={() => setPaths(paths.filter((_, j) => j !== i))}>지우기</button></li>
            ))}</ul>}
            <select aria-label="추가 경로 상위 폴더" value={root} onChange={(e) => setRoot(e.target.value)}>{xp.roots.map((r) => <option key={r}>{r}</option>)}</select>
            <input aria-label="추가 경로 하위 경로" placeholder="하위 경로 (선택)" value={sub} onChange={(e) => setSub(e.target.value)} />
            <div className="new-row">
              <label><input type="checkbox" checked={subW} onChange={(e) => setSubW(e.target.checked)} /> 쓰기</label>
              <button type="button" className="sm" disabled={paths.length >= MAX_EXTRA_PATHS} onClick={addPath}>경로 추가</button>
            </div>
            {pathErr && <p role="alert" className="alert">{pathErr}</p>}
          </>
        )}
        {isoWarn && <p className="alert">{isoWarn}</p>}
        <div className="new-row">
          <button className="primary" onClick={create}><Icon name="plus" />새 세션</button>
        </div>
      </div>
    </>
  );
}
