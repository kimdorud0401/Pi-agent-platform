import { useCallback, useEffect, useState } from "react";
import type { Cowork, PiBusy, PiState } from "../bridge.ts";
import { ipcMessage } from "../start-cards.ts";
import { PageHeader } from "../ui.tsx";
import { Confirm } from "./Confirm.tsx";
import { busyText, installConfirm, removeConfirm, takeoverNote, takesOverLogin, testedBadge } from "./pi-versions.ts";

const Tested = ({ tested }: { tested: boolean }) => { const b = testedBadge(tested); return <span className={b.className}>{b.text}</span>; };

// Desktop app only: the main process installs and removes Pi versions (desktop/lib/pi-manager.mjs) and enforces every rule.
export function PiVersions({ cowork }: { cowork: Cowork }) {
  const [st, setSt] = useState<PiState | null>(null);
  const [err, setErr] = useState("");
  const [mine, setMine] = useState<PiBusy | null>(null); // the operation this view started and waits for
  const [ask, setAsk] = useState(""); // the version whose removal waits for 예
  const [askInstall, setAskInstall] = useState(""); // the version whose install waits for 예 (only one that takes over subscription login)
  const reload = useCallback(() => cowork.piVersions().then(setSt, (e) => setErr(ipcMessage(e))), [cowork]);
  useEffect(() => { reload(); }, [reload]);
  // An operation started before this view opened: look again until it ends.
  useEffect(() => { if (!st?.busy || mine) return; const t = setTimeout(reload, 3000); return () => clearTimeout(t); }, [st, mine, reload]);
  const run = (kind: PiBusy["kind"], version: string) => {
    setAsk(""); setAskInstall(""); setErr(""); setMine({ kind, version, since: Date.now() });
    // A failure is shown here, also the refusal because another operation runs (the main process does not keep that one as the last result).
    (kind === "install" ? cowork.installPi(version) : cowork.removePi(version)).then((r) => { if (!r.ok) setErr(r.text); }, (e) => setErr(ipcMessage(e))).finally(() => { setMine(null); reload(); });
  };
  const busy = mine ?? st?.busy ?? null;
  const avail = st?.available;
  return (
    <>
      <PageHeader title="Pi 버전" desc="npm 레지스트리에서 Pi를 설치하고 지웁니다. 프로파일이 쓸 버전은 프로파일 관리의 도구·실행 설정에서 고릅니다."><button onClick={() => { setErr(""); reload(); }} disabled={!!mine}>새로고침</button></PageHeader>
      {err && <p role="alert" className="alert">{err}</p>}
      {busy ? <p role="status" className="status">{busyText(busy)}</p>
        : st?.last && st.last.text !== err && <p role={st.last.ok ? "status" : "alert"} className={st.last.ok ? "status" : "alert"}>{st.last.text}</p>}
      {!st && !err && <p role="status" className="muted">불러오는 중…</p>}
      {st && <>
        <section className="card" aria-label="설치된 버전">
          <h3>설치된 버전</h3>
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>버전</th><th>표시</th><th>쓰는 프로파일</th><th><span className="sr-only">작업</span></th></tr></thead>
              <tbody>
                {st.installed.map((i) => (
                  <tr key={i.version}>
                    <td className="mono">{i.version}</td>
                    <td>{i.bundled && <><span className="badge">앱에 포함</span> </>}<Tested tested={i.tested} /></td>
                    <td>{i.usedBy.join(", ") || <span className="muted">없음</span>}</td>
                    <td>{ask === i.version
                      ? <Confirm text={removeConfirm(i.version, st.installed.map((x) => x.version))} yes={() => run("remove", i.version)} no={() => setAsk("")} />
                      : <><button className="danger sm" aria-label={`Pi ${i.version} 지우기`} disabled={!!busy || !!i.removeProblem} onClick={() => setAsk(i.version)}>지우기</button>{i.removeProblem && <> <span className="muted">{i.removeProblem}</span></>}</>}</td>
                  </tr>))}
                {!st.installed.length && <tr><td colSpan={4} className="none">설치된 버전이 없습니다</td></tr>}
              </tbody>
            </table>
          </div>
        </section>
        <section className="card" aria-label="설치할 수 있는 버전">
          <h3>설치할 수 있는 버전</h3>
          {avail && "error" in avail ? <p className="alert info">{avail.error}</p> : (
            <div className="table-wrap">
              <table className="data">
                <thead><tr><th>버전</th><th>표시</th><th><span className="sr-only">작업</span></th></tr></thead>
                <tbody>
                  {avail?.versions.map((v) => {
                    const takeover = !v.blocked && takesOverLogin(v.version, st.installed.map((i) => i.version));
                    return (
                      <tr key={v.version}>
                        <td className="mono">{v.version}</td><td><Tested tested={v.tested} /></td>
                        <td>{askInstall === v.version
                          ? <Confirm text={installConfirm(v.version)} yes={() => run("install", v.version)} no={() => setAskInstall("")} />
                          : <><button className="sm" aria-label={`Pi ${v.version} 설치`} disabled={!!busy || !!v.blocked} onClick={() => (takeover ? setAskInstall(v.version) : run("install", v.version))}>설치</button>
                            {v.blocked && <> <span className="muted">{v.blocked}</span></>}
                            {takeover && <> <span className="muted">{takeoverNote}</span></>}</>}</td>
                      </tr>);
                  })}
                  {!avail?.versions.length && <tr><td colSpan={3} className="none">더 설치할 버전이 없습니다</td></tr>}
                </tbody>
              </table>
            </div>)}
          <p className="muted">1.5.0 이상의 정식 버전만 보입니다. 버전 하나가 디스크를 약 125MB 씁니다.</p>
        </section>
      </>}
    </>
  );
}
