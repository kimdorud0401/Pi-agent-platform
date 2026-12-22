import { useEffect, useState } from "react";
import { api, errText, history } from "../api.ts";
import { bodyOf, EMPTY, findQuestion, type ItemForm, type TestSet, type TestSetRow } from "../profile-test-form.ts";
import { TestItemFields } from "./TestItemFields.tsx";

type Rated = { profile: string; id: string; question?: string; comment?: string; answerAt?: number };

// 답 평가 -> 문항: fills the form from the rated question and leaves the rules and the saving to the admin.
export function ToTestItem({ rated, onClose }: { rated: Rated; onClose: () => void }) {
  const [f, setF] = useState<ItemForm | null>(null);
  const [filled, setFilled] = useState("");
  const [notes, setNotes] = useState<string[]>([]);
  const [sets, setSets] = useState<TestSetRow[] | null>(null);
  const [to, setTo] = useState(""); // "": a new set
  const [name, setName] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState("");
  useEffect(() => {
    let live = true;
    const base = `/v1/sessions/${encodeURIComponent(rated.profile)}/${encodeURIComponent(rated.id)}`;
    api<{ sets: TestSetRow[] }>("/v1/admin/profile-tests").then((r) => { if (live) { setSets(r.sets); setTo(r.sets[0]?.id ?? ""); } }, (e) => { if (live) setErr(errText(e)); });
    let why = "대화에서 이 질문을 찾지 못해(요약됐거나 다시 보낸 질문)";
    Promise.all([
      history(base, { live: true }).catch((e) => { why = (e as { status?: number }).status === 404 ? "세션이 지워져" : `세션의 대화를 읽지 못해(${errText(e)})`; return []; }).then((h) => findQuestion(h, rated)),
      api<{ id: string; lot?: string }[]>(`/v1/sessions?profile=${encodeURIComponent(rated.profile)}`).then((l) => l.find((s) => s.id === rated.id) ?? null, () => null),
    ]).then(([q, s]) => {
      if (!live) return;
      const x = { ...EMPTY, question: q?.question ?? rated.question ?? "", lot: s?.lot ?? "", note: rated.comment ?? "" }, n: string[] = [];
      if (!q) n.push(`${why} 평가에 남은 앞 200자만 채웠습니다. 잘렸는지 확인하세요.`);
      if (q?.earlier) n.push("대화 중간의 질문입니다. 앞 대화 없이도 뜻이 통하는지 확인하세요.");
      if (q?.files.length) n.push(`첨부 파일과 함께 보낸 질문입니다(${q.files.join(", ")}). 첨부는 문항에 담기지 않습니다.`);
      if (!s) n.push("세션 정보를 읽지 못해 lot을 채우지 못했습니다.");
      setF(x); setFilled(JSON.stringify(x)); setNotes(n);
    });
    return () => { live = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const dirty = !saved && f !== null && JSON.stringify(f) !== filled;
  const close = () => { if (!dirty || window.confirm("저장하지 않은 문항이 있습니다. 버리고 닫을까요?")) onClose(); };
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setErr("");
    const b = bodyOf(f!);
    if ("error" in b) { setErr(b.error); return; }
    if (!to && !name.trim()) { setErr("새 묶음의 이름을 적으세요"); return; }
    setBusy(true);
    try {
      let id = to, label = sets?.find((s) => s.id === to)?.name ?? "";
      if (!id) {
        const s = await api<TestSet>("/v1/admin/profile-tests", { method: "POST", body: { name: name.trim() } });
        id = s.id; label = s.name;
        setSets([...(sets ?? []), { ...s, items: 0 }]); setTo(id); // a failure below must not make the set twice
      }
      await api(`/v1/admin/profile-tests/${id}/items`, { method: "POST", body: b.body });
      setSaved(label);
    } catch (x) { setErr(errText(x)); }
    setBusy(false);
  };
  return (
    <dialog className="wiki-dialog" aria-label="문항으로 만들기" ref={(d) => { if (d && !d.open) d.showModal(); }} onCancel={(e) => { e.preventDefault(); close(); }}>
      <header><h3>문항으로 만들기</h3><button type="button" className="sm" onClick={close}>닫기</button></header>
      <div className="fb-prompt">
        {err && <p role="alert" className="alert">{err}</p>}
        {saved && <p role="status" className="status">"{saved}" 묶음에 문항을 더했습니다.</p>}
        {!f && <p className="muted">질문을 찾는 중…</p>}
        {f && !saved && (
          <form className="editor" onSubmit={save}>
            {notes.map((n) => <p key={n} className="alert info">{n}</p>)}
            <label className="field">문항 묶음<select value={to} disabled={!sets} onChange={(e) => setTo(e.target.value)}>{sets?.map((s) => <option key={s.id} value={s.id}>{s.name} (문항 {s.items}개)</option>)}<option value="">새 묶음 만들기</option></select></label>
            {!to && <label className="field">새 묶음 이름<input maxLength={100} value={name} onChange={(e) => setName(e.target.value)} /></label>}
            <TestItemFields f={f} set={(p) => setF({ ...f, ...p })} />
            <div className="actions"><button className="primary" disabled={busy || !sets}>문항 저장</button></div>
          </form>
        )}
      </div>
    </dialog>
  );
}
