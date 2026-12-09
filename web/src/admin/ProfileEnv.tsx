import { useCallback, useEffect, useState } from "react";
import { api, clearSecrets, deleteSecret, errText, putProfileEnv, putSecret, secretNames } from "../api.ts";
import { Confirm } from "./Confirm.tsx";
import { ENV_MAX, PATH_DIRS_MAX, canAddSecret, emptyForm, envErrOf, formError, formOf, listFailure, secretError, toEnvBody } from "./profile-env-form.ts";
import type { EnvForm } from "./profile-env-form.ts";

// Environment variables and run paths (one save: the endpoint replaces both) and secret environment variables (each action saves at once).
// roots: the server's RUN_PATH_ROOTS for this profile (null: not known); empty means run paths cannot be used.
// A secret value lives only in the input state of this form: it is cleared after a save and never shown back.
export function ProfileEnv({ name, roots, onDirty, onSaved }: { name: string; roots: string[] | null; onDirty: (d: boolean) => void; onSaved: () => void }) {
  const [f, setF] = useState<EnvForm>(emptyForm);
  const [orig, setOrig] = useState(JSON.stringify(emptyForm));
  const [secrets, setSecrets] = useState<string[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [chg, setChg] = useState<Record<string, string>>({});
  const [nn, setNn] = useState(""), [nv, setNv] = useState("");
  const [ask, setAsk] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  // The secrets could not be listed (the form above still works); clear: the gateway's 422 for this profile's bad entry, which "모두 지우기" repairs.
  const [broken, setBroken] = useState<{ text: string; clear: boolean } | null>(null);
  const load = useCallback(() => Promise.all([api<{ profileJson?: { env?: unknown; pathDirs?: unknown } | null }>(`/v1/admin/profiles/${encodeURIComponent(name)}`),
    secretNames(name).then((s) => ({ s }), (e: unknown) => ({ e }))]).then(([d, r]) => {
    const n = formOf(d.profileJson); setF(n); setOrig(JSON.stringify(n)); setSecrets("s" in r ? r.s : []);
    setBroken("e" in r ? listFailure(r.e, errText) : null); setLoaded(true);
  }, (e) => setErr(envErrOf(e, errText))), [name]);
  useEffect(() => { load(); }, [load]);
  const dEnv = JSON.stringify(f) !== orig, dSecret = Object.values(chg).some(Boolean) || nn !== "" || nv !== "";
  useEffect(() => { onDirty(dEnv || dSecret); }, [dEnv, dSecret, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);
  const noRoots = roots !== null && roots.length === 0;
  const run = async (fn: () => Promise<void>) => { setErr(""); setMsg(""); setBusy(true); try { await fn(); } catch (e) { setErr(envErrOf(e, errText)); } finally { setBusy(false); } };
  const bad = formError(f, secrets);
  const saveEnv = (e: React.FormEvent) => {
    e.preventDefault();
    if (bad) { setErr(bad); setMsg(""); return; }
    return run(async () => { await putProfileEnv(name, toEnvBody(f)); setMsg("저장했습니다. 다음에 시작하는 세션부터 반영됩니다"); await load(); onSaved(); });
  };
  const setSecret = (variable: string, value: string, isNew: boolean) => {
    const b = secretError(variable, value, f.rows.map((r) => r.name.trim()), secrets, isNew);
    if (b) { setErr(b); setMsg(""); return; }
    return run(async () => {
      setSecrets(await putSecret(name, variable.trim(), value));
      if (isNew) { setNn(""); setNv(""); } else setChg(({ [variable]: _, ...rest }) => rest);
      setMsg("저장했습니다. 다음에 시작하는 세션부터 반영됩니다");
    });
  };
  const rm = (variable: string) => run(async () => { setSecrets(await deleteSecret(name, variable)); setAsk(""); setChg(({ [variable]: _, ...rest }) => rest); setMsg("지웠습니다. 다음에 시작하는 세션부터 반영됩니다"); });
  // The names only: load() would also reset the env form, dropping what was typed there.
  const relist = async () => { setBusy(true); try { await secretNames(name).then((s) => { setSecrets(s); setBroken(null); }, (e: unknown) => setBroken(listFailure(e, errText))); } finally { setBusy(false); } };
  const clearAll = () => run(async () => { setSecrets(await clearSecrets(name)); setAsk(""); setBroken(null); setChg({}); setMsg("지웠습니다. 다음에 시작하는 세션부터 반영됩니다"); });
  const row = (i: number, p: Partial<EnvForm["rows"][number]>) => setF({ ...f, rows: f.rows.map((r, j) => (j === i ? { ...r, ...p } : r)) });
  const dir = (i: number, v: string) => setF({ ...f, dirs: f.dirs.map((d, j) => (j === i ? v : d)) });
  return (
    <section className="editor" aria-label="환경 변수와 실행 경로">
      <h4>환경 변수와 실행 경로</h4>
      {err && <p role="alert" className="alert">{err}</p>}
      {msg && <p role="status" className="status">{msg}</p>}
      {!loaded && !err && <p className="muted">불러오는 중…</p>}
      <form className="editor" aria-label="환경 변수와 실행 경로 저장" onSubmit={saveEnv}>
        <fieldset disabled={!loaded || busy}><legend>환경 변수</legend>
          <p className="muted">이 프로파일의 세션 프로세스에 넣는 값입니다. 이름은 영문 대문자·숫자·_ 입니다. 비밀이 아닌 값만 넣으세요(최대 {ENV_MAX}개). 바꾼 값은 세션 프로세스가 다음에 시작할 때 반영됩니다.</p>
          {f.rows.map((r, i) => (
            <div key={i} className="actions">
              <input aria-label={`환경 변수 ${i + 1} 이름`} placeholder="HTTP_PROXY" value={r.name} onChange={(e) => row(i, { name: e.target.value })} />
              <input aria-label={`환경 변수 ${i + 1} 값`} value={r.value} onChange={(e) => row(i, { value: e.target.value })} />
              <button type="button" className="sm" aria-label={`환경 변수 ${i + 1} 지우기`} onClick={() => setF({ ...f, rows: f.rows.filter((_, j) => j !== i) })}>지우기</button>
            </div>))}
          {!f.rows.length && <p className="muted">환경 변수가 없습니다</p>}
          <button type="button" className="sm" disabled={f.rows.length >= ENV_MAX} onClick={() => setF({ ...f, rows: [...f.rows, { name: "", value: "" }] })}>환경 변수 추가</button>
        </fieldset>
        <fieldset disabled={!loaded || busy}><legend>실행 경로</legend>
          <p className="muted">이 폴더들에 있는 프로그램을 이름만으로 실행할 수 있습니다. 적은 순서대로 PATH 맨 앞에 옵니다(최대 {PATH_DIRS_MAX}개). 있는 폴더의 절대 경로만 쓸 수 있고, 세션을 시작할 때 다시 확인합니다.</p>
          {noRoots && <p className="alert">서버의 RUN_PATH_ROOTS 설정이 비어 있어 실행 경로를 쓸 수 없습니다.</p>}
          {f.dirs.map((d, i) => (
            <div key={i} className="actions">
              <input aria-label={`실행 경로 ${i + 1}`} placeholder="/opt/tools/bin" disabled={noRoots} value={d} onChange={(e) => dir(i, e.target.value)} />
              <button type="button" className="sm" aria-label={`실행 경로 ${i + 1} 지우기`} onClick={() => setF({ ...f, dirs: f.dirs.filter((_, j) => j !== i) })}>지우기</button>
            </div>))}
          {!f.dirs.length && <p className="muted">실행 경로가 없습니다</p>}
          <button type="button" className="sm" disabled={noRoots || f.dirs.length >= PATH_DIRS_MAX} onClick={() => setF({ ...f, dirs: [...f.dirs, ""] })}>실행 경로 추가</button>
        </fieldset>
        <div className="actions">{dEnv && <span className="badge warn" role="status">저장 안 됨</span>}<button className="primary" disabled={!loaded || busy || !dEnv}>환경 변수·실행 경로 저장</button></div>
      </form>
      <fieldset disabled={!loaded || busy}><legend>비밀 환경 변수</legend>
        <p className="alert">세션의 에이전트는 이 값을 읽을 수 있습니다. 권한을 좁힌 값만 넣으세요.</p>
        <p className="muted">값은 저장한 뒤 다시 보이지 않습니다. 바꾸거나 지우면 바로 저장되며, 세션 프로세스가 다음에 시작할 때 반영됩니다(최대 {ENV_MAX}개).</p>
        {secrets.map((s) => (
          <div key={s} className="actions">
            <span className="mono">{s}</span> <span className="badge">설정됨</span>
            <input type="password" autoComplete="off" aria-label={`${s} 새 값`} placeholder="새 값" value={chg[s] ?? ""} onChange={(e) => setChg({ ...chg, [s]: e.target.value })} />
            <button type="button" className="sm" aria-label={`${s} 바꾸기`} disabled={!chg[s]} onClick={() => setSecret(s, chg[s] ?? "", false)}>바꾸기</button>
            {ask === s
              ? <Confirm text={`${s}을(를) 지울까요?`} yes={() => void rm(s)} no={() => setAsk("")} />
              : <button type="button" className="sm danger" aria-label={`${s} 지우기`} onClick={() => setAsk(s)}>지우기</button>}
          </div>))}
        {broken && <p role="alert" className="alert">{broken.text} <button type="button" className="sm" onClick={() => void relist()}>다시 읽기</button></p>}
        {broken?.clear && (ask === "*"
          ? <Confirm text="이 프로파일의 비밀 환경 변수를 모두 지울까요? 지운 값은 다시 넣어야 합니다" yes={() => void clearAll()} no={() => setAsk("")} />
          : <button type="button" className="sm danger" onClick={() => setAsk("*")}>비밀 환경 변수 모두 지우기</button>)}
        {!secrets.length && !broken && <p className="muted">비밀 환경 변수가 없습니다</p>}
        <div className="actions">
          <input aria-label="새 비밀 환경 변수 이름" placeholder="GH_TOKEN" value={nn} onChange={(e) => setNn(e.target.value)} />
          <input type="password" autoComplete="off" aria-label="새 비밀 환경 변수 값" placeholder="값" value={nv} onChange={(e) => setNv(e.target.value)} />
          <button type="button" className="sm" disabled={!canAddSecret(nn, nv, secrets, !broken)} onClick={() => setSecret(nn, nv, true)}>비밀 환경 변수 추가</button>
        </div>
      </fieldset>
    </section>
  );
}
