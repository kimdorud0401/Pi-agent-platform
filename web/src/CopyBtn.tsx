import { useState } from "react";
import { copyText } from "./clipboard.ts";
import { Icon } from "./icons.tsx";
import { plainText } from "./plain-text.ts";

// 원문 복사: the markdown as written; 글 복사: the same answer as plain text (plain-text.ts).
export function CopyBtn({ text }: { text: string }) {
  const [note, setNote] = useState("");
  const copy = (t: string) => {
    copyText(t).then((ok) => (ok ? "복사했습니다" : "복사할 수 없습니다")).then((n) => { setNote(n); setTimeout(() => setNote(""), 2000); });
  };
  return (
    <>
      <span className="copy-btns">
        <button type="button" className="icon" title="원문 복사" aria-label="원문 복사" onClick={() => copy(text)}><Icon name="copy" /></button>
        <button type="button" className="icon" title="글 복사" aria-label="글 복사" onClick={() => copy(plainText(text))}><Icon name="text" /></button>
      </span>
      <span role="status" className="copy-note">{note}</span>
    </>
  );
}
