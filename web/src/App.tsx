import { useEffect, useState } from "react";
import { api, errText } from "./api.ts";
import { Chat } from "./Chat.tsx";
import { Keys } from "./admin/Keys.tsx";
import { Profiles } from "./admin/Profiles.tsx";
import { Users } from "./admin/Users.tsx";
import { Icon } from "./icons.tsx";
import { Sessions } from "./Sessions.tsx";
import type { SessionMeta } from "./Sessions.tsx";
import "./style.css";

export type Me = { subject: string; admin: boolean; profiles: string[]; canWriteBaseSession: boolean; chat: boolean; hasPassword?: boolean };

const VIEWS = { chat: "채팅", users: "사용자", keys: "인증키", profiles: "프로파일 관리" } as const;

export function App({ me, onLogout }: { me: Me; onLogout: () => void }) {
  const [profiles, setProfiles] = useState<string[] | null>(null);
  const [profile, setProfile] = useState("");
  const [session, setSession] = useState<SessionMeta | null>(null);
  const [err, setErr] = useState("");
  const [view, setView] = useState<keyof typeof VIEWS>("chat");
  const [navOpen, setNavOpen] = useState(false); // phone width only; the drawer stays open while no session is chosen
  useEffect(() => {
    if (!me.chat || view !== "chat") return; // every chat route answers 403; re-read on return so a profile made on the admin screen shows up
    api<{ name: string }[]>("/v1/profiles").then((l) => { const n = l.map((p) => p.name); setErr(""); setProfiles(n); setProfile((c) => (n.includes(c) ? c : n[0] || "")); }, (e) => { setErr(errText(e)); setProfiles([]); });
  }, [me.chat, view]);
  const logout = async () => { await api("/auth/logout", { method: "POST" }).catch(() => {}); onLogout(); };
  const pick = (s: SessionMeta | null) => { setSession(s); if (s) setNavOpen(false); };
  const open = navOpen || !session;
  const chat = view === "chat" && !!profile;
  return (
    <div className="app">
      <header className="top">
        {chat && <button className="ghost icon navtoggle" aria-label="세션 목록" aria-expanded={open} aria-controls="side" onClick={() => setNavOpen(!open)}><Icon name="menu" /></button>}
        <span className="brand"><Icon name="logo" />Agent Chat</span>
        {me.admin && <span className="break" aria-hidden="true" />}
        {me.admin && (
          <nav className="tabs" aria-label="관리 메뉴">
            {(Object.keys(VIEWS) as (keyof typeof VIEWS)[]).map((v) => <button key={v} aria-current={view === v ? "page" : undefined} onClick={() => setView(v)}>{VIEWS[v]}</button>)}
          </nav>
        )}
        <span className="grow" />
        <span className="who" title={me.subject}>{me.subject}</span>
        <button className="ghost sm" onClick={logout}>로그아웃</button>
      </header>
      {err && <p role="alert" className="alert page-msg">{err}</p>}
      {!me.chat && <p className="page-msg muted">채팅 사용 권한이 없습니다. 관리자에게 요청하세요.</p>}
      {view === "chat" && profiles && !profiles.length && !err && <p className="page-msg muted">{me.admin ? "프로파일이 없습니다. 위의 ‘프로파일 관리’에서 새 프로파일을 만드세요." : "관리자에게 프로파일 권한을 요청하세요."}</p>}
      {me.admin && view !== "chat" && <main className="admin"><div className="admin-inner">{view === "users" ? <Users me={me} /> : view === "keys" ? <Keys me={me} /> : <Profiles />}</div></main>}
      {chat && (
        <div className="cols">
          <aside id="side" className={open ? "side open" : "side"} aria-label="세션">
            {profiles && profiles.length > 1
              ? <select aria-label="프로파일" value={profile} onChange={(e) => { setProfile(e.target.value); setSession(null); }}>{profiles.map((n) => <option key={n}>{n}</option>)}</select>
              : <h3>프로파일 · {profile}</h3>}
            <Sessions profile={profile} canWriteBase={me.canWriteBaseSession} admin={me.admin} selected={session} onSelect={pick} />
          </aside>
          {open && <div className="scrim" aria-hidden="true" onClick={() => setNavOpen(false)} />}
          <main className="main">{session ? <Chat key={session.id} session={session} canSend={session.kind !== "base" || me.canWriteBaseSession} /> : <p className="empty">세션을 선택하세요.</p>}</main>
        </div>
      )}
    </div>
  );
}
