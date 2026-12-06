// 관문의 MCP 주소(<관문>/mcp, streamable HTTP)에 인증 키로 붙는 모듈. 외부 에이전트나 스크립트가 이 서비스의 에이전트를 도구로 쓴다.
// 필요한 패키지: @modelcontextprotocol/sdk (Node 22.19.0 이상)
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

// parent, task: 다른 세션이 일을 맡겨(delegate 도구) 만든 세션이면 그 세션의 id와 태스크 제목. 아니면 없다
export type Session = { id: string; profile: string; owner: string; lot?: string; name?: string; filesDir?: "pi"; model?: string; workspace?: string; contextPct?: number; parent?: string; task?: string; createdAt: string; lastUsedAt: string };
export type Profile = { name: string; agent: string; model: string; models: string[] };
export type SessionRef = { profile: string; id: string };
export type LibraryCategory = { name: string; description: string; kind: "lot" | "library" | "code"; wiki: boolean };
/** pages: log.md를 뺀 위키 페이지 수. 읽지 못하면 null(code 카테고리는 항상 null) */
export type LibraryItem = { name: string; pages: number | null; wikiUpdatedAt: string | null };
export type WikiPageInfo = { path: string; title: string; bytes: number; updatedAt: string };
/** 검색에 걸린 위키 줄 하나. line: 1부터 세는 줄 번호, text: 그 줄(200자까지) */
export type SearchHit = { category: string; item: string; path: string; title: string; line: number; text: string };
/** truncated: 한도(50건, 한 페이지 5건, 페이지 2,000개, 3초)에 닿아 덜 찾았다 */
export type SearchResult = { results: SearchHit[]; truncated: boolean };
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
    /** 볼 수 있는 라이브러리 카테고리(세션 없이 읽는다). lot도 카테고리 하나다. */
    library: async () => (await call<{ categories: LibraryCategory[] }>("list_library", {})).data.categories,
    /** 카테고리의 항목. 볼 수 없거나 없는 카테고리는 ToolError(error 404: category not found) */
    libraryItems: async (category: string) => (await call<{ items: LibraryItem[] }>("list_library_items", { category })).data.items,
    /** 한 항목의 위키 페이지 목록. lot의 위키는 category "lot", item은 lot 이름 */
    wikiPages: async (category: string, item: string) => (await call<{ pages: WikiPageInfo[] }>("list_wiki_pages", { category, item })).data.pages,
    /** 위키 페이지 본문. path는 wikiPages가 준 경로(/ 포함 가능) */
    wikiPage: async (category: string, item: string, path: string) => (await call<{ path: string; content: string }>("read_wiki_page", { category, item, path })).data,
    /** 볼 수 있는 위키에서 q(2~100자, 글자 그대로, 대소문자 무시)가 든 줄을 찾는다. 찾은 줄은 wikiPage로 연다 */
    searchWiki: async (q: string, opt: { category?: string; item?: string } = {}) => (await call<SearchResult>("search_wiki", { q, ...opt })).data,
    close: () => client.close(),
  };
}
