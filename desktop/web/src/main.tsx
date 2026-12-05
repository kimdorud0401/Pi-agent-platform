import { StrictMode, useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { api, setOnUnauthorized } from "./api.ts";
import { App } from "./App.tsx";
import type { Me } from "./App.tsx";
import { Login } from "./Login.tsx";
import { applyTheme, loadTheme } from "./theme.ts";
// Pretendard (OFL, public/licenses/pretendard.txt): one variable woff2 that Vite copies into dist; nothing is fetched from outside.
import "pretendard/dist/web/variable/pretendardvariable.css";

function Root() {
  const [me, setMe] = useState<Me | null | undefined>(undefined); // undefined = checking
  const load = useCallback(() => { api<Me>("/auth/me").then(setMe, () => setMe(null)); }, []);
  useEffect(() => { setOnUnauthorized(() => setMe(null)); load(); }, [load]);
  if (me === undefined) return <p className="boot" role="status">불러오는 중…</p>;
  return me ? <App me={me} onLogout={() => setMe(null)} /> : <Login onDone={load} />;
}

applyTheme(loadTheme());
createRoot(document.getElementById("root")!).render(<StrictMode><Root /></StrictMode>);
