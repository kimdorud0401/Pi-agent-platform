import { useEffect, useRef, useState } from "react";
import { bridge } from "./bridge.ts";
import type { Card } from "./bridge.ts";
import { PageHeader } from "./ui.tsx";
import { applyTheme, currentTheme, saveTheme } from "./theme.ts";
import type { Theme } from "./theme.ts";
import { leaveOk, setUnsaved } from "./admin/unsaved.ts";
import { MAX_CARDS, checkCards, emptyCard, exportText, move, parseImport, ipcMessage } from "./start-cards.ts";

const SECTIONS = [["cards", "시작 카드"], ["screen", "화면"], ["about", "정보"]] as const;
type Section = (typeof SECTIONS)[number][0];

// cards/cardsErr: what the app read from its start-cards file (App reads it once; ready: that read has ended); onSaved hands the saved list back.
export function Settings({ ready, cards, cardsErr, profiles, onSaved }: { ready: boolean; cards: Card[]; cardsErr: string; profiles: string[]; onSaved: (c: Card[]) => void }) {
  const [sec, setSec] = useState<Section>("cards");
  return (
    <div className="settings">
      <nav className="nav" aria-label="설정 메뉴">
        <div className="nav-group">
          {SECTIONS.map(([k, label]) => <button key={k} type="button" className="nav-item" aria-current={sec === k ? "page" : undefined} onClick={() => { if (k !== sec && leaveOk()) setSec(k); }}><span>{label}</span></button>)}
        </div>
      </nav>
      <main className="admin"><div className="admin-inner">
        {sec === "cards" ? (ready ? <Cards cards={cards} cardsErr={cardsErr} profiles={profiles} onSaved={onSaved} /> : <><PageHeader title="시작 카드" /><p className="muted">불러오는 중…</p></>) : sec === "screen" ? <Screen /> : <About />}
      </div></main>
    </div>
  );
}

function Cards({ cards, cardsErr, profiles, onSaved }: { cards: Card[]; cardsErr: string; profiles: string[]; onSaved: (c: Card[]) => void }) {
  const b = bridge();
  const [draft, setDraft] = useState(cards);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const dirty = JSON.stringify(draft) !== JSON.stringify(cards);
  useEffect(() => { setUnsaved("settings", dirty); return () => setUnsaved("settings", false); }, [dirty]);
  const edit = (i: number, p: Partial<Card>) => { setDraft((d) => d.map((c, j) => (j === i ? { ...c, ...p } : c))); setMsg(null); };
  const set = (l: Card[]) => { setDraft(l); setMsg(null); };
  const save = async () => {
    const bad = checkCards(draft);
    if (bad) { setMsg({ ok: false, text: bad }); return; }
    if (!b) return;
    setBusy(true);
    try { await b.writeCards(draft); onSaved(draft); setMsg({ ok: true, text: "저장했습니다." }); }
    catch (e) { setMsg({ ok: false, text: ipcMessage(e) }); }
    setBusy(false);
  };
  const exportFile = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([exportText(draft)], { type: "application/json" }));
    a.download = "start-cards.json"; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const importFile = async (f: File | undefined) => {
    if (!f) return;
    const r = parseImport(await f.text());
    if ("error" in r) { setMsg({ ok: false, text: `가져오지 못했습니다. ${r.error}` }); return; }
    if (!window.confirm(`지금 목록(${draft.length}장)을 파일의 ${r.cards.length}장으로 바꿉니까?`)) return;
    set(r.cards);
    setMsg({ ok: true, text: "가져왔습니다. 저장하면 반영됩니다." });
  };
  return (
    <>
      <PageHeader title="시작 카드" desc="빈 채팅에 보이는 카드입니다. 누르면 입력 칸에 글이 채워지고, 보내지는 않습니다." />
      {!b && <p className="alert info">앱에서만 저장할 수 있습니다.</p>}
      {cardsErr && <p role="alert" className="alert">{cardsErr} 저장하면 지금 파일을 덮어씁니다.</p>}
      {draft.length === 0 && <p className="empty-state">카드가 없습니다.</p>}
      {draft.map((c, i) => (
        <section key={i} className="card editor" aria-label={`카드 ${i + 1}`}>
          <h3>카드 {i + 1}</h3>
          <label className="field">제목 <input value={c.title} maxLength={40} onChange={(e) => edit(i, { title: e.target.value })} /></label>
          <label className="field">설명 (한 줄) <input value={c.note} maxLength={80} onChange={(e) => edit(i, { note: e.target.value })} /></label>
          <label className="field">보낼 글 <textarea rows={4} value={c.text} maxLength={4000} onChange={(e) => edit(i, { text: e.target.value })} /></label>
          <label className="field">프로파일
            <select value={c.profile} onChange={(e) => edit(i, { profile: e.target.value })}>
              <option value="">모든 프로파일</option>
              {(c.profile && !profiles.includes(c.profile) ? [c.profile, ...profiles] : profiles).map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <div className="actions">
            <button type="button" className="sm" disabled={i === 0} onClick={() => set(move(draft, i, -1))}>위로</button>
            <button type="button" className="sm" disabled={i === draft.length - 1} onClick={() => set(move(draft, i, 1))}>아래로</button>
            <button type="button" className="sm" onClick={() => set(draft.filter((_, j) => j !== i))}>지우기</button>
          </div>
        </section>
      ))}
      <div className="actions start-actions">
        <button type="button" disabled={draft.length >= MAX_CARDS} onClick={() => set([...draft, emptyCard()])}>카드 더하기</button>
        <button type="button" onClick={exportFile} disabled={draft.length === 0}>내보내기</button>
        <button type="button" onClick={() => file.current?.click()}>가져오기</button>
        <input ref={file} type="file" accept=".json,application/json" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; void importFile(f); }} />
        <span className="grow" />
        {msg && <span role={msg.ok ? "status" : "alert"} className={msg.ok ? "status-text" : "err-text"}>{msg.text}</span>}
        <button type="button" className="primary" disabled={!b || busy || !dirty} onClick={() => void save()}>저장</button>
      </div>
    </>
  );
}

function Screen() {
  const [t, setT] = useState<Theme>(currentTheme);
  const pick = (n: Theme) => { applyTheme(n); saveTheme(n); setT(n); window.dispatchEvent(new Event("themechange")); };
  return (
    <>
      <PageHeader title="화면" />
      <fieldset className="card">
        <legend>밝기</legend>
        {([["dark", "어두운 화면"], ["light", "밝은 화면"]] as const).map(([k, label]) => (
          <label key={k}><input type="radio" name="theme" checked={t === k} onChange={() => pick(k)} /> {label}</label>
        ))}
      </fieldset>
    </>
  );
}

function About() {
  const t = currentTheme();
  return (
    <>
      <PageHeader title="정보" />
      <div className="about">
        <img src={t === "dark" ? "/brand/logo-dark.webp" : "/brand/logo-light-full.webp"} alt="MAGENTA" width={1086} height={362} />
        <p>MAGENTA Cowork</p>
      </div>
    </>
  );
}
