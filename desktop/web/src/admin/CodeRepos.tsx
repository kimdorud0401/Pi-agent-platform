import { useEffect, useRef, useState } from "react";
import { api, errText } from "../api.ts";
import { Confirm } from "./Confirm.tsx";
import { setUnsaved } from "./unsaved.ts";
import { PageHeader } from "../ui.tsx";
import { MAX_REPOS, SAVED, checkRows, removedNote, savedNames, statusLines, trimmed, urlHelp } from "./code-repos-form.ts";
import type { CodeRepo, CodeReposView } from "./code-repos-form.ts";
import { ReviewRepos } from "./ReviewRepos.tsx";

export function CodeRepos() {
  const [view, setView] = useState<CodeReposView | null>(null);
  const [rows, setRows] = useState<CodeRepo[]>([]);
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const [askDel, setAskDel] = useState(-1); // the row whose 지우기 was pressed
  const [busy, setBusy] = useState(false);
  const [saves, setSaves] = useState(0); // bumped after a save, so the review section reads its warnings again
  const addBtn = useRef<HTMLButtonElement>(null);
  const lastName = useRef<HTMLInputElement>(null);
  const [focusNew, setFocusNew] = useState(0); // bumped after "add" so the new name field takes focus
  const take = (v: CodeReposView) => { setView(v); setRows(v.repos); };
  useEffect(() => { api<CodeReposView>("/v1/admin/code-repos").then(take, (e) => setErr(errText(e))); }, []);
  const dirty = !!view && JSON.stringify(trimmed(rows)) !== JSON.stringify(view.repos);
  useEffect(() => { setUnsaved("codeRepos", dirty); }, [dirty]);
  useEffect(() => () => setUnsaved("codeRepos", false), []);
  useEffect(() => { if (focusNew) lastName.current?.focus(); }, [focusNew]);

  const readOnly = view?.source === "file";
  const set = (i: number, p: Partial<CodeRepo>) => { setRows(rows.map((r, j) => j === i ? { ...r, ...p } : r)); setNote(""); };
  const add = () => { setRows([...rows, { name: "", url: "", branch: "main" }]); setAskDel(-1); setNote(""); setFocusNew((n) => n + 1); };
  const remove = (i: number) => { setRows(rows.filter((_, j) => j !== i)); setAskDel(-1); setNote(""); addBtn.current?.focus(); };
  const save = async () => {
    setErr(""); setNote("");
    const bad = checkRows(rows);
    if (bad) { setErr(bad); return; }
    setBusy(true);
    try { take(await api<CodeReposView>("/v1/admin/code-repos", { method: "PUT", body: { repos: trimmed(rows) } })); setNote(SAVED); setSaves((n) => n + 1); }
    catch (x) { setErr(errText(x)); }
    setBusy(false);
  };

  return (<>
    <form onSubmit={(e) => { e.preventDefault(); save(); }}>
      <PageHeader title="코드 저장소" desc="세션의 code_at·code_pr 도구가 읽는 git 저장소를 등록합니다. 프로파일의 코드 저장소 칸에 적은 이름만 그 프로파일이 읽습니다." />
      {err && <p role="alert" className="alert">{err}</p>}
      {note && <p role="status" className="status">{note}</p>}
      {!view && !err && <p className="muted">불러오는 중…</p>}
      {view && <>
        <p className="muted">목록 파일: <span className="mono">{view.file}</span></p>
        {statusLines(view).map((l) => <p key={l} className="alert info">{l}</p>)}
        {/* disabled while saving: an edit made then would be replaced by the answer */}
        <fieldset disabled={busy}>
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th>이름</th><th>주소</th><th>브랜치</th>{!readOnly && <th>지우기</th>}</tr></thead>
            <tbody>{rows.flatMap((r, i) => [
              <tr key={i}>
                <td><input ref={i === rows.length - 1 ? lastName : undefined} aria-label={`${i + 1}번째 저장소 이름`} readOnly={readOnly} maxLength={64} value={r.name} onChange={(e) => set(i, { name: e.target.value })} /></td>
                <td><input className="mono" aria-label={`${i + 1}번째 저장소 주소`} aria-describedby="code-url-help" readOnly={readOnly} maxLength={2000} value={r.url} onChange={(e) => set(i, { url: e.target.value })} /></td>
                <td><input className="mono" aria-label={`${i + 1}번째 저장소 브랜치`} readOnly={readOnly} maxLength={200} value={r.branch} onChange={(e) => set(i, { branch: e.target.value })} /></td>
                {!readOnly && <td><button type="button" className="danger sm" onClick={() => setAskDel(i)}>지우기</button></td>}
              </tr>,
              ...(askDel === i ? [<tr key={`${i}-del`}><td colSpan={4}><Confirm text={`${removedNote(r.name.trim())} 이 저장소를 목록에서 뺄까요?`} yes={() => remove(i)} no={() => setAskDel(-1)} /></td></tr>] : []),
            ])}</tbody>
          </table>
        </div>
        {!rows.length && <p className="muted">등록한 저장소가 없습니다.</p>}
        <p id="code-url-help" className="muted">주소: {urlHelp(view.local)}</p>
        {!readOnly && <div className="actions">
          {dirty && <span className="badge warn" role="status">저장 안 됨</span>}
          <button type="button" ref={addBtn} disabled={rows.length >= MAX_REPOS} onClick={add}>저장소 추가</button>
          <button className="primary" disabled={busy}>저장</button>
        </div>}
        </fieldset>
      </>}
    </form>
    <ReviewRepos repoNames={savedNames(view)} refresh={saves} />
  </>);
}
