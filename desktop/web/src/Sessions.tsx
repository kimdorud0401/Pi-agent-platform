import { useCallback, useEffect, useRef, useState } from "react";
import { api, errText } from "./api.ts";
import { Icon } from "./icons.tsx";
import { MAX_EXTRA_PATHS, joinUnder, softIsolationWarning, withPath, type ExtraPath } from "./extra-paths.ts";
import { matchSession } from "./session-filter.ts";
import { childCount, deleteQuestion, groupSessions, nestChildren, type SessionGroup } from "./session-groups.ts";
import { workspacePath } from "./workspaces.ts";
import { Browse } from "./Browse.tsx";

export type SessionMeta = { id: string; profile: string; owner: string; lot?: string; workspace?: string; group?: string; name?: string; parent?: string; task?: string; model?: string; contextPct?: number; createdAt: string; lastUsedAt: string };

const label = (s: SessionMeta) => s.name || s.lot || s.id.slice(0, 8);

// refresh: a number the app raises to have the list read again (a delegated task made a new session).
export function Sessions({ profile, subject, selected, onSelect, refresh }: { profile: string; subject: string; selected: SessionMeta | null; onSelect: (s: SessionMeta | null) => void; refresh: number }) {
  const [q, setQ] = useState("");
  const [list, setList] = useState<SessionMeta[]>([]);
  const [err, setErr] = useState("");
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
  const wsOn = !!xp?.workspace;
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
  const [groups, setGroups] = useState<SessionGroup[]>([]);
  const gUrl = `/v1/session-groups?profile=${encodeURIComponent(profile)}`;
  // A group store that cannot be read still lists the sessions (ungrouped) and says why.
  const reload = useCallback(() => {
    const n = ++asked.current;
    let groupErr = "";
    const g = api<{ groups: SessionGroup[] }>(gUrl).then((r) => r.groups, (e) => { groupErr = errText(e); return [] as SessionGroup[]; });
    return Promise.all([api<SessionMeta[]>(url), g]).then(([l, gs]) => { if (n === asked.current) { setList(l); setGroups(gs); setErr(groupErr); } }, (e) => { if (n === asked.current) setErr(errText(e)); });
  }, [url, gUrl]);
  useEffect(() => { void reload(); }, [reload, refresh]);
  // The chat updates the selected session's meta (model switch); keep the list entry in step so reselecting it shows the same.
  useEffect(() => { if (selected) setList((l) => l.map((x) => (x.id === selected.id ? selected : x))); }, [selected]);
  // A session made elsewhere (the empty chat) is not in the list yet: read it again.
  useEffect(() => { if (selected && !list.some((x) => x.id === selected.id)) void reload(); }, [selected?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = async (f: () => Promise<SessionMeta | void>) => {
    try { const s = await f(); reload(); if (s) onSelect(s); } catch (e) { setErr(errText(e)); }
  };
  const create = () => {
    const ws = !hasWs ? undefined : free ? wsSub.trim() : workspacePath(wsRoot, wsSub);
    if (ws === null) { setWsErr("하위 경로는 상대 경로여야 하고 ..를 쓸 수 없습니다"); return; }
    setWsErr("");
    return run(() => api<SessionMeta>("/v1/sessions", { method: "POST", body: { profile, ...(ws ? { workspace: ws } : {}), ...(paths.length ? { extraPaths: paths } : {}) } }).then((s) => { setPaths([]); setWsRoot(""); setWsSub(""); return s; }));
  };
  const createIn = (g: SessionGroup) => run(() => api<SessionMeta>("/v1/sessions", { method: "POST", body: { profile, group: g.id } }));
  // 세션 묶음 form: a new group takes its workspace as a new session does (root and sub path, a free profile's absolute path);
  // an edit shows the stored path whole, so a name-only edit keeps it (PUT replaces the group).
  const [gForm, setGForm] = useState<{ id?: string; name: string; ws: string; root: string; sub: string } | null>(null);
  const [gErr, setGErr] = useState(""), [confirmG, setConfirmG] = useState(""), [moveId, setMoveId] = useState(""), [moveTo, setMoveTo] = useState("");
  const moving = useRef(false);
  const moveBtns = useRef(new Map<string, HTMLButtonElement>());
  const focusMove = (id: string) => requestAnimationFrame(() => moveBtns.current.get(id)?.focus());
  useEffect(() => { setGForm(null); setConfirmG(""); setMoveId(""); setGErr(""); }, [profile]);
  const saveGroup = () => {
    const f = gForm!;
    const ws = f.id ? f.ws.trim() || undefined : !wsOn ? undefined : free ? f.sub.trim() || undefined : f.root ? workspacePath(f.root, f.sub) : undefined;
    if (ws === null) { setGErr("하위 경로는 상대 경로여야 하고 ..를 쓸 수 없습니다"); return; }
    const body = { name: f.name.trim(), ...(ws ? { workspace: ws } : {}) };
    return run(async () => {
      await (f.id ? api(`/v1/session-groups/${encodeURIComponent(profile)}/${f.id}`, { method: "PUT", body }) : api("/v1/session-groups", { method: "POST", body: { profile, ...body } }));
      setGForm(null); setGErr("");
    });
  };
  const delGroup = (g: SessionGroup) => run(async () => { await api(`/v1/session-groups/${encodeURIComponent(profile)}/${g.id}`, { method: "DELETE" }); setConfirmG(""); });
  const closeMove = (id: string) => { setMoveId(""); focusMove(id); };
  // Choose, then confirm (as rename): nothing is sent while choosing, nor when the choice is the group the session is in.
  const move = async (s: SessionMeta, cur: string) => {
    if (moveTo === cur) return closeMove(s.id);
    if (moving.current) return; // Enter and the button must not send two requests
    moving.current = true;
    try {
      const m = await api<SessionMeta>(`/v1/sessions/${s.profile}/${s.id}/group`, { method: "PUT", body: { group: moveTo || null } });
      setMoveId("");
      await reload();
      focusMove(s.id);
      if (selected?.id === s.id) onSelect(m);
    } catch (e) { setErr(errText(e)); } finally { moving.current = false; }
  };
  const groupForm = () => {
    const f = gForm!, set = (x: Partial<typeof f>) => { setGForm({ ...f, ...x }); setGErr(""); };
    return (
      <div className="new">
        <input aria-label="세션 묶음 이름" placeholder="세션 묶음 이름" maxLength={60} autoFocus value={f.name} onChange={(e) => set({ name: e.target.value })}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing && f.name.trim()) void saveGroup(); else if (e.key === "Escape") setGForm(null); }} />
        {f.id && (wsOn || groups.some((g) => g.id === f.id && g.workspace)) && <div className="pick"><input aria-label="묶음 워크스페이스 경로" placeholder="워크스페이스 경로 (비우면 없음)" value={f.ws} onChange={(e) => set({ ws: e.target.value })} /><Browse label="묶음 워크스페이스 경로" value={f.ws} onPick={(ws) => set({ ws })} /></div>}
        {!f.id && wsOn && free && <div className="pick"><input aria-label="묶음 워크스페이스 절대 경로" placeholder="워크스페이스 절대 경로 (선택)" value={f.sub} onChange={(e) => set({ sub: e.target.value })} /><Browse label="묶음 워크스페이스 절대 경로" value={f.sub} onPick={(sub) => set({ sub })} /></div>}
        {!f.id && wsOn && !free && (
          <>
            <select aria-label="묶음 워크스페이스 상위 폴더" value={f.root} onChange={(e) => set({ root: e.target.value })}><option value="">워크스페이스 없음</option>{xp!.roots.map((r) => <option key={r}>{r}</option>)}</select>
            <div className="pick"><input aria-label="묶음 워크스페이스 하위 경로" placeholder="워크스페이스 하위 경로 (선택)" disabled={!f.root} value={f.sub} onChange={(e) => set({ sub: e.target.value })} /><Browse label="묶음 워크스페이스 하위 경로" value={f.sub} root={f.root} disabled={!f.root} onPick={(sub) => set({ sub })} /></div>
          </>
        )}
        {gErr && <p role="alert" className="alert">{gErr}</p>}
        <div className="new-row">
          <button className="sm" disabled={!f.name.trim()} onClick={() => void saveGroup()}>저장</button>
          <button className="sm" onClick={() => setGForm(null)}>취소</button>
        </div>
      </div>
    );
  };
  const del = (s: SessionMeta) => run(async () => {
    await api(`/v1/sessions/${s.profile}/${s.id}`, { method: "DELETE" });
    setConfirmId("");
    if (selected?.id === s.id || selected?.parent === s.id) onSelect(null); // the server took its delegated sessions with it
  });
  const startEdit = (s: SessionMeta) => { setEditId(s.id); setEditName(label(s)); setConfirmId(""); };
  // Saves the new name; only a selected session is reselected, so renaming another one does not switch the chat.
  const rename = (s: SessionMeta) => run(async () => {
    const m = await api<SessionMeta>(`/v1/sessions/${s.profile}/${s.id}/name`, { method: "PUT", body: { name: editName.trim() } });
    setEditId("");
    if (selected?.id === s.id) return m;
  });
  // nested: inside a group; kid: a delegated task's session, written under its parent.
  const item = (s: SessionMeta, nested = false, kid = false) => {
    const sel = selected?.id === s.id;
    const cur = groups.some((g) => g.id === s.group) ? s.group! : "";
    const cls = (sel ? "sel" : "") + (nested ? " in" : "") + (kid ? " kid" : "");
    if (editId === s.id) return (
      <li key={s.id} className={cls}>
        <input className="rename" aria-label="세션 이름" maxLength={100} autoFocus value={editName} onChange={(e) => setEditName(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing && editName.trim()) void rename(s); else if (e.key === "Escape") setEditId(""); }} />
        <button className="sm" disabled={!editName.trim()} onClick={() => void rename(s)}>저장</button>
        <button className="sm" onClick={() => setEditId("")}>취소</button>
      </li>
    );
    return (
      <li key={s.id} className={cls}>
        <button className="pick" aria-current={sel ? "true" : undefined} title={s.workspace} onClick={() => onSelect(s)}>
          {kid && <span className="sr-only">맡긴 일: </span>}<span className="name">{label(s)}</span>
          {s.lot && s.lot !== label(s) && <span className="badge">{s.lot}</span>}
          {s.owner !== subject && <span className="badge" title="소유자">{s.owner}</span>}
        </button>
        {moveId === s.id
          ? <>
              <select aria-label="묶음으로 옮기기" autoFocus value={moveTo} onChange={(e) => setMoveTo(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); void move(s, cur); } else if (e.key === "Escape") closeMove(s.id); }}>
                <option value="">묶음 없음</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
              </select>
              <button className="sm" onClick={() => void move(s, cur)}>저장</button>
              <button className="sm" onClick={() => closeMove(s.id)}>취소</button>
            </>
          : confirmId === s.id
          ? <span className="confirm">{deleteQuestion(childCount(list, s.id))} <button className="danger sm" onClick={() => del(s)}>예</button><button className="sm" onClick={() => setConfirmId("")}>아니오</button></span>
          : <>
              {s.owner === subject && <button className="ghost icon" ref={(b) => { if (b) moveBtns.current.set(s.id, b); else moveBtns.current.delete(s.id); }} title="묶음으로 옮기기" aria-label="묶음으로 옮기기" onClick={() => { setMoveId(s.id); setMoveTo(cur); setConfirmId(""); }}><Icon name="move" /></button>}
              <button className="ghost icon" title="이름 바꾸기" aria-label="이름 바꾸기" onClick={() => startEdit(s)}><Icon name="edit" /></button>
              <button className="ghost icon" title="삭제" aria-label="삭제" onClick={() => setConfirmId(s.id)}><Icon name="trash" /></button>
            </>}
      </li>
    );
  };
  const groupRow = (g: SessionGroup, count: number) => (
    <li key={"g:" + g.id} className="ws">
      {gForm?.id === g.id ? groupForm()
        : confirmG === g.id
        ? <span className="confirm">묶음을 지울까요? 세션은 남습니다 <button className="danger sm" onClick={() => void delGroup(g)}>예</button><button className="sm" onClick={() => setConfirmG("")}>아니오</button></span>
        : <>
            <Icon name="folder" />
            <span className="name" title={g.workspace}>{g.name}</span>
            <span className="badge" title="이 묶음의 세션 수">{count}</span>
            <button type="button" className="ghost icon" title="이 묶음에 새 세션" aria-label={`${g.name} 묶음에 새 세션`} onClick={() => void createIn(g)}><Icon name="plus" /></button>
            <button type="button" className="ghost icon" title="묶음 고치기" aria-label={`${g.name} 묶음 고치기`} onClick={() => { setGForm({ id: g.id, name: g.name, ws: g.workspace ?? "", root: "", sub: "" }); setGErr(""); setConfirmG(""); }}><Icon name="edit" /></button>
            <button type="button" className="ghost icon" title="묶음 지우기" aria-label={`${g.name} 묶음 지우기`} onClick={() => setConfirmG(g.id)}><Icon name="trash" /></button>
          </>}
    </li>
  );
  const shown = matchSession(list, q);
  const mine = shown.filter((s) => s.owner === subject), others = shown.filter((s) => s.owner !== subject);
  const grouped = groupSessions(mine, groups, q.trim() !== "");
  return (
    <>
      {/* New session first: the app screen puts it on top of the list */}
      <div className="new">
        {wsOn && free && <div className="pick"><input aria-label="작업 폴더 절대 경로" placeholder="작업 폴더 절대 경로 (선택)" value={wsSub} onChange={(e) => setWsSub(e.target.value)} /><Browse label="작업 폴더 절대 경로" value={wsSub} onPick={setWsSub} /></div>}
        {wsOn && !free && (
          <>
            <select aria-label="작업 폴더 상위 폴더" value={wsRoot} onChange={(e) => { setWsRoot(e.target.value); setWsErr(""); }}><option value="">작업 폴더 없음</option>{xp!.roots.map((r) => <option key={r}>{r}</option>)}</select>
            <div className="pick"><input aria-label="작업 폴더 하위 경로" placeholder="작업 폴더 하위 경로 (선택)" disabled={!hasWs} value={wsSub} onChange={(e) => { setWsSub(e.target.value); setWsErr(""); }} /><Browse label="작업 폴더 하위 경로" value={wsSub} root={wsRoot} disabled={!hasWs} onPick={(v) => { setWsSub(v); setWsErr(""); }} /></div>
            {wsErr && <p role="alert" className="alert">{wsErr}</p>}
          </>
        )}
        {xp?.sessionPaths && (
          <>
            {paths.length > 0 && <ul className="list">{paths.map((x, i) => (
              <li key={i}><span>{x.path}</span> <span className="badge">{x.write ? "쓰기" : "읽기"}</span>
                <button type="button" className="sm" aria-label={`추가 경로 ${x.path} 지우기`} onClick={() => setPaths(paths.filter((_, j) => j !== i))}>지우기</button></li>
            ))}</ul>}
            <select aria-label="추가 경로 상위 폴더" value={root} onChange={(e) => setRoot(e.target.value)}>{xp.roots.map((r) => <option key={r}>{r}</option>)}</select>
            <div className="pick"><input aria-label="추가 경로 하위 경로" placeholder="하위 경로 (선택)" value={sub} onChange={(e) => setSub(e.target.value)} /><Browse label="추가 경로 하위 경로" value={sub} root={root} disabled={!root} onPick={(v) => { setSub(v); setPathErr(""); }} /></div>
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
      <input type="search" aria-label="이름·작업 폴더 검색" placeholder="이름·작업 폴더 검색" value={q} onChange={(e) => setQ(e.target.value)} />
      {err && <p role="alert" className="alert">{err}</p>}
      <section aria-labelledby="h-mine">
        <h3 id="h-mine">내 세션</h3>
        <ul className="list">
          {nestChildren(grouped.loose).map((r) => item(r.s, false, r.child))}
          {grouped.groups.flatMap((g) => [groupRow(g.group, g.sessions.length), ...nestChildren(g.sessions).map((r) => item(r.s, true, r.child))])}
          {!mine.length && !grouped.groups.length && <li className="none">없음</li>}
        </ul>
        {gForm && !gForm.id ? groupForm() : <button type="button" className="sm" onClick={() => { setGForm({ name: "", ws: "", root: "", sub: "" }); setGErr(""); }}><Icon name="plus" />묶음 만들기</button>}
      </section>
      {others.length > 0 && (
        <section aria-labelledby="h-others">
          <h3 id="h-others">다른 사용자 세션</h3>
          <ul className="list">{nestChildren(others).map((r) => item(r.s, false, r.child))}</ul>
        </section>
      )}
    </>
  );
}
