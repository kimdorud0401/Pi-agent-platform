import { useState } from "react";
import { api, errText } from "./api.ts";
import { Icon } from "./icons.tsx";

type Rating = "up" | "down";
const cut = (s: string) => s.slice(0, 200);

// shortcut: 메시지 id가 없어 발췌로 식별하고 눌렀던 표시는 새로고침하면 사라진다, 필요하면 Pi 메시지 timestamp를 toChat에 살리기
export function Feedback({ base, question, answer }: { base: string; question: string; answer: string }) {
  const [rating, setRating] = useState<Rating | null>(null);
  const [asking, setAsking] = useState(false);
  const [comment, setComment] = useState("");
  const [note, setNote] = useState("");
  const send = (r: Rating, c?: string) => {
    api(`${base}/feedback`, { method: "POST", body: { rating: r, ...(c ? { comment: cut(c) } : {}), question: cut(question), answer: cut(answer) } })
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
        <form className="fb-form" onSubmit={(e) => { e.preventDefault(); send("down", comment.trim()); }}>
          <input value={comment} maxLength={200} placeholder="아쉬운 점(선택)" aria-label="아쉬운 점" onChange={(e) => setComment(e.target.value)} />
          <button type="submit" className="sm">보내기</button>
          <button type="button" className="sm" onClick={() => setAsking(false)}>취소</button>
        </form>
      )}
      <span role="status" className="copy-note">{note}</span>
    </>
  );
}
