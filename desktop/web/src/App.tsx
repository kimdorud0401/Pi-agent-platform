import { useEffect, useRef, useState } from "react";
import { api, errText } from "./api.ts";
import { Chat } from "./Chat.tsx";
import { Audit } from "./admin/Audit.tsx";
import { Feedback as FeedbackView } from "./admin/Feedback.tsx";
import { Usage } from "./admin/Usage.tsx";
import { Skills } from "./admin/Skills.tsx";
import { Extensions } from "./admin/Extensions.tsx";
import { AllSessions } from "./admin/AllSessions.tsx";
import { Status } from "./admin/Status.tsx";
import { Keys } from "./admin/Keys.tsx";
import { Password } from "./admin/Password.tsx";
import { ModelServers } from "./admin/ModelServers.tsx";
import { McpServers } from "./admin/McpServers.tsx";
import { Library as LibraryAdmin } from "./admin/Library.tsx";
import { CodeRepos } from "./admin/CodeRepos.tsx";
import { Schedules } from "./admin/Schedules.tsx";
import { ProfileTests } from "./admin/ProfileTests.tsx";
import { Library } from "./Library.tsx";
import { Profiles } from "./admin/Profiles.tsx";
import { PiVersions } from "./admin/PiVersions.tsx";
import { fromHash as viewOf, groupsFor, tabsFor, topOf, VIEWS } from "./views.ts";
import type { AdminView, View } from "./views.ts";
import { leaveOk } from "./admin/unsaved.ts";
import { Servers } from "./admin/Servers.tsx";
import { ServerSettings } from "./admin/ServerSettings.tsx";
import { Users } from "./admin/Users.tsx";
import { bridge } from "./bridge.ts";
import type { Card } from "./bridge.ts";
import { ipcMessage } from "./start-cards.ts";
import { Settings } from "./Settings.tsx";
import { Icon } from "./icons.tsx";
import type { IconName } from "./icons.tsx";
import { EmptyChat } from "./EmptyChat.tsx";
import { Sessions } from "./Sessions.tsx";
import type { SessionMeta } from "./Sessions.tsx";
import "./style.css";

const fromHash = (admin: boolean) => viewOf(location.hash, admin, !!bridge());

export type Me = { subject: string; admin: boolean; profiles: string[]; chat: boolean; hasPassword?: boolean };

const ICON: Record<AdminView, IconName> = { adminLibrary: "library", codeRepos: "folder", users: "users", keys: "key", profiles: "profiles", models: "models", sessions: "sessions", status: "status", servers: "servers", serverSettings: "servers", skills: "skills", extensions: "mcp", mcp: "mcp", schedules: "clock", piVersions: "box", usage: "usage", audit: "audit", feedback: "up", profileTests: "audit" };

export function App({ me, onLogout }: { me: Me; onLogout: () => void }) {
  const [profiles, setProfiles] = useState<string[] | null>(null);
  const [models, setModels] = useState<Record<string, string[]>>({}); // per profile, default first
  const [profile, setProfile] = useState("");
  const [session, setSession] = useState<SessionMeta | null>(null);
  const [listStale, setListStale] = useState(0); // bumped when the chat sees a new child session, so the list of sessions reads again
  const [err, setErr] = useState("");
  const [view, setViewState] = useState<View>(() => fromHash(me.admin));
  const [pw, setPw] = useState(false);
  const [pwMsg, setPwMsg] = useState("");
  const [cards, setCards] = useState<Card[]>([]); // start cards from the app's file; none outside the app
  const [cardsErr, setCardsErr] = useState("");
  const [cardsReady, setCardsReady] = useState(() => !bridge()); // settings stay shut until the first read ends (outside the app there is nothing to read)
  useEffect(() => { bridge()?.readCards().then((r) => { setCards(r.cards); setCardsErr(r.error ?? ""); }, (e) => setCardsErr(ipcMessage(e))).then(() => setCardsReady(true)); }, []);
  const [starting, setStarting] = useState(false); // a session is being made from the empty chat: the profile cannot change under it
  const [starter, setStarter] = useState<{ id: string; text: string } | null>(null); // the first message of a session made from the empty chat
  const [modelSlot, setModelSlot] = useState<HTMLElement | null>(null); // the chat puts its model select here
  const viewRef = useRef(view);
  viewRef.current = view;
  const lastAdmin = useRef<AdminView>(topOf(view) === "admin" ? (view as AdminView) : "users"); // the admin tab reopens the view left last
  if (topOf(view) === "admin") lastAdmin.current = view as AdminView;
  // Leaving a tab with unsaved edits asks first; cancel stays (and restores the hash).
  const setView = (v: View) => {
    if (v !== viewRef.current && !leaveOk()) { history.replaceState(null, "", `#${viewRef.current}`); return; }
    setViewState(v); if (location.hash !== `#${v}`) history.replaceState(null, "", `#${v}`);
  }; // replaceState: no scroll jump; back/forward still handled via hashchange
  useEffect(() => { const h = () => setView(fromHash(me.admin)); window.addEventListener("hashchange", h); return () => window.removeEventListener("hashchange", h); }, [me.admin]);
  useEffect(() => {
    if (!me.chat || view !== "chat") return; // every chat route answers 403; re-read on return so a profile made on the admin screen shows up
    api<{ name: string; model: string; models?: string[] }[]>("/v1/profiles").then((l) => { const n = l.map((p) => p.name); setErr(""); setProfiles(n); setModels(Object.fromEntries(l.map((p) => [p.name, p.models ?? [p.model]]))); setProfile((c) => (n.includes(c) ? c : n[0] || "")); }, (e) => { setErr(errText(e)); setProfiles([]); });
  }, [me.chat, view]);
  const logout = async () => { await api("/auth/logout", { method: "POST" }).catch(() => {}); onLogout(); };
  const chat = view === "chat" && !!profile;
  const top = topOf(view);
  const tabs = tabsFor(me);
  const navItem = (v: AdminView) => <button key={v} className="nav-item" aria-current={view === v ? "page" : undefined} onClick={() => setView(v)}><Icon name={ICON[v]} /><span>{VIEWS[v]}</span></button>;
  const nav = me.admin && top === "admin" && (
    <nav className="nav" aria-label="관리 메뉴">
      {groupsFor(!!bridge()).map(([g, vs], i) => (
        <div key={g} className="nav-group" role="group" aria-labelledby={`nav-g${i}`}>
          <p className="nav-head" id={`nav-g${i}`}>{g}</p>
          {vs.map(navItem)}
        </div>))}
    </nav>
  );
  const side = chat && (
    <aside className="side" aria-label="세션">
      <Sessions profile={profile} subject={me.subject} selected={session} onSelect={setSession} refresh={listStale} />
    </aside>
  );
  return (
    <div className="app">
      <header className="top">
        <span className="brand"><img src="/brand/icon.png" alt="" width={28} height={28} />MAGENTA</span>
        <nav className="tabs" aria-label="메뉴">
          {tabs.map(([t, label]) => <button key={t} type="button" className="tab" aria-current={top === t ? "page" : undefined} onClick={() => setView(t === "admin" ? lastAdmin.current : t)}>{label}</button>)}
        </nav>
        <span className="grow" />
        {chat && (profiles && profiles.length > 1
          ? <select aria-label="프로파일" value={profile} disabled={starting} onChange={(e) => { setProfile(e.target.value); setSession(null); }}>{profiles.map((n) => <option key={n}>{n}</option>)}</select>
          : <span className="chip" title={profile}>프로파일 · {profile}</span>)}
        <span className="model-slot" ref={setModelSlot} />
        <span className="who" title={me.subject}>{me.subject}</span>
        {me.hasPassword && <button className="ghost sm" onClick={() => { setPw(!pw); setPwMsg(""); }}>비밀번호 변경</button>}
        <button className="ghost sm" onClick={logout}>로그아웃</button>
      </header>
      {pw && <div className="page-msg"><Password onClose={(done) => { setPw(false); if (done) setPwMsg("비밀번호를 바꿨습니다"); }} /></div>}
      {pwMsg && <div className="page-msg"><p role="status" className="status">{pwMsg}</p></div>}
      {err && <div className="page-msg"><p role="alert" className="alert">{err}</p></div>}
      {!me.chat && <div className="page-msg"><p className="alert info">채팅 사용 권한이 없습니다. 관리자에게 요청하세요.</p></div>}
      {view === "chat" && profiles && !profiles.length && !err && <div className="page-msg"><p className="alert info">{me.admin ? "프로파일이 없습니다. 위쪽 메뉴 ‘관리’의 ‘프로파일 관리’에서 새 프로파일을 만드세요." : "관리자에게 프로파일 권한을 요청하세요."}</p></div>}
      <div className="cols">
        {nav}{side}
        <div className="content">
          {view === "library" && me.chat && <main className="admin"><div className="admin-inner"><Library /></div></main>}
          {view === "settings" && <Settings ready={cardsReady} cards={cards} cardsErr={cardsErr} profiles={profiles ?? []} onSaved={(c) => { setCards(c); setCardsErr(""); }} />}
          {me.admin && top === "admin" && <main className="admin"><div className="admin-inner">{view === "users" ? <Users me={me} /> : view === "keys" ? <Keys /> : view === "servers" ? <Servers /> : view === "serverSettings" ? <ServerSettings /> : view === "audit" ? <Audit /> : view === "feedback" ? <FeedbackView /> : view === "profileTests" ? <ProfileTests /> : view === "usage" ? <Usage /> : view === "skills" ? <Skills /> : view === "extensions" ? <Extensions /> : view === "mcp" ? <McpServers /> : view === "adminLibrary" ? <LibraryAdmin /> : view === "codeRepos" ? <CodeRepos /> : view === "schedules" ? <Schedules /> : view === "piVersions" ? <PiVersions cowork={bridge()!} /> : view === "models" ? <ModelServers /> : view === "sessions" ? <AllSessions /> : view === "status" ? <Status /> : <Profiles />}</div></main>}
          {chat && <main className="main">{session ? <Chat key={session.id} session={session} models={models[profile] ?? []} modelSlot={modelSlot} first={starter?.id === session.id ? starter.text : undefined} onFirstSent={() => setStarter(null)} onMeta={(m) => setSession((s) => (s && s.id === m.id && s.profile === m.profile ? m : s))} onOpen={setSession} onListStale={() => setListStale((n) => n + 1)} /> : <EmptyChat key={profile} profile={profile} cards={cards} onBusy={setStarting} onStart={(s, text) => { setStarter({ id: s.id, text }); setSession(s); }} />}</main>}
        </div>
      </div>
    </div>
  );
}
