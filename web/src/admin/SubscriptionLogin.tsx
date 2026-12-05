import { useCallback, useEffect, useState } from "react";
import { api, errText } from "../api.ts";
import { afterPoll, badge, RESTART, subsUrl } from "./subscription-form.ts";
import type { Attempt, SubsView } from "./subscription-form.ts";
import { Confirm } from "./Confirm.tsx";

const loginUrl = (p: string) => `/v1/admin/subscriptions/${encodeURIComponent(p)}/login`;
const status = (x: unknown) => (x as { status?: number }).status;

export function SubscriptionLogin() {
  const [subs, setSubs] = useState<SubsView | null>(null);
  const [mine, setMine] = useState<Attempt | null>(null); // component state only: the url and user code must not outlive a reload
  const [code, setCode] = useState("");
  const [outAsk, setOutAsk] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const reload = useCallback(() => api<SubsView>(subsUrl()).then((v) => { setSubs(v); setErr(""); }, (e) => setErr(errText(e))), []);
  useEffect(() => { reload(); }, [reload]);
  const id = mine?.attempt;
  useEffect(() => {
    if (!mine || !id) return;
    let live = true;
    const t = setInterval(() => {
      api<SubsView>(subsUrl({ attempt: id })).then((v) => {
        if (!live) return;
        const r = afterPoll(mine, v);
        if (r.mine) return;
        setMine(null); setMsg(r.msg ?? ""); setErr(r.err ?? ""); setSubs(v);
      }, () => {}); // a failed poll just tries again in 3 seconds
    }, 3000);
    return () => { live = false; clearInterval(t); };
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps -- `mine` only changes with `id`
  const note = (m = "", e = "") => { setMsg(m); setErr(e); };
  const start = async (provider: string) => {
    note(); setCode("");
    try { setMine({ provider, ...(await api<Omit<Attempt, "provider">>(loginUrl(provider), { method: "POST", body: {} })) }); }
    catch (x) { note("", errText(x)); }
  };
  const submit = async () => {
    if (!mine) return;
    note();
    try { await api(`${loginUrl(mine.provider)}/code`, { method: "POST", body: { attempt: mine.attempt, code: code.trim() } }); setMine(null); setCode(""); note("로그인했습니다"); reload(); }
    catch (x) { if (status(x) === 409) { setMine(null); note("", RESTART); } else note("", errText(x)); }
  };
  const cancel = async () => {
    if (!mine) return;
    const a = mine;
    setMine(null); setCode(""); note();
    await api(loginUrl(a.provider), { method: "DELETE", body: { attempt: a.attempt } }).catch(() => {}); // 409: already gone, nothing to show
    reload();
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
        const b = badge(p.state), a = mine?.provider === p.id ? mine : null;
        return (
          <div key={p.id}>
            <div className="form-row">
              <strong>{p.label}</strong>
              <span className={`badge ${b.cls === "ok" ? "success" : b.cls}`}>{b.text}</span>
              {p.state === "ok"
                ? (outAsk === p.id ? <Confirm text="로그아웃할까요?" yes={() => logout(p.id)} no={() => setOutAsk("")} /> : <button type="button" onClick={() => setOutAsk(p.id)}>로그아웃</button>)
                : !a && <button type="button" onClick={() => start(p.id)}>로그인</button>}
            </div>
            {a && (
              <div className="form-row">
                <a href={a.url} target="_blank" rel="noopener noreferrer">로그인 페이지 열기</a>
                {a.flow === "copy_code"
                  ? <><input aria-label="받은 코드 붙여넣기" autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} /><button type="button" className="primary" disabled={!code.trim()} onClick={submit}>확인</button></>
                  : <span>이 코드를 입력하세요 <code>{a.userCode}</code></span>}
                <button type="button" onClick={cancel}>취소</button>
              </div>)}
          </div>);
      })}
    </section>
  );
}
