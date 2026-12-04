import { useEffect, useRef, useState } from "react";
import { api, errText } from "./api.ts";
import { Md } from "./md.ts";
import { fmt } from "./admin/time.ts";
import { wikiTitle, wikiUrl } from "./library.ts";
import { firstPage, resolveWikiLink } from "./wiki-link.ts";
import { wikiView } from "./wiki-head.ts";

type Page = { path: string; title: string; bytes: number; updatedAt: string };

// page: the page to open first (a search hit); the first page of the list when it is not there.
export function Wiki({ category, item, page }: { category: string; item: string; page?: string }) {
  const [pages, setPages] = useState<Page[] | null>(null);
  const [open, setOpen] = useState<string | undefined>();
  const [text, setText] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const [tries, setTries] = useState(0); // bumped to reload the open page after a failure
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    setPages(null); setOpen(undefined); setText(null); setErr("");
    api<{ pages: Page[] }>(wikiUrl(category, item)).then((r) => { if (!live) return; const ps = r.pages.filter((p) => p.path !== "log.md"); setPages(ps); setOpen(page && ps.some((p) => p.path === page) ? page : firstPage(ps.map((p) => p.path))); }, (e) => live && setErr(errText(e)));
    return () => { live = false; };
  }, [category, item, page]);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setText(null);
    api<{ content: string }>(wikiUrl(category, item, open)).then((r) => { if (live) { setText(r.content); setErr(""); body.current?.scrollTo?.(0, 0); } }, (e) => live && setErr(errText(e)));
    return () => { live = false; };
  }, [category, item, open, tries]);
  const go = (p: string) => { if (p === open) setTries((n) => n + 1); else setOpen(p); body.current?.focus(); };
  const known = (p: string) => pages?.some((x) => x.path === p);
  return (
    <div className="wiki">
      {err && <p role="alert" className="alert">{err}</p>}
      {pages && !pages.length && <p className="muted">아직 위키가 없습니다. 로그 구조화 서비스가 처리하면 생깁니다.</p>}
      {!pages && !err && <p className="muted">불러오는 중…</p>}
      {!!pages?.length && <div className="wiki-cols">
        <nav className="wiki-nav" aria-label="위키 페이지">
          <ul>{pages.map((p) => <li key={p.path}>
            <button type="button" className="ghost" aria-current={p.path === open ? "page" : undefined} title={`${p.path} · ${fmt(p.updatedAt)}`} onClick={() => go(p.path)}>
              <span>{p.title}</span><small className="muted">{p.path}</small>
            </button>
          </li>)}</ul>
        </nav>
        <div className="wiki-body md" ref={body} role="region" aria-busy={text === null && !err} tabIndex={0} aria-label={open ?? "위키 본문"}>
          {text !== null && <Md text={wikiView(text)} components={{
            a: ({ href = "", children }) => {
              const to = open ? resolveWikiLink(open, href) : null;
              if (to && known(to)) return <a href="#" onClick={(e) => { e.preventDefault(); go(to); }}>{children}</a>;
              // Anything else (anchors, missing pages, other schemes) is plain text; only http(s) opens, in a new tab.
              if (/^https?:\/\//i.test(href)) return <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
              return <span>{children}</span>;
            },
          }} />}
        </div>
      </div>}
    </div>
  );
}

// Modal viewer: Esc and the close button close it, focus goes back to the opener (native <dialog>).
export function WikiDialog({ category, item, page, onClose }: { category: string; item: string; page?: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current; if (d && !d.open) d.showModal(); }, []);
  return (
    <dialog ref={ref} className="wiki-dialog" aria-label={wikiTitle(category, item)} onClose={onClose}>
      <header><h3>{wikiTitle(category, item)}</h3><button type="button" onClick={() => ref.current?.close()}>닫기</button></header>
      <Wiki category={category} item={item} page={page} />
    </dialog>
  );
}
