import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Md } from "./md.ts";
import { api, errText, sendStream, unauthorized } from "./api.ts";
import { sendsOnKey } from "./composer.ts";
import { toChat } from "./history.ts";
import type { Line } from "./history.ts";
import { Icon } from "./icons.tsx";
import { WikiDialog } from "./Wiki.tsx";
import type { SessionMeta } from "./Sessions.tsx";

type Ev = { type: "text"; delta: string } | { type: "tool_start"; name: string } | { type: "tool_end"; name: string; ok: boolean } | { type: "done"; text: string; contextPct?: number | null } | { type: "error"; message: string; status?: number };

// Marker lines written by history.ts; shown as small notes instead of assistant prose (true = failure).
const NOTES: Record<string, boolean> = { "(응답 실패)": true, "(중단됨)": false, "(이전 대화 요약됨)": false };
const toolState = (t: string) => (t.endsWith(" ...") ? ["run", "실행 중"] : t.endsWith(" 완료") ? ["ok", "완료"] : t.endsWith(" 실패") ? ["fail", "실패"] : ["", ""]);

export function Chat({ session, canSend, models, onMeta }: { session: SessionMeta; canSend: boolean; models: string[]; onMeta: (m: SessionMeta) => void }) {
  const base = `/v1/sessions/${session.profile}/${session.id}`;
  const [model, setModel] = useState(session.model ?? "");
  // A chosen model no longer in the profile shows the default (the server falls back the same way); recomputed when the list reloads.
  const shown = models.includes(model) ? model : models[0] ?? "";
  const [switching, setSwitching] = useState(false); // select and send stay locked until the PUT settles, so a send cannot overtake it
  const switchModel = async (m: string) => {
    const prev = model;
    setModel(m); setErr(""); setSwitching(true);
    try { onMeta(await api<SessionMeta>(`${base}/model`, { method: "PUT", body: { model: m } })); } catch (e) { setModel(prev); setErr(errText(e)); }
    setSwitching(false);
  };
  const [ctx, setCtx] = useState<number | null | undefined>(session.contextPct); // context window use after the last turn; null/undefined: hidden
  const [lines, setLines] = useState<Line[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const bottom = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const wasBusy = useRef(false);
  const [wiki, setWiki] = useState(false);
  const wikiBtn = useRef<HTMLButtonElement>(null);
  useEffect(() => setWiki(false), [base]); // another session: close the viewer
  useEffect(() => {
    let live = true;
    setLines([]); setErr(""); setBusy(false);
    api<unknown[] | { messages: unknown[] }>(`${base}/messages`).then((h) => live && setLines(toChat(Array.isArray(h) ? h : h.messages)), (e) => live && setErr(errText(e)));
    return () => { live = false; };
  }, [base]);
  useEffect(() => { bottom.current?.scrollIntoView?.({ block: "end" }); }, [lines, busy]);
  useLayoutEffect(() => { const t = box.current; if (t) { t.style.height = "auto"; t.style.height = `${t.scrollHeight}px`; } }, [input]);
  useEffect(() => { if (wasBusy.current && !busy) box.current?.focus(); wasBusy.current = busy; }, [busy]); // a disabled textarea loses focus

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
    else if (e.type === "done") {
      if (e.contextPct !== undefined) setCtx(e.contextPct);
      setLines((l) => (l[l.length - 1]?.role === "assistant" || !e.text ? l : [...l, { role: "assistant", text: e.text }]));
    }
    else if (e.type === "error") { if (e.status === 401) unauthorized(); setErr(e.status === 503 || e.status === 403 ? errText({ status: e.status }) : `${e.message}${e.status ? ` (${e.status})` : ""}`); };
  };
  const send = async () => {
    const message = input.trim();
    if (!message || busy || switching) return;
    setInput(""); setErr(""); setBusy(true);
    setLines((l) => [...l, { role: "user", text: message }]);
    try { await sendStream(`${base}/messages`, { message }, onEvent); }
    catch (e) { setErr(errText(e)); }
    setBusy(false);
    // The server names an unnamed session after its first message: fetch it so the list and header show it.
    if (!session.name && session.kind !== "base") {
      api<SessionMeta[]>(`/v1/sessions?profile=${encodeURIComponent(session.profile)}`)
        .then((l) => { const m = l.find((x) => x.id === session.id); if (m?.name) onMeta(m); }, () => {});
    }
  };
  const abort = () => api(`${base}/abort`, { method: "POST" }).catch((e) => setErr(errText(e)));
  const line = (l: Line, i: number) => {
    if (l.role === "tool") {
      const [cls, word] = toolState(l.text);
      return (
        <details key={i} className={`tool ${cls}`}>
          <summary><span className="dot" aria-hidden="true" />{l.text.split(" ")[0]}{word && <span>· {word}</span>}</summary>
          <pre>{l.text}</pre>
        </details>
      );
    }
    if (l.role === "user") return <div key={i} className="msg user"><span className="sr-only">사용자: </span>{l.text}</div>;
    if (Object.hasOwn(NOTES, l.text)) return <p key={i} className={NOTES[l.text] ? "msg note bad" : "msg note"}>{l.text.slice(1, -1)}</p>;
    return <div key={i} className="msg assistant md"><span className="sr-only">에이전트:</span><Md text={l.text} /></div>;
  };
  const waiting = busy && lines[lines.length - 1]?.role !== "assistant";
  return (
    <section className="chat" aria-label="대화">
      <header className="chat-head">
        <h2>{session.name || session.lot || session.id}</h2>
        {session.kind === "base" && <span className="badge accent">기준</span>}
        {session.kind === "copy" && <span className="badge">복사본</span>}
        {session.lot && session.lot !== (session.name || session.lot) && <span className="badge">{session.lot}</span>}
        {typeof ctx === "number" && <span className={ctx >= 80 ? "badge err" : "badge"} title={ctx >= 80 ? "곧 이전 대화가 요약됩니다" : "모델 컨텍스트 창 사용량(Pi 추정)"}>컨텍스트 {ctx}%</span>}
        {session.lot && <button type="button" className="sm wiki-btn" ref={wikiBtn} onClick={() => setWiki(true)}>위키</button>}
        {canSend && models.length > 1 && (
          <select className="model" aria-label="모델" title={shown} value={shown} disabled={busy || switching} onChange={(e) => void switchModel(e.target.value)}>
            {models.map((m) => <option key={m} value={m} title={m}>{m.slice(m.indexOf("/") + 1)}</option>)}
          </select>
        )}
      </header>
      {wiki && session.lot && <WikiDialog lot={session.lot} onClose={() => { setWiki(false); wikiBtn.current?.focus(); }} />}
      <div className="lines" aria-busy={busy}>
        <div className="thread">
          {lines.map(line)}
          {waiting && <div className="typing" role="status" aria-label="응답 생성 중"><span /><span /><span /></div>}
          <div ref={bottom} />
        </div>
      </div>
      <div className="chat-foot">
        {err && <p role="alert" className="alert">{err}</p>}
        {canSend
          ? <form className="composer" onSubmit={(e) => { e.preventDefault(); void send(); }}>
              <textarea ref={box} rows={1} aria-label="메시지" value={input} onChange={(e) => setInput(e.target.value)} placeholder="메시지 입력…" disabled={busy}
                onKeyDown={(e) => { if (sendsOnKey({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode })) { e.preventDefault(); void send(); } }} />
              {busy
                ? <button type="button" className="danger icon" title="중단" aria-label="중단" onClick={abort}><Icon name="stop" /></button>
                : <button type="submit" className="primary icon" title="전송" aria-label="전송" disabled={!input.trim() || switching}><Icon name="send" /></button>}
            </form>
          : <p className="readonly">기준 세션입니다. 세션 목록의 복사 버튼으로 사본을 만들어 사용하세요.</p>}
        {canSend && <p className="hint">Enter 전송 · Shift+Enter 줄바꿈</p>}
      </div>
    </section>
  );
}
