// 관문의 MCP 주소(<관문>/mcp, streamable HTTP)에 인증 키로 붙는 모듈. 외부 에이전트나 스크립트가 이 서비스의 에이전트를 도구로 쓴다.
// 필요한 패키지: @modelcontextprotocol/sdk (Node 22.19.0 이상)
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export type Session = { id: string; profile: string; owner: string; lot?: string; name?: string; filesDir?: "pi"; model?: string; workspace?: string; extraPaths?: { path: string; write?: boolean }[]; contextPct?: number; createdAt: string; lastUsedAt: string };
export type Profile = { name: string; agent: string; model: string; models: string[] };
export type SessionRef = { profile: string; id: string };
export class ToolError extends Error {}

export async function connectAgentMcp(o: { url: string; key: string; name?: string }) {
  const client = new Client({ name: o.name ?? "agent-mcp-example", version: "0.1.0" });
  const base = o.url.replace(/\/+$/, "");
  await client.connect(new StreamableHTTPClientTransport(new URL(base.endsWith("/mcp") ? base : `${base}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${o.key}` } },
  }));
  // 도구 실패(권한 없음, 없는 세션, 한도 초과 등)는 isError로 온다: ToolError로 던진다.
  const call = async <T>(name: string, args: Record<string, unknown>, onProgress?: (message: string) => void, timeoutMs = 60_000): Promise<{ data: T; text: string }> => {
    const r: any = await client.callTool({ name, arguments: args }, undefined, {
      timeout: timeoutMs,
      ...(onProgress ? { onprogress: (p: { message?: string }) => { if (p.message) onProgress(p.message); }, resetTimeoutOnProgress: true } : {}),
    });
    const text = (r.content ?? []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("");
    if (r.isError) throw new ToolError(text || `${name} failed`);
    return { data: r.structuredContent as T, text };
  };

  return {
    /** 서버가 내는 도구 목록(이름, 설명, 입력 스키마) */
    tools: async () => (await client.listTools()).tools,
    profiles: async () => (await call<{ profiles: Profile[] }>("list_profiles", {})).data.profiles,
    sessions: async (profile: string, lot?: string) => (await call<{ sessions: Session[] }>("list_sessions", { profile, ...(lot ? { lot } : {}) })).data.sessions,
    createSession: async (profile: string, opt: { lot?: string; name?: string } = {}) => (await call<Session>("create_session", { profile, ...opt })).data,
    /**
     * 메시지를 보내고 답이 끝날 때까지 기다려 답 전체를 돌려준다. onProgress를 주면 진행(글자 조각, "tool: 이름")을 받는다.
     * 연결이 끊겨도 실행은 계속되므로, 실패하면 다시 보내기 전에 history로 확인한다.
     */
    send: async (s: SessionRef, message: string, onProgress?: (message: string) => void, timeoutSec = 600) =>
      (await call<{ text: string }>("send_message", { profile: s.profile, id: s.id, message, timeoutSec }, onProgress, (timeoutSec + 30) * 1000)).text,
    history: async (s: SessionRef) => (await call<{ messages: unknown[] }>("get_history", { profile: s.profile, id: s.id })).data.messages,
    abort: async (s: SessionRef) => { await call("abort", { profile: s.profile, id: s.id }); },
    close: () => client.close(),
  };
}
