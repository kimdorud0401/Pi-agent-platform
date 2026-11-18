import { useState } from "react";
import type { FormEvent } from "react";
import { api } from "./api.ts";
import { Icon } from "./icons.tsx";

export function Login({ onDone }: { onDone: () => void }) {
  const [mode, setMode] = useState<"password" | "key">("password");
  const [id, setId] = useState("");
  const [pw, setPw] = useState("");
  const [key, setKey] = useState("");
  const [err, setErr] = useState("");
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr("");
    try {
      if (mode === "password") await api("/auth/password-login", { method: "POST", body: { id, password: pw } });
      else await api("/auth/key-login", { method: "POST", body: { key } });
      onDone();
    } catch (x) {
      const s = (x as { status?: number }).status;
      setErr(s === 401 ? (mode === "password" ? "아이디 또는 비밀번호가 틀립니다" : "인증키가 맞지 않습니다") : s === 403 ? "정지된 계정입니다" : s === 429 ? "시도가 너무 많습니다. 5분 뒤 다시 하세요" : (x as Error).message);
    }
  };
  const switchTo = (m: "password" | "key") => { setMode(m); setErr(""); };
  return (
    <main className="login">
      <form className="card" onSubmit={submit}>
        <span className="brand"><Icon name="logo" />Agent Chat</span>
        <h1>로그인</h1>
        {mode === "password" ? (
          <>
            <label className="field">아이디 <input autoComplete="username" value={id} onChange={(e) => setId(e.target.value)} autoFocus /></label>
            <label className="field">비밀번호 <input type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} /></label>
          </>
        ) : (
          <label className="field">인증키 <input type="password" autoComplete="current-password" value={key} onChange={(e) => setKey(e.target.value)} autoFocus /></label>
        )}
        {err && <p role="alert" className="alert">{err}</p>}
        <button type="submit" className="primary" disabled={mode === "password" ? !id || !pw : !key}>로그인</button>
        <button type="button" className="ghost sm" onClick={() => switchTo(mode === "password" ? "key" : "password")}>
          {mode === "password" ? "인증키로 로그인" : "아이디·비밀번호로 로그인"}
        </button>
      </form>
    </main>
  );
}
