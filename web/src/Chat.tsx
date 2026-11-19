import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Md } from "./md.ts";
import { api, errText, sendStream, unauthorized } from "./api.ts";
import { sendsOnKey, slashMatches } from "./composer.ts";
import type { Cmd } from "./composer.ts";
import { SlashMenu, SLASH_ID } from "./SlashMenu.tsx";
import { attachNote, toChat } from "./history.ts";
import { AttachButton, AttachChips } from "./Attach.tsx";
import type { Line } from "./history.ts";
import { Icon } from "./icons.tsx";
import { chatErr } from "./chat-error.ts";
import type { ChatErr } from "./chat-error.ts";
import { toMarkdown, exportName } from "./export.ts";
import { CopyBtn } from "./CopyBtn.tsx";
import { Feedback } from "./Feedback.tsx";
import { WikiDialog } from "./Wiki.tsx";
import type { SessionMeta } from "./Sessions.tsx";

type Ev = { type: "text"; delta: string } | { type: "tool_start"; name: string } | { type: "tool_end"; name: string; ok: boolean } | { type: "done"; text: string; contextPct?: number | null } | { type: "error"; message: string; status?: number };

// Marker lines written by history.ts; shown as small notes instead of assistant prose (true = failure).
const NOTES: Record<string, boolean> = { "(응답 실패)": true, "(중단됨)": false, "(이전 대화 요약됨)": false };
const toolState = (t: string) => (t.endsWith(" ...") ? ["run", "실행 중"] : t.endsWith(" 완료") ? ["ok", "완료"] : t.endsWith(" 실패") ? ["fail", "실패"] : ["", ""]);

export function Chat({ session, models, onMeta }: { session: SessionMeta; models: string[]; onMeta: (m: SessionMeta) => void }) {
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
  const [cmds, setCmds] = useState<Cmd[]>([]); // "/" menu; a failed lookup just leaves it empty
  useEffect(() => { let live = true; api<Cmd[]>(`/v1/profiles/${encodeURIComponent(session.profile)}/commands`).then((c) => live && setCmds(c), () => {}); return () => { live = false; }; }, [session.profile]);
  const [act, setAct] = useState(0), [shut, setShut] = useState(""); // active option; the input Esc closed the menu for
  const sm = shut === input ? [] : slashMatches(input, cmds);
  const pick = (c: Cmd) => { setInput(`/${c.name} `); setAct(0); box.current?.focus(); };
  const [err, setErr] = useState("");
  const [fix, setFix] = useState<ChatErr["action"]>(null);
  const [files, setFiles] = useState<string[]>([]), [uploading, setUploading] = useState(0); // uploaded names for the next message
  const lastMsg = useRef({ message: "", files: [] as string[] });
  const fail = (e: { status?: number; message?: string }) => { const c = chatErr(e); setErr(c.text); setFix(c.action); };
  const [gen, setGen] = useState(0); // bump to reload the history
  const bottom = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const wasBusy = useRef(false);
  const [wiki, setWiki] = useState(false);
  const wikiBtn = useRef<HTMLButtonElement>(null);
  useEffect(() => setWiki(false), [base]); // another session: close the viewer
  useEffect(() => {
    let live = true;
    setLines([]); setErr(""); setFix(null); setBusy(false);
    api<unknown[] | { messages: unknown[] }>(`${base}/messages`).then((h) => live && setLines(toChat(Array.isArray(h) ? h : h.messages)), (e) => live && setErr(errText(e)));
    return () => { live = false; };
  }, [base, gen]);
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
    else if (e.type === "error") { if (e.status === 401) unauthorized(); fail(e); };
  };
  const send = async (again?: { message: string; files: string[] }) => {
    const message = again?.message ?? input.trim(), att = again?.files ?? files;
    if (!message || busy || switching || uploading) return;
    lastMsg.current = { message, files: att };
    setErr(""); setFix(null); setBusy(true);
    // a retry keeps the user line already shown; the line matches what history.ts shows after a reload
    if (again === undefined) { setInput(""); setFiles([]); setLines((l) => [...l, { role: "user", text: message + (att.length ? attachNote(att) : "") }]); }
    try { await sendStream(`${base}/messages`, { message, ...(att.length ? { files: att } : {}) }, onEvent); }
    catch (e) { fail(e as Error); }
    setBusy(false);
    // The server names an unnamed session after its first message: fetch it so the list and header show it.
    if (!session.name) {
      api<SessionMeta[]>(`/v1/sessions?profile=${encodeURIComponent(session.profile)}`)
        .then((l) => { const m = l.find((x) => x.id === session.id); if (m?.name) onMeta(m); }, () => {});
    }
  };
  const exportMd = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([toMarkdown(session, lines)], { type: "text/markdown;charset=utf-8" }));
    a.download = exportName(session); a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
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
    return <div key={i} className="msg assistant md"><span className="sr-only">에이전트:</span><Md text={l.text} /><CopyBtn text={l.text} /><Feedback base={base} question={lines.slice(0, i).reverse().find((x) => x.role === "user")?.text ?? ""} answer={l.text} /></div>;
  };
  const waiting = busy && lines[lines.length - 1]?.role !== "assistant";
  return (
    <section className="chat" aria-label="대화">
      <header className="chat-head">
        <h2>{session.name || session.lot || session.id}</h2>
        {session.lot && session.lot !== (session.name || session.lot) && <span className="badge">{session.lot}</span>}
        {typeof ctx === "number" && <span className={ctx >= 80 ? "badge err" : "badge"} title={ctx >= 80 ? "곧 이전 대화가 요약됩니다" : "모델 컨텍스트 창 사용량(Pi 추정)"}>컨텍스트 {ctx}%</span>}
        <button type="button" className="sm" disabled={busy} onClick={exportMd}>내보내기</button>
        {session.lot && <button type="button" className="sm wiki-btn" ref={wikiBtn} onClick={() => setWiki(true)}>위키</button>}
        {models.length > 1 && (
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
        {err && <p role="alert" className="alert">{err}{fix && <button type="button" className="sm" disabled={busy} onClick={() => (fix === "retry" ? void send(lastMsg.current) : setGen((n) => n + 1))}>{fix === "retry" ? "다시 시도" : "대화 다시 불러오기"}</button>}</p>}
        <AttachChips files={files} setFiles={setFiles} uploading={uploading} />
        <form className="composer" onSubmit={(e) => { e.preventDefault(); void send(); }}>
          {sm.length > 0 && <SlashMenu matches={sm} active={act} onPick={pick} />}
          <AttachButton base={base} files={files} setFiles={setFiles} setUploading={setUploading} disabled={busy} onError={(m) => { setErr(m); setFix(null); }} />
          <textarea ref={box} rows={1} aria-label="메시지" value={input} onChange={(e) => { setInput(e.target.value); setAct(0); }} placeholder="메시지 입력…" disabled={busy}
            role="combobox" aria-autocomplete="list" aria-haspopup="listbox" aria-controls={SLASH_ID} aria-expanded={sm.length > 0} aria-activedescendant={sm.length ? `${SLASH_ID}-${act}` : undefined}
            onKeyDown={(e) => { if (sm.length && !e.nativeEvent.isComposing && e.keyCode !== 229) {
              const k = e.key;
              if (k === "ArrowDown" || k === "ArrowUp") { e.preventDefault(); setAct((act + (k === "ArrowDown" ? 1 : sm.length - 1)) % sm.length); return; }
              if ((k === "Enter" && !e.shiftKey) || k === "Tab") { e.preventDefault(); pick(sm[act]!); return; }
              if (k === "Escape") { e.preventDefault(); setShut(input); return; }
            } if (sendsOnKey({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode })) { e.preventDefault(); void send(); } }} />
          {busy
            ? <button type="button" className="danger icon" title="중단" aria-label="중단" onClick={abort}><Icon name="stop" /></button>
            : <button type="submit" className="primary icon" title="전송" aria-label="전송" disabled={!input.trim() || switching || uploading > 0}><Icon name="send" /></button>}
        </form>
        <p className="hint">Enter 전송 · Shift+Enter 줄바꿈</p>
      </div>
    </section>
  );
}
