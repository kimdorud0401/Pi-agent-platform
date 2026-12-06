import { useCallback, useEffect, useRef, useState } from "react";
import { api, errText } from "../api.ts";
import { PageHeader } from "../ui.tsx";
import { Confirm } from "./Confirm.tsx";
import { carriesText, defaultFileName, defaultPackageName, deleteBlock, fileProblem, type Install, installConfirm, installText, packageProblem, poll } from "./extension-form.ts";
import { b64 } from "./skill-files.ts";
import { fmt } from "./time.ts";

export type LibExt = { name: string; kind: "file" | "npm" | null; file?: string; package?: string; version?: string; size: number; updatedAt: string | null; usedBy: string[]; carries: { skills: boolean; prompts: boolean }; valid: boolean; error?: string };
type Lib = { extensions: LibExt[]; install: Install; registry: string; npm: boolean };
const kb = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);

export function Extensions() {
  const [lib, setLib] = useState<Lib | null>(null);
  const [picked, setPicked] = useState<File | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [fileEdit, setFileEdit] = useState<string | null>(null); // null: follow the file name
  const [pkg, setPkg] = useState("");
  const [ver, setVer] = useState("");
  const [pkgEdit, setPkgEdit] = useState<string | null>(null); // null: follow the package name
  const [ask, setAsk] = useState<"file" | "npm" | "">("");
  const [delAsk, setDelAsk] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const reload = useCallback(() => api<Lib>("/v1/admin/extensions").then(setLib, (e) => setErr(errText(e))), []);
  useEffect(() => { reload(); }, [reload]);
  const running = lib?.install.state === "running";
  // An install runs in the background (on any gateway): look again until it ends or the screen closes. A failed look is retried quietly
  // (it must not wipe or fake the alert of an upload made meanwhile).
  useEffect(() => (running ? poll(() => api<Lib>("/v1/admin/extensions").then(setLib), 2000) : undefined), [running]);

  const fileName = fileEdit ?? (picked ? defaultFileName(picked.name) : "");
  const pkgName = pkgEdit ?? defaultPackageName(pkg);
  const exists = (n: string) => !!lib?.extensions.some((x) => x.name === n);
  const fileBad = fileProblem(picked, fileName), pkgBad = packageProblem(pkg.trim(), ver.trim(), pkgName);

  const begin = (kind: "file" | "npm") => {
    setErr(""); setMsg("");
    const p = kind === "file" ? fileBad : pkgBad;
    if (p) { setErr(p); return; }
    setAsk(kind);
  };
  const send = async () => {
    const kind = ask;
    setAsk(""); setErr(""); setMsg(""); setBusy(true);
    try {
      if (kind === "file" && picked) {
        const x = await api<{ ok: true; created: boolean }>(`/v1/admin/extensions/${encodeURIComponent(fileName)}`, { method: "PUT", body: { file: { name: picked.name, content: b64(new Uint8Array(await picked.arrayBuffer())) } } });
        setMsg(`${x.created ? "등록" : "교체"}했습니다: ${fileName}. 쓰는 프로파일에는 다음에 시작하는 세션부터 반영됩니다`);
        setPicked(null); setFileEdit(null);
        if (fileInput.current) fileInput.current.value = ""; // else picking the same file again (fixed and re-uploaded) fires no change
      } else if (kind === "npm") {
        const x = await api<{ install: Install }>(`/v1/admin/extensions/${encodeURIComponent(pkgName)}/install`, { method: "POST", body: { package: pkg.trim(), version: ver.trim() } });
        setLib((l) => (l ? { ...l, install: x.install } : l));
        setPkg(""); setVer(""); setPkgEdit(null);
      }
      await reload();
    } catch (e) { setErr(errText(e)); await reload(); } finally { setBusy(false); }
  };
  const del = async (n: string) => {
    setDelAsk(""); setErr(""); setMsg("");
    try { await api(`/v1/admin/extensions/${encodeURIComponent(n)}`, { method: "DELETE" }); setMsg(`삭제했습니다: ${n}`); await reload(); } catch (e) { const u = lib?.extensions.find((x) => x.name === n)?.usedBy ?? []; setErr(`${errText(e)}${u.length ? ` (사용 프로파일: ${u.join(", ")})` : ""}`); await reload(); }
  };
  const status = lib ? installText(lib.install) : null;
  const npmOff = lib ? !lib.npm : false;

  return (
    <>
      <PageHeader title="확장" desc="확장 보관함입니다. 여기에 설치한 확장을 프로파일 화면의 “확장”에서 골라 붙입니다. 확장은 경로 차단 밖에서 코드로 실행되며 내용 검사는 하지 않습니다. 관리자만 설치할 수 있습니다." />
      {err && <p role="alert" className="alert">{err}</p>}
      {msg && <p role="status" className="status">{msg}</p>}
      {status && <p role={lib!.install.state === "failed" ? "alert" : "status"} className={lib!.install.state === "failed" ? "alert" : "status"}>{status}</p>}
      <section className="card editor" aria-label="확장 파일 올리기">
        <h3>파일 올리기 (.ts, .js, .mjs 하나)</h3>
        <label className="field">확장 파일 선택<input ref={fileInput} type="file" accept=".ts,.js,.mjs" onChange={(e) => { const t = e.target; setPicked(t.files?.[0] ?? null); setFileEdit(null); setAsk(""); setErr(""); }} /></label>
        <label className="field">보관함 이름 (소문자·숫자·하이픈)<input value={fileName} maxLength={64} onChange={(e) => setFileEdit(e.target.value)} /></label>
        {picked && exists(fileName) && <p className="muted">같은 이름이 이미 있으면 통째로 교체됩니다.</p>}
        <div className="actions">
          {ask === "file"
            ? <Confirm text={installConfirm("file", fileName, exists(fileName))} yes={send} no={() => setAsk("")} />
            : <button type="button" className="primary" disabled={busy || !picked} onClick={() => begin("file")}>{busy ? "올리는 중…" : "올리기"}</button>}
        </div>
      </section>
      <section className="card editor" aria-label="npm 설치">
        <h3>npm 패키지 설치 (정확한 버전)</h3>
        {npmOff && <p className="alert info">관문에서 npm을 찾지 못해 npm 설치를 쓸 수 없습니다. 파일 올리기는 쓸 수 있습니다. 서버 설정 NPM_CLI_PATH를 확인하세요.</p>}
        <fieldset disabled={npmOff || running} title={npmOff ? "관문에서 npm을 찾지 못했습니다" : running ? "다른 설치가 끝난 뒤에 설치할 수 있습니다" : undefined}>
          <label className="field">패키지 이름 (예: @scope/name)<input className="mono" value={pkg} maxLength={214} onChange={(e) => { setPkg(e.target.value); setAsk(""); }} /></label>
          <label className="field">버전 (정확한 x.y.z)<input className="mono" value={ver} maxLength={64} onChange={(e) => { setVer(e.target.value); setAsk(""); }} /></label>
          <label className="field">보관함 이름 (소문자·숫자·하이픈)<input value={pkgName} maxLength={64} onChange={(e) => setPkgEdit(e.target.value)} /></label>
          {pkg.trim() && exists(pkgName) && <p className="muted">같은 이름이 이미 있으면 통째로 교체됩니다.</p>}
          <div className="actions">
            {ask === "npm"
              ? <Confirm text={installConfirm("npm", pkgName, exists(pkgName))} yes={send} no={() => setAsk("")} />
              : <button type="button" className="primary" disabled={busy || !pkg.trim()} onClick={() => begin("npm")}>{running ? "설치 중…" : "설치"}</button>}
          </div>
        </fieldset>
        {lib && <p className="muted">받는 레지스트리: <span className="mono">{lib.registry}</span> (서버 설정 값이며 화면에서 바꿀 수 없습니다). 설치 스크립트는 실행하지 않습니다.</p>}
      </section>
      <div className="table-wrap">
        <table className="data">
          <thead><tr><th>이름</th><th>종류</th><th>파일 / 패키지</th><th className="num">크기</th><th>갱신</th><th>스킬·프롬프트</th><th>사용 프로파일</th><th><span className="sr-only">작업</span></th></tr></thead>
          <tbody>
            {(lib?.extensions ?? []).map((x) => {
              const block = deleteBlock(x.usedBy);
              return (
                <tr key={x.name}>
                  <td className="mono">{x.name} {!x.valid && <span className="badge err" title={x.error}>오류</span>}</td>
                  {x.valid
                    ? <><td>{x.kind === "npm" ? "npm" : "파일"}</td><td className="mono">{x.kind === "npm" ? `${x.package}@${x.version}` : x.file}</td><td className="num">{kb(x.size)}</td><td className="nowrap">{fmt(x.updatedAt ?? undefined)}</td><td>{carriesText(x.carries)}</td></>
                    : <td colSpan={5}><span className="muted">{x.error}</span></td>}
                  <td>{x.usedBy.join(", ") || "-"}</td>
                  <td className="row-actions">
                    {delAsk === x.name
                      ? <Confirm text="삭제할까요?" yes={() => del(x.name)} no={() => setDelAsk("")} />
                      : <button type="button" className="danger sm" disabled={!!block} title={block ?? undefined} onClick={() => setDelAsk(x.name)}>삭제</button>}
                    {block && <> <span className="muted">{block}</span></>}
                  </td>
                </tr>);
            })}
            {lib && !lib.extensions.length && <tr><td colSpan={8} className="none">설치한 확장이 없습니다</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
