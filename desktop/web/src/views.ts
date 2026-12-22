import { showMenu } from "./library.ts";

export const VIEWS = { chat: "채팅", library: "라이브러리", users: "사용자", keys: "인증키", profiles: "프로파일 관리", models: "모델 서버", sessions: "세션", status: "현황", servers: "서버", serverSettings: "서버 설정", skills: "스킬", extensions: "확장", mcp: "MCP", adminLibrary: "라이브러리", codeRepos: "코드 저장소", schedules: "예약", piVersions: "Pi 버전", usage: "사용량", audit: "감사 로그", feedback: "답 평가", profileTests: "프로파일 시험", settings: "설정" } as const;
export type View = keyof typeof VIEWS;
export type AdminView = Exclude<View, "chat" | "library" | "settings">;
// Top bar tabs. The admin tab holds the admin views (eighteen, nineteen in the desktop app), listed on its left in three groups (each admin key appears once).
export type Top = "chat" | "library" | "admin" | "settings";
const TABS: [Top, string][] = [["chat", "채팅"], ["library", "라이브러리"], ["admin", "관리"], ["settings", "설정"]];
export const topOf = (v: View): Top => (v === "chat" || v === "library" || v === "settings" ? v : "admin");
export const GROUPS: [string, AdminView[]][] = [["사용자·접근", ["users", "keys", "audit"]], ["에이전트 설정", ["profiles", "models", "skills", "extensions", "mcp", "adminLibrary", "codeRepos", "schedules", "piVersions"]], ["운영 현황", ["sessions", "servers", "serverSettings", "status", "usage", "feedback", "profileTests"]]];
// Views that need the desktop app's main process (bridge.ts); a plain browser neither lists nor opens them.
const APP_ONLY: View[] = ["piVersions"];
export const groupsFor = (app: boolean): [string, AdminView[]][] => GROUPS.map(([g, vs]) => [g, vs.filter((v) => app || !APP_ONLY.includes(v))]);
// hash: location.hash ("#users"); an unknown view, an admin view for a non-admin, or an app-only view outside the app opens the chat.
export const fromHash = (hash: string, admin: boolean, app = false): View => { const v = hash.slice(1); return Object.hasOwn(VIEWS, v) && (admin || topOf(v as View) !== "admin") && (app || !APP_ONLY.includes(v as View)) ? (v as View) : "chat"; };
// Every chat user keeps chat and library (even with no profile); admins get the admin tab; settings is for everyone.
export const tabsFor = (me: { admin: boolean; chat: boolean }): [Top, string][] => TABS.filter(([t]) => (t === "admin" ? me.admin : t === "settings" || showMenu(me)));
