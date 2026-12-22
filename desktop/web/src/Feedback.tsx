import { useState } from "react";
import { api, errText } from "./api.ts";
import { REASONS, type Reason } from "./feedback-reasons.ts";
import { Icon } from "./icons.tsx";

type Rating = "up" | "down";
const cut = (s: string) => s.slice(0, 200);

// shortcut: 눌렀던 표시는 새로고침하면 사라진다, 필요하면 내 평가를 읽는 엔드포인트를 더하기
// at: the answer's time (feedback-reasons.ts answerAt); the gateway finds the turn, and so the model and prompt version, by it.
export function Feedback({ base, question, answer, at }: { base: string; question: string; answer: string; at?: number }) {
  const [rating, setRating] = useState<Rating | null>(null);
  const [asking, setAsking] = useState(false);
  const [reasons, setReasons] = useState<Reason[]>([]);
  const [comment, setComment] = useState("");
  const [note, setNote] = useState("");
  const send = (r: Rating, c?: string, why: Reason[] = []) => {
    api(`${base}/feedback`, { method: "POST", body: { rating: r, ...(why.length ? { reasons: why } : {}), ...(c ? { comment: cut(c) } : {}), question: cut(question), answer: cut(answer), ...(at !== undefined ? { answerAt: at } : {}) } })
      .then(() => { setRating(r); setAsking(false); setNote("평가를 보냈습니다"); }, (e) => setNote(errText(e)));
  };
  const press = (r: Rating) => { if (r === "down") setAsking(true); else { setAsking(false); send(r); } };
  const btn = (r: Rating, label: string) => (
    <button type="button" className="icon" title={label} aria-label={label} aria-pressed={rating === r} onClick={() => press(r)}><Icon name={r} /></button>
  );
  return (
    <>
      <span className={rating ? "fb sent" : "fb"}>{btn("up", "좋은 답")}{btn("down", "아쉬운 답")}</span>
      {asking && (
        <form className="fb-form" onSubmit={(e) => { e.preventDefault(); send("down", comment.trim(), reasons); }}>
          <fieldset className="fb-why">
            <legend>아쉬운 까닭(선택, 여러 개 가능)</legend>
            {(Object.keys(REASONS) as Reason[]).map((k) => (
              <label key={k} className="check"><input type="checkbox" checked={reasons.includes(k)} onChange={(e) => setReasons(e.target.checked ? [...reasons, k] : reasons.filter((x) => x !== k))} /> {REASONS[k]}</label>
            ))}
          </fieldset>
          <input value={comment} maxLength={200} placeholder="아쉬운 점(선택)" aria-label="아쉬운 점" onChange={(e) => setComment(e.target.value)} />
          <button type="submit" className="sm">보내기</button>
          <button type="button" className="sm" onClick={() => setAsking(false)}>취소</button>
        </form>
      )}
      <span role="status" className="copy-note">{note}</span>
    </>
  );
}
