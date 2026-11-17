import { useCallback, useEffect, useState } from "react";
import { api, errText } from "../api.ts";

type U = { subject: string; admin: boolean; profiles: string[]; canWriteBaseSession: boolean; disabled: boolean; createdAt: string; lastLoginAt?: string; fixedAdmin: boolean };
const split = (s: string) => [...new Set(s.split(",").map((x) => x.trim()).filter(Boolean))];
const url = (s: string) => `/v1/admin/users/${encodeURIComponent(s)}`;

export function Users() {
  const [list, setList] = useState<U[]>([]);
  const [err, setErr] = useState("");
  const [confirm, setConfirm] = useState("");
  const [edit, setEdit] = useState<{ subject: string; text: string } | null>(null);
  const [nu, setNu] = useState({ subject: "", profiles: "" });
  const reload = useCallback(() => { api<U[]>("/v1/admin/users").then((l) => { setList(l); setErr(""); }, (e) => setErr(errText(e))); }, []);
  useEffect(reload, [reload]);
  const run = async (f: () => Promise<unknown>) => { try { await f(); setErr(""); reload(); } catch (e) { setErr(errText(e)); } };
  const patch = (u: U, body: object) => run(() => api(url(u.subject), { method: "PUT", body }));
  return (
    <div>
      <h3>사용자</h3>
      {err && <p role="alert" className="err">{err}</p>}
      <table>
        <thead><tr><th>사번</th><th>관리자</th><th>프로파일</th><th>기준 세션 쓰기</th><th>정지</th><th>마지막 로그인</th><th /></tr></thead>
        <tbody>{list.map((u) => (
          <tr key={u.subject}>
            <td>{u.subject}</td>
            <td><input type="checkbox" aria-label={`${u.subject} 관리자`} checked={u.admin} disabled={u.fixedAdmin} onChange={(e) => patch(u, { admin: e.target.checked })} /></td>
            <td>{edit?.subject === u.subject
              ? <><input aria-label="프로파일 목록" value={edit.text} onChange={(e) => setEdit({ subject: u.subject, text: e.target.value })} />
                <button onClick={() => run(async () => { await api(url(u.subject), { method: "PUT", body: { profiles: split(edit.text) } }); setEdit(null); })}>저장</button><button onClick={() => setEdit(null)}>취소</button></>
              : <>{(Array.isArray(u.profiles) ? u.profiles : []).join(", ") || <span className="muted">없음</span>} <button onClick={() => setEdit({ subject: u.subject, text: (Array.isArray(u.profiles) ? u.profiles : []).join(", ") })}>고치기</button></>}</td>
            <td><input type="checkbox" aria-label={`${u.subject} 기준 세션 쓰기`} checked={u.canWriteBaseSession} disabled={u.fixedAdmin} onChange={(e) => patch(u, { canWriteBaseSession: e.target.checked })} /></td>
            <td><input type="checkbox" aria-label={`${u.subject} 정지`} checked={u.disabled} disabled={u.fixedAdmin} onChange={(e) => patch(u, { disabled: e.target.checked })} /></td>
            <td>{u.lastLoginAt ?? "-"}</td>
            <td>{confirm === u.subject
              ? <>삭제할까요? <span className="muted">삭제는 차단이 아닙니다(남은 키로 계속 쓰고 다시 로그인함). 막으려면 정지하고 키를 폐기하세요. 키 폐기만으로는 이미 로그인한 화면이 끊기지 않고, 정지는 바로 끊습니다.</span> <button onClick={() => run(async () => { await api(url(u.subject), { method: "DELETE" }); setConfirm(""); })}>예</button><button onClick={() => setConfirm("")}>아니오</button></>
              : <button onClick={() => setConfirm(u.subject)}>삭제</button>}</td>
          </tr>))}</tbody>
      </table>
      <form className="row" onSubmit={(e) => { e.preventDefault();
        if (list.some((u) => u.subject === nu.subject)) { setErr("이미 등록된 사용자입니다 — 표에서 고치세요"); return; }
        run(async () => { await api(url(nu.subject), { method: "PUT", body: { profiles: split(nu.profiles) } }); setNu({ subject: "", profiles: "" }); }); }}>
        <input required placeholder="사번 (미리 등록)" value={nu.subject} onChange={(e) => setNu({ ...nu, subject: e.target.value })} />
        <input placeholder="프로파일 (쉼표 구분)" value={nu.profiles} onChange={(e) => setNu({ ...nu, profiles: e.target.value })} />
        <button>미리 등록</button>
      </form>
    </div>
  );
}
