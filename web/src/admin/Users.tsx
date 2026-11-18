import { useCallback, useEffect, useState } from "react";
import { api, errText } from "../api.ts";

type U = { subject: string; admin: boolean; profiles: string[]; canWriteBaseSession: boolean; disabled: boolean; chat?: boolean; createdAt: string; lastLoginAt?: string; fixedAdmin: boolean; hasPassword: boolean };
const split = (s: string) => [...new Set(s.split(",").map((x) => x.trim()).filter(Boolean))];
const url = (s: string) => `/v1/admin/users/${encodeURIComponent(s)}`;

export function Users() {
  const [list, setList] = useState<U[]>([]);
  const [err, setErr] = useState("");
  const [confirm, setConfirm] = useState("");
  const [edit, setEdit] = useState<{ subject: string; text: string } | null>(null);
  const [pw, setPw] = useState<{ subject: string; text: string } | null>(null);
  const [nu, setNu] = useState({ subject: "", profiles: "" });
  const reload = useCallback(() => { api<U[]>("/v1/admin/users").then((l) => { setList(l); setErr(""); }, (e) => setErr(errText(e))); }, []);
  useEffect(reload, [reload]);
  const run = async (f: () => Promise<unknown>) => { try { await f(); setErr(""); reload(); } catch (e) { setErr(errText(e)); } };
  const patch = (u: U, body: object) => run(() => api(url(u.subject), { method: "PUT", body }));
  return (
    <>
      <h2>사용자</h2>
      {err && <p role="alert" className="alert">{err}</p>}
      <form className="card form-row" aria-label="사용자 미리 등록" onSubmit={(e) => { e.preventDefault();
        if (list.some((u) => u.subject === nu.subject)) { setErr("이미 등록된 사용자입니다 — 표에서 고치세요"); return; }
        run(async () => { await api(url(nu.subject), { method: "PUT", body: { profiles: split(nu.profiles) } }); setNu({ subject: "", profiles: "" }); }); }}>
        <input required aria-label="사번" placeholder="사번 (미리 등록)" value={nu.subject} onChange={(e) => setNu({ ...nu, subject: e.target.value })} />
        <input aria-label="프로파일 (쉼표 구분)" placeholder="프로파일 (쉼표 구분)" value={nu.profiles} onChange={(e) => setNu({ ...nu, profiles: e.target.value })} />
        <button className="primary">미리 등록</button>
      </form>
      <div className="table-wrap">
        <table className="data">
          <thead><tr><th>사번</th><th>관리자</th><th>프로파일</th><th>채팅</th><th>기준 세션 쓰기</th><th>정지</th><th>비밀번호</th><th>마지막 로그인</th><th><span className="sr-only">작업</span></th></tr></thead>
          <tbody>{list.map((u) => (
            <tr key={u.subject}>
              <td className="nowrap">{u.subject}{u.fixedAdmin && <> <span className="badge accent">고정 관리자</span></>}</td>
              <td><input type="checkbox" aria-label={`${u.subject} 관리자`} checked={u.admin} disabled={u.fixedAdmin} onChange={(e) => patch(u, { admin: e.target.checked })} /></td>
              <td>{edit?.subject === u.subject
                ? <span className="cell"><input aria-label="프로파일 목록" value={edit.text} onChange={(e) => setEdit({ subject: u.subject, text: e.target.value })} />
                  <button className="primary sm" onClick={() => run(async () => { await api(url(u.subject), { method: "PUT", body: { profiles: split(edit.text) } }); setEdit(null); })}>저장</button><button className="sm" onClick={() => setEdit(null)}>취소</button></span>
                : <span className="cell">{(Array.isArray(u.profiles) ? u.profiles : []).join(", ") || <span className="muted">없음</span>} <button className="ghost sm" onClick={() => setEdit({ subject: u.subject, text: (Array.isArray(u.profiles) ? u.profiles : []).join(", ") })}>고치기</button></span>}</td>
              <td><input type="checkbox" aria-label={`${u.subject} 채팅`} title={u.admin || u.fixedAdmin ? "관리자는 항상 채팅 가능" : undefined} checked={u.admin || u.fixedAdmin || u.chat !== false} disabled={u.admin || u.fixedAdmin} onChange={(e) => patch(u, { chat: e.target.checked })} /></td>
              <td><input type="checkbox" aria-label={`${u.subject} 기준 세션 쓰기`} checked={u.canWriteBaseSession} disabled={u.fixedAdmin} onChange={(e) => patch(u, { canWriteBaseSession: e.target.checked })} /></td>
              <td><input type="checkbox" aria-label={`${u.subject} 정지`} checked={u.disabled} disabled={u.fixedAdmin} onChange={(e) => patch(u, { disabled: e.target.checked })} /></td>
              <td>{pw?.subject === u.subject
                ? <form className="cell" onSubmit={(e) => { e.preventDefault(); run(async () => { await api(`${url(u.subject)}/password`, { method: "PUT", body: { password: pw.text } }); setPw(null); }); }}>
                  <input type="password" autoComplete="new-password" aria-label={`${u.subject} 새 비밀번호`} placeholder="6자 이상" minLength={6} value={pw.text} onChange={(e) => setPw({ subject: u.subject, text: e.target.value })} />
                  <button className="primary sm" disabled={pw.text.length < 6}>저장</button><button type="button" className="sm" onClick={() => setPw(null)}>취소</button></form>
                : <span className="cell">{u.hasPassword ? "설정됨" : <span className="muted">없음</span>} <button className="ghost sm" onClick={() => setPw({ subject: u.subject, text: "" })}>{u.hasPassword ? "바꾸기" : "설정"}</button></span>}</td>
              <td className="nowrap">{u.lastLoginAt ?? "-"}</td>
              <td>{confirm === u.subject
                ? <span className="confirm">삭제할까요? <span className="warn">삭제는 차단이 아닙니다(남은 키로 계속 쓰고 다시 로그인함). 막으려면 정지하고 키를 폐기하세요. 키 폐기만으로는 이미 로그인한 화면이 끊기지 않고, 정지는 바로 끊습니다.</span> <button className="danger sm" onClick={() => run(async () => { await api(url(u.subject), { method: "DELETE" }); setConfirm(""); })}>예</button><button className="sm" onClick={() => setConfirm("")}>아니오</button></span>
                : <button className="danger sm" onClick={() => setConfirm(u.subject)}>삭제</button>}</td>
            </tr>))}
            {!list.length && <tr><td colSpan={9} className="none">등록된 사용자가 없습니다</td></tr>}</tbody>
        </table>
      </div>
    </>
  );
}
