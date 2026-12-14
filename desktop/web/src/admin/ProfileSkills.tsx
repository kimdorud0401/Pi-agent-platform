import { useCallback, useEffect, useState } from "react";
import { api, errText } from "../api.ts";
import { PI15, REPLACE_DROPS_SKILLS, saveLocked } from "./gate.ts";
import type { Skill } from "./Skills.tsx";

// Library skills assigned to this profile: only the names go into profile.json (own save + dirty flag, like ProfilePrompts).
// onSaved: the save rewrote profile.json, so the raw editor reloads it.
export function ProfileSkills({ base, pi15, replaceMode, onDirty, onSaved }: { base: string; pi15: boolean; replaceMode: boolean; onDirty: (d: boolean) => void; onSaved: () => void }) {
  const [lib, setLib] = useState<Skill[]>([]);
  const [sel, setSel] = useState<string[]>([]);
  const [orig, setOrig] = useState<string[]>([]);
  const [local, setLocal] = useState<string[]>([]);
  const [pkg, setPkg] = useState<{ name: string; description: string; package: string }[]>([]);
  const [loaded, setLoaded] = useState(false); // both reads succeeded: until then the selection is the empty start, not the profile's
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const load = useCallback(() => (setLoaded(false), Promise.all([api<Skill[]>("/v1/admin/skills"), api<{ skills?: string[]; localSkills?: string[]; packageSkills?: { name: string; description: string; package: string }[] }>(base)]).then(([l, d]) => {
    setLib(l); setSel(d.skills ?? []); setOrig(d.skills ?? []); setLocal(d.localSkills ?? []); setPkg(d.packageSkills ?? []); setLoaded(true);
  }, (e) => setErr(errText(e)))), [base]);
  useEffect(() => { load(); }, [load]);
  const dirty = [...sel].sort().join() !== [...orig].sort().join();
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);
  const save = async () => {
    setErr(""); setMsg(""); setSaving(true);
    try { await api(`${base}/skills`, { method: "PUT", body: { skills: sel } }); setOrig(sel); setMsg("저장했습니다. 다음에 시작하는 세션부터 반영됩니다"); await load(); onSaved(); } catch (e) { setErr(errText(e)); } finally { setSaving(false); }
  };
  const toggle = (n: string) => setSel(sel.includes(n) ? sel.filter((x) => x !== n) : [...sel, n]);
  return (
    <section className="editor" aria-label="스킬">
      <h4>스킬</h4>
      <p className="muted">스킬 탭의 보관함에서 골라 이 프로파일에 배정합니다. 세션은 배정된 스킬을 보관함에서 직접 읽고, 스킬 폴더에 쓰지 못합니다. 스킬에 든 스크립트는 셸 도구가 있는 프로파일에서만 실행됩니다. 채팅에서 /skill:이름 으로도 부를 수 있습니다.</p>
      {REPLACE_DROPS_SKILLS && replaceMode && <p className="alert">시스템 프롬프트가 ‘대체’ 방식이면 스킬 목록이 프롬프트에 들어가지 않습니다.</p>}
      {err && <p role="alert" className="alert">{err}</p>}
      {msg && <p role="status" className="status">{msg}</p>}
      <fieldset disabled={!pi15} title={pi15 ? undefined : PI15}>
        {[...lib.filter((s) => s.valid || sel.includes(s.name)).map((s) => s.name), ...sel.filter((n) => !lib.some((s) => s.name === n))].map((n) => {
          const s = lib.find((x) => x.name === n);
          const on = sel.includes(n);
          return <label key={n} className="check"><input type="checkbox" checked={on} disabled={!on && !s?.valid} onChange={() => toggle(n)} /> <span className="mono">{n}</span> {!s ? <span className="badge err">보관함에 없음</span> : !s.valid ? <span className="badge err" title={s.error}>오류</span> : <span className="muted">{s.description}</span>}</label>;
        })}
        {!lib.some((s) => s.valid) && <p className="muted">보관함에 스킬이 없습니다. 스킬 탭에서 먼저 올리세요.</p>}
      </fieldset>
      {local.length > 0 && <p className="muted">프로파일 전용(손으로 둔 폴더): {local.join(", ")}</p>}
      {pkg.length > 0 && <div><h5>패키지에서 온 스킬</h5><p className="muted">확장 탭의 패키지(또는 앱)가 가져오는 스킬이라 여기서 지우거나 바꿀 수 없습니다. 채팅에서 /skill:이름 으로 부를 수 있습니다.</p><ul>{pkg.map((k) => <li key={k.name}><span className="mono">{k.name}</span> <span className="badge">{k.package}</span> <span className="muted">{k.description}</span></li>)}</ul></div>}
      <div className="actions">{dirty && <span className="badge warn" role="status">저장 안 됨</span>}<button type="button" className="primary" disabled={saveLocked({ loaded, dirty, saving, pi15, count: sel.length }, false)} onClick={save}>{saving ? "저장하는 중…" : "스킬 저장"}</button></div>
    </section>
  );
}
