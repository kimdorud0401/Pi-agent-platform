import { useState } from "react";
import { Icon } from "./icons.tsx";

// navigator.clipboard is missing on plain-http origins, so a sync throw must land in the same fallback (as admin/Keys.tsx).
export function CopyBtn({ text }: { text: string }) {
  const [note, setNote] = useState("");
  const copy = () => {
    Promise.resolve().then(() => navigator.clipboard.writeText(text)).then(() => "복사했습니다", () => "복사할 수 없습니다").then((n) => { setNote(n); setTimeout(() => setNote(""), 2000); });
  };
  return (
    <>
      <button type="button" className="icon copy-btn" title="답 복사" aria-label="답 복사" onClick={copy}><Icon name="copy" /></button>
      <span role="status" className="copy-note">{note}</span>
    </>
  );
}
