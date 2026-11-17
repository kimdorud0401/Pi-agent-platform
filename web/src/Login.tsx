import { useState } from "react";
import type { FormEvent } from "react";
import { api } from "./api.ts";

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
    <form onSubmit={submit}>
      <h1>로그인</h1>
      <label>인증키 <input type="password" value={key} onChange={(e) => setKey(e.target.value)} autoFocus /></label>{" "}
      <button type="submit" disabled={!key}>로그인</button>
      {err && <p role="alert">{err}</p>}
    </form>
  );
}
