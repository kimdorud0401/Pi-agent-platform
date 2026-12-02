import { useCallback, useEffect, useState } from "react";
import { api, errText } from "../api.ts";
import { Confirm } from "./Confirm.tsx";
import { fmt } from "./time.ts";
import { leaveOk, setUnsaved } from "./unsaved.ts";
import { PageHeader } from "../ui.tsx";
import { bodyOf, formOf, lastRunText, runText, wakeText, type ScheduleForm, type StoredSchedule } from "./schedule-form.ts";

type Options = { profiles: string[]; categories: string[]; bridge: boolean };
const NO_BRIDGE = "이 관문에는 BRIDGE_URL과 BRIDGE_SEND_TOKEN이 함께 있지 않아 메신저로 보낼 수 없습니다. 답은 세션에만 남습니다.";

function Editor({ stored, opt, onSaved, onDeleted, onRan }: { stored: StoredSchedule | null; opt: Options; onSaved: (id: string) => void; onDeleted: () => void; onRan: () => void }) {
  const [f, setF] = useState<ScheduleForm>(() => formOf(stored, opt.profiles));
  const [orig] = useState(() => formOf(stored, opt.profiles));
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const [delAsk, setDelAsk] = useState(false);
  const [item, setItem] = useState("");
  const [busy, setBusy] = useState(false);
  const dirty = JSON.stringify(f) !== JSON.stringify(orig);
  useEffect(() => { setUnsaved("schedules", dirty); }, [dirty]);
  useEffect(() => () => setUnsaved("schedules", false), []);
  const set = (p: Partial<ScheduleForm>) => { setF({ ...f, ...p }); setNote(""); };
  const url = stored ? `/v1/admin/schedules/${stored.id}` : "/v1/admin/schedules";

  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setErr("");
    const b = bodyOf(f);
    if ("error" in b) { setErr(b.error); return; }
    setBusy(true);
    try { const r = await api<StoredSchedule>(url, { method: stored ? "PUT" : "POST", body: b.body }); onSaved(r.id); }
    catch (x) { setErr(errText(x)); }
    setBusy(false);
  };
  const del = async () => {
    setErr("");
    try { await api(url, { method: "DELETE" }); onDeleted(); } catch (x) { setDelAsk(false); setErr(errText(x)); }
  };
  const run = async () => {
    setErr(""); setNote("");
    try {
      await api(`${url}/run`, { method: "POST", body: stored!.wake.kind === "wiki" ? { item: item.trim() } : {} });
      setNote("실행을 시작했습니다. 끝나면 아래 실행 기록에 나옵니다"); onRan();
    } catch (x) { setErr((x as { status?: number }).status === 409 ? "이 예약은 지금 실행 중입니다. 끝난 뒤에 다시 하세요" : errText(x)); }
  };

  return (
    <form className="card editor" aria-label="예약 편집" onSubmit={save}>
      <h3>{stored ? stored.name : "새 예약"}</h3>
      {err && <p role="alert" className="alert">{err}</p>}
      {note && <p role="status" className="status">{note}</p>}
      <label className="field">이름 (한 줄, 100자까지. 세션 이름에도 씁니다)<input required maxLength={100} value={f.name} onChange={(e) => set({ name: e.target.value.replace(/[\r\n]/g, " ") })} /></label>
      <label><input type="checkbox" checked={f.enabled} onChange={(e) => set({ enabled: e.target.checked })} /> 켜기 (끄면 깨우지 않습니다. 다시 켜면 그때부터 셉니다)</label>
      <label className="field">프로파일 (세션을 띄울 프로파일)<select value={f.profile} onChange={(e) => set({ profile: e.target.value })}>{!opt.profiles.includes(f.profile) && <option value={f.profile}>{f.profile || "고르세요"}</option>}{opt.profiles.map((n) => <option key={n}>{n}</option>)}</select></label>
      <fieldset><legend>깨움</legend>
        <label><input type="radio" name="kind" checked={f.kind === "daily"} onChange={() => set({ kind: "daily" })} /> 매일 정해진 시각 (관문 호스트의 현지 시각)</label>
        {f.kind === "daily" && <label className="field">시각<input type="time" required value={f.at} onChange={(e) => set({ at: e.target.value })} /></label>}
        <label><input type="radio" name="kind" checked={f.kind === "every"} onChange={() => set({ kind: "every" })} /> N분마다 (5~1440분)</label>
        {f.kind === "every" && <label className="field">간격 (분)<input type="number" required min={5} max={1440} value={f.minutes} onChange={(e) => set({ minutes: e.target.value })} /></label>}
        <label><input type="radio" name="kind" checked={f.kind === "wiki"} onChange={() => set({ kind: "wiki" })} /> 카테고리의 항목 위키가 갱신될 때</label>
        {f.kind === "wiki" && <label className="field">카테고리<select value={f.category} onChange={(e) => set({ category: e.target.value })}><option value="">고르세요</option>{opt.categories.map((n) => <option key={n}>{n}</option>)}</select></label>}
      </fieldset>
      <label className="field">보낼 글{f.kind === "wiki" ? " ({category}와 {item}이 그 이름으로 바뀝니다)" : ""}<textarea required rows={5} maxLength={100000} value={f.message} onChange={(e) => set({ message: e.target.value })} /></label>
      <label className="field">메신저 대화방 (선택, 비우면 답은 세션에만 남습니다)<input maxLength={200} disabled={!opt.bridge && !f.conversation} value={f.conversation} onChange={(e) => set({ conversation: e.target.value.replace(/[\r\n]/g, "") })} /></label>
      {!opt.bridge && <p className="muted">{NO_BRIDGE}</p>}
      <p className="muted">실행할 때마다 만든 사람{stored ? ` (${stored.owner})` : ""}의 권한으로 새 세션을 만들고 하루 사용 한도도 그 사람 것으로 셉니다. 실패한 실행은 다시 시도하지 않습니다.</p>
      <div className="actions">
        {dirty && <span className="badge warn" role="status">저장 안 됨</span>}
        {stored && (delAsk
          ? <Confirm text="이 예약을 지울까요? 실행 기록도 지워집니다. 만든 세션은 남습니다." yes={del} no={() => setDelAsk(false)} />
          : <button type="button" className="danger" onClick={() => setDelAsk(true)}>예약 삭제</button>)}
        <button className="primary" disabled={busy}>{stored ? "저장" : "만들기"}</button>
      </div>
      {stored && <>
        <h3>지금 실행</h3>
        <div className="actions">
          {stored.wake.kind === "wiki" && <input aria-label="항목 이름" placeholder="항목 이름" value={item} onChange={(e) => setItem(e.target.value)} />}
          <button type="button" disabled={dirty || (stored.wake.kind === "wiki" && !item.trim())} title={dirty ? "먼저 저장하세요" : undefined} onClick={run}>지금 한 번 실행</button>
        </div>
        <h3>실행 기록 (최근 20건)</h3>
        {stored.state.running && <p className="status" role="status">실행 중 · {fmt(stored.state.running.at)}{stored.state.running.item ? ` · ${stored.state.running.item}` : ""}</p>}
        {stored.state.unreadable && <p role="alert" className="alert">실행 기록 파일(<span className="mono">{stored.id}.state.json</span>)이 깨져 읽지 못했습니다. 이 예약은 돌지 않습니다. 파일을 지우면 다음 확인부터 다시 셉니다(runbook 24장).</p>}
        {stored.state.runs.length ? <div className="table-wrap"><table className="data">
          <thead><tr><th>때</th><th>결과</th><th>항목·차례</th><th>세션</th></tr></thead>
          <tbody>{[...stored.state.runs].reverse().map((r, i) => <tr key={i}>
            <td>{fmt(r.at)}{r.manual ? " (지금 실행)" : ""}</td>
            <td>{runText(r)}{r.missed ? ` · 앞서 놓친 차례 ${r.missed}` : ""}</td>
            <td>{r.item ?? (r.slot ? fmt(r.slot) : "-")}</td>
            <td className="mono">{r.session ?? "-"}</td>
          </tr>)}</tbody>
        </table></div> : !stored.state.unreadable && <p className="muted">아직 실행한 적이 없습니다.</p>}
      </>}
    </form>
  );
}

export function Schedules() {
  const [list, setList] = useState<StoredSchedule[] | null>(null);
  const [opt, setOpt] = useState<Options | null>(null);
  const [sel, setSel] = useState("");
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const [gen, setGen] = useState(0); // remounts the editor after a save so it starts from the stored values
  const reload = useCallback(() => Promise.all([
    api<{ bridge: boolean; schedules: StoredSchedule[] }>("/v1/admin/schedules"),
    api<{ name: string; valid: boolean }[]>("/v1/admin/profiles"),
    api<{ status: { category: string }[] }>("/v1/admin/library"),
  ]).then(([s, p, l]) => { setList(s.schedules); setOpt({ bridge: s.bridge, profiles: p.filter((x) => x.valid).map((x) => x.name), categories: l.status.map((c) => c.category) }); setErr(""); }, (e) => setErr(errText(e))), []);
  useEffect(() => { reload(); }, [reload]);
  const go = (id: string) => { if (id !== sel && !leaveOk()) return; setSel(id); setNote(""); setErr(""); };
  const stored = list?.find((s) => s.id === sel) ?? null;
  return (
    <>
      <PageHeader title="예약" desc="정해진 때나 위키가 갱신될 때, 정한 프로파일로 세션을 만들어 정한 글을 보냅니다. 답은 그 세션에 남고, 대화방을 적으면 메신저로도 보냅니다. 시각은 관문 호스트의 현지 시각입니다.">
        <button type="button" onClick={() => reload()}>새로 고침</button>
      </PageHeader>
      {err && <p role="alert" className="alert">{err}</p>}
      {note && <p role="status" className="status">{note}</p>}
      {!list && !err && <p className="muted">불러오는 중…</p>}
      {list && <div className="table-wrap">
        <table className="data">
          <thead><tr><th>이름</th><th>깨움</th><th>프로파일</th><th>켜짐</th><th>마지막 실행 결과</th></tr></thead>
          <tbody>
            <tr><td colSpan={5}><button type="button" className="sm" aria-current={sel === "" ? "true" : undefined} onClick={() => go("")}>+ 새 예약</button></td></tr>
            {list.map((s) => { const last = s.state.runs.at(-1); return <tr key={s.id}>
              <td><button type="button" className="sm" aria-current={sel === s.id ? "true" : undefined} onClick={() => go(s.id)}>{s.name}</button>{sel === s.id && <> <span className="badge">편집 중</span></>}</td>
              <td>{wakeText(s.wake)}</td>
              <td className="mono">{s.profile}</td>
              <td>{s.enabled ? "켜짐" : "꺼짐"}</td>
              <td title={last ? fmt(last.at) : undefined}>{lastRunText(s.state)}{last && !s.state.running ? ` · ${fmt(last.at)}` : ""}</td>
            </tr>; })}
          </tbody>
        </table>
      </div>}
      {opt && list && (sel === "" || stored) && <Editor key={`${sel}:${gen}`} stored={stored} opt={opt}
        onSaved={(id) => { reload().then(() => { setSel(id); setGen((g) => g + 1); setNote("저장했습니다"); }); }}
        onDeleted={() => { setSel(""); setNote("삭제했습니다"); reload(); }}
        onRan={() => { setTimeout(() => reload(), 1500); }} />}
    </>
  );
}
