import { useState } from "react";
import { api, errText, unauthorized } from "../api.ts";

export function Password({ onClose }: { onClose: (done: boolean) => void }) {
  const [f, setF] = useState({ current: "", password: "", again: "" });
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (f.password.length < 6) { setErr("새 비밀번호는 6자 이상이어야 합니다"); return; }
    if (f.password !== f.again) { setErr("새 비밀번호 확인이 맞지 않습니다"); return; }
    setBusy(true); setErr("");
    try {
      await api("/auth/password", { method: "POST", body: { current: f.current, password: f.password }, noAuthRedirect: true });
      onClose(true);
    } catch (x) {
      const s = (x as { status?: number }).status;
      if (s === 401 && (x as Error).message !== "wrong password") { unauthorized(); return; } // session expired, not a wrong password
      setErr(s === 401 ? "현재 비밀번호가 틀립니다" : s === 429 ? "시도가 너무 많습니다. 5분 뒤 다시 하세요" : errText(x));
    } finally { setBusy(false); }
  };
  const field = (k: keyof typeof f, label: string, ac: string) => (
    <label className="field">{label}<input type="password" autoComplete={ac} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></label>
  );
  return (
    <form className="card editor pw" role="dialog" aria-label="비밀번호 변경" onSubmit={submit}>
      <h3>비밀번호 변경</h3>
      {field("current", "현재 비밀번호", "current-password")}
      {field("password", "새 비밀번호", "new-password")}
      {field("again", "새 비밀번호 확인", "new-password")}
      {err && <p role="alert" className="alert">{err}</p>}
      <div className="actions"><button type="button" onClick={() => onClose(false)}>취소</button><button className="primary" disabled={busy || !f.current || !f.password}>변경</button></div>
    </form>
  );
}
