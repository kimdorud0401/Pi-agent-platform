import { useEffect, useRef, useState } from "react";
import { api, errText } from "../api.ts";
import { Confirm } from "./Confirm.tsx";
import { setUnsaved } from "./unsaved.ts";
import { Browse } from "../Browse.tsx";
import { PageHeader } from "../ui.tsx";
import { MAX_CATEGORIES, MAX_DESCRIPTION, MAX_GUIDE, checkRows, newlyWikiOn, rawBody, rowsOf } from "../library.ts";
import type { RawCategory, Row } from "../library.ts";

const WIKI_ON = "위키를 켜면 이 카테고리에 쌓여 있는 자료 전체를 정제합니다. 모델 사용량이 한꺼번에 들 수 있습니다.";
const DELETE = "카테고리를 지워도 만든 위키는 지워지지 않습니다. 정제는 멈춥니다.";

export function Library() {
  const [saved, setSaved] = useState<RawCategory[] | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [sel, setSel] = useState(0);
  const [err, setErr] = useState("");
  const [broken, setBroken] = useState(false); // the file on disk is invalid: saving replaces it
  const [note, setNote] = useState("");
  const [askSave, setAskSave] = useState(false);
  const [askDel, setAskDel] = useState(false);
  const [busy, setBusy] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const addBtn = useRef<HTMLButtonElement>(null);
  const [focusName, setFocusName] = useState(0); // bumped after "add" so the new name field takes focus
  useEffect(() => {
    api<{ categories: RawCategory[]; error: string | null }>("/v1/admin/library").then((r) => {
      setSaved(r.categories); setRows(rowsOf(r.categories));
      if (r.error) { setErr(r.error); setBroken(true); }
    }, (e) => setErr(errText(e)));
  }, []);
  const dirty = !!saved && JSON.stringify(rows) !== JSON.stringify(rowsOf(saved));
  useEffect(() => { setUnsaved("library", dirty); }, [dirty]);
  useEffect(() => () => setUnsaved("library", false), []);
  useEffect(() => { if (focusName) nameInput.current?.focus(); }, [focusName]);

  const row = rows[sel] as Row | undefined;
  const lot = !!row?.lot; // the built-in row by identity: a new row typed "lot" is an ordinary row
  const set = (p: Partial<Row>) => { setRows(rows.map((r, i) => i === sel ? { ...r, ...p } : r)); setNote(""); setAskSave(false); };
  const add = () => { setRows([...rows, { name: "", source: "", description: "", wiki: false, guide: "", profiles: "", wikiProfile: "", wikiMaxConcurrent: "", fresh: true }]); setSel(rows.length); setAskDel(false); setAskSave(false); setNote(""); setFocusName((n) => n + 1); };
  const remove = () => { setRows(rows.filter((_, i) => i !== sel)); setSel(0); setAskDel(false); setAskSave(false); setNote(""); addBtn.current?.focus(); };

  const save = async (confirmed: boolean) => {
    setErr(""); setNote("");
    const bad = checkRows(rows);
    if (bad) { setErr(bad); setAskSave(false); return; }
    if (!confirmed && newlyWikiOn(saved ?? [], rows).length) { setAskSave(true); return; }
    setAskSave(false); setBusy(true);
    try {
      const r = await api<{ categories: RawCategory[] }>("/v1/admin/library", { method: "PUT", body: { categories: rawBody(rows) } });
      setSaved(r.categories); setRows(rowsOf(r.categories)); setSel(0); setBroken(false); setNote("저장했습니다");
    } catch (x) { setErr(errText(x)); }
    setBusy(false);
  };
  const turnedOn = newlyWikiOn(saved ?? [], rows);

  return (
    <form onSubmit={(e) => { e.preventDefault(); save(false); }}>
      <PageHeader title="라이브러리" desc="세션이 읽을 자료 카테고리를 등록합니다. 위키를 켠 카테고리는 백그라운드 서비스가 정제하고, 라이브러리 화면에서 읽을 수 있습니다." />
      {err && <p role="alert" className="alert">{err}</p>}
      {broken && <p className="muted">등록 파일이 올바르지 않아 비어 있는 상태로 시작합니다. 저장하면 이 파일을 새 내용으로 바꿉니다.</p>}
      {note && <p role="status" className="status">{note}</p>}
      {!saved && !err && <p className="muted">불러오는 중…</p>}
      {!!saved && <>
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th>이름</th><th>자료 위치</th><th>설명</th><th>위키</th></tr></thead>
            <tbody>{rows.map((r, i) => <tr key={i}>
              <td><button type="button" className="sm" aria-current={i === sel ? "true" : undefined} onClick={() => { setSel(i); setAskDel(false); }}>{r.name.trim() || "(이름 없음)"}</button>{i === sel && <> <span className="badge">편집 중</span></>}</td>
              <td className="mono">{r.lot ? "내장" : r.source}</td>
              <td>{r.description}</td>
              <td>{r.wiki ? "켜짐" : "꺼짐"}</td>
            </tr>)}</tbody>
          </table>
        </div>
        {row && <section className="card editor" aria-label="카테고리 편집">
          <h3>{lot ? "lot (내장)" : row.name.trim() || "새 카테고리"}</h3>
          {lot && <p className="muted">내장 카테고리라 지울 수 없고 자료 위치와 "볼 수 있는 프로파일" 목록은 바꿀 수 없습니다. 비워 두면 기본 설명과 정리 지침을 씁니다.</p>}
          {!lot && <>
            <label className="field">이름 (영문자·숫자·.·_·-, 만든 뒤에는 바꿀 수 없음. code는 쓸 수 없음)<input ref={nameInput} readOnly={!row.fresh} maxLength={64} pattern="[A-Za-z0-9._\-]+" value={row.name} onChange={(e) => set({ name: e.target.value })} /></label>
            <div className="field"><label htmlFor="lib-source">자료 위치 (원본 폴더의 절대 경로)</label><span className="pick"><input id="lib-source" className="mono" value={row.source} onChange={(e) => set({ source: e.target.value })} /><Browse label="자료 위치" value={row.source} onPick={(source) => set({ source })} /></span></div>
          </>}
          <label className="field">설명 (한 줄, {MAX_DESCRIPTION}자까지{lot ? ", 비우면 기본 설명" : ""})<input maxLength={MAX_DESCRIPTION} value={row.description} onChange={(e) => set({ description: e.target.value.replace(/[\r\n]/g, " ") })} /></label>
          <label><input type="checkbox" checked={row.wiki} onChange={(e) => set({ wiki: e.target.checked })} /> 위키 적용 (켜면 자료를 정제해 위키로 만듭니다)</label>
          <label className="field">정리 지침 ({MAX_GUIDE}자까지, 비우면 기본 지침)<textarea rows={6} maxLength={MAX_GUIDE} value={row.guide} onChange={(e) => set({ guide: e.target.value })} /></label>
          <label className="field">위키 프로파일 (프로파일 이름 하나, 비우면 서비스 기본 프로파일 WIKI_PROFILE)<input value={row.wikiProfile} onChange={(e) => set({ wikiProfile: e.target.value })} /></label>
          <label className="field">위키 동시 실행 상한 (1에서 100 사이의 정수, 비우면 이 카테고리 상한 없음. 서비스 전체 상한은 따로 적용됩니다)<input inputMode="numeric" value={row.wikiMaxConcurrent} onChange={(e) => set({ wikiMaxConcurrent: e.target.value })} /></label>
          {!lot && <label className="field">볼 수 있는 프로파일 (쉼표로 구분, 비우면 모든 프로파일)<input value={row.profiles} onChange={(e) => set({ profiles: e.target.value })} /></label>}
          {!lot && <div className="actions">
            {askDel
              ? <Confirm text={`${DELETE} 이 카테고리를 지울까요?`} yes={remove} no={() => setAskDel(false)} />
              : <button type="button" className="danger" onClick={() => setAskDel(true)}>카테고리 삭제</button>}
          </div>}
        </section>}
        <div className="actions">
          {dirty && <span className="badge warn" role="status">저장 안 됨</span>}
          <button type="button" ref={addBtn} disabled={rows.length >= MAX_CATEGORIES} onClick={add}>카테고리 추가</button>
          {askSave
            ? <Confirm text={`${WIKI_ON} (${turnedOn.join(", ")}) 저장할까요?`} yes={() => save(true)} no={() => setAskSave(false)} />
            : <button className="primary" disabled={busy}>저장</button>}
        </div>
      </>}
    </form>
  );
}
