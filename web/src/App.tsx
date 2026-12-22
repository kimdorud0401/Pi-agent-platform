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
import { showMenu } from "./library.ts";
import { leaveOk } from "./admin/unsaved.ts";
import { Servers } from "./admin/Servers.tsx";
import { ServerSettings } from "./admin/ServerSettings.tsx";
import { Users } from "./admin/Users.tsx";
import { ThemeToggle } from "./ui.tsx";
import { Icon } from "./icons.tsx";
import type { IconName } from "./icons.tsx";
import { Orb } from "./Orb.tsx";
import { loadNavMini, saveNavMini } from "./nav-mini.ts";
import { Sessions } from "./Sessions.tsx";
import type { SessionMeta } from "./Sessions.tsx";
import "./style.css";

export type Me = { subject: string; admin: boolean; profiles: string[]; chat: boolean; hasPassword?: boolean };

const VIEWS = { chat: "채팅", library: "라이브러리", users: "사용자", keys: "인증키", profiles: "프로파일 관리", models: "모델 서버", sessions: "세션", status: "현황", servers: "서버", settings: "서버 설정", skills: "스킬", extensions: "확장", mcp: "MCP", adminLibrary: "라이브러리", codeRepos: "코드 저장소", schedules: "예약", usage: "사용량", audit: "감사 로그", feedback: "답 평가", profileTests: "프로파일 시험" } as const;
type View = keyof typeof VIEWS;
// Left menu: chat first, then the admin views in groups (every VIEWS key appears once).
const GROUPS: [string, View[]][] = [["사용자·접근", ["users", "keys", "audit"]], ["에이전트 설정", ["profiles", "models", "skills", "extensions", "mcp", "adminLibrary", "codeRepos", "schedules"]], ["운영 현황", ["sessions", "servers", "settings", "status", "usage", "feedback", "profileTests"]]];
const ICON: Record<View, IconName> = { chat: "chat", library: "library", adminLibrary: "library", codeRepos: "folder", users: "users", keys: "key", profiles: "profiles", models: "models", sessions: "sessions", status: "status", servers: "servers", settings: "servers", skills: "skills", extensions: "mcp", mcp: "mcp", schedules: "clock", usage: "usage", audit: "audit", feedback: "up", profileTests: "audit" };
// Must match the breakpoints in style.css.
const PHONE = "(max-width: 720px)", MID = "(min-width: 721px) and (max-width: 1024px)";
function useMedia(q: string) {
  const [on, setOn] = useState(() => matchMedia(q).matches);
  useEffect(() => { const m = matchMedia(q), h = () => setOn(m.matches); h(); m.addEventListener("change", h); return () => m.removeEventListener("change", h); }, [q]);
  return on;
}
const fromHash = (admin: boolean): View => { const v = location.hash.slice(1); return Object.hasOwn(VIEWS, v) && (admin || v === "chat" || v === "library") ? (v as View) : "chat"; };

export function App({ me, onLogout }: { me: Me; onLogout: () => void }) {
  const [profiles, setProfiles] = useState<string[] | null>(null);
  const [models, setModels] = useState<Record<string, string[]>>({}); // per profile, default first
  const [profile, setProfile] = useState("");
  const [session, setSession] = useState<SessionMeta | null>(null);
  const [err, setErr] = useState("");
  const [view, setViewState] = useState<View>(() => fromHash(me.admin));
  const [pw, setPw] = useState(false);
  const [pwMsg, setPwMsg] = useState("");
  const viewRef = useRef(view);
  viewRef.current = view;
  // Leaving a tab with unsaved edits asks first; cancel stays (and restores the hash).
  const setView = (v: View) => {
    if (v !== viewRef.current && !leaveOk()) { history.replaceState(null, "", `#${viewRef.current}`); return; }
    setViewState(v); if (location.hash !== `#${v}`) history.replaceState(null, "", `#${v}`);
  }; // replaceState: no scroll jump; back/forward still handled via hashchange
  useEffect(() => { const h = () => setView(fromHash(me.admin)); window.addEventListener("hashchange", h); return () => window.removeEventListener("hashchange", h); }, [me.admin]);
  const [navOpen, setNavOpen] = useState(false); // phone width only; the drawer stays open while no session is chosen
  useEffect(() => {
    if (!me.chat || view !== "chat") return; // every chat route answers 403; re-read on return so a profile made on the admin screen shows up
    api<{ name: string; model: string; models?: string[] }[]>("/v1/profiles").then((l) => { const n = l.map((p) => p.name); setErr(""); setProfiles(n); setModels(Object.fromEntries(l.map((p) => [p.name, p.models ?? [p.model]]))); setProfile((c) => (n.includes(c) ? c : n[0] || "")); }, (e) => { setErr(errText(e)); setProfiles([]); });
  }, [me.chat, view]);
  const logout = async () => { await api("/auth/logout", { method: "POST" }).catch(() => {}); onLogout(); };
  const phone = useMedia(PHONE), mid = useMedia(MID);
  const toggle = useRef<HTMLButtonElement>(null);
  const chat = view === "chat" && !!profile;
  const navFloat = chat && mid; // mid width chat: the menu becomes an overlay so the conversation keeps room
  const open = navOpen || (chat && !session && phone); // phone drawer: the session list stays open while no session is chosen
  const drawer = showMenu(me); // every chat user keeps the menu in every view (chat, library, even with no profile); admins get the rest
  // A pick that hides the drawer moves focus to its toggle instead of dropping it to the page.
  const refocus = () => setTimeout(() => toggle.current?.focus()); // after render: the toggle may only now be shown
  const pick = (s: SessionMeta | null) => { setSession(s); if (s) { setNavOpen(false); if (phone) refocus(); } };
  // Mid width: leaving chat turns the overlay back into a visible column, so the clicked item keeps focus there.
  const go = (v: View) => { setView(v); setNavOpen(false); if ((mid && v === "chat") || (phone && !(v === "chat" && profile && !session))) refocus(); };
  const [mini, setMini] = useState(loadNavMini); // icon rail; CSS ignores it in the phone drawer and the mid-width overlay
  const flip = () => { setMini(!mini); saveNavMini(!mini); };
  const navItem = (v: View) => <button key={v} className="nav-item" title={mini ? VIEWS[v] : undefined} aria-label={mini ? VIEWS[v] : undefined} aria-current={view === v ? "page" : undefined} onClick={() => go(v)}><Icon name={ICON[v]} /><span>{VIEWS[v]}</span></button>;
  const nav = drawer && (
    <nav key="nav" className="nav" aria-label={me.admin ? "관리 메뉴" : "메뉴"}>
      {navItem("chat")}{navItem("library")}
      {me.admin && GROUPS.map(([g, vs], i) => (
        <div key={g} className="nav-group" role="group" aria-labelledby={`nav-g${i}`}>
          <p className="nav-head" id={`nav-g${i}`}>{g}</p>
          {vs.map(navItem)}
        </div>))}
      <button type="button" className="nav-item nav-collapse" title={mini ? "메뉴 펼치기" : "메뉴 접기"} aria-label={mini ? "메뉴 펼치기" : "메뉴 접기"} aria-expanded={!mini} onClick={flip}><Icon name="chevron" /><span>메뉴 접기</span></button>
    </nav>
  );
  const side = chat && (
    <aside key="side" className="side" aria-label="세션">
      {profiles && profiles.length > 1
        ? <select aria-label="프로파일" value={profile} onChange={(e) => { setProfile(e.target.value); setSession(null); }}>{profiles.map((n) => <option key={n}>{n}</option>)}</select>
        : <h3>프로파일 · {profile}</h3>}
      <Sessions profile={profile} subject={me.subject} selected={session} onSelect={pick} />
    </aside>
  );
  return (
    <div className={`app${navFloat ? " nav-float" : ""}${mini ? " nav-mini" : ""}`}>
      <header className="top">
        {drawer && <button ref={toggle} className="ghost icon navtoggle" aria-label="메뉴" aria-expanded={open} aria-controls="drawer" onClick={() => setNavOpen(!open)}><Icon name="menu" /></button>}
        <span className="brand"><Icon name="logo" />Agent Chat</span>
        <span className="grow" />
        <ThemeToggle />
        <span className="who" title={me.subject}>{me.subject}</span>
        {me.hasPassword && <button className="ghost sm" onClick={() => { setPw(!pw); setPwMsg(""); }}>비밀번호 변경</button>}
        <button className="ghost sm" onClick={logout}>로그아웃</button>
      </header>
      {/* Above .cols so the phone drawer and its scrim never cover these */}
      {pw && <div className="page-msg"><Password onClose={(done) => { setPw(false); if (done) setPwMsg("비밀번호를 바꿨습니다"); }} /></div>}
      {pwMsg && <div className="page-msg"><p role="status" className="status">{pwMsg}</p></div>}
      {err && <div className="page-msg"><p role="alert" className="alert">{err}</p></div>}
      {!me.chat && <div className="page-msg"><p className="alert info">채팅 사용 권한이 없습니다. 관리자에게 요청하세요.</p></div>}
      {view === "chat" && profiles && !profiles.length && !err && <div className="page-msg"><p className="alert info">{me.admin ? "프로파일이 없습니다. 메뉴의 ‘프로파일 관리’에서 새 프로파일을 만드세요." : "관리자에게 프로파일 권한을 요청하세요."}</p></div>}
      <div className="cols">
        {/* phone chat: session list first (DOM order = focus order); otherwise menu | sessions */}
        {drawer && <div id="drawer" className={open ? "drawer open" : "drawer"}>{phone ? [side, nav] : [nav, side]}</div>}
        {drawer && open && <div className="scrim" aria-hidden="true" onClick={() => setNavOpen(false)} />}
        <div className="content">
          {view === "library" && me.chat && <main className="admin"><div className="admin-inner"><Library /></div></main>}
          {me.admin && view !== "chat" && view !== "library" && <main className="admin"><div className="admin-inner">{view === "users" ? <Users me={me} /> : view === "keys" ? <Keys /> : view === "servers" ? <Servers /> : view === "settings" ? <ServerSettings /> : view === "audit" ? <Audit /> : view === "feedback" ? <FeedbackView /> : view === "profileTests" ? <ProfileTests /> : view === "usage" ? <Usage /> : view === "skills" ? <Skills /> : view === "extensions" ? <Extensions /> : view === "mcp" ? <McpServers /> : view === "adminLibrary" ? <LibraryAdmin /> : view === "codeRepos" ? <CodeRepos /> : view === "schedules" ? <Schedules /> :view === "models" ? <ModelServers /> : view === "sessions" ? <AllSessions /> : view === "status" ? <Status /> : <Profiles />}</div></main>}
          {chat && <main className="main">{session ? <Chat key={session.id} session={session} models={models[profile] ?? []} onMeta={(m) => setSession((s) => (s && s.id === m.id && s.profile === m.profile ? m : s))} /> : <><Orb /><p className="empty">세션을 선택하세요.</p></>}</main>}
        </div>
      </div>
    </div>
  );
}
