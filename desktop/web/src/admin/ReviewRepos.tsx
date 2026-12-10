import { useEffect, useRef, useState } from "react";
import { api, errText } from "../api.ts";
import { setUnsaved } from "./unsaved.ts";
import { COMMENTS, MAX_REVIEW_REPOS, REVIEW_DESC, REVIEW_NOTE, REVIEW_SAVED, checkReviewRows, choices, refreshed, trimmedReview, warningText } from "./review-repos-form.ts";
import type { ReviewRepo, ReviewReposView } from "./review-repos-form.ts";

// PR 리뷰 연결, under the 코드 저장소 table and saved on its own. repoNames: the names saved in that table, null until it is loaded
// (or when it could not be read). refresh: bumped when that table is saved, so the warnings are read again.
export function ReviewRepos({ repoNames, refresh }: { repoNames: string[] | null; refresh: number }) {
  const [view, setView] = useState<ReviewReposView | null>(null);
  const [rows, setRows] = useState<ReviewRepo[]>([]);
  const [profiles, setProfiles] = useState<string[] | null>(null);
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const addBtn = useRef<HTMLButtonElement>(null);
  const lastGithub = useRef<HTMLInputElement>(null);
  const [focusNew, setFocusNew] = useState(0); // bumped after "add" so the new github field takes focus
  const take = (v: ReviewReposView) => { setView(v); setRows(v.items); };
  const cur = useRef({ view, rows });
  cur.current = { view, rows };
  useEffect(() => {
    api<ReviewReposView>("/v1/admin/review-repos").then(take, (e) => setErr(errText(e)));
    api<{ name: string }[]>("/v1/admin/profiles").then((l) => setProfiles(l.map((p) => p.name)), (e) => setErr(errText(e)));
  }, []);
  useEffect(() => {
    if (refresh) api<ReviewReposView>("/v1/admin/review-repos").then((v) => { const n = refreshed(cur.current.view, v, cur.current.rows); setView(n.view); setRows(n.rows); }, (e) => setErr(errText(e)));
  }, [refresh]);
  const dirty = !!view && JSON.stringify(trimmedReview(rows)) !== JSON.stringify(view.items);
  useEffect(() => { setUnsaved("reviewRepos", dirty); }, [dirty]);
  useEffect(() => () => setUnsaved("reviewRepos", false), []);
  useEffect(() => { if (focusNew) lastGithub.current?.focus(); }, [focusNew]);

  const set = (i: number, p: Partial<ReviewRepo>) => { setRows(rows.map((r, j) => j === i ? { ...r, ...p } : r)); setNote(""); };
  const add = () => { setRows([...rows, { github: "", repo: repoNames?.[0] ?? "", profile: profiles?.[0] ?? "", comments: "summary" }]); setNote(""); setFocusNew((n) => n + 1); };
  const remove = (i: number) => { setRows(rows.filter((_, j) => j !== i)); setNote(""); addBtn.current?.focus(); };
  const save = async () => {
    setErr(""); setNote("");
    const bad = checkReviewRows(rows);
    if (bad) { setErr(bad); return; }
    setBusy(true);
    try { take(await api<ReviewReposView>("/v1/admin/review-repos", { method: "PUT", body: { items: trimmedReview(rows) } })); setNote(REVIEW_SAVED); }
    catch (x) { setErr(errText(x)); }
    setBusy(false);
  };

  return (
    <form className="card editor" aria-label="PR 리뷰 연결" onSubmit={(e) => { e.preventDefault(); save(); }}>
      <h3>PR 리뷰 연결</h3>
      <p className="muted">{REVIEW_DESC}</p>
      <p className="alert info">{REVIEW_NOTE}</p>
      {err && <p role="alert" className="alert">{err}</p>}
      {note && <p role="status" className="status">{note}</p>}
      {!view && !err && <p className="muted">불러오는 중…</p>}
      {view && <>
        <p className="muted">목록 파일: <span className="mono">{view.file}</span></p>
        {view.error && <p className="alert info">{view.error}</p>}
        {/* disabled while saving: an edit made then would be replaced by the answer */}
        <fieldset disabled={busy}>
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th>GitHub 저장소</th><th>코드 저장소</th><th>프로파일</th><th>댓글</th><th>지우기</th></tr></thead>
            <tbody>{rows.flatMap((r, i) => {
              const warn = warningText(view, r.github);
              return [
                <tr key={i}>
                  <td><input ref={i === rows.length - 1 ? lastGithub : undefined} className="mono" aria-label={`${i + 1}번째 연결의 GitHub 저장소`} placeholder="owner/저장소" maxLength={200} value={r.github} onChange={(e) => set(i, { github: e.target.value })} /></td>
                  <td><select aria-label={`${i + 1}번째 연결의 코드 저장소`} value={r.repo} onChange={(e) => set(i, { repo: e.target.value })}>{choices(repoNames, r.repo).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select></td>
                  <td><select aria-label={`${i + 1}번째 연결의 프로파일`} value={r.profile} onChange={(e) => set(i, { profile: e.target.value })}>{choices(profiles, r.profile).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select></td>
                  <td><select aria-label={`${i + 1}번째 연결의 댓글`} value={r.comments} onChange={(e) => set(i, { comments: e.target.value as ReviewRepo["comments"] })}>{COMMENTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></td>
                  <td><button type="button" className="danger sm" onClick={() => remove(i)}>지우기</button></td>
                </tr>,
                ...(warn ? [<tr key={`${i}-warn`}><td colSpan={5}><span className="badge warn">{warn}</span></td></tr>] : []),
              ];
            })}</tbody>
          </table>
        </div>
        {!rows.length && <p className="muted">등록한 연결이 없습니다.</p>}
        <div className="actions">
          {dirty && <span className="badge warn" role="status">저장 안 됨</span>}
          <button type="button" ref={addBtn} disabled={rows.length >= MAX_REVIEW_REPOS} onClick={add}>연결 추가</button>
          <button className="primary" disabled={busy}>저장</button>
        </div>
        </fieldset>
      </>}
    </form>
  );
}
