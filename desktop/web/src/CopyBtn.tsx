import { useState } from "react";
import { copyText } from "./clipboard.ts";
import { Icon } from "./icons.tsx";

export function CopyBtn({ text }: { text: string }) {
  const [note, setNote] = useState("");
  const copy = () => {
    copyText(text).then((ok) => (ok ? "복사했습니다" : "복사할 수 없습니다")).then((n) => { setNote(n); setTimeout(() => setNote(""), 2000); });
  };
  return (
    <>
      <button type="button" className="icon copy-btn" title="답 복사" aria-label="답 복사" onClick={copy}><Icon name="copy" /></button>
      <span role="status" className="copy-note">{note}</span>
    </>
  );
}
