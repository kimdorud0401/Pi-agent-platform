import { useEffect, useRef, useState } from "react";
import { api, errText } from "./api.ts";
import { sendsOnKey } from "./composer.ts";
import { loadDraft, saveDraft } from "./draft.ts";
import { Icon } from "./icons.tsx";
import { Orb } from "./Orb.tsx";
import { fill, visibleCards } from "./start-cards.ts";
import type { Card } from "./bridge.ts";
import type { SessionMeta } from "./Sessions.tsx";

// The chat with no session open: the orb, a title, the input and the start cards. Sending makes a session with the current profile
// (no workspace, lot or name) and hands it, with the message, to the chat.
export function EmptyChat({ profile, cards, onStart, onBusy }: { profile: string; cards: Card[]; onBusy: (b: boolean) => void; onStart: (s: SessionMeta, text: string) => void }) {
  const draftKey = `${profile}/new`;
  const [input, setInput] = useState(() => loadDraft(draftKey));
  useEffect(() => saveDraft(draftKey, input), [draftKey, input]);
  const [busy, setBusy] = useState(false);
  useEffect(() => { onBusy(busy); return () => onBusy(false); }, [busy]); // the profile select stays locked while the session is being made
  const [err, setErr] = useState("");
  const mounted = useRef(true); // set again on the StrictMode re-run
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const box = useRef<HTMLTextAreaElement>(null);
  const shown = visibleCards(cards, profile);
  const pickCard = (c: Card) => {
    const f = fill(input, c);
    if (f.ask && !window.confirm("입력한 글을 카드의 글로 바꿉니까?")) return;
    setInput(f.text); setErr("");
    requestAnimationFrame(() => { const t = box.current; if (t) { t.focus(); t.setSelectionRange(f.text.length, f.text.length); } });
  };
  const send = async () => {
    const text = input.trim();
    if (!text || busy) return;
    setBusy(true); setErr("");
    try {
      const s = await api<SessionMeta>("/v1/sessions", { method: "POST", body: { profile } });
      if (!mounted.current) return; // the user went to another session meanwhile: stay there, the text stays as this screen's draft (the made session stays empty in the list)
      saveDraft(draftKey, ""); onStart(s, text);
    }
    catch (e) { setErr(errText(e)); setBusy(false); }
  };
  return (
    <>
      <Orb />
      <div className="start">
        <h2>무엇을 맡길까요</h2>
        <form className="composer" onSubmit={(e) => { e.preventDefault(); void send(); }}>
          <textarea ref={box} rows={2} aria-label="메시지" placeholder="메시지 입력…" value={input} disabled={busy} onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => { if (sendsOnKey({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode })) { e.preventDefault(); void send(); } }} />
          <button type="submit" className="primary icon" title="전송" aria-label="전송" disabled={!input.trim() || busy}><Icon name="send" /></button>
        </form>
        {err && <p role="alert" className="alert">{err}</p>}
        {shown.length
          ? <ul className="start-cards">{shown.map((c, i) => <li key={i}><button type="button" className="start-card" onClick={() => pickCard(c)}><b>{c.title}</b>{c.note && <span>{c.note}</span>}</button></li>)}</ul>
          : <p className="hint"><a href="#settings">카드 추가</a></p>}
      </div>
    </>
  );
}
