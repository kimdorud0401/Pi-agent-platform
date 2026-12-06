import { useCallback, useEffect, useState } from "react";
import { api, errText } from "../api.ts";
import { PI15 } from "./gate.ts";
import { carriesText } from "./extension-form.ts";
import type { LibExt } from "./Extensions.tsx";

// Library extensions attached to this profile by name (own save + dirty flag, like ProfileSkills). The agent server loads them with -e.
export function ProfileLibraryExtensions({ base, pi15, onDirty }: { base: string; pi15: boolean; onDirty: (d: boolean) => void }) {
  const [lib, setLib] = useState<LibExt[]>([]);
  const [sel, setSel] = useState<string[]>([]);
  const [orig, setOrig] = useState<string[]>([]);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const load = useCallback(() => Promise.all([api<{ extensions: LibExt[] }>("/v1/admin/extensions"), api<{ extensions?: string[] }>(base)]).then(([l, d]) => {
    setLib(l.extensions); setSel(d.extensions ?? []); setOrig(d.extensions ?? []);
  }, (e) => setErr(errText(e))), [base]);
  useEffect(() => { load(); }, [load]);
  const dirty = [...sel].sort().join() !== [...orig].sort().join();
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);
  const save = async () => {
    setErr(""); setMsg("");
    try { await api(`${base}/extensions`, { method: "PUT", body: { extensions: sel } }); setMsg("저장했습니다. 다음에 시작하는 세션부터 반영됩니다"); await load(); } catch (e) { setErr(errText(e)); }
  };
  const toggle = (n: string) => setSel(sel.includes(n) ? sel.filter((x) => x !== n) : [...sel, n]);
  return (
    <section className="editor" aria-label="확장">
      <h4>확장</h4>
      <p className="muted">확장 탭의 보관함에서 골라 이 프로파일에 붙입니다. 확장이 도구를 만들면 도구 목록에 그 이름을 더해야 켜집니다.</p>
      <p className="muted">붙인 확장은 확장 자동 로드와 무관하게 실립니다. 다음에 시작하는 세션부터 반영됩니다.</p>
      {err && <p role="alert" className="alert">{err}</p>}
      {msg && <p role="status" className="status">{msg}</p>}
      <fieldset disabled={!pi15} title={pi15 ? undefined : PI15}>
        {[...lib.filter((x) => x.valid || sel.includes(x.name)).map((x) => x.name), ...sel.filter((n) => !lib.some((x) => x.name === n))].map((n) => {
          const x = lib.find((e) => e.name === n);
          const on = sel.includes(n);
          return <label key={n} className="check"><input type="checkbox" checked={on} disabled={!on && !x?.valid} onChange={() => toggle(n)} /> <span className="mono">{n}</span> {!x ? <span className="badge err">보관함에 없음</span> : !x.valid ? <span className="badge err" title={x.error}>오류</span> : <span className="muted">{x.kind === "npm" ? `${x.package}@${x.version}` : x.file}{carriesText(x.carries) !== "-" ? ` · ${carriesText(x.carries)} 포함` : ""}</span>}</label>;
        })}
        {!lib.some((x) => x.valid) && <p className="muted">보관함에 확장이 없습니다. 확장 탭에서 먼저 설치하세요.</p>}
      </fieldset>
      <div className="actions">{dirty && <span className="badge warn" role="status">저장 안 됨</span>}<button type="button" className="primary" disabled={!pi15 && sel.length > 0} onClick={save}>확장 저장</button></div>
    </section>
  );
}
