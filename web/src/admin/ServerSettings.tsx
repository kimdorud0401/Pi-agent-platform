import { useEffect, useMemo, useRef, useState } from "react";
import { api, errText } from "../api.ts";
import { PageHeader } from "../ui.tsx";
import { Confirm } from "./Confirm.tsx";
import { changedValues, dirtyGroups, restartText } from "./server-settings-form.ts";
import { setUnsaved } from "./unsaved.ts";

// Same shape as SettingsView in src/gateway/settings.ts (the screen holds no key list of its own).
type Item = { key: string; kind: "edit" | "file" | "secret"; label: string; help: string; type: "int" | "number" | "bool" | "name" | "text"; min?: number; max?: number; def?: number | string; shownDef?: string; unit?: string; value?: string; set?: boolean; invalid?: string };
type View = { managed: boolean; restartNeeded: boolean; drains: boolean; rolledBack?: { at: string; rejected: string }; groups: { id: string; label: string; items: Item[] }[] };

const valuesOf = (v: View) => Object.fromEntries(v.groups.flatMap((g) => g.items.filter((i) => i.kind === "edit").map((i) => [i.key, i.value ?? ""])));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function ServerSettings() {
  const [view, setView] = useState<View | null>(null);
  const [cur, setCur] = useState<Record<string, string>>({});
  const [tab, setTab] = useState("");
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const [ask, setAsk] = useState<number | null>(null); // running sessions, while the restart confirm is open
  const [restarting, setRestarting] = useState(false);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; setUnsaved("settings", false); }, []);

  const show = (v: View) => { setView(v); setCur(valuesOf(v)); setTab((t) => (v.groups.some((g) => g.id === t) ? t : v.groups[0]?.id ?? "")); };
  useEffect(() => { api<View>("/v1/admin/settings").then(show, (e) => setErr(errText(e))); }, []);

  const orig = useMemo(() => (view ? valuesOf(view) : {}), [view]);
  const dirty = useMemo(() => (view ? dirtyGroups(view.groups, orig, cur) : new Set<string>()), [view, orig, cur]);
  useEffect(() => { setUnsaved("settings", dirty.size > 0); }, [dirty]);

  const save = async () => {
    setErr(""); setMsg("");
    try { show(await api<View>("/v1/admin/settings", { method: "PUT", body: { values: changedValues(orig, cur) } })); setMsg("저장했습니다. 다시 시작해야 적용됩니다."); } catch (e) { setErr(errText(e)); }
  };
  const openAsk = async () => {
    setErr("");
    try { setAsk((await api<{ active: number }[]>("/v1/admin/servers")).reduce((n, s) => n + s.active, 0)); } catch (e) { setErr(errText(e)); }
  };
  const restart = async () => {
    setAsk(null); setErr(""); setMsg("");
    try { await api("/v1/admin/settings/restart", { method: "POST" }); } catch (e) { setErr(errText(e)); return; }
    setRestarting(true);
    let last: View | null = null;
    for (let i = 0; i < 60 && alive.current; i++) {
      await sleep(1000);
      try { last = await api<View>("/v1/admin/settings", { noAuthRedirect: true }); if (!last.restartNeeded) break; } catch { /* the gateway is down for a few seconds */ }
    }
    if (!alive.current) return;
    setRestarting(false);
    if (last) show(last); else setErr("서버가 60초 안에 돌아오지 않았습니다. 서버의 로그를 확인하세요.");
  };

  if (!view) return <><PageHeader title="서버 설정" />{err && <p role="alert" className="alert">{err}</p>}</>;
  if (!view.managed) return <><PageHeader title="서버 설정" /><p className="muted">이 설치에서는 서버 설정을 화면에서 관리하지 않습니다. 각 서비스의 환경 변수를 서버에서 고칩니다.</p></>;
  const drain = view.groups.flatMap((g) => g.items).find((i) => i.key === "DRAIN_SEC");
  const field = (i: Item) => {
    const range = [i.min !== undefined && i.max !== undefined ? `${i.min}~${i.max}` : i.min !== undefined ? `${i.min} 이상` : i.max !== undefined ? `${i.max} 이하` : ""].filter(Boolean);
    const hint = [`기본값 ${i.shownDef ?? i.def ?? "-"}${i.unit && i.shownDef === undefined ? i.unit : ""}`, ...range].join(", ");
    return (
      <div key={i.key} className="field">
        <label>{i.label} <span className="muted mono">{i.key}</span>
          {i.kind === "edit" && i.type === "bool" ? (
            <select value={cur[i.key] ?? ""} onChange={(e) => setCur({ ...cur, [i.key]: e.target.value })}><option value="">기본값</option><option value="true">true</option><option value="false">false</option></select>
          ) : i.kind === "edit" ? (
            <input className="mono" value={cur[i.key] ?? ""} placeholder={String(i.shownDef ?? i.def ?? "")} onChange={(e) => setCur({ ...cur, [i.key]: e.target.value })} />
          ) : i.kind === "secret" ? (
            <input readOnly value={i.set ? "설정됨" : "비어 있음"} />
          ) : (
            <input className="mono" readOnly value={i.value ?? ""} placeholder="서버의 설정 파일에서만 바꿉니다" />
          )}
        </label>
        <p className="muted">{i.help}</p>
        {i.kind === "edit" && <p className="muted">{hint}</p>}
        {i.kind === "file" && <p className="muted">서버의 설정 파일에서만 바꿉니다</p>}
        {i.invalid && <p role="alert" className="alert">범위 밖의 값입니다: {i.invalid}</p>}
      </div>
    );
  };
  return (
    <>
      <PageHeader title="서버 설정" />
      {err && <p role="alert" className="alert">{err}</p>}
      {msg && <p role="status" className="status">{msg}</p>}
      {view.rolledBack && <p role="alert" className="alert">마지막 저장이 시작 실패로 되돌려졌습니다. 손으로 고친 내용도 함께 되돌렸습니다. 실패한 설정은 {view.rolledBack.rejected}에 있습니다.</p>}
      {restarting ? <p role="status" className="status">다시 시작하는 중…</p> : view.restartNeeded && (
        <p className="alert">저장한 설정은 다시 시작해야 적용됩니다. {ask === null
          ? <button type="button" onClick={openAsk}>다시 시작</button>
          : <Confirm text={restartText(ask, view.drains, drain?.value ?? drain?.shownDef ?? "")} yes={restart} no={() => setAsk(null)} />}</p>
      )}
      <nav className="ptabs" aria-label="서버 설정 분류">
        {view.groups.map((g) => (
          <button key={g.id} type="button" aria-current={tab === g.id ? "page" : undefined} onClick={() => setTab(g.id)}>{g.label}{dirty.has(g.id) && <span className="dot" title="저장 안 됨" aria-label="저장 안 됨"> ●</span>}</button>
        ))}
      </nav>
      {view.groups.map((g) => <div key={g.id} className="editor tabpane" hidden={tab !== g.id}>{g.items.map(field)}</div>)}
      <div className="actions"><button type="button" className="primary" disabled={!dirty.size} onClick={save}>저장</button></div>
    </>
  );
}
