import { useCallback, useEffect, useRef, useState } from "react";
import { api, errText } from "../api.ts";

type P = { name: string; valid: boolean; error?: string };
type Model = { baseUrl: string; id: string; contextWindow?: number; maxTokens?: number; hasKey: boolean };
type Detail = { profileJson: unknown; systemPrompt: string; model: Model | null; runtimeInstalled: boolean; error?: string };
type ModelForm = { baseUrl: string; id: string; apiKey: string; contextWindow: string; maxTokens: string };

const CHAT_HINT = "채팅 탭에서 이 프로파일로 대화할 수 있습니다(관리자는 모든 프로파일 사용). 다른 사용자에게는 사용자 화면에서 프로파일과 채팅을 켜 주세요.";
const emptyModel: ModelForm = { baseUrl: "", id: "", apiKey: "", contextWindow: "64000", maxTokens: "" };
const modelBody = (m: ModelForm) => ({ baseUrl: m.baseUrl.trim(), id: m.id.trim(), ...(m.apiKey ? { apiKey: m.apiKey } : {}), ...(m.contextWindow ? { contextWindow: Number(m.contextWindow) } : {}), ...(m.maxTokens ? { maxTokens: Number(m.maxTokens) } : {}) });
// Same rule as the server: Pi fails on a non-ASCII key.
const keyProblem = (k: string) => (/^[\x21-\x7e]*$/.test(k) ? "" : "모델 키에는 영문·숫자·기호만 쓸 수 있습니다(공백·한글 불가)");

function ModelFields({ m, set, keyHint }: { m: ModelForm; set: (m: ModelForm) => void; keyHint: string }) {
  return (
    <>
      <label className="field">모델 서버 주소 (OpenAI 호환, …/v1)<input required type="url" placeholder="예: 모델서버 주소:포트/v1 (http 또는 https)" value={m.baseUrl} onChange={(e) => set({ ...m, baseUrl: e.target.value })} /></label>
      <label className="field">모델 ID<input required placeholder="모델 서버의 model 이름" value={m.id} onChange={(e) => set({ ...m, id: e.target.value })} /></label>
      <label className="field">모델 키<input type="password" autoComplete="off" placeholder={keyHint} value={m.apiKey} onChange={(e) => set({ ...m, apiKey: e.target.value })} /></label>
      <label className="field">컨텍스트 크기 (토큰, 모델의 실제 값)<input type="number" min={1024} value={m.contextWindow} onChange={(e) => set({ ...m, contextWindow: e.target.value })} /></label>
      <label className="field">최대 출력 토큰 (비우면 기존 값 유지, 새 프로파일은 4096)<input type="number" min={1} value={m.maxTokens} onChange={(e) => set({ ...m, maxTokens: e.target.value })} /></label>
    </>
  );
}

function RuntimeWarning({ version }: { version: string }) {
  return (
    <p className="alert">Pi 런타임 {version || "(버전 없음)"}이 설치되어 있지 않아 채팅이 시작되지 않습니다. 서버에서 <code>&lt;NFS_ROOT&gt;/agent/runtime/pi/{version || "<버전>"}</code> 폴더에 <code>npm install --ignore-scripts @earendil-works/pi-coding-agent@{version || "<버전>"}</code>를 실행하세요.</p>
  );
}

// The editor's unsaved state, readable by App so leaving this tab asks the same question.
let unsaved = false;
export const leaveOk = () => !unsaved || window.confirm("저장하지 않은 변경이 있습니다. 버리고 이동할까요?");

const Unsaved = () => <span className="badge err" role="status">저장 안 됨</span>;

function Editor({ name, onSaved, onDirty }: { name: string; onSaved: () => void; onDirty: (d: boolean) => void }) {
  const [json, setJson] = useState<string | null>(null);
  const [sys, setSys] = useState("");
  const [warn, setWarn] = useState("");
  const [model, setModel] = useState<ModelForm>(emptyModel);
  const [hasKey, setHasKey] = useState(false);
  const [runtime, setRuntime] = useState<{ ok: boolean; version: string }>({ ok: true, version: "" });
  const [orig, setOrig] = useState({ json: "", sys: "", model: JSON.stringify(emptyModel) });
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const cur = useRef({ json, sys, model, orig });
  cur.current = { json, sys, model, orig };
  // Refreshes from the server: the section just saved (or everything on first load) is replaced; the others only if they have no unsaved edits.
  const load = useCallback((which: "all" | "model" | "json" | "none" = "all") => {
    api<Detail>(`/v1/admin/profiles/${encodeURIComponent(name)}`).then(
      (d) => {
        const j = JSON.stringify(d.profileJson, null, 2);
        const m: ModelForm = d.model ? { baseUrl: d.model.baseUrl, id: d.model.id, apiKey: "", contextWindow: String(d.model.contextWindow ?? ""), maxTokens: String(d.model.maxTokens ?? "") } : emptyModel;
        setWarn(d.error ?? "");
        const c = cur.current, take = (s: string, dirty: boolean) => which === "all" || which === s || !dirty;
        if (take("json", c.json !== null && c.json !== c.orig.json)) { setJson(j); setOrig((o) => ({ ...o, json: j })); }
        if (take("model", JSON.stringify(c.model) !== c.orig.model)) { setModel(m); setOrig((o) => ({ ...o, model: JSON.stringify(m) })); }
        if (take("sys", c.sys !== c.orig.sys)) { setSys(d.systemPrompt); setOrig((o) => ({ ...o, sys: d.systemPrompt })); }
        setHasKey(!!d.model?.hasKey);
        const v = (d.profileJson as { runtimeVersion?: unknown } | null)?.runtimeVersion;
        setRuntime({ ok: d.runtimeInstalled, version: typeof v === "string" ? v : "" });
      },
      (e) => setErr(errText(e)));
  }, [name]);
  useEffect(() => load(), [load]);
  const dJson = json !== null && json !== orig.json, dSys = sys !== orig.sys, dModel = JSON.stringify(model) !== orig.model;
  const dirty = dJson || dSys || dModel;
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);
  const save = async (url: string, body: object, after?: () => void) => {
    setMsg(""); setErr("");
    try { await api(url, { method: "PUT", body }); setMsg("저장했습니다"); after?.(); onSaved(); } catch (e) { setErr(errText(e)); }
  };
  const base = `/v1/admin/profiles/${encodeURIComponent(name)}`;
  const saveJson = () => {
    let v: unknown;
    try { v = JSON.parse(json ?? ""); } catch (e) { setMsg(""); setErr(`JSON 오류: ${(e as Error).message}`); return; }
    if (typeof v !== "object" || v === null || Array.isArray(v)) { setMsg(""); setErr("JSON 오류: 객체여야 합니다"); return; }
    return save(base, { profileJson: v }, () => { setWarn(""); load("json"); });
  };
  const saveModel = (e: React.FormEvent) => {
    e.preventDefault();
    const bad = keyProblem(model.apiKey);
    if (bad) { setMsg(""); setErr(bad); return; }
    return save(`${base}/model`, modelBody(model), () => load("model"));
  };
  if (json === null) return <div className="card">{err ? <p role="alert" className="alert">{err}</p> : <p className="muted">불러오는 중…</p>}</div>;
  return (
    <div className="card editor">
      <h3>{name}</h3>
      {warn && <p className="alert">{warn}</p>}
      {!runtime.ok && <RuntimeWarning version={runtime.version} />}
      {err && <p role="alert" className="alert">{err}</p>}
      {msg && <p role="status" className="status">{msg}</p>}
      <form className="editor" aria-label="모델 설정" onSubmit={saveModel}>
        <ModelFields m={model} set={setModel} keyHint={hasKey ? "저장됨 (비우면 그대로)" : "없으면 비워 둠"} />
        <div className="actions">{dModel && <Unsaved />}<button className="primary">모델 설정 저장</button></div>
      </form>
      <label className="field">SYSTEM.md (시스템 프롬프트)<textarea rows={10} value={sys} onChange={(e) => setSys(e.target.value)} /></label>
      <div className="actions">{dSys && <Unsaved />}<button className="primary" onClick={() => save(base, { systemPrompt: sys }, () => { setOrig((o) => ({ ...o, sys })); load("none"); })}>SYSTEM.md 저장</button></div>
      <details>
        <summary>고급: profile.json 직접 편집</summary>
        <label className="field">profile.json<textarea rows={14} spellCheck={false} value={json} onChange={(e) => setJson(e.target.value)} /></label>
        <div className="actions">{dJson && <Unsaved />}<button className="primary" onClick={saveJson}>profile.json 저장</button></div>
      </details>
    </div>
  );
}

function NewProfile({ runtimes, onCreated }: { runtimes: string[]; onCreated: (name: string) => void }) {
  const [name, setName] = useState("");
  const [version, setVersion] = useState("");
  const [model, setModel] = useState<ModelForm>(emptyModel);
  const [sys, setSys] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const runtimeVersion = version || runtimes.at(-1) || "1.5.2";
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const bad = keyProblem(model.apiKey);
    if (bad) { setErr(bad); return; }
    setBusy(true); setErr("");
    try {
      await api("/v1/admin/profiles", { method: "POST", body: { name: name.trim(), runtimeVersion, model: modelBody(model), systemPrompt: sys } });
      onCreated(name.trim()); setName(""); setModel(emptyModel); setSys("");
    } catch (x) { setErr(errText(x)); } finally { setBusy(false); }
  };
  return (
    <form className="card editor" aria-label="새 프로파일 만들기" onSubmit={submit}>
      <h3>새 프로파일</h3>
      {err && <p role="alert" className="alert">{err}</p>}
      <label className="field">이름 (영문·숫자·. _ -)<input required pattern="[A-Za-z0-9._\-]+" maxLength={64} placeholder="lot-status" value={name} onChange={(e) => setName(e.target.value)} /></label>
      <label className="field">Pi 버전
        {runtimes.length
          ? <select value={runtimeVersion} onChange={(e) => setVersion(e.target.value)}>{runtimes.map((v) => <option key={v}>{v}</option>)}</select>
          : <input required value={runtimeVersion} onChange={(e) => setVersion(e.target.value)} />}
      </label>
      {!runtimes.includes(runtimeVersion) && <RuntimeWarning version={runtimeVersion} />}
      <ModelFields m={model} set={setModel} keyHint="없으면 비워 둠" />
      <label className="field">SYSTEM.md (시스템 프롬프트)<textarea rows={6} value={sys} onChange={(e) => setSys(e.target.value)} /></label>
      <div className="actions"><button className="primary" disabled={busy}>만들기</button></div>
    </form>
  );
}

export function Profiles() {
  const [list, setList] = useState<P[]>([]);
  const [runtimes, setRuntimes] = useState<string[]>([]);
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const [sel, setSel] = useState("");
  const [dirty, setDirtyState] = useState(false);
  const setDirty = useCallback((d: boolean) => { unsaved = d; setDirtyState(d); }, []);
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);
  const go = (n: string) => { if (n !== sel && dirty && !leaveOk()) return; setSel(n); };
  const [nf, setNf] = useState({ name: "", from: "" });
  const reload = useCallback(() => { api<P[]>("/v1/admin/profiles").then((l) => { setList(l); setErr(""); }, (e) => setErr(errText(e))); }, []);
  useEffect(reload, [reload]);
  useEffect(() => { api<string[]>("/v1/admin/runtimes").then(setRuntimes, () => setRuntimes([])); }, []);
  const created = (name: string) => { setSel(name); setNote(`"${name}"을 만들었습니다. ${CHAT_HINT}`); reload(); };
  const copy = async (e: React.FormEvent) => {
    e.preventDefault();
    try { await api("/v1/admin/profiles", { method: "POST", body: nf }); created(nf.name); setNf({ name: "", from: "" }); } catch (x) { setErr(errText(x)); }
  };
  return (
    <>
      <h2>프로파일</h2>
      {err && <p role="alert" className="alert">{err}</p>}
      {note && <p role="status" className="status">{note}</p>}
      <div className="split">
        <ul className="list card" aria-label="프로파일 목록">
          <li className={sel === "" ? "sel" : ""}><button className="pick" aria-current={sel === "" ? "true" : undefined} onClick={() => go("")}><span className="name">+ 새 프로파일</span></button></li>
          {list.map((p) => (
            <li key={p.name} className={sel === p.name ? "sel" : ""}>
              <button className="pick" aria-current={sel === p.name ? "true" : undefined} onClick={() => go(p.name)}>
                <span className="name">{p.name}</span>
                {!p.valid && <span className="badge err" title={p.error}>오류</span>}
              </button>
            </li>))}
        </ul>
        {sel
          ? <Editor key={sel} name={sel} onSaved={reload} onDirty={setDirty} />
          : (
            <div className="editor">
              <NewProfile runtimes={runtimes} onCreated={created} />
              {list.length > 0 && (
                <form className="card form-row" aria-label="프로파일 복사로 만들기" onSubmit={copy}>
                  <input required aria-label="새 이름" placeholder="새 이름" value={nf.name} onChange={(e) => setNf({ ...nf, name: e.target.value })} />
                  <select required aria-label="복사할 원본" value={nf.from} onChange={(e) => setNf({ ...nf, from: e.target.value })}>
                    <option value="">원본 선택</option>{list.map((p) => <option key={p.name}>{p.name}</option>)}
                  </select>
                  <button className="primary">복사로 만들기</button>
                </form>
              )}
            </div>
          )}
      </div>
    </>
  );
}
