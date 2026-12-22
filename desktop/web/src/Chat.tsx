import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Md } from "./md.ts";
import { api, attachStream, errText, history as readHistory, sendStream, sessionImageUrl, unauthorized } from "./api.ts";
import { follow, sleep } from "./reattach.ts";
import type { Phase } from "./reattach.ts";
import { sendsOnKey, slashMatches } from "./composer.ts";
import type { Cmd } from "./composer.ts";
import { SlashMenu, SLASH_ID } from "./SlashMenu.tsx";
import { attachNote, splitAttach, toChat, toolCmd } from "./history.ts";
import { MsgMeta } from "./MsgMeta.tsx";
import { answerAt } from "./feedback-reasons.ts";
import { AttachButton, AttachChips, useAttach } from "./Attach.tsx";
import { nearBottom } from "./scroll.ts";
import { loadDraft, saveDraft } from "./draft.ts";
import type { Line } from "./history.ts";
import { Icon } from "./icons.tsx";
import { chatErr } from "./chat-error.ts";
import type { ChatErr } from "./chat-error.ts";
import { afterFailure } from "./retry.ts";
import { toMarkdown, exportName, oneAtATime, withImages } from "./export.ts";
import { CopyBtn } from "./CopyBtn.tsx";
import { ConfirmCard } from "./ConfirmCard.tsx";
import { NO_ANSWER_HINT, TOOL, applyEvent, hasOpen, parseEvent, reconcile, settle, withOpen } from "./confirm-card.ts";
import { bridge } from "./bridge.ts";
import { Feedback } from "./Feedback.tsx";
import { WikiDialog } from "./Wiki.tsx";
import type { SessionMeta } from "./Sessions.tsx";
import { Tasks } from "./Tasks.tsx";
import { parentNote, turnLimit } from "./tasks.ts";
import { firstAction, firstInput, presend, sendLock } from "./first-send.ts";

type Ev = { type: "text"; delta: string } | { type: "tool_start"; name: string; args?: unknown } | { type: "tool_end"; name: string; ok: boolean; error?: string } | { type: "gap" } | { type: "card" } | { type: "done"; text: string; at?: number; contextPct?: number | null; usage?: { input: number; output: number } } | { type: "error"; message: string; status?: number };

// Marker lines written by history.ts; shown as small notes instead of assistant prose (true = failure).
const NOTES: Record<string, boolean> = { "(응답 실패)": true, "(중단됨)": false, "(이전 대화 요약됨)": false, "(앞부분이 생략되었습니다)": false };
type Seen = { users: number; last: string | undefined };
type Sent = Seen & { message: string; files: string[]; text: string };
const userStats = (l: Line[]): Seen => { const u = l.filter((x) => x.role === "user"); return { users: u.length, last: u[u.length - 1]?.text }; };
const toolState = (t: string) => (t.endsWith(" ...") ? ["run", "실행 중"] : t.endsWith(" 완료") ? ["ok", "완료"] : t.endsWith(" 실패") ? ["fail", "실패"] : ["", ""]);

// modelSlot: the top bar spot for the model select (the select and its locking stay here).
// onOpen: another session of the list (a delegated task, or the session that delegated this one); onListStale: the list of sessions lacks a new child.
export function Chat({ session, models, modelSlot, first, onFirstSent, onMeta, onOpen, onListStale }: { session: SessionMeta; models: string[]; modelSlot: HTMLElement | null; first?: string; onFirstSent: () => void; onMeta: (m: SessionMeta) => void; onOpen: (s: SessionMeta) => void; onListStale: () => void }) {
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
  const draftKey = `${session.profile}/${session.id}`;
  const [input, setInput] = useState(() => firstInput(loadDraft(draftKey), first)); // a message from the empty chat shows (and is kept as this session's draft) until it is really sent
  const inputNow = useRef(input); inputNow.current = input; // the input as rendered, for the async first send (a closure would hold the old text)
  const lock = useRef(sendLock());
  const gate = useRef(presend()); // a stop before the POST went out cancels the send here
  useEffect(() => saveDraft(draftKey, input), [draftKey, input]); // also covers the clear on send and slash picks
  const [busy, setBusy] = useState(false);
  const [cmds, setCmds] = useState<Cmd[]>([]); // "/" menu; a failed lookup just leaves it empty
  useEffect(() => { let live = true; api<Cmd[]>(`/v1/profiles/${encodeURIComponent(session.profile)}/commands`).then((c) => live && setCmds(c), () => {}); return () => { live = false; }; }, [session.profile]);
  const [free, setFree] = useState(false); // the profile runs unconfined on the server; a failed lookup shows no mark
  const [orch, setOrch] = useState(false); // this session may hand tasks out (the server allows it and the profile asks for it); a failed lookup: no
  const orchNow = useRef(false), orchRead = useRef<Promise<unknown>>(Promise.resolve()); // a send waits for the lookup, so the first message already gets its turn limit
  useEffect(() => {
    let live = true; setFree(false); setOrch(false); orchNow.current = false;
    orchRead.current = api<{ free?: boolean; orchestrate?: boolean }>(`/v1/extra-paths?profile=${encodeURIComponent(session.profile)}`).then((x) => { orchNow.current = x.orchestrate === true; if (live) { setFree(x.free === true); setOrch(x.orchestrate === true); } }, () => {});
    return () => { live = false; };
  }, [session.profile]);
  const [parent, setParent] = useState<SessionMeta | undefined>(); // the session that handed this one its task, when the list has it
  useEffect(() => {
    let live = true; setParent(undefined);
    if (session.parent) api<SessionMeta[]>(`/v1/sessions?profile=${encodeURIComponent(session.profile)}`).then((l) => live && setParent(l.find((x) => x.id === session.parent)), () => {});
    return () => { live = false; };
  }, [session.profile, session.parent]);
  const openSession = (id: string) => api<SessionMeta[]>(`/v1/sessions?profile=${encodeURIComponent(session.profile)}`).then((l) => { const m = l.find((x) => x.id === id); if (m) onOpen(m); else setErr("세션을 찾을 수 없습니다"); }, (e) => setErr(errText(e)));
  const [act, setAct] = useState(0), [shut, setShut] = useState(""); // active option; the input Esc closed the menu for
  const sm = shut === input ? [] : slashMatches(input, cmds);
  const pick = (c: Cmd) => { setInput(`/${c.name} `); setAct(0); box.current?.focus(); };
  const [err, setErr] = useState("");
  const [fix, setFix] = useState<"retry" | "reload" | null>(null); // retry: check, then resend if it surely did not arrive; reload: load the history again
  const [files, setFiles] = useState<string[]>([]), [uploading, setUploading] = useState(0); // uploaded names for the next message
  const [remote, setRemote] = useState(false); // a turn runs on the server that this page does not stream (reload, other tab, lost connection)
  const [phase, setPhase] = useState<Phase>("poll"); // while a running turn is followed: wait (no event yet), stream, poll (no stream: waiting for it to end)
  const locked = busy || remote;
  const firstMsg = useRef(first); // the empty chat made this session for this message: sent once, after the first history read
  const gone = useRef(new AbortController()); // aborted when this screen is left: the POST connection of a turn it sent is dropped (the turn runs on), so left sessions pile up no connections
  useEffect(() => { gone.current = new AbortController(); return () => gone.current.abort(); }, []);
  const pending = useRef<Sent | null>(null); // a send whose outcome is not known yet
  const known = useRef<Seen>({ users: 0, last: undefined }); // the server's user lines as last seen: the baseline a failed send is judged by
  const unsynced = useRef(true); // the server's history was not read since mount or since a failed send: a send reads it first (the baseline)
  const resendOk = useRef(false); // the next check may resend: the button only, never the automatic check
  const failed = useRef<ChatErr | null>(null);
  const lastSent = useRef<{ message: string; files: string[] } | null>(null); // the last send that succeeded on this screen (B2: files come back only for the same message)
  const fail = (e: { status?: number; message?: string }) => { const c = chatErr(e); setErr(c.text); setFix(null); failed.current = c; };
  const [gen, setGen] = useState(0); // bump to reload the history
  const recover = (mayResend: boolean) => { resendOk.current = mayResend; setGen((n) => n + 1); }; // the load effect checks status and history
  const box = useRef<HTMLTextAreaElement>(null);
  const wasBusy = useRef(false);
  const [wiki, setWiki] = useState(false);
  const wikiBtn = useRef<HTMLButtonElement>(null);
  useEffect(() => setWiki(false), [base]); // another session: close the viewer
  const loadHistory = async () => toChat(await readHistory(base));
  // The server's history is the truth. A pending failed send is judged against it (retry.ts) and resent only after the button.
  const synced = (server: Line[]) => {
    const p = pending.current, again = resendOk.current;
    pending.current = null; resendOk.current = false; unsynced.current = false;
    known.current = userStats(server);
    const v = p ? afterFailure(server, p.text, p.users, p.last) : "delivered";
    if (p && v === "resend") {
      setLines([...server, { role: "user", text: p.text }]);
      // shortcut: a send from another tab between this history read and the resend is not seen (no idempotency key); add one if double runs show up.
      if (again) void send(p);
      else { pending.current = { ...p, ...known.current }; setErr("메시지가 전달되지 않았습니다"); setFix("retry"); }
      return;
    }
    setLines(server);
    if (p && v === "unsure") { setInput(p.message); setFiles(p.files); setErr("전송 여부를 확인할 수 없습니다. 대화를 확인한 뒤 필요하면 다시 보내세요"); }
    else if (p && server[server.length - 1]?.role !== "user") setErr(""); // a question left without an answer keeps the error
  };
  // A status read: running, and the turn's one waiting card (the stream sends the same open event again: same id, nothing changes). Any
  // other open card was closed elsewhere and goes (the record draws it later); a card already shown keeps its draft.
  const seeCard = (st: { running?: boolean; card?: unknown }): boolean => {
    if (st.running === true) { const e = parseEvent(st.card); setLines((l) => reconcile(l, e)); }
    return st.running === true;
  };
  useEffect(() => {
    let live = true, t: ReturnType<typeof setTimeout> | undefined;
    const ac = new AbortController(); // ends the attach stream and its waits on unmount and on another session
    setFix(null); setBusy(false);
    if (!pending.current) setErr(""); // a failed send keeps its message while it is checked
    // A running turn is followed (reattach.ts): its stream and the history read without waiting. Status failures: 3 in a row end it.
    const running = async (): Promise<boolean> => {
      for (let fails = 0;; fails++) {
        try { return seeCard(await api<{ running?: boolean; card?: unknown }>(base)); }
        catch (e) { if (fails >= 2 || ac.signal.aborted) throw e; await sleep(3000, ac.signal); if (ac.signal.aborted) throw e; }
      }
    };
    const attached = async (): Promise<boolean> => { // true: followed to the end and the record is shown
      let ok = true;
      try {
        await follow({
          attach: (on, signal) => attachStream(`${base}/stream`, on, signal),
          history: async (signal, wait) => toChat(await readHistory(base, { live: !wait, signal })),
          running,
          event: (e) => { if (live) onEvent(e); },
          show: (l) => { if (live) setLines((x) => withOpen(x, l)); }, // the card waiting in this turn stays
          finish: (l) => { if (live) synced(l); },
          phase: (p) => { if (live) setPhase(p); },
          sleep,
        }, ac.signal);
        if (live) named();
      } catch (e) { ok = false; if (live) { setErr(errText(e)); setFix("reload"); } }
      if (live) setRemote(false);
      return ok && live;
    };
    // After the first history read (also when it came at the end of a turn followed on entry): the empty chat's message, once.
    const sendFirst = () => {
      const m = firstMsg.current; firstMsg.current = undefined;
      if (!m) return;
      onFirstSent();
      if (firstAction(m, inputNow.current) === "send") { setInput(""); setLines((x) => [...x, { role: "user", text: m }]); void send({ message: m, files: [] }); } // edited meanwhile: the user's text stays for them to send
    };
    // Status first: a plain history request would wait behind a running turn. Every 3 s until idle; 3 failures in a row end it.
    const poll = async (fails: number): Promise<void> => {
      let running: boolean;
      try { running = seeCard(await api<{ running?: boolean; card?: unknown }>(base)); }
      catch (e) {
        if (!live) return;
        if (fails < 2) { t = setTimeout(() => void poll(fails + 1), 3000); return; }
        setRemote(false); setErr(errText(e)); setFix("reload");
        return;
      }
      if (!live) return;
      if (running) { setRemote(true); setPhase("wait"); if (await attached()) sendFirst(); return; }
      try {
        const l = await loadHistory();
        if (live) { synced(l); sendFirst(); }
      }
      catch (e) { if (live) { setErr(errText(e)); setFix("reload"); } }
      if (live) setRemote(false);
    };
    void poll(0);
    return () => { live = false; clearTimeout(t); ac.abort(); };
  }, [base, gen]);
  const list = useRef<HTMLDivElement>(null);
  const stick = useRef(true), seen = useRef(0); // stick: the view sits at the bottom, so new content follows
  const [away, setAway] = useState(false);
  const toBottom = () => { const el = list.current; if (el) { el.scrollTop = el.scrollHeight; stick.current = true; setAway(false); } };
  // Follow only near the bottom; always jump on the first load, when my own message is the last line and when a card waits (it is the
  // last line: the whole card, down to its buttons, comes into view).
  useEffect(() => {
    const first = seen.current === 0 && lines.length > 0, last = lines[lines.length - 1];
    seen.current = lines.length;
    if (first || stick.current || last?.role === "user" || last?.card?.open) toBottom();
    else if (lines.length) setAway(true);
  }, [lines, busy]);
  const attach = useAttach({ base, files, uploading, setFiles, setUploading, onError: (m) => { setErr(m); setFix(null); } });
  const [drag, setDrag] = useState(false);
  const hasFiles = (e: React.DragEvent) => e.dataTransfer.types.includes("Files");
  useLayoutEffect(() => { const t = box.current; if (t) { t.style.height = "auto"; t.style.height = `${t.scrollHeight}px`; } }, [input]);
  useEffect(() => { if (wasBusy.current && !busy) box.current?.focus(); wasBusy.current = busy; }, [busy]); // a disabled textarea loses focus

  const askCard = useRef(false); // the last ask_user call opened a card
  const onEvent = (raw: unknown) => {
    const e = raw as Ev;
    if (e.type === "text") setLines((l) => {
      const last = l[l.length - 1];
      return last?.role === "assistant" && !Object.hasOwn(NOTES, last.text) ? [...l.slice(0, -1), { ...last, text: last.text + e.delta }] : [...l, { role: "assistant", text: e.delta }];
    });
    else if (e.type === "card") { const c = parseEvent(raw); if (c) { if (c.state === "open") askCard.current = true; setLines((l) => applyEvent(l, c)); } }
    else if (e.type === "tool_start" && e.name === TOOL) askCard.current = false; // its card comes as a card event
    else if (e.type === "tool_end" && e.name === TOOL) { if (!e.ok && !askCard.current) setLines((l) => [...l, { role: "tool", text: `${TOOL} 실패`, ...(e.error ? { err: e.error } : {}) }]); } // a call that opened no card: show why
    else if (e.type === "tool_start") { const cmd = toolCmd(e.args); setLines((l) => [...l, { role: "tool", text: `${e.name} ...`, ...(cmd === undefined ? {} : { cmd }) }]); }
    else if (e.type === "gap") setLines((l) => [...l, { role: "assistant", text: "(앞부분이 생략되었습니다)" }]);
    else if (e.type === "tool_end") setLines((l) => {
      const i = l.map((x) => x.text).lastIndexOf(`${e.name} ...`);
      return i < 0 ? l : l.map((x, j) => (j === i ? { ...x, text: `${e.name} ${e.ok ? "완료" : "실패"}`, ...(e.error ? { err: e.error } : {}) } : x));
    });
    else if (e.type === "done") {
      if (e.contextPct !== undefined) setCtx(e.contextPct);
      const meta = { at: e.at ?? Date.now(), ...(e.usage ? { usage: e.usage } : {}) };
      setLines((l) => { // stamp the streamed answer (or add it when only the done event carried the text)
        const last = l[l.length - 1];
        if (last?.role === "assistant") return [...l.slice(0, -1), { ...last, ...meta }];
        return e.text ? [...l, { role: "assistant", text: e.text, ...meta }] : l;
      });
    }
    else if (e.type === "error") { if (e.status === 401) unauthorized(); fail(e); };
  };
  const send = async (again?: { message: string; files: string[] }) => {
    if (!lock.current.enter()) return;
    try { await run(again); } finally { lock.current.leave(); }
  };
  const run = async (again?: { message: string; files: string[] }) => {
    const message = again?.message ?? input.trim(), att = again?.files ?? files;
    if (!message || locked || switching || uploading) return;
    if (again === undefined && firstMsg.current !== undefined) { firstMsg.current = undefined; onFirstSent(); } // typed by hand: the waiting first message is this input, never sent twice
    const text = message + (att.length ? attachNote(att) : ""); // matches what history.ts shows after a reload
    setErr(""); setFix(null); setBusy(true); gate.current.begin();
    if (again === undefined && unsynced.current) { // an unchecked failed send: read the history first, or nothing is sent
      try { const l = await loadHistory(); pending.current = null; synced(l); }
      catch (e) { gate.current.end(); setErr(errText(e)); setFix("reload"); setBusy(false); return; }
    }
    const p: Sent = { message, files: att, text, ...known.current };
    pending.current = null; failed.current = null; // judged only after it failed, never while it streams
    // a retry keeps the user line already shown
    if (again === undefined) { setInput(""); setFiles([]); setLines((l) => [...l, { role: "user", text }]); }
    await orchRead.current; // never rejects
    if (!gate.current.go()) { // stopped while it waited: never sent; the text goes back to the box (a retry never cleared it: the box holds a draft)
      setLines((l) => (l[l.length - 1]?.role === "user" && l[l.length - 1]!.text === text ? l.slice(0, -1) : l));
      if (again === undefined) { setInput(message); setFiles(att); }
      setBusy(false);
      return;
    }
    if (gone.current.signal.aborted) { if (again === undefined) saveDraft(draftKey, message); return; } // left while it waited: nothing is sent, the draft stays
    if (again === undefined) saveDraft(draftKey, ""); // now: the effect never runs for a screen left right after sending
    try { await sendStream(`${base}/messages`, { message, ...(att.length ? { files: att } : {}), cards: true, ...turnLimit(orchNow.current, session.parent) }, onEvent, gone.current.signal); }
    catch (e) { if (gone.current.signal.aborted) return; fail(e as Error); }
    setBusy(false);
    // Failures come from the catch or from an error event; both end here, after the stream settled.
    const f = failed.current as ChatErr | null; // set by fail(); TS cannot see that through the closure
    if (!f) { known.current = { users: p.users + 1, last: text }; lastSent.current = { message, files: att }; }
    else if (f.action === "check") { pending.current = p; unsynced.current = true; recover(false); } // once, automatically; never a resend
    named();
  };
  // The server names an unnamed session after its first message: fetch it so the list and header show it (after a turn sent or followed here).
  const named = () => {
    if (!session.name) {
      api<SessionMeta[]>(`/v1/sessions?profile=${encodeURIComponent(session.profile)}`)
        .then((l) => { const m = l.find((x) => x.id === session.id); if (m?.name) onMeta(m); }, () => {});
    }
  };
  const imageUrl = (p: string) => sessionImageUrl(session.profile, session.id, p); // session file images in answers
  const [exporting, setExporting] = useState(false);
  const [once] = useState(() => oneAtATime(setExporting));
  const exportMd = () => once(async () => {
    const load = (p: string) => fetch(imageUrl(p)).then((r) => (r.ok ? r.blob() : null), () => null);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([toMarkdown(session, await withImages(settle(lines, locked), load))], { type: "text/markdown;charset=utf-8" }));
    a.download = exportName(session); a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }).catch((e) => { setErr(`내보내기 실패: ${errText(e)}`); setFix(null); });
  const abort = () => { if (!gate.current.cancel()) void api(`${base}/abort`, { method: "POST" }).catch((e) => setErr(errText(e))); };
  // B2: only the last question and the last answer carry buttons, hidden while an error shows (a failed send is checked first, A2). Attachments come back only when this screen sent that very message.
  const view = settle(lines, locked); // history calls without a result: cancelled unless a running turn owns them
  const open = hasOpen(view);
  useEffect(() => { // window title and taskbar flash while a card waits (the preload function is absent in a plain browser)
    if (!open) return;
    const b = bridge();
    if (b) { void b.attention(true).catch(() => {}); return () => { void b.attention(false).catch(() => {}); }; }
  }, [open]);
  const lastUser = view.map((x) => x.role).lastIndexOf("user");
  const lastAns = lastUser < 0 ? -1 : view.reduce((a, x, i) => (i > lastUser && x.role === "assistant" && !Object.hasOwn(NOTES, x.text) ? i : a), -1);
  const redo = (text: string) => { const { message } = splitAttach(text), s = lastSent.current; return { message, files: s && s.message === message ? s.files : [] }; };
  const edit = (text: string) => { const r = redo(text); setInput(r.message); setFiles(r.files); box.current?.focus(); };
  const regenerate = (text: string) => { const r = redo(text); setLines((l) => [...l, { role: "user", text: r.message + (r.files.length ? attachNote(r.files) : "") }]); void send(r); };
  const line = (l: Line, i: number) => {
    if (l.role === "card" && l.card) return <div key={l.card.open ? `open-${l.card.id}` : i} className="msg"><ConfirmCard card={l.card} base={base} /></div>;
    if (l.role === "tool") {
      const [cls, word] = toolState(l.text);
      return (
        <details key={i} open className={`tool ${cls}`}>
          <summary><span className="dot" aria-hidden="true" />{l.text.split(" ")[0]}{word && <span>· {word}</span>}</summary>
          {l.cmd && <pre>{l.cmd}</pre>}
          {l.err && <pre aria-label="실패 까닭">{l.err}</pre>}
        </details>
      );
    }
    if (l.role === "user") return <div key={i} className="msg user"><span className="sr-only">사용자: </span>{l.text}<MsgMeta line={l} />{i === lastUser && !locked && !err &&<button type="button" className="sm msg-act" title="글을 입력창에 가져와 고친 뒤 새 메시지로 보냅니다(이전 질문과 답은 대화에 남습니다)" onClick={() => edit(l.text)}>고쳐 보내기</button>}</div>;
    if (Object.hasOwn(NOTES, l.text)) return <p key={i} className={NOTES[l.text] ? "msg note bad" : "msg note"}>{l.text.slice(1, -1)}</p>;
    return <div key={i} className="msg assistant md"><span className="msg-gutter" aria-hidden="true" /><span className="sr-only">에이전트:</span><Md text={l.text} files={imageUrl} /><MsgMeta line={l} /><CopyBtn text={l.text} />{i === lastAns && !locked && !err &&<button type="button" className="sm msg-act" title="마지막 질문을 새 메시지로 다시 보냅니다(이전 질문과 답은 대화에 남습니다)" onClick={() => regenerate(view[lastUser]!.text)}>다시 답변 받기</button>}<Feedback base={base} question={view.slice(0, i).reverse().find((x) => x.role === "user")?.text ?? ""} answer={l.text} at={answerAt(view, i)} /></div>;
  };
  const waiting = busy && !open && view[view.length - 1]?.role !== "assistant";
  return (
    <section className={drag ? "chat dropping" : "chat"} aria-label="대화"
      onDragOver={(e) => { if (locked || !hasFiles(e)) return; e.preventDefault(); setDrag(true); }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrag(false); }}
      onDrop={(e) => { setDrag(false); if (locked || !e.dataTransfer.files.length) return; e.preventDefault(); void attach([...e.dataTransfer.files]); }}>
      <header className="chat-head">
        <h2>{session.name || session.lot || session.id}</h2>
        {session.lot && session.lot !== (session.name || session.lot) && <span className="badge">{session.lot}</span>}
        {free && <span className="badge warn" title="자유 프로파일: 경로 차단과 도구 제한 없이 서버 계정 권한으로 동작합니다">자유</span>}
        {typeof ctx === "number" && <span className={ctx >= 80 ? "badge err" : "badge"} title={ctx >= 80 ? "곧 이전 대화가 요약됩니다" : "모델 컨텍스트 창 사용량(Pi 추정)"}>컨텍스트 {ctx}%</span>}
        <button type="button" className="sm" disabled={busy || exporting} aria-busy={exporting} onClick={() => void exportMd()}>{exporting ? "내보내는 중…" : "내보내기"}</button>
        {session.lot && <button type="button" className="sm wiki-btn" ref={wikiBtn} onClick={() => setWiki(true)}>위키</button>}
        {models.length > 1 && modelSlot && createPortal(
          <select className="model" aria-label="모델" title={shown} value={shown} disabled={locked || switching} onChange={(e) => void switchModel(e.target.value)}>
            {models.map((m) => <option key={m} value={m} title={m}>{m.slice(m.indexOf("/") + 1)}</option>)}
          </select>, modelSlot
        )}
      </header>
      {wiki && session.lot && <WikiDialog category="lot" item={session.lot} onClose={() => { setWiki(false); wikiBtn.current?.focus(); }} />}
      {session.parent && <p className="parent-note"><span>{parentNote(parent)}</span>{parent && <button type="button" className="sm" onClick={() => onOpen(parent)}>부모 세션 열기</button>}</p>}
      {orch && !session.parent && <Tasks profile={session.profile} id={session.id} active={locked} onOpen={(id) => void openSession(id)} onChild={onListStale} onError={(m) => { setErr(m); setFix(null); }} />}
      <div className="lines" aria-busy={busy && !open} ref={list} onScroll={(e) => { const n = nearBottom(e.currentTarget); stick.current = n; setAway(!n); }}>
        <div className="thread">
          {view.map(line)}
          {waiting && <div className="typing" role="status" aria-label="응답 생성 중"><span /><span /><span /></div>}
        </div>
      </div>
      <div className="chat-foot">
        {away && <button type="button" className="sm to-bottom" aria-label="새 내용으로 이동" onClick={toBottom}>새 내용 ↓</button>}
        {remote && phase !== "stream" && <p role="status" className="hint">{phase === "wait" ? "답변을 준비하고 있습니다" : "답을 생성하고 있습니다. 끝나면 대화가 나타납니다"}</p>}
        {open && <p className="hint">{NO_ANSWER_HINT}</p>}
        {err && <p role="alert" className="alert">{err}{fix && <button type="button" className="sm" disabled={locked} onClick={() => recover(fix === "retry")}>{fix === "retry" ? "다시 시도" : "대화 다시 불러오기"}</button>}</p>}
        <AttachChips files={files} setFiles={setFiles} uploading={uploading} />
        <form className="composer" onSubmit={(e) => { e.preventDefault(); void send(); }}>
          {sm.length > 0 && <SlashMenu matches={sm} active={act} onPick={pick} />}
          <AttachButton pick={(l) => void attach(l)} disabled={locked} />
          <textarea ref={box} rows={1} aria-label="메시지" value={input} onChange={(e) => { setInput(e.target.value); setAct(0); }}
            onPaste={(e) => { if (locked || !e.clipboardData.files.length) return; e.preventDefault(); void attach([...e.clipboardData.files]); }} placeholder="메시지 입력…" disabled={locked}
            role="combobox" aria-autocomplete="list" aria-haspopup="listbox" aria-controls={SLASH_ID} aria-expanded={sm.length > 0} aria-activedescendant={sm.length ? `${SLASH_ID}-${act}` : undefined}
            onKeyDown={(e) => { if (sm.length && !e.nativeEvent.isComposing && e.keyCode !== 229) {
              const k = e.key;
              if (k === "ArrowDown" || k === "ArrowUp") { e.preventDefault(); setAct((act + (k === "ArrowDown" ? 1 : sm.length - 1)) % sm.length); return; }
              if ((k === "Enter" && !e.shiftKey) || k === "Tab") { e.preventDefault(); pick(sm[act]!); return; }
              if (k === "Escape") { e.preventDefault(); setShut(input); return; }
            } if (sendsOnKey({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode })) { e.preventDefault(); void send(); } }} />
          {locked
            ? <button type="button" className="danger icon" title="중단" aria-label="중단" onClick={abort}><Icon name="stop" /></button>
            : <button type="submit" className="primary icon" title="전송" aria-label="전송" disabled={!input.trim() || switching || uploading > 0}><Icon name="send" /></button>}
        </form>
        <p className="hint">Enter 전송 · Shift+Enter 줄바꿈</p>
      </div>
    </section>
  );
}
