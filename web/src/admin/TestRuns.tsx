import { useCallback, useEffect, useRef, useState } from "react";
import { api, errText } from "../api.ts";
import type { TestSet } from "../profile-test-form.ts";
import { MAX_ANSWERS, reasonText, rowsOf, RULE, STATE, sumText, tally, versionText, type Answer, type Run, type RunRow, type Testable } from "../profile-test-run.ts";
import { fmt } from "./time.ts";

function AnswerCard({ a, name }: { a: Answer; name: string }) {
  return (
    <li className="pt-a">
      <p><b>{name}</b> {a.n + 1}번째 {a.error !== undefined ? <span className="badge err">실행 실패</span> : a.ok === undefined ? <span className="badge">채점 안 함</span> : a.ok ? <span className="badge success">맞음</span> : <span className="badge warn">틀림</span>} <span className="muted">{(a.ms / 1000).toFixed(1)}초</span></p>
      {a.error !== undefined && <p>{a.error}{a.session && <> <span className="muted">세션 <span className="mono">{a.session}</span></span></>}</p>}
      {!!a.miss?.length && <ul>{a.miss.map((m, i) => <li key={i}>{RULE[m.rule]}: {m.text}</li>)}</ul>}
      {a.text !== undefined && <pre className="pt-text">{a.text || "(빈 답)"}</pre>}
      {a.text !== undefined && <p className="muted">읽은 파일: {a.files?.length ? a.files.join(", ") : "없음"}</p>}
    </li>
  );
}

function RunView({ run }: { run: Run }) {
  const [open, setOpen] = useState("");
  const two = run.profiles.length === 2, sums = tally(run.answers, run.profiles.length);
  return (
    <section aria-label="시험 결과">
      <h4>{fmt(run.at)} 결과 <span className="badge">{STATE[run.state]}</span></h4>
      {run.reason && <p role="alert" className="alert">실행이 멈춘 까닭: {reasonText(run.reason)}</p>}
      <ul>{run.profiles.map((p, i) => <li key={p.name}><b>{p.name}</b>: {sumText(sums[i]!)} <span className="muted">{versionText(p)}</span>{p.changed && <> <span className="badge warn">도중에 설정이 바뀜</span></>}</li>)}</ul>
      <div className="table-wrap"><table className="data" aria-label="문항별 결과">
        <thead><tr><th>질문</th>{run.profiles.map((p) => <th key={p.name}>{p.name}</th>)}{two && <th>차이</th>}</tr></thead>
        <tbody>
          {rowsOf(run).flatMap((r) => [
            <tr key={r.item.id}>
              <td><button type="button" className="sm pt-q" aria-expanded={open === r.item.id} title={r.item.question} onClick={() => setOpen(open === r.item.id ? "" : r.item.id)}>{r.item.question}</button></td>
              {r.sums.map((s, i) => <td key={i}>{sumText(s)}</td>)}
              {two && <td>{r.diff && (r.small ? <span className="muted">차이 작음</span> : <span className={r.diff === "better" ? "badge success" : "badge warn"}>{run.profiles[1]!.name} {r.diff === "better" ? "나아짐" : "나빠짐"}</span>)}</td>}
            </tr>,
            ...(open === r.item.id ? [<tr key={`${r.item.id}:a`}><td colSpan={two ? 4 : 2}>
              <p className="pt-text">{r.item.question}</p>
              {r.item.note && <p className="muted">메모: {r.item.note}</p>}
              <ul className="pt-as">{run.answers.filter((a) => a.item === r.item.id).sort((a, b) => a.profile - b.profile || a.n - b.n).map((a) => <AnswerCard key={`${a.profile}:${a.n}`} a={a} name={run.profiles[a.profile]?.name ?? ""} />)}</ul>
            </td></tr>] : []),
          ])}
        </tbody>
      </table></div>
    </section>
  );
}

// Running one set and looking at its last runs. Mounted with key=set id.
export function TestRuns({ set }: { set: TestSet }) {
  const [profiles, setProfiles] = useState<Testable[] | null>(null);
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const [repeats, setRepeats] = useState(3);
  const [mcpOk, setMcpOk] = useState(false);
  const [runs, setRuns] = useState<RunRow[] | null>(null);
  const [run, setRun] = useState<Run | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const url = `/v1/admin/profile-tests/${set.id}/runs`;
  const load = useCallback(() => api<{ runs: RunRow[] }>(url).then((r) => { setRuns(r.runs); return r.runs; }, (e) => { setErr(errText(e)); return null; }), [url]);
  const want = useRef(""); // the run last asked for: a slower answer for another one is dropped
  const show = useCallback(async (id: string) => { want.current = id; try { const r = await api<Run>(`${url}/${id}`); if (want.current === id) setRun(r); } catch (e) { setErr(errText(e)); } }, [url]);
  useEffect(() => { load(); api<Testable[]>("/v1/admin/profile-tests/profiles").then(setProfiles, (e) => setErr(errText(e))); }, [load]);
  const going = runs?.find((r) => r.state === "running");
  const goingId = going?.id;
  useEffect(() => {
    if (!goingId) return;
    const t = setInterval(() => { load(); if (want.current === goingId) show(goingId); }, 3000);
    return () => { clearInterval(t); if (want.current === goingId) show(goingId); }; // once more when it ended
  }, [goingId, load, show]);

  const chosen = [a, b].filter(Boolean), planned = set.items.length * chosen.length * repeats;
  const mcp = profiles?.filter((p) => p.mcp && chosen.includes(p.name)).map((p) => p.name) ?? [];
  const refused = profiles?.filter((p) => p.error) ?? [];
  const start = async (e: React.FormEvent) => {
    e.preventDefault(); setErr(""); setBusy(true);
    try { const r = await api<RunRow>(url, { method: "POST", body: { profiles: chosen, repeats, ...(mcp.length ? { mcpOk } : {}) } }); await load(); await show(r.id); } catch (x) { setErr(reasonText(errText(x))); }
    setBusy(false);
  };
  const stop = async (id: string) => { setErr(""); try { await api(`${url}/${id}/stop`, { method: "POST" }); } catch (x) { setErr(reasonText(errText(x))); } await load(); };
  const options = (not: string) => profiles?.filter((p) => !p.error && p.name !== not).map((p) => <option key={p.name} value={p.name}>{p.name}</option>);
  return (
    <section className="card editor" aria-label="시험 실행">
      <h3>시험 실행</h3>
      {err && <p role="alert" className="alert">{err}</p>}
      <form className="toolbar" onSubmit={start}>
        <label className="check">프로파일 <select value={a} onChange={(e) => { setA(e.target.value); setMcpOk(false); }}><option value="">고르세요</option>{options(b)}</select></label>
        <label className="check">견줄 프로파일 <select value={b} onChange={(e) => { setB(e.target.value); setMcpOk(false); }}><option value="">없음</option>{options(a)}</select></label>
        <label className="check">되풀이 <select value={repeats} onChange={(e) => setRepeats(Number(e.target.value))}>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}번</option>)}</select></label>
        <button className="primary" disabled={busy || !a || !planned || planned > MAX_ANSWERS || !!going || (!!mcp.length && !mcpOk)}>시험 실행</button>
        <span className={planned > MAX_ANSWERS ? "badge err" : "muted"}>답 {planned}개{planned > MAX_ANSWERS && ` (한 번에 ${MAX_ANSWERS}개까지)`}</span>
      </form>
      {!!mcp.length && <label className="check"><input type="checkbox" checked={mcpOk} onChange={(e) => setMcpOk(e.target.checked)} /> {mcp.join(", ")}에 MCP 도구가 있습니다. 밖의 시스템을 바꾸는 도구가 없는지 확인했습니다</label>}
      <p className="muted">답은 시작한 관리자의 하루 한도와 사용량으로 셉니다. 자료는 굳혀 두지 않으므로 다른 날의 결과와 견줄 때는 그 사이에 자료가 바뀌었을 수 있습니다. 실행하는 동안 문항을 고쳐도 이 실행은 시작할 때의 문항으로 돕니다.</p>
      {!!refused.length && <details><summary>시험할 수 없는 프로파일 {refused.length}개</summary><ul>{refused.map((p) => <li key={p.name}>{reasonText(p.error!).startsWith(`${p.name}: `) ? reasonText(p.error!) : `${p.name}: ${p.error}`}</li>)}</ul></details>}
      <div className="table-wrap"><table className="data" aria-label="지난 실행">
        <thead><tr><th>시작한 때</th><th>프로파일</th><th>상태</th><th>결과</th><th>시작한 사람</th></tr></thead>
        <tbody>
          {runs?.map((r) => <tr key={r.id}>
            <td><button type="button" className="sm" aria-current={run?.id === r.id ? "true" : undefined} onClick={() => show(r.id)}>{fmt(r.at)}</button></td>
            <td>{r.profiles.map((p) => p.name).join(" · ")}</td>
            <td>{STATE[r.state]} {r.done}/{r.planned}{r.state === "running" && <> <button type="button" className="sm danger" onClick={() => stop(r.id)}>멈추기</button></>}</td>
            <td>{r.sums ? r.sums.map((s, i) => `${r.profiles[i]!.name} ${sumText(s)}`).join(" / ") : "-"}</td><td>{r.by}</td>
          </tr>)}
          {runs && !runs.length && <tr><td colSpan={5} className="none">아직 실행한 적이 없습니다</td></tr>}
        </tbody>
      </table></div>
      {run && <RunView key={run.id} run={run} />}
    </section>
  );
}
