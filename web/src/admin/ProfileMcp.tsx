import { useCallback, useEffect, useState } from "react";
import { api, errText } from "../api.ts";
import { PI15 } from "./gate.ts";
import type { StoredMcp } from "./McpServers.tsx";

type Detail = { profileJson: Record<string, unknown> | null; mcpServers?: string[]; localMcp?: string[] | null };

// Whether hand-written servers run now. A profile never saved here has no piMcpLocal: they run when MCP is on and nothing is selected (the old behaviour).
const localOnOf = (d: Detail) => {
  const pj = d.profileJson ?? {};
  if (typeof pj.piMcpLocal === "boolean") return pj.piMcpLocal;
  return pj.piMcp !== false && !(d.mcpServers ?? []).length && (d.localMcp ?? []).length > 0;
};

// Registry MCP servers written into this profile's agent/mcp.json (own save + dirty flag, like ProfileSkills).
export function ProfileMcp({ base, pi15, onDirty, onSaved }: { base: string; pi15: boolean; onDirty: (d: boolean) => void; onSaved: () => void }) {
  const [reg, setReg] = useState<StoredMcp[]>([]);
  const [sel, setSel] = useState<string[]>([]);
  const [orig, setOrig] = useState<{ sel: string[]; local: boolean }>({ sel: [], local: false });
  const [local, setLocal] = useState<string[] | null>([]);
  const [container, setContainer] = useState(false);
  const [localOn, setLocalOn] = useState(false);
  const [ask, setAsk] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const load = useCallback(() => Promise.all([api<StoredMcp[]>("/v1/admin/mcp-servers"), api<Detail>(base)]).then(([l, d]) => {
    const on = localOnOf(d);
    setContainer(d.profileJson?.isolation === "container"); setReg(l); setSel(d.mcpServers ?? []); setLocal(d.localMcp ?? null); setLocalOn(on); setOrig({ sel: d.mcpServers ?? [], local: on });
  }, (e) => setErr(errText(e))), [base]);
  useEffect(() => { load(); }, [load]);
  const dirty = [...sel].sort().join() !== [...orig.sel].sort().join() || localOn !== orig.local;
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);
  const save = async () => {
    setErr(""); setMsg("");
    try { await api(`${base}/mcp`, { method: "PUT", body: { servers: sel, local: localOn } }); setMsg("저장했습니다. 실행 중인 세션에는 다음 시작 때 반영됩니다"); await load(); onSaved(); } catch (e) { setErr((e as { message?: string }).message?.startsWith("command MCP servers are switched off") ? "이 관문은 명령 서버 등록이 꺼져 있어 명령 서버를 새로 배정할 수 없습니다 (MCP_COMMAND_SERVERS)" : errText(e)); }
  };
  const toggle = (n: string) => setSel(sel.includes(n) ? sel.filter((x) => x !== n) : [...sel, n]);
  const names = (local ?? []).join(", ");
  return (
    <section className="editor" aria-label="MCP 서버">
      <h4>MCP 서버</h4>
      <p className="muted">MCP 탭에 등록한 서버를 배정하면 agent/mcp.json에 쓰고 MCP를 켭니다. 모두 빼면(손으로 적은 서버를 켜 두지 않았다면) 다시 끕니다. MCP 도구는 도구 허용 목록 밖에서 실행됩니다. 배정은 MCP 탭의 서버 편집 화면에서도 바꿀 수 있습니다.</p>
      {err && <p role="alert" className="alert">{err}</p>}
      {msg && <p role="status" className="status">{msg}</p>}
      <fieldset disabled={!pi15} title={pi15 ? undefined : PI15}>
        {[...reg.map((s) => s.name), ...sel.filter((n) => !reg.some((s) => s.name === n))].map((n) => {
          const s = reg.find((x) => x.name === n);
          // The gateway refuses a command server on a container profile; one that is already on can still be cleared.
          const no = s?.kind === "command" && container && !sel.includes(n);
          return <label key={n} className="check" title={no ? "컨테이너 프로파일에는 명령 서버를 배정할 수 없습니다" : undefined}><input type="checkbox" checked={sel.includes(n)} disabled={(!s && !sel.includes(n)) || no} onChange={() => toggle(n)} /> <span className="mono">{n}</span> {s ? <>{s.kind === "command" && <span className="badge warn">명령</span>} <span className="badge">{s.exposure}</span> <span className="muted">{s.description}</span></> : <span className="badge err">등록 목록에 없음</span>}</label>;
        })}
        {!reg.length && <p className="muted">등록된 MCP 서버가 없습니다. MCP 탭에서 먼저 등록하세요.</p>}
        {local === null && <p className="alert">mcp.json을 읽을 수 없음 (심볼릭 링크이거나 JSON이 깨짐). NFS에서 확인하세요. Pi는 이 파일을 그대로 읽을 수 있습니다.</p>}
        {!!local?.length && <>
          <p className="muted">프로파일 전용 (NFS의 mcp.json에 직접 적은 서버): {names}</p>
          {ask
            ? <span className="confirm">손으로 적은 서버 {names}를 켭니다. stdio(명령) 서버는 에이전트 서버에서 명령을 실행하고 경로 차단을 받지 않습니다. 켤까요? <button type="button" className="danger sm" onClick={() => { setLocalOn(true); setAsk(false); }}>예</button><button type="button" className="sm" onClick={() => setAsk(false)}>아니오</button></span>
            : <label><input type="checkbox" checked={localOn} onChange={(e) => (e.target.checked ? setAsk(true) : setLocalOn(false))} /> 손으로 적은 MCP 서버도 사용</label>}
        </>}
      </fieldset>
      <div className="actions">
        {dirty && <span className="badge warn" role="status">저장 안 됨</span>}
        <button type="button" className="primary" disabled={!pi15 && (sel.length > 0 || localOn)} onClick={save}>MCP 서버 저장</button>
      </div>
    </section>
  );
}
