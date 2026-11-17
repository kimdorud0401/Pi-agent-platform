import { api } from "./api.ts";

export type Me = { subject: string; admin: boolean; profiles: string[]; canWriteBaseSession: boolean };

export function App({ me, onLogout }: { me: Me; onLogout: () => void }) {
  const logout = async () => { await api("/auth/logout", { method: "POST" }).catch(() => {}); onLogout(); };
  return (
    <div>
      <p>{me.subject} <button onClick={logout}>로그아웃</button></p>
    </div>
  );
}
