import { useCallback, useEffect, useState } from "react";
import { api, errText } from "../api.ts";
import { Confirm } from "./Confirm.tsx";
import { toSkillPayload } from "./skill-files.ts";
import { fmt } from "./time.ts";
import { PageHeader } from "../ui.tsx";

export type Skill = { name: string; description: string; files: number; bytes: number; updatedAt: string; valid: boolean; error?: string; usedBy: string[] };
type Detail = { name: string; description: string; files: { path: string; bytes: number }[]; skillMd: string };
type PutResult = { ok: true; created: boolean; rewritten: string[]; failed: { profile: string; error: string }[] };
const kb = (n: number) => (n < 1024 ? `${n} B` : n < 1_048_576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1_048_576).toFixed(1)} MB`);

export function Skills() {
  const [list, setList] = useState<Skill[] | null>(null);
  const [view, setView] = useState<Detail | null>(null);
  const [ask, setAsk] = useState("");
  const [picked, setPicked] = useState<{ relPath: string; bytes: Uint8Array }[]>([]);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const reload = useCallback(() => api<Skill[]>("/v1/admin/skills").then(setList, (e) => setErr(errText(e))), []);
  useEffect(() => { reload(); }, [reload]);

  const read = async (fl: FileList | null) => {
    setErr(""); setMsg("");
    if (!fl || !fl.length) return;
    try { setPicked(await Promise.all(Array.from(fl).map(async (f) => ({ relPath: f.webkitRelativePath || f.name, bytes: new Uint8Array(await f.arrayBuffer()) })))); } catch (e) { setErr(errText(e)); }
  };
  const upload = async () => {
    setErr(""); setMsg("");
    const r = toSkillPayload(picked, name);
    if ("error" in r) { setErr(r.error); return; }
    setBusy(true);
    try {
      const x = await api<PutResult>(`/v1/admin/skills/${encodeURIComponent(r.name)}`, { method: "PUT", body: { files: r.files } });
      if (x.failed.length) setErr(`저장했지만 다음 프로파일의 사본을 갱신하지 못했습니다: ${x.failed.map((f) => `${f.profile} (${f.error})`).join(", ")}. 다시 올리면 재시도합니다.`);
      else setMsg(`${x.created ? "등록" : "교체"}했습니다: ${r.name}${x.rewritten.length ? ` (사본 갱신: ${x.rewritten.join(", ")}) — 실행 중인 세션에는 다음 시작 때 반영됩니다` : ""}`);
      setPicked([]); setName(""); setView(null); await reload();
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  const show = async (n: string) => { setErr(""); try { setView(await api<Detail>(`/v1/admin/skills/${encodeURIComponent(n)}`)); } catch (e) { setErr(errText(e)); } };
  const del = async (n: string) => {
    setAsk(""); setErr(""); setMsg("");
    try { await api(`/v1/admin/skills/${encodeURIComponent(n)}`, { method: "DELETE" }); if (view?.name === n) setView(null); setMsg(`삭제했습니다: ${n}`); await reload(); } catch (e) { const u = list?.find((s) => s.name === n)?.usedBy ?? []; setErr(`${errText(e)}${u.length ? ` (사용 프로파일: ${u.join(", ")})` : ""}`); await reload(); }
  };
  const noFolder = picked.length > 0 && !picked.every((f) => f.relPath.includes("/"));

  return (
    <>
      <PageHeader title="스킬" desc="스킬 보관함입니다. 여기에 올린 스킬을 프로파일 화면의 “스킬”에서 골라 쓰게 합니다. 스킬에 든 스크립트는 셸 도구가 있는 프로파일에서만 실행됩니다. 관리자만 올릴 수 있으며 내용 검사(악성·비밀 값)는 하지 않습니다." />
      {err && <p role="alert" className="alert">{err}</p>}
      {msg && <p role="status" className="status">{msg}</p>}
      <section className="card editor" aria-label="스킬 올리기">
        <h3>스킬 올리기 (폴더 이름 = 스킬 이름, 폴더 안에 SKILL.md)</h3>
        <p className="muted">파일 2,000개, 한 파일 20 MiB, 합계 50 MiB까지 올릴 수 있습니다. 스킬은 세션에서 읽기 전용입니다.</p>
        <label className="field">스킬 폴더 선택<input type="file" {...{ webkitdirectory: "", directory: "" }} multiple onChange={(e) => { const t = e.target; read(t.files).finally(() => { t.value = ""; }); }} /></label>
        <label className="field">또는 파일 선택 (이름을 직접 입력)<input type="file" multiple onChange={(e) => { const t = e.target; read(t.files).finally(() => { t.value = ""; }); }} /></label>
        {noFolder && <label className="field">스킬 이름 (소문자·숫자·하이픈)<input value={name} maxLength={64} onChange={(e) => setName(e.target.value)} /></label>}
        {picked.length > 0 && <p className="muted">{picked.length}개 파일, {kb(picked.reduce((a, f) => a + f.bytes.length, 0))} — 같은 이름이 있으면 통째로 교체됩니다.</p>}
        <div className="actions"><button type="button" className="primary" disabled={busy || !picked.length} onClick={upload}>{busy ? "올리는 중…" : "올리기"}</button></div>
      </section>
      <div className="table-wrap">
        <table className="data">
          <thead><tr><th>이름</th><th>설명</th><th className="num">파일</th><th className="num">크기</th><th>갱신</th><th>사용 프로파일</th><th><span className="sr-only">작업</span></th></tr></thead>
          <tbody>
            {(list ?? []).map((s) => (
              <tr key={s.name}>
                <td className="mono">{s.name} {!s.valid && <span className="badge err" title={s.error}>오류</span>}</td>
                <td>{s.valid ? s.description : <span className="muted">{s.error}</span>}</td>
                <td className="num">{s.files}</td><td className="num">{kb(s.bytes)}</td><td className="nowrap">{fmt(s.updatedAt)}</td>
                <td>{s.usedBy.join(", ") || "-"}</td>
                <td className="row-actions">
                  <button type="button" className="sm" onClick={() => show(s.name)}>보기</button>
                  {ask === s.name
                    ? <Confirm text="삭제할까요?" yes={() => del(s.name)} no={() => setAsk("")} />
                    : <button type="button" className="danger sm" disabled={s.usedBy.length > 0} title={s.usedBy.length ? `프로파일 ${s.usedBy.join(", ")}가 쓰고 있습니다. 먼저 빼세요.` : undefined} onClick={() => setAsk(s.name)}>삭제</button>}
                </td>
              </tr>))}
            {list && !list.length && <tr><td colSpan={7} className="none">스킬이 없습니다</td></tr>}
          </tbody>
        </table>
      </div>
      {view && (
        <section className="card editor" aria-label="스킬 내용">
          <h3>{view.name}</h3>
          <ul className="list">{view.files.map((f) => <li key={f.path}><span className="mono">{f.path}</span> <span className="muted">{kb(f.bytes)}</span></li>)}</ul>
          <label className="field">SKILL.md<textarea rows={12} readOnly value={view.skillMd} /></label>
        </section>)}
    </>
  );
}
