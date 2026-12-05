import { useCallback, useEffect, useRef, useState } from "react";
import { api, errText } from "../api.ts";
import { afterCancel, afterPoll, badge, canConfirm, RESTART, subsUrl, withAttempt, withoutAttempt } from "./subscription-form.ts";
import type { Attempt, Attempts, SubsView } from "./subscription-form.ts";
import { Confirm } from "./Confirm.tsx";

const loginUrl = (p: string) => `/v1/admin/subscriptions/${encodeURIComponent(p)}/login`;
const status = (x: unknown) => (x as { status?: number }).status;

export function SubscriptionLogin() {
  const [subs, setSubs] = useState<SubsView | null>(null);
  const [mine, setMine] = useState<Attempts>({}); // component state only: the url and user code must not outlive a reload
  const [codes, setCodes] = useState<Record<string, string>>({});
  const [sending, setSending] = useState<Record<string, boolean>>({});
  const [outAsk, setOutAsk] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  // keepErr: what a cancel just said (for example "이미 끝난 로그인입니다.") stays after the reload that follows it.
  const reload = useCallback((keepErr = false) => api<SubsView>(subsUrl()).then((v) => { setSubs(v); if (!keepErr) setErr(""); }, (e) => setErr(errText(e))), []);
  useEffect(() => { reload(); }, [reload]);
  const latest = useRef(mine);
  latest.current = mine;
  const key = Object.values(mine).map((a) => `${a.provider}:${a.attempt}`).sort().join(",");
  useEffect(() => {
    if (!key) return;
    let live = true;
    const t = setInterval(() => {
      for (const a of Object.values(latest.current)) {
        api<SubsView>(subsUrl({ attempt: a.attempt })).then((v) => {
          if (!live) return;
          const r = afterPoll(a, v);
          if (r.mine) return;
          setMine((m) => withoutAttempt(m, a.provider, a.attempt)); setMsg(r.msg ?? ""); setErr(r.err ?? ""); setSubs(v);
        }, () => {}); // a failed poll just tries again in 3 seconds
      }
    }, 3000);
    return () => { live = false; clearInterval(t); };
  }, [key]);
  const note = (m = "", e = "") => { setMsg(m); setErr(e); };
  const setCode = (p: string, c: string) => setCodes((x) => ({ ...x, [p]: c }));
  const start = async (provider: string) => {
    note(); setCode(provider, "");
    try { const r = await api<Omit<Attempt, "provider">>(loginUrl(provider), { method: "POST", body: {} }); setMine((m) => withAttempt(m, { provider, ...r })); }
    catch (x) { note("", errText(x)); }
  };
  const submit = async (a: Attempt) => {
    note(); setSending((s) => ({ ...s, [a.provider]: true }));
    try { await api(`${loginUrl(a.provider)}/code`, { method: "POST", body: { attempt: a.attempt, code: (codes[a.provider] ?? "").trim() } }); setMine((m) => withoutAttempt(m, a.provider, a.attempt)); setCode(a.provider, ""); note("로그인했습니다"); reload(); }
    catch (x) { if (status(x) === 409) { setMine((m) => withoutAttempt(m, a.provider, a.attempt)); note("", RESTART); } else note("", errText(x)); }
    finally { setSending((s) => ({ ...s, [a.provider]: false })); }
  };
  const cancel = async (a: Attempt) => {
    note();
    try { await api(loginUrl(a.provider), { method: "DELETE", body: { attempt: a.attempt } }); }
    catch (x) {
      const r = afterCancel(status(x), errText(x));
      note("", r.err);
      if (r.keep) return; // not reached or failed: the attempt stays on screen, so the admin can retry or finish it
    }
    setMine((m) => withoutAttempt(m, a.provider, a.attempt)); setCode(a.provider, "");
    reload(true);
  };
  const logout = async (provider: string) => {
    setOutAsk(""); note();
    try { await api(loginUrl(provider), { method: "DELETE", body: { logout: true } }); note("로그아웃했습니다"); reload(); }
    catch (x) { note("", errText(x)); }
  };
  return (
    <section className="card editor" aria-label="구독 로그인">
      <h3>구독 로그인</h3>
      {err && <p role="alert" className="alert">{err}</p>}
      {msg && <p role="status" className="status">{msg}</p>}
      {subs && !subs.supported && <p className="muted">설치된 pi가 구독 로그인을 지원하지 않습니다.</p>}
      {subs?.supported && subs.providers.map((p) => {
        const b = badge(p.state), a = mine[p.id] ?? null, code = codes[p.id] ?? "";
        return (
          <div key={p.id}>
            <div className="form-row">
              <strong>{p.label}</strong>
              <span className={`badge ${b.cls === "ok" ? "success" : b.cls}`}>{b.text}</span>
              {p.state === "ok"
                ? (outAsk === p.id ? <Confirm text="로그아웃할까요?" yes={() => logout(p.id)} no={() => setOutAsk("")} /> : <><button type="button" onClick={() => setOutAsk(p.id)}>로그아웃</button>{!a && <button type="button" onClick={() => start(p.id)}>다시 로그인</button>}</>)
                : !a && <button type="button" onClick={() => start(p.id)}>로그인</button>}
            </div>
            {a && (
              <div className="form-row">
                <a href={a.url} target="_blank" rel="noopener noreferrer">로그인 페이지 열기</a>
                {a.flow === "copy_code"
                  ? <><input aria-label="받은 코드 붙여넣기" autoComplete="off" value={code} onChange={(e) => setCode(p.id, e.target.value)} /><button type="button" className="primary" disabled={!canConfirm(code, !!sending[p.id])} onClick={() => submit(a)}>확인</button></>
                  : <span>이 코드를 입력하세요 <code>{a.userCode}</code></span>}
                <button type="button" onClick={() => cancel(a)}>취소</button>
              </div>)}
          </div>);
      })}
    </section>
  );
}
