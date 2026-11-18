import { useState } from "react";
import type { FormEvent } from "react";
import { api } from "./api.ts";
import { Icon } from "./icons.tsx";

export function Login({ onDone }: { onDone: () => void }) {
  const [key, setKey] = useState("");
  const [err, setErr] = useState("");
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr("");
    try { await api("/auth/key-login", { method: "POST", body: { key } }); onDone(); }
    catch (x) { setErr((x as Error).message); }
  };
  return (
    <main className="login">
      <form className="card" onSubmit={submit}>
        <span className="brand"><Icon name="logo" />Agent Chat</span>
        <h1>로그인</h1>
        <label className="field">인증키 <input type="password" autoComplete="current-password" value={key} onChange={(e) => setKey(e.target.value)} autoFocus /></label>
        {err && <p role="alert" className="alert">{err}</p>}
        <button type="submit" className="primary" disabled={!key}>로그인</button>
      </form>
    </main>
  );
}
