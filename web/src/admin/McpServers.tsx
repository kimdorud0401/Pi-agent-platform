import { useCallback, useEffect, useState } from "react";
import { api, errText } from "../api.ts";
import { leaveOk, setUnsaved } from "./unsaved.ts";
import { PageHeader } from "../ui.tsx";

export type StoredMcp = { name: string; url: string; tokenHeader: string; hasToken: boolean; description: string; exposure: "direct" | "codemode"; hiddenTools: string[]; timeoutSec?: number; updatedAt: string; usedBy: string[] };
type Tools = { ok: boolean; ms: number; tools?: { name: string; description: string }[]; error?: string };
type SaveResult = { ok: true; rewritten: string[]; failed: { profile: string; error: string }[] };
type Form = { name: string; url: string; tokenHeader: string; token: string; dropToken: boolean; description: string; exposure: "direct" | "codemode"; hidden: string; timeoutSec: string };

const formOf = (s: StoredMcp | null): Form => ({ name: s?.name ?? "", url: s?.url ?? "", tokenHeader: s?.tokenHeader ?? "Authorization", token: "", dropToken: false, description: s?.description ?? "", exposure: s?.exposure ?? "direct", hidden: (s?.hiddenTools ?? []).join(", "), timeoutSec: s?.timeoutSec ? String(s.timeoutSec) : "" });
const hiddenOf = (t: string) => [...new Set(t.split(",").map((x) => x.trim()).filter(Boolean))];
const inUse = (s: StoredMcp | null) => (s?.usedBy.length ? `프로파일 ${s.usedBy.join(", ")}가 쓰고 있습니다. 프로파일에서 먼저 빼세요.` : "이 서버를 쓰는 프로파일이 있습니다. 프로파일에서 먼저 빼세요.");

function Editor({ stored, onSaved, onDeleted }: { stored: StoredMcp | null; onSaved: (name: string, note: { msg?: string; err?: string }) => void; onDeleted: () => void }) {
  const [f, setF] = useState<Form>(() => formOf(stored));
  const [orig] = useState(() => JSON.stringify(formOf(stored)));
  const [err, setErr] = useState("");
  const [tools, setTools] = useState<{ busy: boolean; r?: Tools; text?: string }>({ busy: false });
  const [delAsk, setDelAsk] = useState(false);
  const dirty = JSON.stringify(f) !== orig;
  useEffect(() => { setUnsaved("mcp", dirty); }, [dirty]);
  useEffect(() => () => setUnsaved("mcp", false), []);
  const url = stored ? `/v1/admin/mcp-servers/${encodeURIComponent(stored.name)}` : "/v1/admin/mcp-servers";
  const hidden = hiddenOf(f.hidden);

  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setErr("");
    const t = f.timeoutSec.trim();
    if (t && !(Number.isInteger(Number(t)) && Number(t) >= 1 && Number(t) <= 600)) { setErr("시간 제한은 1~600초 정수입니다"); return; }
    // Always the whole form: an unchanged save re-runs the profile rewrites after a partial failure.
    const body = { url: f.url.trim(), tokenHeader: f.tokenHeader.trim() || "Authorization", ...(f.token ? { token: f.token } : f.dropToken ? { token: null } : {}), description: f.description.trim(), exposure: f.exposure, hiddenTools: hidden, ...(t ? { timeoutSec: Number(t) } : stored?.timeoutSec ? { timeoutSec: null } : {}) };
    try {
      if (!stored) { await api(url, { method: "POST", body: { name: f.name.trim(), ...body } }); onSaved(f.name.trim(), { msg: "등록했습니다" }); return; }
      const r = await api<SaveResult>(url, { method: "PUT", body });
      onSaved(stored.name, r.failed.length
        ? { err: `저장했지만 다음 프로파일의 mcp.json을 다시 쓰지 못했습니다: ${r.failed.map((x) => `${x.profile} (${x.error})`).join(", ")}. 다시 저장하면 재시도합니다.` }
        : { msg: r.rewritten.length ? `저장했습니다. 다시 쓴 프로파일: ${r.rewritten.join(", ")}` : "저장했습니다" });
    } catch (x) { setErr(errText(x)); }
  };
  const del = async () => {
    setErr("");
    try { await api(url, { method: "DELETE" }); onDeleted(); }
    catch (x) { setDelAsk(false); setErr((x as { status?: number }).status === 409 ? inUse(stored) : errText(x)); }
  };
  const loadTools = async () => {
    setTools({ busy: true });
    try {
      const r = await api<Tools>("/v1/admin/mcp-servers/tools", { method: "POST", body: { ...(stored ? { name: stored.name } : {}), url: f.url.trim(), tokenHeader: f.tokenHeader.trim() || "Authorization", ...(f.token ? { token: f.token } : {}) } });
      setTools({ busy: false, r, text: r.ok ? `연결됨 (${r.ms} ms, 도구 ${r.tools?.length ?? 0}개)` : `실패: ${r.error ?? "응답 없음"}` });
    } catch (x) { setTools({ busy: false, text: `실패: ${errText(x)}` }); }
  };
  const flip = (n: string) => setF({ ...f, hidden: (hidden.includes(n) ? hidden.filter((x) => x !== n) : [...hidden, n]).join(", ") });

  return (
    <form className="card editor" aria-label="MCP 서버 편집" onSubmit={save}>
      <h3>{stored ? stored.name : "새 MCP 서버"}</h3>
      {err && <p role="alert" className="alert">{err}</p>}
      {stored && <p className="muted">사용 중: {stored.usedBy.length ? stored.usedBy.join(", ") : "없음"}</p>}
      {!stored && <label className="field">이름 (영문 소문자·숫자·-, 바꿀 수 없음)<input required pattern="[a-z0-9][a-z0-9\-]{0,31}" maxLength={32} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>}
      <label className="field">주소 (streamable HTTP)<input required type="url" placeholder="예: MCP 서버 주소:포트/mcp (http 또는 https)" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} /></label>
      <label className="field">토큰 헤더<input pattern="[A-Za-z0-9\-]{1,64}" value={f.tokenHeader} onChange={(e) => setF({ ...f, tokenHeader: e.target.value })} /></label>
      <label className="field">토큰 (Authorization이고 공백이 없으면 앞에 Bearer를 붙임)<input type="password" autoComplete="off" placeholder={stored?.hasToken ? "저장됨 (비우면 그대로)" : "없으면 비워 둠"} value={f.token} onChange={(e) => setF({ ...f, token: e.target.value, dropToken: false })} /></label>
      {stored?.hasToken && !f.token && <label><input type="checkbox" checked={f.dropToken} onChange={(e) => setF({ ...f, dropToken: e.target.checked })} /> 저장된 토큰 지우기</label>}
      <label className="field">설명 (한 문장 — 모델에게 보이는 안내)<input maxLength={300} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value.replace(/[\r\n]/g, " ") })} /></label>
      <fieldset><legend>노출 방식</legend>
        <label><input type="radio" name="exposure" checked={f.exposure === "direct"} onChange={() => setF({ ...f, exposure: "direct" })} /> 직접 (direct) — 일반 도구처럼 보임, 도구 수가 적을 때</label>
        <label><input type="radio" name="exposure" checked={f.exposure === "codemode"} onChange={() => setF({ ...f, exposure: "codemode" })} /> 코드 (codemode) — 모델이 자바스크립트로 호출, 사내 모델에는 어려울 수 있음</label>
      </fieldset>
      <label className="field">숨길 도구 (쉼표로 구분, * 사용 가능)<input className="mono" value={f.hidden} onChange={(e) => setF({ ...f, hidden: e.target.value })} /></label>
      <div className="actions"><button type="button" disabled={tools.busy || !f.url.trim()} onClick={loadTools}>{tools.busy ? "불러오는 중…" : "도구 불러오기"}</button></div>
      {tools.text && (tools.r?.ok ? <p role="status" className="status">{tools.text}</p> : <p role="alert" className="alert">{tools.text}</p>)}
      {!!tools.r?.tools?.length && (
        <fieldset><legend>도구 (체크하면 숨김)</legend>
          {tools.r.tools.map((t) => <label key={t.name} className="check"><input type="checkbox" checked={hidden.includes(t.name)} onChange={() => flip(t.name)} /> <span className="mono">{t.name}</span> <span className="muted">{t.description}</span></label>)}
        </fieldset>)}
      <label className="field">시간 제한 (초, 비우면 Pi 기본 60)<input type="number" min={1} max={600} value={f.timeoutSec} onChange={(e) => setF({ ...f, timeoutSec: e.target.value })} /></label>
      <p className="muted">stdio(명령 실행)·OAuth 서버는 등록할 수 없습니다. 컨테이너 격리 프로파일은 이 주소가 컨테이너 네트워크에서 열려 있어야 합니다. 직접 노출 서버가 응답하지 않으면 첫 질문이 최대 10초 늦어집니다.</p>
      <p className="muted">MCP 도구는 도구 허용 목록·경로 차단 밖에서 원격 서버가 실행합니다. 서버가 할 수 있는 일은 등록하는 관리자가 책임집니다. 저장하면 이 서버를 쓰는 프로파일의 mcp.json을 다시 씁니다. 실행 중인 세션에는 다음 시작 때 반영됩니다.</p>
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

export function McpServers() {
  const [list, setList] = useState<StoredMcp[] | null>(null);
  const [sel, setSel] = useState("");
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const [gen, setGen] = useState(0); // remounts the editor after a save so it starts from the stored values
  const reload = useCallback(() => api<StoredMcp[]>("/v1/admin/mcp-servers").then((l) => { setList(l); setErr(""); }, (e) => setErr(errText(e))), []);
  useEffect(() => { reload(); }, [reload]);
  const go = (n: string) => { if (n !== sel && !leaveOk()) return; setSel(n); setNote(""); setErr(""); };
  const stored = list?.find((s) => s.name === sel) ?? null;
  return (
    <>
      <PageHeader title="MCP" desc="에이전트가 쓸 MCP 서버(streamable HTTP)를 등록하고, 프로파일 관리의 ‘MCP 서버’에서 고릅니다. 토큰은 화면에 다시 보이지 않습니다." />
      {err && <p role="alert" className="alert">{err}</p>}
      {note && <p role="status" className="status">{note}</p>}
      <div className="split">
        <ul className="list card" aria-label="MCP 서버 목록">
          <li className={sel === "" ? "sel" : ""}><button className="pick" aria-current={sel === "" ? "true" : undefined} onClick={() => go("")}><span className="name">+ 새 서버</span></button></li>
          {list?.map((s) => (
            <li key={s.name} className={sel === s.name ? "sel" : ""}>
              <button className="pick" aria-current={sel === s.name ? "true" : undefined} onClick={() => go(s.name)} title={s.usedBy.length ? `사용 중: ${s.usedBy.join(", ")}` : "쓰는 프로파일 없음"}>
                <span className="name">{s.name}</span>
                <span className="badge">{s.exposure}</span>
                {s.usedBy.length > 0 && <span className="badge">사용 중 {s.usedBy.length}</span>}
              </button>
            </li>))}
        </ul>
        {(sel === "" || stored) && <Editor key={`${sel}:${gen}`} stored={stored} onSaved={(n, r) => { reload().then(() => { setSel(n); setGen((g) => g + 1); setNote(r.msg ?? ""); if (r.err) setErr(r.err); }); }} onDeleted={() => { setSel(""); setNote("삭제했습니다"); reload(); }} />}
      </div>
    </>
  );
}
