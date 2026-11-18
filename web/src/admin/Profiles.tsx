import { useCallback, useEffect, useState } from "react";
import { api, errText } from "../api.ts";

type P = { name: string; valid: boolean; error?: string };
type Detail = { profileJson: unknown; systemPrompt: string; error?: string };

function Editor({ name, onSaved }: { name: string; onSaved: () => void }) {
  const [json, setJson] = useState<string | null>(null);
  const [sys, setSys] = useState("");
  const [warn, setWarn] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  useEffect(() => {
    api<Detail>(`/v1/admin/profiles/${encodeURIComponent(name)}`).then(
      (d) => { setJson(JSON.stringify(d.profileJson, null, 2)); setSys(d.systemPrompt); setWarn(d.error ?? ""); },
      (e) => setErr(errText(e)));
  }, [name]);
  const save = async (body: { profileJson?: object; systemPrompt?: string }) => {
    setMsg(""); setErr("");
    try { await api(`/v1/admin/profiles/${encodeURIComponent(name)}`, { method: "PUT", body }); setMsg("저장했습니다"); if (body.profileJson) setWarn(""); onSaved(); } catch (e) { setErr(errText(e)); }
  };
  const saveJson = () => {
    let v: unknown;
    try { v = JSON.parse(json ?? ""); } catch (e) { setMsg(""); setErr(`JSON 오류: ${(e as Error).message}`); return; }
    if (typeof v !== "object" || v === null || Array.isArray(v)) { setMsg(""); setErr("JSON 오류: 객체여야 합니다"); return; }
    return save({ profileJson: v });
  };
  if (json === null) return <div className="card">{err ? <p role="alert" className="alert">{err}</p> : <p className="muted">불러오는 중…</p>}</div>;
  return (
    <div className="card editor">
      <h3>{name}</h3>
      {warn && <p className="alert">{warn}</p>}
      {err && <p role="alert" className="alert">{err}</p>}
      {msg && <p role="status" className="status">{msg}</p>}
      <label className="field">profile.json<textarea rows={14} spellCheck={false} value={json} onChange={(e) => setJson(e.target.value)} /></label>
      <div className="actions"><button className="primary" onClick={saveJson}>profile.json 저장</button></div>
      <label className="field">SYSTEM.md<textarea rows={10} value={sys} onChange={(e) => setSys(e.target.value)} /></label>
      <div className="actions"><button className="primary" onClick={() => save({ systemPrompt: sys })}>SYSTEM.md 저장</button></div>
    </div>
  );
}

export function Profiles() {
  const [list, setList] = useState<P[]>([]);
  const [err, setErr] = useState("");
  const [sel, setSel] = useState("");
  const [nf, setNf] = useState({ name: "", from: "" });
  const reload = useCallback(() => { api<P[]>("/v1/admin/profiles").then((l) => { setList(l); setErr(""); }, (e) => setErr(errText(e))); }, []);
  useEffect(reload, [reload]);
  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    try { await api("/v1/admin/profiles", { method: "POST", body: nf }); setSel(nf.name); setNf({ name: "", from: "" }); reload(); } catch (x) { setErr(errText(x)); }
  };
  return (
    <>
      <h2>프로파일</h2>
      {err && <p role="alert" className="alert">{err}</p>}
      <form className="card form-row" aria-label="프로파일 복사로 만들기" onSubmit={create}>
        <input required aria-label="새 이름" placeholder="새 이름" value={nf.name} onChange={(e) => setNf({ ...nf, name: e.target.value })} />
        <select required aria-label="복사할 원본" value={nf.from} onChange={(e) => setNf({ ...nf, from: e.target.value })}>
          <option value="">원본 선택</option>{list.map((p) => <option key={p.name}>{p.name}</option>)}
        </select>
        <button className="primary">복사로 만들기</button>
      </form>
      <div className="split">
        <ul className="list card" aria-label="프로파일 목록">{list.map((p) => (
          <li key={p.name} className={sel === p.name ? "sel" : ""}>
            <button className="pick" aria-current={sel === p.name ? "true" : undefined} onClick={() => setSel(p.name)}>
              <span className="name">{p.name}</span>
              {!p.valid && <span className="badge err" title={p.error}>오류</span>}
            </button>
          </li>))}
          {!list.length && <li className="none">없음</li>}
        </ul>
        {sel ? <Editor key={sel} name={sel} onSaved={reload} /> : <p className="card muted">편집할 프로파일을 고르세요.</p>}
      </div>
    </>
  );
}
