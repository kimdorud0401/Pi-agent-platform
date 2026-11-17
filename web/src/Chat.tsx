import { useEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import { api, errText, sendStream, unauthorized } from "./api.ts";
import { toChat } from "./history.ts";
import type { Line } from "./history.ts";
import type { SessionMeta } from "./Sessions.tsx";

type Ev = { type: "text"; delta: string } | { type: "tool_start"; name: string } | { type: "tool_end"; name: string; ok: boolean } | { type: "done"; text: string } | { type: "error"; message: string; status?: number };

export function Chat({ session, canSend }: { session: SessionMeta; canSend: boolean }) {
  const base = `/v1/sessions/${session.profile}/${session.id}`;
  const [lines, setLines] = useState<Line[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const bottom = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    setLines([]); setErr(""); setBusy(false);
    api<unknown[] | { messages: unknown[] }>(`${base}/messages`).then((h) => live && setLines(toChat(Array.isArray(h) ? h : h.messages)), (e) => live && setErr(errText(e)));
    return () => { live = false; };
  }, [base]);
  useEffect(() => { bottom.current?.scrollIntoView?.({ block: "end" }); }, [lines]);

  const onEvent = (raw: unknown) => {
    const e = raw as Ev;
    if (e.type === "text") setLines((l) => {
      const last = l[l.length - 1];
      return last?.role === "assistant" ? [...l.slice(0, -1), { ...last, text: last.text + e.delta }] : [...l, { role: "assistant", text: e.delta }];
    });
    else if (e.type === "tool_start") setLines((l) => [...l, { role: "tool", text: `${e.name} ...` }]);
    else if (e.type === "tool_end") setLines((l) => {
      const i = l.map((x) => x.text).lastIndexOf(`${e.name} ...`);
      return i < 0 ? l : l.map((x, j) => (j === i ? { ...x, text: `${e.name} ${e.ok ? "완료" : "실패"}` } : x));
    });
    else if (e.type === "done") setLines((l) => (l[l.length - 1]?.role === "assistant" || !e.text ? l : [...l, { role: "assistant", text: e.text }]));
    else if (e.type === "error") { if (e.status === 401) unauthorized(); setErr(e.status === 503 || e.status === 403 ? errText({ status: e.status }) : `${e.message}${e.status ? ` (${e.status})` : ""}`); };
  };
  const send = async () => {
    const message = input.trim();
    if (!message || busy) return;
    setInput(""); setErr(""); setBusy(true);
    setLines((l) => [...l, { role: "user", text: message }]);
    try { await sendStream(`${base}/messages`, { message }, onEvent); }
    catch (e) { setErr(errText(e)); }
    setBusy(false);
  };
  const abort = () => api(`${base}/abort`, { method: "POST" }).catch((e) => setErr(errText(e)));
  return (
    <div className="chat">
      <header>세션: {session.name || session.lot || session.id}{session.kind === "base" ? " (기준)" : session.kind === "copy" ? " (복사본)" : ""}
        {busy && <button onClick={abort}>중단</button>}</header>
      <div className="lines">
        {lines.map((l, i) => l.role === "tool"
          ? <details key={i} className="tool"><summary>도구: {l.text.split(" ")[0]}</summary><pre>{l.text}</pre></details>
          : <div key={i} className={l.role}><b>{l.role === "user" ? "사용자" : "에이전트"}</b>{l.role === "user" ? <p>{l.text}</p> : <Markdown disallowedElements={["img"]} unwrapDisallowed>{l.text}</Markdown>}</div>)}
        <div ref={bottom} />
      </div>
      {err && <p role="alert" className="err">{err}</p>}
      {canSend
        ? <form onSubmit={(e) => { e.preventDefault(); void send(); }}>
            <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="메시지 입력…" disabled={busy} />
            <button type="submit" disabled={busy || !input.trim()}>전송</button>
          </form>
        : <p className="muted">기준 세션입니다. 복사(⧉)해서 사용하세요.</p>}
    </div>
  );
}
