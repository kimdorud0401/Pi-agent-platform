import { useEffect, useState } from "react";
import { bridge } from "./bridge.ts";
import { ipcMessage } from "./start-cards.ts";
import { subPathUnder } from "./workspaces.ts";

// A 찾아보기 button for a folder field; nothing outside the app. With `root` the field holds a path under that folder, so only the
// part below it is handed over, and a folder outside it is refused. Its error shows next to the field (in a .pick row).
export function Browse({ onPick, root, value, label, disabled }: { onPick: (path: string) => void; root?: string; value: string; label: string; disabled?: boolean }) {
  const [err, setErr] = useState("");
  useEffect(() => setErr(""), [value, root]); // an old refusal does not outlive the value it was about
  const b = bridge();
  if (!b) return null;
  const click = () => {
    setErr("");
    b.pickFolder().then((picked) => {
      if (picked === null) return;
      const v = root === undefined ? picked : subPathUnder(root, picked);
      if (v === null) setErr(`고른 폴더가 ${root} 안에 있지 않습니다.`); else onPick(v);
    }, (e) => setErr(ipcMessage(e)));
  };
  return (
    <>
      <button type="button" className="sm" aria-label={`${label} 찾아보기`} disabled={disabled} onClick={click}>찾아보기</button>
      {err && <p role="alert" className="alert">{err}</p>}
    </>
  );
}
