import { useCallback, useEffect, useState } from "react";
import { api, errText } from "../api.ts";
import { PI15, saveLocked } from "./gate.ts";
import { attachLocked, carriesText, toolsHint } from "./extension-form.ts";
import type { LibExt } from "./Extensions.tsx";

// Library extensions attached to this profile by name (own save + dirty flag, like ProfileSkills). The agent server loads them with -e.
// free: the saved profile is a free profile. onSaved: the save rewrote profile.json, so the raw editor reloads it.
export function ProfileLibraryExtensions({ base, pi15, free, onDirty, onSaved }: { base: string; pi15: boolean; free: boolean; onDirty: (d: boolean) => void; onSaved: () => void }) {
  const [lib, setLib] = useState<LibExt[]>([]);
  const [sel, setSel] = useState<string[]>([]);
  const [orig, setOrig] = useState<string[]>([]);
  const [loaded, setLoaded] = useState(false); // both reads succeeded: until then the selection is the empty start, not the profile's
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const load = useCallback(() => (setLoaded(false), Promise.all([api<{ extensions: LibExt[] }>("/v1/admin/extensions"), api<{ extensions?: string[] }>(base)]).then(([l, d]) => {
    setLib(l.extensions); setSel(d.extensions ?? []); setOrig(d.extensions ?? []); setLoaded(true);
  }, (e) => setErr(errText(e)))), [base]);
  useEffect(() => { load(); }, [load]);
  const dirty = [...sel].sort().join() !== [...orig].sort().join();
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);
  const save = async () => {
    setErr(""); setMsg(""); setSaving(true);
    try { await api(`${base}/extensions`, { method: "PUT", body: { extensions: sel } }); setOrig(sel); setMsg("저장했습니다. 다음에 시작하는 세션부터 반영됩니다"); await load(); onSaved(); } catch (e) { setErr(errText(e)); } finally { setSaving(false); }
  };
  const toggle = (n: string) => setSel(sel.includes(n) ? sel.filter((x) => x !== n) : [...sel, n]);
  return (
    <section className="editor" aria-label="확장">
      <h4>확장</h4>
      <p className="muted">확장 탭의 보관함에서 골라 이 프로파일에 붙입니다. {toolsHint(free)}</p>
      <p className="muted">붙인 확장은 확장 자동 로드와 무관하게 실립니다. 다음에 시작하는 세션부터 반영됩니다.</p>
      {err && <p role="alert" className="alert">{err}</p>}
      {msg && <p role="status" className="status">{msg}</p>}
      {!pi15 && <p className="muted">{PI15}. 이미 붙인 확장은 모두 떼어 저장할 수 있습니다.</p>}
      <fieldset>
        {[...lib.filter((x) => x.valid || sel.includes(x.name)).map((x) => x.name), ...sel.filter((n) => !lib.some((x) => x.name === n))].map((n) => {
          const x = lib.find((e) => e.name === n);
          const on = sel.includes(n);
          return <label key={n} className="check"><input type="checkbox" checked={on} disabled={attachLocked({ on, valid: !!x?.valid, attached: orig.includes(n), pi15 })} title={!pi15 && !on && !orig.includes(n) ? PI15 : undefined} onChange={() => toggle(n)} /> <span className="mono">{n}</span> {!x ? <span className="badge err">보관함에 없음</span> : !x.valid ? <span className="badge err" title={x.error}>오류</span> : <span className="muted">{x.kind === "npm" ? `${x.package}@${x.version}` : x.file}{carriesText(x.carries) !== "-" ? ` · ${carriesText(x.carries)} 포함` : ""}</span>}</label>;
        })}
        {!lib.some((x) => x.valid) && <p className="muted">보관함에 확장이 없습니다. 확장 탭에서 먼저 설치하세요.</p>}
      </fieldset>
      <div className="actions">{dirty && <span className="badge warn" role="status">저장 안 됨</span>}<button type="button" className="primary" disabled={saveLocked({ loaded, dirty, saving, pi15, count: sel.length })} onClick={save}>{saving ? "저장하는 중…" : "확장 저장"}</button></div>
    </section>
  );
}
