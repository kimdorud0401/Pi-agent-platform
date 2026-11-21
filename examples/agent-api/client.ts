// 관문(gateway) API를 인증 키(Bearer)로 부르는 작은 모듈. 이 파일 하나만 복사해 가도 된다(Node 22 이상, 의존성 없음).
// 키는 서버 쪽 코드에서만 쓴다. 브라우저 화면 코드에 넣으면 사용자에게 노출되고, 다른 주소의 브라우저 호출은 CORS가 없어 막힌다.

export type Session = { id: string; profile: string; owner: string; lot?: string; name?: string; createdAt: string; lastUsedAt: string };
export type AgentEvent =
  | { type: "text"; delta: string }
  | { type: "tool_start"; name: string; args?: unknown }
  | { type: "tool_end"; name: string; ok: boolean }
  | { type: "done"; text: string; contextPct?: number | null }
  | { type: "error"; message: string; status?: number };

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export function agentClient(o: { url: string; key: string }) {
  const base = o.url.replace(/\/+$/, "");
  const call = async (method: string, path: string, body?: unknown): Promise<Response> => {
    const res = await fetch(base + path, {
      method,
      headers: { authorization: `Bearer ${o.key}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) {
      const j = await res.json().catch(() => null) as { error?: string } | null;
      throw new ApiError(res.status, j?.error ?? `HTTP ${res.status}`);
    }
    return res;
  };
  const json = async <T>(method: string, path: string, body?: unknown) => (await (await call(method, path, body)).json()) as T;
  const at = (s: { profile: string; id: string }) => `/v1/sessions/${encodeURIComponent(s.profile)}/${encodeURIComponent(s.id)}`;

  return {
    /** 이 키로 쓸 수 있는 프로파일 */
    profiles: () => json<{ name: string }[]>("GET", "/v1/profiles"),
    /** 프로파일의 세션 목록 */
    sessions: (profile: string) => json<Session[]>("GET", `/v1/sessions?profile=${encodeURIComponent(profile)}`),
    /** 새 세션. lot을 주면 그 lot에 묶인다 */
    createSession: (profile: string, opt: { lot?: string; name?: string } = {}) => json<Session>("POST", "/v1/sessions", { profile, ...opt }),
    deleteSession: async (s: { profile: string; id: string }) => { await call("DELETE", at(s)); },
    /**
     * 메시지를 보내고 답 전체를 돌려준다. onEvent를 주면 글자·도구 호출이 오는 대로 받는다.
     * 항상 스트림으로 받는다: 한 번에 받는 방식은 답이 300초를 넘으면 fetch가 먼저 끊는다.
     */
    async send(s: { profile: string; id: string }, message: string, onEvent?: (e: AgentEvent) => void): Promise<string> {
      const res = await call("POST", `${at(s)}/messages`, { message, stream: true });
      let done: string | undefined;
      const handle = (block: string) => {
        for (const line of block.split("\n")) {
          if (!line.startsWith("data:")) continue;
          let e: AgentEvent;
          try { e = JSON.parse(line.slice(5).trimStart()); } catch { continue; }
          onEvent?.(e);
          if (e.type === "error") throw new ApiError(e.status ?? 502, e.message);
          if (e.type === "done") done = e.text;
        }
      };
      let buf = "";
      const dec = new TextDecoder();
      for await (const chunk of res.body!) {
        buf = (buf + dec.decode(chunk, { stream: true })).replace(/\r\n/g, "\n");
        let i: number;
        while ((i = buf.indexOf("\n\n")) >= 0) { handle(buf.slice(0, i)); buf = buf.slice(i + 2); }
      }
      handle(buf + dec.decode());
      if (done === undefined) throw new ApiError(502, "stream ended without an answer");
      return done;
    },
  };
}
