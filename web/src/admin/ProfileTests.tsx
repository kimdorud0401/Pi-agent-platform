import { useCallback, useEffect, useState } from "react";
import { api, errText } from "../api.ts";
import { bodyOf, EMPTY, formOf, rulesText, type ItemForm, type TestItem, type TestSet, type TestSetRow } from "../profile-test-form.ts";
import { reasonText } from "../profile-test-run.ts";
import { Confirm } from "./Confirm.tsx";
import { TestItemFields } from "./TestItemFields.tsx";
import { TestRuns } from "./TestRuns.tsx";
import { fmt } from "./time.ts";
import { leaveOk, setUnsaved } from "./unsaved.ts";
import { PageHeader } from "../ui.tsx";

function ItemEditor({ set, item, onDone }: { set: TestSet; item: TestItem | null; onDone: (note: string) => void }) {
  const [orig] = useState<ItemForm>(() => (item ? formOf(item) : EMPTY));
  const [f, setF] = useState(orig);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [delAsk, setDelAsk] = useState(false);
  const dirty = JSON.stringify(f) !== JSON.stringify(orig);
  useEffect(() => { setUnsaved("profileTests", dirty); }, [dirty]);
  useEffect(() => () => setUnsaved("profileTests", false), []);
  const url = `/v1/admin/profile-tests/${set.id}/items${item ? `/${encodeURIComponent(item.id)}` : ""}`;
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setErr("");
    const b = bodyOf(f);
    if ("error" in b) { setErr(b.error); return; }
    setBusy(true);
    try { await api(url, { method: item ? "PUT" : "POST", body: b.body }); onDone(item ? "문항을 저장했습니다" : "문항을 더했습니다"); return; } catch (x) { setErr(errText(x)); }
    setBusy(false);
  };
  const del = async () => { setErr(""); try { await api(url, { method: "DELETE" }); onDone("문항을 지웠습니다"); } catch (x) { setDelAsk(false); setErr(errText(x)); } };
  return (
    <form className="card editor" aria-label="문항 편집" onSubmit={save}>
      <h3>{item ? "문항 고치기" : "새 문항"}</h3>
      {err && <p role="alert" className="alert">{err}</p>}
      <TestItemFields f={f} set={(p) => setF({ ...f, ...p })} />
      <div className="actions">
        {dirty && <span className="badge warn" role="status">저장 안 됨</span>}
        {item && (delAsk ? <Confirm text="이 문항을 지울까요?" yes={del} no={() => setDelAsk(false)} /> : <button type="button" className="danger" onClick={() => setDelAsk(true)}>문항 삭제</button>)}
        <button className="primary" disabled={busy}>{item ? "저장" : "더하기"}</button>
      </div>
    </form>
  );
}

export function ProfileTests() {
  const [list, setList] = useState<{ sets: TestSetRow[]; unreadable: string[] } | null>(null);
  const [set, setSet] = useState<TestSet | null>(null);
  const [itemId, setItemId] = useState(""); // "": the new item form
  const [gen, setGen] = useState(0); // remounts the item form after a save
  const [name, setName] = useState(""); // a new set's name
  const [rename, setRename] = useState<string | null>(null);
  const [delAsk, setDelAsk] = useState(false);
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const reload = useCallback(() => api<{ sets: TestSetRow[]; unreadable: string[] }>("/v1/admin/profile-tests").then(setList, (e) => setErr(errText(e))), []);
  useEffect(() => { reload(); }, [reload]);
  // Every action clears the last messages, then reads the list again; the open set is read by whoever changed it.
  const act = async (f: () => Promise<string>) => { setErr(""); setNote(""); try { setNote(await f()); } catch (x) { setErr(reasonText(errText(x))); } await reload(); };
  const read = async (id: string) => { setSet(await api<TestSet>(`/v1/admin/profile-tests/${id}`)); setItemId(""); setGen((g) => g + 1); setRename(null); setDelAsk(false); };
  const open = (id: string) => { if (id === set?.id || !leaveOk()) return; act(async () => { await read(id); return ""; }); };
  const pick = (id: string) => { if (id !== itemId && leaveOk("profileTests")) { setItemId(id); setGen((g) => g + 1); setNote(""); } };
  const item = set?.items.find((i) => i.id === itemId) ?? null;
  return (
    <>
      <PageHeader title="프로파일 시험" desc="프롬프트나 모델을 바꾸기 전과 후를 같은 문항으로 견주기 위한 문항을 모읍니다. 답 평가 화면의 “문항으로” 단추로 싫어요를 받은 질문을 가져올 수 있습니다. 묶음을 고르면 프로파일 하나나 둘로 돌려 규칙으로 채점합니다." />
      {err && <p role="alert" className="alert">{err}</p>}
      {note && <p role="status" className="status">{note}</p>}
      {!!list?.unreadable.length && <p role="alert" className="alert">읽지 못한 문항 묶음 파일이 있습니다: <span className="mono">{list.unreadable.map((i) => `${i}.json`).join(", ")}</span></p>}
      <form className="toolbar" onSubmit={(e) => { e.preventDefault(); if (!name.trim() || !leaveOk()) return; act(async () => { const s = await api<TestSet>("/v1/admin/profile-tests", { method: "POST", body: { name: name.trim() } }); setName(""); await read(s.id); return "묶음을 만들었습니다"; }); }}>
        <label className="check">새 묶음 이름 <input maxLength={100} value={name} onChange={(e) => setName(e.target.value)} /></label>
        <button type="submit" disabled={!name.trim()}>묶음 만들기</button>
      </form>
      <div className="table-wrap">
        <table className="data" aria-label="문항 묶음">
          <thead><tr><th>문항 묶음</th><th className="num">문항</th><th>고친 때</th></tr></thead>
          <tbody>
            {list?.sets.map((s) => <tr key={s.id}><td><button type="button" className="sm" aria-current={set?.id === s.id ? "true" : undefined} onClick={() => open(s.id)}>{s.name}</button></td><td className="num">{s.items}</td><td>{fmt(s.updatedAt)}</td></tr>)}
            {list && !list.sets.length && <tr><td colSpan={3} className="none">문항 묶음이 없습니다</td></tr>}
          </tbody>
        </table>
      </div>
      {set && <>
        <section className="card editor" aria-label="고른 묶음">
          <h3>{set.name}</h3>
          <div className="actions">
            {rename === null
              ? <button type="button" onClick={() => setRename(set.name)}>이름 바꾸기</button>
              : <form className="actions" onSubmit={(e) => { e.preventDefault(); act(async () => { const s = await api<TestSet>(`/v1/admin/profile-tests/${set.id}`, { method: "PUT", body: { name: rename.trim() } }); setSet(s); setRename(null); return "이름을 바꿨습니다"; }); }}>
                  <input aria-label="묶음 이름" maxLength={100} value={rename} onChange={(e) => setRename(e.target.value)} /><button disabled={!rename.trim()}>저장</button><button type="button" onClick={() => setRename(null)}>취소</button></form>}
            {delAsk
              ? <Confirm text={`이 묶음과 문항 ${set.items.length}개를 지울까요?`} yes={() => act(async () => { await api(`/v1/admin/profile-tests/${set.id}`, { method: "DELETE" }); setSet(null); setDelAsk(false); return "묶음을 지웠습니다"; })} no={() => setDelAsk(false)} />
              : <button type="button" className="danger" onClick={() => setDelAsk(true)}>묶음 삭제</button>}
          </div>
          <div className="table-wrap"><table className="data" aria-label="문항">
            <thead><tr><th>질문</th><th>lot</th><th>채점</th></tr></thead>
            <tbody>
              <tr><td colSpan={3}><button type="button" className="sm" aria-current={itemId === "" ? "true" : undefined} onClick={() => pick("")}>+ 새 문항</button></td></tr>
              {set.items.map((i) => <tr key={i.id}><td><button type="button" className="sm pt-q" aria-current={itemId === i.id ? "true" : undefined} title={i.question} onClick={() => pick(i.id)}>{i.question}</button></td><td>{i.lot ?? "-"}</td><td>{rulesText(i)}</td></tr>)}
            </tbody>
          </table></div>
        </section>
        <ItemEditor key={`${set.id}:${itemId}:${gen}`} set={set} item={item} onDone={(n) => { setUnsaved("profileTests", false); act(async () => { await read(set.id); return n; }); }} />
        <TestRuns key={set.id} set={set} />
      </>}
    </>
  );
}
