import { useCallback, useEffect, useState } from "react";
import { api, errText } from "../api.ts";
import { APIS, emptyRow, formOf, toServerBody } from "./model-form.ts";
import type { ModelRow, ServerForm, StoredServer } from "./model-form.ts";
import { leaveOk, setUnsaved } from "./unsaved.ts";
import { PageHeader } from "../ui.tsx";
import { SubscriptionLogin } from "./SubscriptionLogin.tsx";

type Fetched = { ok: boolean; status: number | null; ms: number; models?: string[]; error?: string };
type SaveResult = { ok: true; rewritten: string[]; failed: { profile: string; error: string }[] };

const inUse = (s: StoredServer | null, what: string) => {
  const names = s?.usedBy.map((u) => u.profile) ?? [];
  return names.length ? `프로파일 ${names.join(", ")}가 쓰고 있습니다. 프로파일에서 먼저 빼세요.` : `${what}을(를) 쓰는 프로파일이 있습니다. 프로파일에서 먼저 빼세요.`;
};

function Editor({ stored, onSaved, onDeleted }: { stored: StoredServer | null; onSaved: (name: string, note: { msg?: string; err?: string }) => void; onDeleted: () => void }) {
  const [f, setF] = useState<ServerForm>(() => formOf(stored));
  const [orig] = useState(() => JSON.stringify(formOf(stored)));
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [fetched, setFetched] = useState<{ busy: boolean; r?: Fetched; text?: string }>({ busy: false });
  const [delAsk, setDelAsk] = useState(false);
  const dirty = JSON.stringify(f) !== orig;
  useEffect(() => { setUnsaved("models", dirty); }, [dirty]);
  useEffect(() => () => setUnsaved("models", false), []);
  const row = (i: number, r: Partial<ModelRow>) => setF({ ...f, models: f.models.map((x, j) => (j === i ? { ...x, ...r } : x)) });
  const url = stored ? `/v1/admin/model-servers/${encodeURIComponent(stored.name)}` : "/v1/admin/model-servers";

  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setMsg(""); setErr("");
    let body: Record<string, unknown>;
    try { body = toServerBody(f, stored); } catch (x) { setErr((x as Error).message); return; }
    // Nothing changed: still PUT (a no-op field) so saving again re-runs the profile rewrites after a partial failure.
    if (stored && !Object.keys(body).length) body = { api: f.api };
    try {
      if (!stored) { await api(url, { method: "POST", body: { name: f.name.trim(), ...body } }); onSaved(f.name.trim(), { msg: "등록했습니다" }); return; }
      const r = await api<SaveResult>(url, { method: "PUT", body });
      onSaved(stored.name, r.failed.length
        ? { err: `저장했지만 다음 프로파일의 models.json을 다시 쓰지 못했습니다: ${r.failed.map((x) => `${x.profile} (${x.error})`).join(", ")}. 다시 저장하면 재시도합니다.` }
        : { msg: r.rewritten.length ? `저장했습니다. 다시 쓴 프로파일: ${r.rewritten.join(", ")}` : "저장했습니다" });
    } catch (x) {
      const kept = new Set(f.models.map((m) => m.id.trim()));
      const users = stored ? { ...stored, usedBy: stored.usedBy.filter((u) => u.models.some((id) => !kept.has(id))) } : null;
      setErr((x as { status?: number }).status === 409 && stored ? inUse(users, "이 모델") : errText(x));
    }
  };
  const del = async () => {
    setMsg(""); setErr("");
    try { await api(url, { method: "DELETE" }); onDeleted(); }
    catch (x) { setDelAsk(false); setErr((x as { status?: number }).status === 409 ? inUse(stored, "이 서버") : errText(x)); }
  };
  const fetchModels = async () => {
    setFetched({ busy: true });
    try {
      const r = await api<Fetched>("/v1/admin/model-servers/fetch-models", { method: "POST", body: { ...(stored ? { name: stored.name } : {}), baseUrl: f.baseUrl.trim(), api: f.api, ...(f.apiKey ? { apiKey: f.apiKey } : {}) } });
      setFetched({ busy: false, r, text: r.ok ? `연결됨 (HTTP ${r.status}, ${r.ms} ms, 모델 ${r.models?.length ?? 0}개)` : `실패: ${r.status === null ? "응답 없음" : `HTTP ${r.status}`}${r.error ? ` — ${r.error}` : ""}` });
    } catch (x) { setFetched({ busy: false, text: `실패: ${errText(x)}` }); }
  };
  const have = new Set(f.models.map((m) => m.id.trim()));
  const offered = (fetched.r?.models ?? []).filter((id) => !have.has(id));

  return (
    <form className="card editor" aria-label="모델 서버 편집" onSubmit={save}>
      <h3>{stored ? stored.name : "새 모델 서버"}</h3>
      {err && <p role="alert" className="alert">{err}</p>}
      {msg && <p role="status" className="status">{msg}</p>}
      {stored && <p className="muted">사용 중: {stored.usedBy.length ? stored.usedBy.map((u) => `${u.profile} (${u.models.join(", ")})`).join("; ") : "없음"}</p>}
      {stored?.keyNeedsReview && <p className="alert">저장된 키에 $ 또는 ! 가 그대로 들어 있어 Pi가 다른 값으로 읽습니다. 키를 다시 입력해 저장하세요.</p>}
      {!stored && <label className="field">이름 (영문 소문자·숫자·_ -, 바꿀 수 없음)<input required pattern="[a-z0-9][a-z0-9_\-]{0,31}" maxLength={32} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>}
      <label className="field">주소 (…/v1)<input required type="url" placeholder="예: 모델서버 주소:포트/v1 (http 또는 https)" value={f.baseUrl} onChange={(e) => setF({ ...f, baseUrl: e.target.value })} /></label>
      <label className="field">API 종류<select value={f.api} onChange={(e) => setF({ ...f, api: e.target.value })}>{APIS.map((a) => <option key={a}>{a}</option>)}</select></label>
      <label className="field">키<input type="password" autoComplete="off" placeholder={stored?.hasKey ? "저장됨 (비우면 그대로)" : "없으면 비워 둠"} value={f.apiKey} onChange={(e) => setF({ ...f, apiKey: e.target.value })} /></label>
      <fieldset><legend>추가 헤더</legend>
        {stored?.headerNames.map((n) => (
          <div key={n} className="form-row"><span className="mono">{n}</span>
            {f.delHeaders.includes(n)
              ? <><span className="muted">저장하면 삭제</span><button type="button" className="sm" onClick={() => setF({ ...f, delHeaders: f.delHeaders.filter((x) => x !== n) })}>취소</button></>
              : <><span className="muted">저장됨</span><button type="button" className="sm danger" onClick={() => setF({ ...f, delHeaders: [...f.delHeaders, n] })}>삭제</button></>}
          </div>))}
        {f.newHeaders.map((h, i) => (
          <div key={i} className="form-row">
            <input aria-label="헤더 이름" placeholder="이름 (예: X-Org)" value={h.name} onChange={(e) => setF({ ...f, newHeaders: f.newHeaders.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} />
            <input aria-label="헤더 값" type="password" autoComplete="off" placeholder="값 (같은 이름이 있으면 바꿈)" value={h.value} onChange={(e) => setF({ ...f, newHeaders: f.newHeaders.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })} />
            <button type="button" className="sm" onClick={() => setF({ ...f, newHeaders: f.newHeaders.filter((_, j) => j !== i) })}>빼기</button>
          </div>))}
        <div><button type="button" className="sm" onClick={() => setF({ ...f, newHeaders: [...f.newHeaders, { name: "", value: "" }] })}>헤더 추가</button></div>
      </fieldset>
      <details>
        <summary>고급: 호환 설정 (compat, JSON 객체)</summary>
        <label className="field">compat<textarea rows={5} spellCheck={false} value={f.compat} onChange={(e) => setF({ ...f, compat: e.target.value })} /></label>
      </details>
      <div className="actions"><button type="button" disabled={fetched.busy || !f.baseUrl.trim()} onClick={fetchModels}>{fetched.busy ? "불러오는 중…" : "모델 목록 불러오기"}</button></div>
      {fetched.text && (fetched.r?.ok ? <p role="status" className="status">{fetched.text}</p> : <p role="alert" className="alert">{fetched.text}</p>)}
      {offered.length > 0 && (
        <fieldset><legend>표에 없는 모델 (체크하면 행 추가)</legend>
          {offered.map((id) => <label key={id}><input type="checkbox" checked={false} onChange={() => setF({ ...f, models: [...f.models, emptyRow(id)] })} /> <span className="mono">{id}</span></label>)}
        </fieldset>)}
      <div className="table-wrap">
        <table className="data" aria-label="모델">
          <thead><tr><th>모델 ID</th><th>표시 이름</th><th>컨텍스트 크기</th><th>최대 출력 토큰</th><th>생각 지원</th><th>이미지 입력</th><th>샘플링 값(JSON)</th><th>단가 입력/출력 (USD/1M)</th><th /></tr></thead>
          <tbody>
            {f.models.map((m, i) => (
              <tr key={i}>
                <td><input aria-label="모델 ID" required value={m.id} onChange={(e) => row(i, { id: e.target.value })} /></td>
                <td><input aria-label="표시 이름" value={m.name} onChange={(e) => row(i, { name: e.target.value })} /></td>
                <td><input aria-label="컨텍스트 크기" type="number" min={1024} placeholder="비우면 Pi 기본 128000" value={m.contextWindow} onChange={(e) => row(i, { contextWindow: e.target.value })} /></td>
                <td><input aria-label="최대 출력 토큰" type="number" min={1} placeholder="비우면 Pi 기본 16384" value={m.maxTokens} onChange={(e) => row(i, { maxTokens: e.target.value })} /></td>
                <td><input aria-label="생각 지원" type="checkbox" checked={m.reasoning} onChange={(e) => row(i, { reasoning: e.target.checked })} /></td>
                <td><input aria-label="이미지 입력" type="checkbox" checked={m.image} onChange={(e) => row(i, { image: e.target.checked })} /></td>
                <td><input aria-label="샘플링 값" className="mono" placeholder='{"temperature":0.2}' value={m.sampling} onChange={(e) => row(i, { sampling: e.target.value })} /></td>
                <td className="nowrap"><input aria-label="입력 단가" type="number" min={0} step="any" size={6} value={m.costIn} onChange={(e) => row(i, { costIn: e.target.value })} /> / <input aria-label="출력 단가" type="number" min={0} step="any" size={6} value={m.costOut} onChange={(e) => row(i, { costOut: e.target.value })} /></td>
                <td><button type="button" className="sm" onClick={() => setF({ ...f, models: f.models.filter((_, j) => j !== i) })}>삭제</button></td>
              </tr>))}
            {!f.models.length && <tr><td colSpan={9} className="none">모델이 없습니다</td></tr>}
          </tbody>
        </table>
      </div>
      <div><button type="button" className="sm" onClick={() => setF({ ...f, models: [...f.models, emptyRow()] })}>행 추가</button></div>
      <p className="muted">저장하면 이 서버를 쓰는 프로파일의 models.json을 다시 씁니다. 실행 중인 세션에는 다음 시작 때 반영됩니다.</p>
      <div className="actions">
        {dirty && <span className="badge warn" role="status">저장 안 됨</span>}
        {stored && (delAsk
          ? <span className="confirm">삭제할까요? <button type="button" className="danger sm" onClick={del}>예</button><button type="button" className="sm" onClick={() => setDelAsk(false)}>아니오</button></span>
          : <button type="button" className="danger" onClick={() => setDelAsk(true)}>서버 삭제</button>)}
        <button className="primary">{stored ? "저장" : "등록"}</button>
      </div>
    </form>
  );
}

export function ModelServers() {
  const [list, setList] = useState<StoredServer[] | null>(null);
  const [sel, setSel] = useState("");
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const [gen, setGen] = useState(0); // remounts the editor after a save so it starts from the stored values
  const reload = useCallback(() => api<StoredServer[]>("/v1/admin/model-servers").then((l) => { setList(l); setErr(""); }, (e) => setErr(errText(e))), []);
  useEffect(() => { reload(); }, [reload]);
  const go = (n: string) => { if (n !== sel && !leaveOk()) return; setSel(n); setNote(""); setErr(""); };
  const stored = list?.find((s) => s.name === sel) ?? null;
  return (
    <>
      <PageHeader title="모델 서버" desc="여기 등록한 서버의 모델을 프로파일 관리의 ‘사용할 모델’에서 고릅니다. 키와 헤더 값은 화면에 다시 보이지 않습니다." />
      <SubscriptionLogin />
      {err && <p role="alert" className="alert">{err}</p>}
      {note && <p role="status" className="status">{note}</p>}
      <div className="split">
        <ul className="list card" aria-label="모델 서버 목록">
          <li className={sel === "" ? "sel" : ""}><button className="pick" aria-current={sel === "" ? "true" : undefined} onClick={() => go("")}><span className="name">+ 새 서버</span></button></li>
          {list?.map((s) => (
            <li key={s.name} className={sel === s.name ? "sel" : ""}>
              <button className="pick" aria-current={sel === s.name ? "true" : undefined} onClick={() => go(s.name)} title={s.usedBy.length ? `사용 중: ${s.usedBy.map((u) => `${u.profile} (${u.models.join(", ")})`).join("; ")}` : "쓰는 프로파일 없음"}>
                <span className="name">{s.name}</span>
                {s.usedBy.length > 0 && <span className="badge">사용 중 {s.usedBy.length}</span>}
                {s.keyNeedsReview && <span className="badge warn">키 확인</span>}
              </button>
            </li>))}
        </ul>
        {(sel === "" || stored) && <Editor key={`${sel}:${gen}`} stored={stored} onSaved={(n, r) => { reload().then(() => { setSel(n); setGen((g) => g + 1); setNote(r.msg ?? ""); if (r.err) setErr(r.err); }); }} onDeleted={() => { setSel(""); setNote("삭제했습니다"); reload(); }} />}
      </div>
    </>
  );
}
