import { useCallback, useEffect, useState } from "react";
import { api, errText } from "../api.ts";
import { PI15 } from "./gate.ts";
import { compactionWarning, formOf, toSettingsBody } from "./settings-form.ts";
import type { Loaded, SettingsForm } from "./settings-form.ts";

const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

// Pi settings.json (D-7): own save button and dirty flag; only the fields that changed are sent.
export function ProfileSettings({ base, pi15, reasoning, contextWindow, onDirty }: { base: string; pi15: boolean; reasoning: boolean; contextWindow?: number; onDirty: (d: boolean) => void }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [f, setF] = useState<SettingsForm | null>(null);
  const [orig, setOrig] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const load = useCallback(() => api<Loaded>(`${base}/settings`).then((l) => { setLoaded(l); const n = formOf(l); setF(n); setOrig(JSON.stringify(n)); }, (e) => setErr(errText(e))), [base]);
  useEffect(() => { load(); }, [load]);
  const dirty = f !== null && JSON.stringify(f) !== orig;
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);
  if (!f || !loaded) return <div className="editor">{err ? <p role="alert" className="alert">{err}</p> : <p className="muted">설정을 불러오는 중…</p>}</div>;
  const set = (p: Partial<SettingsForm>) => setF({ ...f, ...p });
  const warn = compactionWarning(f, contextWindow);
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setMsg(""); setErr("");
    const body = toSettingsBody(f, loaded);
    if (!Object.keys(body).length) { setMsg("바뀐 값이 없습니다"); return; }
    try { await api(`${base}/settings`, { method: "PUT", body }); setMsg("저장했습니다"); await load(); } catch (x) { setErr(errText(x)); }
  };
  const num = (k: "reserveTokens" | "keepRecentTokens" | "maxRetries", label: string, def: string, max: number) => (
    <label className="field">{label}<input type="number" min={0} max={max} placeholder={`기본값 ${def}`} value={f[k]} onChange={(e) => set({ [k]: e.target.value })} /></label>);
  return (
    <form className="editor" aria-label="Pi 설정" onSubmit={save}>
      <h4>Pi 설정 (settings.json)</h4>
      {err && <p role="alert" className="alert">{err}</p>}
      {msg && <p role="status" className="status">{msg}</p>}
      <fieldset disabled={!pi15} title={pi15 ? undefined : PI15} className="editor">
        {num("reserveTokens", "요약용 여유 토큰 (compaction.reserveTokens)", "16384", 1_000_000)}
        {num("keepRecentTokens", "요약 때 남길 최근 토큰 (compaction.keepRecentTokens)", "20000", 1_000_000)}
        {warn && <p className="alert">{warn}</p>}
        {loaded.compactionOverrides && <p className="alert">settings.json의 compaction.modelOverrides가 위 값보다 우선합니다(NFS에서 넣은 값).</p>}
        {num("maxRetries", "재시도 횟수 (retry.maxRetries)", "3", 20)}
        <label className="field">응답 대기 시간 (ms, 10000~3600000)
          <input type="number" min={10000} max={3_600_000} placeholder="기본값 300000" disabled={f.idleOff} value={f.httpIdleTimeoutMs} onChange={(e) => set({ httpIdleTimeoutMs: e.target.value })} /></label>
        <label><input type="checkbox" checked={f.idleOff} onChange={(e) => set({ idleOff: e.target.checked })} /> 응답 대기 시간 끄기 (0)</label>
        <p className="muted">요청 제한 시간(메시지 요청의 timeoutSec, 기본 600초)보다 길게 잡아도 효과가 없습니다.</p>
        <label className="field">생각 수준 (defaultThinkingLevel)
          <select disabled={!reasoning && f.defaultThinkingLevel === ""} title={reasoning ? undefined : "생각을 지원하는 모델에서만 바꿀 수 있습니다(저장된 값은 기본값으로 되돌릴 수 있음)"} value={f.defaultThinkingLevel} onChange={(e) => set({ defaultThinkingLevel: e.target.value })}>
            <option value="">기본값 (medium)</option>{LEVELS.map((l) => <option key={l}>{l}</option>)}
          </select></label>
        {!reasoning && <p className="muted">생각을 지원하는 모델(모델 서버의 ‘생각 지원’)이 있을 때만 바꿀 수 있습니다.</p>}
        <label className="field">프록시 (httpProxy)<input placeholder="예: 프록시 주소:포트 (http 또는 https)" value={f.httpProxy} onChange={(e) => set({ httpProxy: e.target.value })} /></label>
        {loaded.httpProxyHasAuth && <p className="muted">저장된 프록시 주소에 사용자·비밀번호가 있어 ***로 가려 보입니다. 이 칸을 고치지 않으면 그대로 유지되고, 바꾸려면 주소 전체를 다시 입력하세요.</p>}
      </fieldset>
      {loaded.otherKeys.some((k) => ["extensions", "packages", "skills"].includes(k)) && <p className="alert">settings.json에 extensions/packages가 있습니다(NFS에서 넣은 값). ‘확장 자동 로드’가 꺼져 있으면 무시됩니다(손으로 넣은 확장에만 해당).</p>}
      <p className="muted">저장하면 settings.json을 다시 씁니다(다른 키는 그대로). 실행 중인 세션에는 다음 시작 때 반영됩니다. 비워 두면 Pi 기본값을 씁니다.</p>
      <div className="actions">{dirty && <span className="badge warn" role="status">저장 안 됨</span>}<button className="primary" disabled={!pi15}>Pi 설정 저장</button></div>
    </form>
  );
}
