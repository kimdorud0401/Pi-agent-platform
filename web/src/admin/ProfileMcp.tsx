import { useCallback, useEffect, useState } from "react";
import { api, errText } from "../api.ts";
import { PI15 } from "./gate.ts";
import type { StoredMcp } from "./McpServers.tsx";

// Registry MCP servers written into this profile's agent/mcp.json (own save + dirty flag, like ProfileSkills).
export function ProfileMcp({ base, pi15, onDirty, onSaved }: { base: string; pi15: boolean; onDirty: (d: boolean) => void; onSaved: () => void }) {
  const [reg, setReg] = useState<StoredMcp[]>([]);
  const [sel, setSel] = useState<string[]>([]);
  const [orig, setOrig] = useState<string[]>([]);
  const [local, setLocal] = useState<string[]>([]);
  const [ask, setAsk] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const load = useCallback(() => Promise.all([api<StoredMcp[]>("/v1/admin/mcp-servers"), api<{ mcpServers?: string[]; localMcp?: string[] }>(base)]).then(([l, d]) => {
    setReg(l); setSel(d.mcpServers ?? []); setOrig(d.mcpServers ?? []); setLocal(d.localMcp ?? []);
  }, (e) => setErr(errText(e))), [base]);
  useEffect(() => { load(); }, [load]);
  const dirty = [...sel].sort().join() !== [...orig].sort().join();
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);
  const save = async () => {
    setErr(""); setMsg(""); setAsk(false);
    try { await api(`${base}/mcp`, { method: "PUT", body: { servers: sel } }); setMsg("저장했습니다. 실행 중인 세션에는 다음 시작 때 반영됩니다"); await load(); onSaved(); } catch (e) { setErr(errText(e)); }
  };
  // Selecting any server turns MCP on, which also starts the hand-made servers in mcp.json (they may run commands): ask first.
  const trySave = () => (local.length && sel.length && !orig.length ? setAsk(true) : save());
  const toggle = (n: string) => setSel(sel.includes(n) ? sel.filter((x) => x !== n) : [...sel, n]);
  return (
    <section className="editor" aria-label="MCP 서버">
      <h4>MCP 서버</h4>
      <p className="muted">MCP 탭에 등록한 서버를 고르면 agent/mcp.json에 쓰고 ‘MCP 사용’을 켭니다. 모두 빼면 다시 끕니다. MCP 도구는 도구 허용 목록 밖에서 원격 서버가 실행합니다.</p>
      {err && <p role="alert" className="alert">{err}</p>}
      {msg && <p role="status" className="status">{msg}</p>}
      <fieldset disabled={!pi15} title={pi15 ? undefined : PI15}>
        {[...reg.map((s) => s.name), ...sel.filter((n) => !reg.some((s) => s.name === n))].map((n) => {
          const s = reg.find((x) => x.name === n);
          return <label key={n} className="check"><input type="checkbox" checked={sel.includes(n)} disabled={!s && !sel.includes(n)} onChange={() => toggle(n)} /> <span className="mono">{n}</span> {s ? <><span className="badge">{s.exposure}</span> <span className="muted">{s.description}</span></> : <span className="badge err">등록 목록에 없음</span>}</label>;
        })}
        {!reg.length && <p className="muted">등록된 MCP 서버가 없습니다. MCP 탭에서 먼저 등록하세요.</p>}
      </fieldset>
      {local.length > 0 && <p className="muted">프로파일 전용 (NFS의 mcp.json에 직접 적은 서버): {local.join(", ")} — MCP가 켜지면 이 서버들도 연결됩니다(명령 실행 서버 포함).</p>}
      <div className="actions">
        {dirty && <span className="badge err" role="status">저장 안 됨</span>}
        {ask
          ? <span className="confirm">프로파일 전용 서버 {local.join(", ")}도 함께 켜집니다. 저장할까요? <button type="button" className="danger sm" onClick={save}>예</button><button type="button" className="sm" onClick={() => setAsk(false)}>아니오</button></span>
          : <button type="button" className="primary" disabled={!pi15 && sel.length > 0} onClick={trySave}>MCP 서버 저장</button>}
      </div>
    </section>
  );
}
