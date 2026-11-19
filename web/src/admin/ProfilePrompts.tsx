import { useCallback, useEffect, useState } from "react";
import { api, errText } from "../api.ts";
import { Confirm } from "./Confirm.tsx";
import { PI15 } from "./gate.ts";

type T = { name: string; description: string; bytes: number };
const NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const DISCARD = "저장하지 않은 내용이 있습니다. 버릴까요?";

// Prompt templates (agent/prompts/<name>.md): list, edit, delete. Called in chat as /name.
export function ProfilePrompts({ base, pi15, onDirty }: { base: string; pi15: boolean; onDirty: (d: boolean) => void }) {
  const [list, setList] = useState<T[]>([]);
  const [cur, setCur] = useState<{ name: string; isNew: boolean; orig: string } | null>(null);
  const [text, setText] = useState("");
  const [name, setName] = useState("");
  const [ask, setAsk] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const reload = useCallback(() => api<T[]>(`${base}/prompts`).then(setList, (e) => setErr(errText(e))), [base]);
  useEffect(() => { reload(); }, [reload]);
  const dirty = cur !== null && (cur.isNew ? text !== "" : text !== cur.orig);
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);
  const open = async (n: string) => {
    if (dirty && !window.confirm(DISCARD)) return;
    setErr(""); setMsg(""); setAsk(false);
    try { const r = await api<{ content: string }>(`${base}/prompts/${n}`); setCur({ name: n, isNew: false, orig: r.content }); setText(r.content); } catch (e) { setErr(errText(e)); }
  };
  const fresh = () => {
    if (dirty && !window.confirm(DISCARD)) return;
    setErr(""); setMsg(""); setAsk(false); setName(""); setCur({ name: "", isNew: true, orig: "" }); setText("");
  };
  const save = async () => {
    setErr(""); setMsg("");
    const n = cur!.isNew ? name.trim() : cur!.name;
    if (!NAME_RE.test(n)) { setErr("이름은 영문 소문자·숫자·하이픈(64자 이하)만 쓸 수 있습니다"); return; }
    if (!text.trim()) { setErr("내용을 입력하세요"); return; }
    if (cur!.isNew && list.some((t) => t.name === n)) { setErr(`"/${n}" 템플릿이 이미 있습니다. 목록에서 골라 고치거나 다른 이름을 쓰세요`); return; }
    try { await api(`${base}/prompts/${n}`, { method: "PUT", body: { content: text, ...(cur!.isNew ? { create: true } : {}) } }); setMsg("저장했습니다"); setCur({ name: n, isNew: false, orig: text }); await reload(); } catch (e) { setErr(errText(e)); }
  };
  const del = async () => {
    setErr(""); setMsg("");
    try { await api(`${base}/prompts/${cur!.name}`, { method: "DELETE" }); setCur(null); setText(""); setAsk(false); await reload(); setMsg("삭제했습니다"); } catch (e) { setAsk(false); setErr(errText(e)); }
  };
  return (
    <section className="editor" aria-label="프롬프트 템플릿">
      <h4>프롬프트 템플릿</h4>
      <p className="muted">채팅에서 /이름 으로 부릅니다. $1, $@ 로 인자를 받습니다.</p>
      {err && <p role="alert" className="alert">{err}</p>}
      {msg && <p role="status" className="status">{msg}</p>}
      <ul className="list" aria-label="템플릿 목록">
        {list.map((t) => <li key={t.name} className={cur?.name === t.name ? "sel" : ""}><button type="button" className="pick" onClick={() => open(t.name)}><span className="name">/{t.name}</span> <span className="muted">{t.description}</span></button></li>)}
        {!list.length && <li className="muted">템플릿이 없습니다</li>}
      </ul>
      <div className="actions"><button type="button" disabled={!pi15} title={pi15 ? undefined : PI15} onClick={fresh}>새 템플릿</button></div>
      {cur && (
        <div className="editor">
          {cur.isNew
            ? <label className="field">이름 (영문 소문자·숫자·하이픈)<input value={name} maxLength={64} onChange={(e) => setName(e.target.value)} /></label>
            : <h5>/{cur.name}</h5>}
          <label className="field">내용 (머리말 description: 선택)<textarea rows={8} value={text} onChange={(e) => setText(e.target.value)} /></label>
          <div className="actions">
            {dirty && <span className="badge warn" role="status">저장 안 됨</span>}
            <button type="button" className="primary" disabled={!pi15} onClick={save}>템플릿 저장</button>
            {!cur.isNew && (ask
              ? <Confirm text="삭제할까요?" yes={del} no={() => setAsk(false)} />
              : <button type="button" className="danger" disabled={!pi15} onClick={() => setAsk(true)}>삭제</button>)}
          </div>
        </div>)}
    </section>
  );
}
