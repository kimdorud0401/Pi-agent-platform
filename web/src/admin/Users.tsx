import { Fragment, useCallback, useEffect, useState } from "react";
import { api, errText } from "../api.ts";
import { Confirm } from "./Confirm.tsx";
import { ProfilePicker } from "./ProfilePicker.tsx";
import { expired, fmt } from "./time.ts";
import { PageHeader } from "../ui.tsx";

type U = { subject: string; admin: boolean; profiles: string[]; canWriteBaseSession: boolean; disabled: boolean; chat?: boolean; createdAt: string; lastLoginAt?: string; fixedAdmin: boolean; hasPassword: boolean };
type K = { id: string; subject: string; profiles: string[]; expiresAt?: string; createdAt: string };
const url = (s: string) => `/v1/admin/users/${encodeURIComponent(s)}`;
const keyUrl = (id: string) => `/v1/admin/keys/${encodeURIComponent(id)}`;
const SELF = "본인 계정은 바꿀 수 없습니다";

export function Users({ me }: { me: { subject: string } }) {
  const [list, setList] = useState<U[]>([]);
  const [keys, setKeys] = useState<K[]>([]);
  const [known, setKnown] = useState<string[] | null>(null); // null: loading or failed, so no "unknown profile" badges
  const [knownErr, setKnownErr] = useState("");
  const [defaultPw, setDefaultPw] = useState(false);
  const [err, setErr] = useState("");
  const [confirm, setConfirm] = useState("");
  const [ask, setAsk] = useState(""); // "admin:<subject>" or "disable:<subject>": waiting for the inline confirm
  const [open, setOpen] = useState("");
  const [keyConfirm, setKeyConfirm] = useState(""); // a key id, or "all:<subject>"
  const [q, setQ] = useState("");
  const [edit, setEdit] = useState<{ subject: string; profiles: string[] } | null>(null);
  const [pw, setPw] = useState<{ subject: string; text: string } | null>(null);
  const [nu, setNu] = useState({ subject: "", profiles: [] as string[] });
  // Resolves after every load finished; the load error (if any) is set once, here.
  const reload = useCallback(() => Promise.all([
    api<U[]>("/v1/admin/users").then((l) => { setList(l); return ""; }, errText),
    api<K[]>("/v1/admin/keys").then((k) => { setKeys(k); return ""; }, errText),
    api<{ defaultAdminPassword: boolean }>("/v1/admin/warnings").then((w) => setDefaultPw(w.defaultAdminPassword), () => {}),
  ]).then(([a, b]) => setErr(a || b)), []);
  useEffect(() => { reload(); }, [reload]);
  useEffect(() => { api<{ name: string }[]>("/v1/admin/profiles").then((l) => setKnown(l.map((p) => p.name)), (e) => setKnownErr(errText(e))); }, []);
  const run = async (f: () => Promise<unknown>) => { let m = ""; try { await f(); } catch (e) { m = errText(e); } await reload(); if (m) setErr(m); };
  const patch = (u: U, body: object) => run(() => api(url(u.subject), { method: "PUT", body }));
  const keysOf = (s: string) => keys.filter((k) => k.subject === s);
  const unknownOf = (p: string[]) => known ? p.filter((n) => !known.includes(n)) : [];
  const shown = list.filter((u) => u.subject.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <>
      <PageHeader title="사용자" />
      {defaultPw && <p role="alert" className="alert">기본 관리자 비밀번호(pass00)를 아직 쓰고 있습니다. admin 행의 비밀번호를 바꾸세요.</p>}
      {err && <p role="alert" className="alert">{err}</p>}
      {knownErr && <p role="alert" className="alert">프로파일 목록: {knownErr}</p>}
      <form className="card" aria-label="사용자 미리 등록" onSubmit={(e) => { e.preventDefault();
        if (list.some((u) => u.subject === nu.subject)) { setErr("이미 등록된 사용자입니다 — 표에서 고치세요"); return; }
        run(async () => { await api(url(nu.subject), { method: "PUT", body: { profiles: nu.profiles } }); setNu({ subject: "", profiles: [] }); }); }}>
        <h3>사용자 미리 등록</h3>
        <div className="form-row">
          <input required aria-label="사번" placeholder="사번 (미리 등록)" value={nu.subject} onChange={(e) => setNu({ ...nu, subject: e.target.value })} />
          <ProfilePicker known={known} value={nu.profiles} onChange={(profiles) => setNu({ ...nu, profiles })} />
          <button className="primary">미리 등록</button>
        </div>
      </form>
      <input type="search" aria-label="검색" placeholder="검색 (사번)" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="table-wrap">
        <table className="data">
          <thead><tr><th>사번</th><th>관리자</th><th>프로파일</th><th>채팅</th><th>기준 세션 쓰기</th><th>정지</th><th>비밀번호</th><th>키</th><th>마지막 로그인</th><th><span className="sr-only">작업</span></th></tr></thead>
          <tbody>{shown.map((u) => {
            const self = u.subject === me.subject, uk = keysOf(u.subject);
            const profiles = Array.isArray(u.profiles) ? u.profiles : [];
            return (
            <Fragment key={u.subject}>
            <tr>
              <td className="nowrap">{u.subject}{u.fixedAdmin && <> <span className="badge accent">고정 관리자</span></>}</td>
              <td><input type="checkbox" aria-label={`${u.subject} 관리자`} title={self ? SELF : undefined} checked={u.admin} disabled={u.fixedAdmin || self} onChange={(e) => e.target.checked ? setAsk(`admin:${u.subject}`) : patch(u, { admin: false })} />
                {ask === `admin:${u.subject}` && <Confirm text={`${u.subject}에게 관리자 권한을 줄까요? 모든 프로파일·사용자·키를 관리할 수 있게 됩니다.`} yes={() => { setAsk(""); patch(u, { admin: true }); }} no={() => setAsk("")} />}</td>
              <td>{edit?.subject === u.subject
                ? <span className="cell"><ProfilePicker known={known} value={edit.profiles} onChange={(p) => setEdit({ subject: u.subject, profiles: p })} />
                  <button className="primary sm" onClick={() => run(async () => { await api(url(u.subject), { method: "PUT", body: { profiles: edit.profiles } }); setEdit(null); })}>저장</button><button className="sm" onClick={() => setEdit(null)}>취소</button></span>
                : <span className="cell">{profiles.length ? profiles.map((n) => <span key={n}>{n}{unknownOf(profiles).includes(n) && <> <span className="badge err">없는 프로파일</span></>}</span>) : <span className="muted">없음</span>} <button className="ghost sm" onClick={() => setEdit({ subject: u.subject, profiles })}>고치기</button></span>}</td>
              <td><input type="checkbox" aria-label={`${u.subject} 채팅`} title={u.admin || u.fixedAdmin ? "관리자는 항상 채팅 가능" : undefined} checked={u.admin || u.fixedAdmin || u.chat !== false} disabled={u.admin || u.fixedAdmin} onChange={(e) => patch(u, { chat: e.target.checked })} /></td>
              <td><input type="checkbox" aria-label={`${u.subject} 기준 세션 쓰기`} checked={u.canWriteBaseSession} disabled={u.fixedAdmin} onChange={(e) => patch(u, { canWriteBaseSession: e.target.checked })} /></td>
              <td><input type="checkbox" aria-label={`${u.subject} 정지`} title={self ? SELF : undefined} checked={u.disabled} disabled={u.fixedAdmin || self} onChange={(e) => e.target.checked ? setAsk(`disable:${u.subject}`) : patch(u, { disabled: false })} />
                {ask === `disable:${u.subject}` && <Confirm text={`${u.subject}을(를) 정지할까요? 로그인과 이 사용자의 키가 바로 막힙니다.`} yes={() => { setAsk(""); patch(u, { disabled: true }); }} no={() => setAsk("")} />}</td>
              <td>{pw?.subject === u.subject
                ? <form className="cell" onSubmit={(e) => { e.preventDefault(); run(async () => { await api(`${url(u.subject)}/password`, { method: "PUT", body: { password: pw.text } }); setPw(null); }); }}>
                  <input type="password" autoComplete="new-password" aria-label={`${u.subject} 새 비밀번호`} placeholder="6자 이상" minLength={6} value={pw.text} onChange={(e) => setPw({ subject: u.subject, text: e.target.value })} />
                  <button className="primary sm" disabled={pw.text.length < 6}>저장</button><button type="button" className="sm" onClick={() => setPw(null)}>취소</button></form>
                : <span className="cell">{u.hasPassword ? "설정됨" : <span className="muted">없음</span>} <button className="ghost sm" onClick={() => setPw({ subject: u.subject, text: "" })}>{u.hasPassword ? "바꾸기" : "설정"}</button></span>}</td>
              <td className="nowrap">{uk.length
                ? <button className="ghost sm" aria-expanded={open === u.subject} aria-label={`${u.subject} 키 ${uk.length}개`} onClick={() => setOpen(open === u.subject ? "" : u.subject)}>키 {uk.length}</button>
                : <span className="muted">키 0</span>}</td>
              <td className="nowrap" title={u.lastLoginAt}>{fmt(u.lastLoginAt)}</td>
              <td>{confirm === u.subject
                ? <span className="confirm">삭제할까요? <span className="warn">{uk.length ? `이 사용자의 키 ${uk.length}개는 남습니다 — ` : ""}삭제는 차단이 아닙니다(남은 키로 계속 쓰고 다시 로그인함). 막으려면 정지하고 키를 폐기하세요. 키 폐기만으로는 이미 로그인한 화면이 끊기지 않고, 정지는 바로 끊습니다.</span> <button className="danger sm" onClick={() => run(async () => { await api(url(u.subject), { method: "DELETE" }); setConfirm(""); })}>예</button><button className="sm" onClick={() => setConfirm("")}>아니오</button></span>
                : <button className="danger sm" disabled={self} title={self ? SELF : undefined} onClick={() => setConfirm(u.subject)}>삭제</button>}</td>
            </tr>
            {open === u.subject && uk.length > 0 && <tr><td colSpan={10}>
              <table className="data">
                <thead><tr><th>ID</th><th>프로파일</th><th>만료</th><th>발급일</th><th><span className="sr-only">작업</span></th></tr></thead>
                <tbody>{uk.map((k) => <tr key={k.id}>
                  <td className="mono">{k.id}</td><td>{k.profiles.join(", ")}</td>
                  <td className="nowrap" title={k.expiresAt}>{fmt(k.expiresAt)}{expired(k.expiresAt) && <> <span className="badge err">만료</span></>}</td>
                  <td className="nowrap" title={k.createdAt}>{fmt(k.createdAt)}</td>
                  <td className="nowrap">{keyConfirm === k.id
                    ? <span className="confirm">폐기할까요? <button className="danger sm" onClick={() => run(async () => { await api(keyUrl(k.id), { method: "DELETE" }); setKeyConfirm(""); })}>예</button><button className="sm" onClick={() => setKeyConfirm("")}>아니오</button></span>
                    : <button className="danger sm" onClick={() => setKeyConfirm(k.id)}>폐기</button>}</td>
                </tr>)}</tbody>
              </table>
              {!u.fixedAdmin && !self && (keyConfirm === `all:${u.subject}`
                ? <span className="confirm">{u.subject}을(를) 정지하고 키 {uk.length}개를 모두 폐기할까요? <button className="danger sm" onClick={() => run(async () => {
                    try {
                      await api(url(u.subject), { method: "PUT", body: { disabled: true } });
                      for (const k of uk) await api(keyUrl(k.id), { method: "DELETE" });
                    } finally { setKeyConfirm(""); }
                  })}>예</button><button className="sm" onClick={() => setKeyConfirm("")}>아니오</button></span>
                : <button className="danger" onClick={() => setKeyConfirm(`all:${u.subject}`)}>정지하고 키 모두 폐기</button>)}
            </td></tr>}
            </Fragment>);
          })}
            {!shown.length && <tr><td colSpan={10} className="none">{list.length ? "검색 결과가 없습니다" : "등록된 사용자가 없습니다"}</td></tr>}</tbody>
        </table>
      </div>
    </>
  );
}
