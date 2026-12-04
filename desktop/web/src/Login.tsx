import { useState } from "react";
import type { FormEvent } from "react";
import { api } from "./api.ts";
import { loginErrorText } from "./login-error.ts";
import { Orb } from "./Orb.tsx";
import { ThemeToggle } from "./ui.tsx";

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
      setErr(loginErrorText((x as { status?: number }).status, (x as Error).message, mode, location.origin));
    }
  };
  const switchTo = (m: "password" | "key") => { setMode(m); setErr(""); };
  return (
    <main className="login">
      <Orb />
      <form className="card" onSubmit={submit}>
        <ThemeToggle />
        {/* One logo per theme; CSS shows the one for the current theme */}
        <img className="logo dark" src="/brand/logo-dark.webp" alt="MAGENTA" width={1086} height={362} />
        <img className="logo light" src="/brand/logo-light.webp" alt="MAGENTA" width={1086} height={362} />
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
