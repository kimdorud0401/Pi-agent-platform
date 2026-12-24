import { useCallback, useEffect, useRef, useState } from "react";
import { api, errText } from "../api.ts";
import { type Group, REASONS, type Reason, topReason, upRate } from "../feedback-reasons.ts";
import { fmt } from "./time.ts";
import { ToTestItem } from "./ToTestItem.tsx";
import { PageHeader } from "../ui.tsx";

type E = { at: string; subject: string; profile: string; id: string; rating: "up" | "down"; reasons?: Reason[]; comment?: string; question?: string; answer?: string; answerAt?: number; model?: string; group: string; superseded?: true };
type R = { entries: E[]; truncated: boolean; groups: Group[]; groupsTruncated: boolean };
type Prompt = { at: string; system?: string; append?: string; message?: string };
const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const n = (x: number) => x.toLocaleString("ko-KR");

export function Feedback() {
  const [f, setF] = useState({ from: utcDay(Date.now() - 29 * 86_400_000), to: utcDay(Date.now()), rating: "", group: "" });
  const [res, setRes] = useState<R | null>(null);
  const [shown, setShown] = useState(""); // the group the list on screen belongs to
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [prompt, setPrompt] = useState<{ hash: string; p?: Prompt; err?: string } | null>(null);
  const [item, setItem] = useState<E | null>(null); // the rating whose question becomes a 문항
  const seq = useRef(0); // only the newest query may write the result
  const load = useCallback((x: typeof f) => {
    const q = new URLSearchParams({ from: x.from, to: x.to, limit: "1000" });
    if (x.rating) q.set("rating", x.rating);
    if (x.group) q.set("group", x.group);
    const my = ++seq.current;
    setBusy(true);
    api<R>(`/v1/admin/feedback?${q}`).then((r) => { if (my !== seq.current) return; setRes(r); setShown(x.group); setErr(""); }, (e) => { if (my !== seq.current) return; setRes(null); setErr(errText(e)); }).finally(() => { if (my === seq.current) setBusy(false); });
  }, []);
  useEffect(() => { load(f); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const pick = (group: string) => { const x = { ...f, group }; setF(x); load(x); };
  const open = (hash: string) => {
    setPrompt({ hash });
    api<Prompt>(`/v1/admin/system-prompts/${hash}`).then((p) => setPrompt((o) => (o?.hash === hash ? { hash, p } : o)), (e) => setPrompt((o) => (o?.hash === hash ? { hash, err: errText(e) } : o)));
  };
  const groups = res?.groups ?? [], list = res?.entries ?? [];
  const up = groups.reduce((s, g) => s + g.up, 0), down = groups.reduce((s, g) => s + g.down, 0);
  const cur = groups.find((g) => g.key === shown);
  return (
    <>
      <PageHeader title="답 평가" desc="사용자가 채팅 답에 남긴 좋아요·싫어요를 그 답이 나온 모델과 프롬프트 버전으로 묶어 봅니다. 400일 보관하고, 조회 날짜는 UTC 기준입니다." />
      {err && <p role="alert" className="alert">{err}</p>}
      <form className="toolbar" onSubmit={(e) => { e.preventDefault(); pick(""); }}>
        <label className="check">시작일(UTC) <input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></label>
        <label className="check">종료일(UTC) <input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></label>
        <label className="check">목록의 평가 <select value={f.rating} onChange={(e) => setF({ ...f, rating: e.target.value })}><option value="">전체</option><option value="up">좋아요</option><option value="down">싫어요</option></select></label>
        <button type="submit" disabled={busy || !f.from || !f.to}>{busy ? "조회 중…" : "조회"}</button>
      </form>
      {res && <p>좋아요 {n(up)}건 · 싫어요 {n(down)}건 <span className="muted">(같은 답을 다시 평가했으면 마지막 것만 셉니다)</span></p>}
      {res?.groupsTruncated && <p className="alert info">일부만 집계했습니다. 기간을 줄이세요</p>}
      <div className="table-wrap scroll">
        <table className="data" aria-label="설정별 답 평가">
          <thead><tr><th>프로파일</th><th>모델</th><th>프롬프트 버전</th><th>쓰인 기간</th><th className="num">답</th><th className="num">평가</th><th className="num">좋아요 비율</th><th>많은 싫어요 이유</th><th></th></tr></thead>
          <tbody>
            {groups.map((g) => {
              const r = upRate(g);
              return (
                <tr key={g.key}>
                  <td>{g.profile}</td>
                  {g.model
                    ? <><td>{g.model}</td><td>{g.system ? <button type="button" className="sm mono" title="이 버전의 프롬프트 글 보기" onClick={() => open(g.system!)}>{g.system.slice(0, 6)}</button> : "시스템 프롬프트 없음"}{g.platform !== undefined && ` · 플랫폼 ${g.platform}판`}</td></>
                    : <td colSpan={2} className="muted" title="모델과 프롬프트 버전을 적기 전의 평가이거나, 그 답의 턴을 찾지 못했습니다">설정 모름</td>}
                  <td className="nowrap">{g.firstAt ? `${g.firstAt.slice(5, 10)} ~ ${g.lastAt!.slice(5, 10)}` : "-"}</td>
                  <td className="num">{g.model ? n(g.answers) : "-"}</td><td className="num">{n(g.up + g.down)}</td>
                  <td className="num">{r ? <span className={r.few ? "muted" : undefined}>{r.text}{r.few && " (표본 적음)"}</span> : "-"}</td>
                  <td>{topReason(g)}</td>
                  <td className="row-actions">{g.up + g.down > 0 && <button type="button" className="sm" aria-pressed={shown === g.key} disabled={busy} onClick={() => pick(shown === g.key ? "" : g.key)}>{shown === g.key ? "전체 보기" : "평가 보기"}</button>}</td>
                </tr>);
            })}
            {res && !groups.length && <tr><td colSpan={9} className="none">기록이 없습니다</td></tr>}
          </tbody>
        </table>
      </div>
      <h3>{cur ? `평가 목록: ${cur.profile} · ${cur.model ?? "설정 모름"}${cur.system ? ` · ${cur.system.slice(0, 6)}` : ""}` : "평가 목록"}</h3>
      {res?.truncated && <p className="alert info">더 있습니다 — 기간을 줄이세요</p>}
      <div className="table-wrap scroll">
        <table className="data" aria-label="평가 목록">
          <thead><tr><th>시각</th><th>사용자</th><th>평가</th><th>이유</th><th>의견</th><th>질문</th><th>답(발췌)</th><th>모델</th><th>세션</th><th></th></tr></thead>
          <tbody>
            {list.map((e, i) => (
              <tr key={i}>
                <td title={`UTC ${e.at}`}>{fmt(e.at)}</td><td>{e.subject}</td>
                <td><span className={e.rating === "down" ? "badge err" : "badge success"}>{e.rating === "up" ? "좋아요" : "싫어요"}</span>{e.superseded && <small className="muted" title="같은 답을 나중에 다시 평가해 집계에서 뺐습니다"> 바뀜</small>}</td>
                <td>{e.reasons?.map((r) => REASONS[r] ?? r).join(", ") || "-"}</td>
                <td>{e.comment ?? "-"}</td><td>{e.question ?? "-"}</td><td>{e.answer ?? "-"}</td><td>{e.model ?? "-"}</td>
                <td className="mono">{e.profile} {e.id}</td>
                <td className="row-actions"><button type="button" className="sm" title="이 질문을 프로파일 시험의 문항으로 만들기" onClick={() => setItem(e)}>문항으로</button></td>
              </tr>))}
            {res && !list.length && <tr><td colSpan={10} className="none">기록이 없습니다</td></tr>}
          </tbody>
        </table>
      </div>
      {item && <ToTestItem rated={item} onClose={() => setItem(null)} />}
      {prompt && (
        <dialog className="wiki-dialog" aria-label="프롬프트 버전" ref={(d) => { if (d && !d.open) d.showModal(); }} onClose={() => setPrompt(null)}>
          <header><h3>프롬프트 버전 {prompt.hash.slice(0, 6)}{prompt.p && ` · ${fmt(prompt.p.at)}에 처음 쓰임`}</h3><button type="button" className="sm" onClick={() => setPrompt(null)}>닫기</button></header>
          <div className="fb-prompt">
            {prompt.err && <p role="alert" className="alert">{prompt.err}</p>}
            {!prompt.p && !prompt.err && <p className="muted">불러오는 중…</p>}
            {prompt.p?.system && <><h4>기본 프롬프트를 대체(SYSTEM.md)</h4><pre>{prompt.p.system}</pre></>}
            {prompt.p?.append && <><h4>기본 프롬프트에 덧붙임(APPEND_SYSTEM.md)</h4><pre>{prompt.p.append}</pre></>}
            {prompt.p?.message && <><h4>메시지 지침(MESSAGE.md)</h4><pre>{prompt.p.message}</pre></>}
          </div>
        </dialog>
      )}
    </>
  );
}
