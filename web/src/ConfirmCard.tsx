import { useEffect, useId, useRef, useState } from "react";
import { answerCard, errText } from "./api.ts";
import { SAFETY_NOTE, answerBody, answerError, approveBody, clock, collapsed, complete, drafts, kindLabel, openedNotice, pick, rejectBody, typeText } from "./confirm-card.ts";
import type { CardLine } from "./confirm-card.ts";
import { sendsOnKey } from "./composer.ts";

// Cards that already took the focus and spoke: a card drawn again (another read of the same turn, the session opened again) does neither.
const opened = new Set<string>();

// A confirmation card (design: 2026-12-11-confirm-cards-design.md). Text is plain text, never Md. The rules live in confirm-card.ts.
export function ConfirmCard({ card, base }: { card: CardLine; base: string }) {
  return card.open ? <OpenCard card={card} base={base} /> : <Done card={card} />;
}

// Answered, cancelled and from the history: not clickable, no input.
function Done({ card }: { card: CardLine }) {
  const { spec } = card, lines = collapsed(spec, card.result);
  const label = <span className="badge">{kindLabel(spec)}</span>;
  if (spec.kind === "approval" && spec.rows.length)
    return (
      <details className="tool ok confirm-card-done">
        <summary>{label}<span>{lines[0]}</span></summary>
        <dl className="confirm-card-rows">{spec.rows.map((r, i) => <div key={i}><dt>{r.name}</dt><dd>{r.value}</dd></div>)}</dl>
        {spec.note && <p className="muted">{spec.note}</p>}
      </details>
    );
  return <div className="confirm-card-done">{label}<span>{lines.map((t, i) => <span key={i} className="confirm-card-line">{t}</span>)}</span></div>;
}

function OpenCard({ card, base }: { card: CardLine; base: string }) {
  const { spec, id } = card;
  const uid = useId(), head = useRef<HTMLHeadingElement>(null);
  const [d, setD] = useState(() => drafts(spec));
  const [sent, setSent] = useState(false); // answer on its way: inputs locked until the closing event folds the card
  const [err, setErr] = useState("");
  const [rejecting, setRejecting] = useState(false), [reason, setReason] = useState("");
  const [said, setSaid] = useState("");
  useEffect(() => {
    if (opened.has(id)) return;
    opened.add(id);
    head.current?.focus({ preventScroll: true }); // the chat scrolls the whole card into view; not on the approve button: one Enter must not approve
    setSaid(openedNotice(spec));
  }, []);
  const post = async (body: unknown) => {
    setSent(true); setErr("");
    try { await answerCard(base, body); } // the closing card event folds it
    catch (e) { setSent(false); setErr(answerError(e as { status?: number }, errText(e))); }
  };
  const ok = spec.kind === "question" && complete(spec, d) && !sent;
  const submit = () => { if (ok) void post(answerBody(id, d)); };
  const until = card.expiresAt ? clock(card.expiresAt) : "";
  const wait = until && <span className="muted">{until}까지 기다립니다</span>;
  return (
    <section role="group" aria-labelledby={`${uid}-h`} className="confirm-card">
      <p role="status" className="sr-only">{said}</p>
      <h3 id={`${uid}-h`} tabIndex={-1} ref={head}>{kindLabel(spec)}</h3>
      {spec.kind === "question" ? (
        <>
          {spec.questions.map((q, qi) => (
            <fieldset key={qi} disabled={sent}>
              <legend id={`${uid}-l${qi}`}>{q.question}</legend>
              {q.multiple && <p className="muted" id={`${uid}-m${qi}`}>여러 개 고를 수 있습니다</p>}
              {q.options.map((o, oi) => (
                <label key={oi}>
                  <input type={q.multiple ? "checkbox" : "radio"} name={`${uid}-q${qi}`} checked={d[qi]!.picked.includes(oi)} aria-describedby={q.multiple ? `${uid}-m${qi}` : undefined} onChange={() => setD(pick(spec, d, qi, oi))} /> {o}
                </label>
              ))}
              <label className="field"><span id={`${uid}-t${qi}`}>직접 입력</span>
                <input type="text" maxLength={1000} aria-labelledby={`${uid}-l${qi} ${uid}-t${qi}`} value={d[qi]!.text} onChange={(e) => setD(typeText(spec, d, qi, e.target.value))}
                  onKeyDown={(e) => { if (sendsOnKey({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode })) { e.preventDefault(); submit(); } }} />
              </label>
            </fieldset>
          ))}
          <div className="actions">
            <button type="button" className="primary" disabled={!ok} onClick={submit}>{sent ? "보내는 중…" : "답 보내기"}</button>
            {wait}
          </div>
        </>
      ) : (
        <>
          <p className="confirm-card-title">{spec.title}</p>
          {spec.rows.length > 0 && <dl className="confirm-card-rows">{spec.rows.map((r, i) => <div key={i}><dt>{r.name}</dt><dd>{r.value}</dd></div>)}</dl>}
          {spec.note && <p className="muted">{spec.note}</p>}
          {rejecting ? (
            <>
              <label className="field">거절 까닭 (선택)
                <input type="text" maxLength={500} value={reason} disabled={sent} onChange={(e) => setReason(e.target.value)}
                  onKeyDown={(e) => { if (sendsOnKey({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode })) { e.preventDefault(); if (!sent) void post(rejectBody(id, reason)); } }} />
              </label>
              <div className="actions">
                <button type="button" className="danger" disabled={sent} onClick={() => void post(rejectBody(id, reason))}>{sent ? "보내는 중…" : "거절 보내기"}</button>
                <button type="button" disabled={sent} onClick={() => setRejecting(false)}>돌아가기</button>
                {wait}
              </div>
            </>
          ) : (
            <div className="actions">
              <button type="button" className="primary" disabled={sent} onClick={() => void post(approveBody(id))}>{sent ? "보내는 중…" : "승인"}</button>
              <button type="button" disabled={sent} onClick={() => setRejecting(true)}>거절</button>
              {wait}
            </div>
          )}
          <p className="muted confirm-card-note">{SAFETY_NOTE}</p>
        </>
      )}
      {err && <p role="alert" className="alert">{err}</p>}
    </section>
  );
}
