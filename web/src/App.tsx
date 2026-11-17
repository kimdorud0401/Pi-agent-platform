import { useEffect, useState } from "react";
import { api, errText } from "./api.ts";
import { Chat } from "./Chat.tsx";
import { Keys } from "./admin/Keys.tsx";
import { Profiles } from "./admin/Profiles.tsx";
import { Users } from "./admin/Users.tsx";
import { Sessions } from "./Sessions.tsx";
import type { SessionMeta } from "./Sessions.tsx";
import "./style.css";

export type Me = { subject: string; admin: boolean; profiles: string[]; canWriteBaseSession: boolean };

export function App({ me, onLogout }: { me: Me; onLogout: () => void }) {
  const [profiles, setProfiles] = useState<string[] | null>(null);
  const [profile, setProfile] = useState("");
  const [session, setSession] = useState<SessionMeta | null>(null);
  const [err, setErr] = useState("");
  const [view, setView] = useState<"chat" | "users" | "keys" | "profiles">("chat");
  useEffect(() => {
    api<{ name: string }[]>("/v1/profiles").then((l) => { const n = l.map((p) => p.name); setProfiles(n); setProfile((c) => c || n[0] || ""); }, (e) => { setErr(errText(e)); setProfiles([]); });
  }, []);
  const logout = async () => { await api("/auth/logout", { method: "POST" }).catch(() => {}); onLogout(); };
  return (
    <div className="app">
      <header className="top">
        {profiles && profiles.length > 1
          ? <select aria-label="프로파일" value={profile} onChange={(e) => { setProfile(e.target.value); setSession(null); }}>{profiles.map((n) => <option key={n}>{n}</option>)}</select>
          : <b>{profile}</b>}
        {me.admin && (["chat", "users", "keys", "profiles"] as const).map((v) => <button key={v} disabled={view === v} onClick={() => setView(v)}>{{ chat: "채팅", users: "사용자", keys: "인증키", profiles: "프로파일 관리" }[v]}</button>)}
        <span className="grow" />{me.subject} <button onClick={logout}>로그아웃</button>
      </header>
      {me.admin && view !== "chat" && <div className="admin">{view === "users" ? <Users /> : view === "keys" ? <Keys /> : <Profiles />}</div>}
      {err && <p role="alert" className="err">{err}</p>}
      {profiles && !profiles.length && !err && <p>관리자에게 프로파일 권한을 요청하세요.</p>}
      {profile && view === "chat" && (
        <div className="cols">
          <aside><Sessions profile={profile} canWriteBase={me.canWriteBaseSession} admin={me.admin} selected={session} onSelect={setSession} /></aside>
          <main>{session ? <Chat key={session.id} session={session} canSend={session.kind !== "base" || me.canWriteBaseSession} /> : <p className="muted">세션을 선택하세요.</p>}</main>
        </div>
      )}
    </div>
  );
}
