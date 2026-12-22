import { useCallback, useEffect, useRef, useState } from "react";
import { api, errText } from "../api.ts";
import type { TestItem, TestSet } from "../profile-test-form.ts";
import { byRules, MAX_ANSWERS, prevOf, reasonText, rowsOf, RULE, STATE, sumText, tally, toMark, versionText, waiting, type Answer, type ItemRow, type Prev, type Run, type RunRow, type Testable } from "../profile-test-run.ts";
import { fmt } from "./time.ts";
import { leaveOk, setUnsaved } from "./unsaved.ts";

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

// The answers of an item without rules, mixed and without their profile until all are marked.
function MarkForm({ run, item, url, onDone, onCancel }: { run: Run; item: TestItem; url: string; onDone: (r: Run) => void; onCancel?: () => void }) {
  const answers = toMark(run, item), key = (a: Answer) => `${a.profile}:${a.n}`;
  const [ok, setOk] = useState<Record<string, boolean>>({});
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const left = answers.filter((a) => ok[key(a)] === undefined).length;
  useEffect(() => { setUnsaved("testMarks", left < answers.length); });
  useEffect(() => () => setUnsaved("testMarks", false), []);
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setErr(""); setBusy(true);
    try { onDone(await api<Run>(`${url}/${run.id}/marks`, { method: "PUT", body: { item: item.id, marks: answers.map((a) => ({ profile: a.profile, n: a.n, ok: ok[key(a)]! })) } })); } catch (x) { setErr(reasonText(errText(x))); setBusy(false); }
  };
  return (
    <form aria-label="사람 채점" onSubmit={save}>
      <p className="muted">{run.profiles.length === 2 ? "두 프로파일의 답을 섞었습니다. 모두 채점해 저장하면 어느 쪽 답인지 보입니다." : "답을 모두 채점해 저장합니다."}</p>
      {err && <p role="alert" className="alert">{err}</p>}
      <ul className="pt-as">{answers.map((a, i) => (
        <li key={key(a)} className="pt-a">
          <p><b>답 {i + 1}</b> {[true, false].map((v) => <label key={String(v)} className="check pt-mark"><input type="radio" name={`mark-${item.id}-${i}`} checked={ok[key(a)] === v} onChange={() => setOk({ ...ok, [key(a)]: v })} /> {v ? "맞음" : "틀림"}</label>)}</p>
          <pre className="pt-text">{a.text || "(빈 답)"}</pre>
          <p className="muted">읽은 파일: {a.files?.length ? a.files.join(", ") : "없음"}</p>
        </li>))}</ul>
      <div className="actions">{onCancel && <button type="button" onClick={onCancel}>취소</button>}<button className="primary" disabled={busy || left > 0}>{left ? `채점 저장 (${left}개 남음)` : "채점 저장"}</button></div>
    </form>
  );
}

function RunView({ run, prev, url, onMarked }: { run: Run; prev: Prev | null; url: string; onMarked: (r: Run) => void }) {
  const [open, setOpen] = useState("");
  const [again, setAgain] = useState(false); // marking a marked item once more
  const two = run.profiles.length === 2, diff = two || !!prev, sums = tally(run.answers, run.profiles.length), wait = waiting(run);
  const cols = prev ? [`지난 실행 (${fmt(prev.run.at)})`, "이번 실행"] : run.profiles.map((p) => p.name);
  const toggle = (id: string) => { if (leaveOk("testMarks")) { setUnsaved("testMarks", false); setAgain(false); setOpen(open === id ? "" : id); } };
  const of = (r: Run, item: string, profile?: number) => r.answers.filter((a) => a.item === item && (profile === undefined || a.profile === profile)).sort((a, b) => a.profile - b.profile || a.n - b.n);
  const detail = (r: ItemRow) => {
    const m = run.marks[r.item.id], mark = toMark(run, r.item);
    if (mark.length && (!m || again)) return <MarkForm run={run} item={r.item} url={url} onDone={(x) => { setUnsaved("testMarks", false); setAgain(false); onMarked(x); }} {...(m ? { onCancel: () => setAgain(false) } : {})} />;
    if (run.state === "running" && !byRules(r.item)) return <p className="muted">사람이 채점하는 문항입니다. 실행이 끝나면 답이 보입니다.</p>;
    return <>
      {m && <p className="muted">{m.by} 채점 ({fmt(m.at)}) <button type="button" className="sm" onClick={() => setAgain(true)}>다시 채점</button></p>}
      <ul className="pt-as">
        {of(run, r.item.id).map((a) => <AnswerCard key={`${a.profile}:${a.n}`} a={a} name={prev ? "이번 실행" : run.profiles[a.profile]?.name ?? ""} />)}
        {prev && !r.changed && of(prev.run, r.item.id, prev.profile).map((a) => <AnswerCard key={`p:${a.n}`} a={a} name="지난 실행" />)}
      </ul>
    </>;
  };
  return (
    <section aria-label="시험 결과">
      <h4>{fmt(run.at)} 결과 <span className="badge">{STATE[run.state]}</span></h4>
      {run.reason && <p role="alert" className="alert">실행이 멈춘 까닭: {reasonText(run.reason)}</p>}
      <ul>
        {run.profiles.map((p, i) => <li key={p.name}><b>{p.name}</b>: {sumText(sums[i]!)} <span className="muted">{versionText(p)}</span>{p.changed && <> <span className="badge warn">도중에 설정이 바뀜</span></>}</li>)}
        {prev && <li>지난 실행 ({fmt(prev.run.at)}): {sumText(tally(prev.run.answers, prev.run.profiles.length)[prev.profile]!)} <span className="muted">{versionText(prev.run.profiles[prev.profile]!)}</span></li>}
      </ul>
      {prev && <p className="muted">같은 프로파일로 끝까지 돈 바로 앞 실행과 견줍니다. 그 사이에 자료가 바뀌었을 수 있습니다.</p>}
      {wait > 0 && <p role="status" className="status">사람이 채점할 문항이 {wait}개 있습니다. 질문을 눌러 채점하세요.</p>}
      <div className="table-wrap"><table className="data" aria-label="문항별 결과">
        <thead><tr><th>질문</th>{cols.map((c) => <th key={c}>{c}</th>)}{diff && <th>차이</th>}</tr></thead>
        <tbody>
          {rowsOf(run, prev ?? undefined).flatMap((r) => [
            <tr key={r.item.id}>
              <td><button type="button" className="sm pt-q" aria-expanded={open === r.item.id} title={r.item.question} onClick={() => toggle(r.item.id)}>{r.item.question}</button></td>
              {r.sums.map((s, i) => <td key={i}>{sumText(s)}</td>)}
              {diff && <td>{r.changed ? <span className="muted">문항이 바뀜</span> : r.fresh ? <span className="muted">새 문항</span> : r.diff && (r.small ? <span className="muted">차이 작음</span> : <span className={r.diff === "better" ? "badge success" : "badge warn"}>{two && `${run.profiles[1]!.name} `}{r.diff === "better" ? "나아짐" : "나빠짐"}</span>)}</td>}
            </tr>,
            ...(open === r.item.id ? [<tr key={`${r.item.id}:a`}><td colSpan={cols.length + (diff ? 2 : 1)}>
              <p className="pt-text">{r.item.question}</p>
              {r.item.note && <p className="muted">메모: {r.item.note}</p>}
              {detail(r)}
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
  const [prev, setPrev] = useState<{ of: string; prev: Prev } | null>(null); // of: the run it belongs to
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

  const before = run && runs ? prevOf(runs, run) : null, beforeId = before?.id, beforeProfile = before?.profile ?? 0, runId = run?.id;
  useEffect(() => {
    if (!runId || !beforeId) return;
    let off = false;
    api<Run>(`${url}/${beforeId}`).then((r) => { if (!off) setPrev({ of: runId, prev: { run: r, profile: beforeProfile } }); }, (e) => { if (!off) setErr(errText(e)); });
    return () => { off = true; };
  }, [url, runId, beforeId, beforeProfile]);
  const pick = (id: string) => { if (id !== run?.id && leaveOk("testMarks")) { setUnsaved("testMarks", false); show(id); } };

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
            <td><button type="button" className="sm" aria-current={run?.id === r.id ? "true" : undefined} onClick={() => pick(r.id)}>{fmt(r.at)}</button></td>
            <td>{r.profiles.map((p) => p.name).join(" · ")}</td>
            <td>{STATE[r.state]} {r.done}/{r.planned}{r.state === "running" && <> <button type="button" className="sm danger" onClick={() => stop(r.id)}>멈추기</button></>}</td>
            <td>{r.sums ? r.sums.map((s, i) => `${r.profiles[i]!.name} ${sumText(s)}`).join(" / ") : "-"}</td><td>{r.by}</td>
          </tr>)}
          {runs && !runs.length && <tr><td colSpan={5} className="none">아직 실행한 적이 없습니다</td></tr>}
        </tbody>
      </table></div>
      {run && <RunView key={run.id} run={run} prev={prev?.of === run.id ? prev.prev : null} url={url} onMarked={(r) => { setRun(r); load(); }} />}
    </section>
  );
}
