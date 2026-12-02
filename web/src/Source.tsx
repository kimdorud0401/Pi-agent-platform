import { useEffect, useRef, useState } from "react";
import { api, errText } from "./api.ts";
import { fmt } from "./admin/time.ts";
import { filesUrl, sourceError } from "./library.ts";

type File = { path: string; bytes: number; updatedAt: string };
const failText = (e: unknown) => sourceError(e as { status?: number; message?: string }) ?? errText(e);

// The source files of one item of a wiki-less category, read-only: a list on the left, the text of the chosen file on the right.
export function Source({ category, item }: { category: string; item: string }) {
  const [list, setList] = useState<{ files: File[]; truncated: boolean } | null>(null);
  const [open, setOpen] = useState<string | undefined>();
  const [text, setText] = useState<{ content: string; truncated: boolean; bytes: number } | null>(null);
  const [err, setErr] = useState("");
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    setList(null); setOpen(undefined); setText(null); setErr("");
    api<{ files: File[]; truncated: boolean }>(filesUrl(category, item)).then((r) => { if (live) { setList(r); setOpen(r.files[0]?.path); } }, (e) => live && setErr(failText(e)));
    return () => { live = false; };
  }, [category, item]);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setText(null); setErr("");
    api<{ content: string; truncated: boolean; bytes: number }>(filesUrl(category, item, open)).then((r) => { if (live) { setText(r); body.current?.scrollTo?.(0, 0); } }, (e) => live && setErr(failText(e)));
    return () => { live = false; };
  }, [category, item, open]);
  return (
    <div className="wiki">
      {err && <p role="alert" className="alert">{err}</p>}
      {!list && !err && <p className="muted">불러오는 중…</p>}
      {list && !list.files.length && <p className="muted">이 항목에는 보여 줄 파일이 없습니다.</p>}
      {list?.truncated && <p className="muted">파일이 많거나 폴더가 깊어 2,000개, 8단계까지만 보입니다.</p>}
      {!!list?.files.length && <div className="wiki-cols">
        <nav className="wiki-nav" aria-label="원본 파일">
          <ul>{list.files.map((f) => <li key={f.path}>
            <button type="button" className="ghost" aria-current={f.path === open ? "page" : undefined} title={`${f.path} · ${f.bytes} B · ${fmt(f.updatedAt)}`} onClick={() => setOpen(f.path)}>
              <span>{f.path.split("/").pop()}</span><small className="muted">{f.path}</small>
            </button>
          </li>)}</ul>
        </nav>
        <div className="wiki-body" ref={body} role="region" aria-busy={text === null && !err} tabIndex={0} aria-label={open ?? "원본 글"}>
          {text?.truncated && <p className="muted">파일 앞 256 KiB만 보입니다(전체 {text.bytes} B).</p>}
          {text && <pre className="source-text">{text.content}</pre>}
        </div>
      </div>}
    </div>
  );
}

// Modal viewer like the wiki's: Esc and the close button close it, focus goes back to the opener.
export function SourceDialog({ category, item, onClose }: { category: string; item: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current; if (d && !d.open) d.showModal(); }, []);
  const title = `${category} / ${item} 원본`;
  return (
    <dialog ref={ref} className="wiki-dialog" aria-label={title} onClose={onClose}>
      <header><h3>{title}</h3><button type="button" onClick={() => ref.current?.close()}>닫기</button></header>
      <Source category={category} item={item} />
    </dialog>
  );
}
