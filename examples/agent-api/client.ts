// 관문(gateway) API를 인증 키(Bearer)로 부르는 작은 모듈. 이 파일 하나만 복사해 가도 된다(Node 22.19.0 이상, 의존성 없음).
// 키는 서버 쪽 코드에서만 쓴다. 브라우저 화면 코드에 넣으면 사용자에게 노출되고, 다른 주소의 브라우저 호출은 CORS가 없어 막힌다.

/** group: 세션 묶음 id. 지워진 묶음의 id가 남아 있을 수 있다(묶음 없음으로 본다) */
// parent, task: 다른 세션이 일을 맡겨(delegate 도구) 만든 세션이면 그 세션의 id와 태스크 제목. 아니면 없다
export type Session = { id: string; profile: string; owner: string; lot?: string; name?: string; filesDir?: "pi"; model?: string; workspace?: string; group?: string; contextPct?: number; parent?: string; task?: string; createdAt: string; lastUsedAt: string };
// 일 나눠 맡기기로 이 세션이 맡긴 태스크 하나(GET /v1/sessions/<프로파일>/<id>/tasks). session: 맡은 세션의 id(메시지를 받기 전에 실패해
// 그 세션을 지운 태스크에는 없다). now: 도는 동안 맡은 세션의 마지막 도구("tool: <이름>")나 답의 끝 200자.
// reason: done이 아닌 태스크가 끝난 까닭(영어 문장. 알려진 오류가 아니면 "internal error")
export type TaskRecord = { id: string; title: string; session?: string; state: "queued" | "running" | "done" | "failed" | "stopped" | "timeout"; createdAt: string; startedAt?: string; endedAt?: string; now?: string; reason?: string };

/** 세션 묶음 하나. 내 것만, 프로파일마다 따로 있다. workspace: 이 묶음에서 만드는 세션의 기본 워크스페이스 */
export type SessionGroup = { id: string; name: string; workspace?: string };
/** 프로파일 하나. models는 이 프로파일의 채팅에서 고를 수 있는 모델(기본 모델이 맨 앞) */
export type Profile = { name: string; agent: string; model: string; models: string[] };

// ---- 메시지 JSON 형식 (POST /v1/sessions/<프로파일>/<세션>/messages) ----
/** 요청 본문. 이 밖의 칸은 서버가 400으로 거절한다. */
export type MessageRequest = {
  message: string;      // 1~1,000,000자
  timeoutSec?: number;  // 1~3600. 이 시간 안에 답이 끝나지 않으면 실패
  files?: string[];     // 세션에 미리 올린 첨부 파일 이름, 10개까지
  cards?: boolean;      // true면 이 턴에서 card 사건을 보여 주고 answerCard로 답할 수 있다고 밝힌다(확인 카드). 사람이 붙어 있을 때만 보낸다
};
/** 답. 스트림에서는 마지막 done 사건에 실려 온다. stream을 끄면 응답 본문이 이 모양인데 text와 structured만 온다. */
export type MessageReply<T = unknown> = {
  text: string;                               // 답 전체
  structured?: T;                             // 프로파일에 responseSchema가 있을 때만: 그 스키마에 맞춘 JSON
  at?: number;                                // 턴이 끝난 서버 시각(ms). 답 평가를 보낼 때 answerAt으로 되돌려 준다
  contextPct?: number | null;                 // 모델 문맥 사용률(%)
  usage?: { input: number; output: number };  // 이 차례에 쓴 토큰
};
/**
 * 확인 카드 사건(카드 하나당 열림 한 번, 닫힘 한 번. 같은 id). 열림에는 카드 내용과 expiresAt(서버 시계)이 오고, 닫힘의 state가 끝난 모양이다.
 * answered의 picked는 선택지 번호(0부터), text는 직접 입력한 글이다.
 */
export type OpenCard =
  | { type: "card"; id: string; state: "open"; kind: "question"; expiresAt: string; questions: { question: string; options: string[]; multiple: boolean }[] }
  | { type: "card"; id: string; state: "open"; kind: "approval"; expiresAt: string; title: string; rows: { name: string; value: string }[]; note?: string };
export type CardEvent =
  | OpenCard
  | { type: "card"; id: string; state: "answered"; answers: { picked: number[]; text: string }[] }
  | { type: "card"; id: string; state: "approved" | "no_answer" | "cancelled" }
  | { type: "card"; id: string; state: "rejected"; reason: string };
/** 카드에 대한 답 본문(POST …/card). 질문 카드는 answers만, 승인 카드는 approve(와 거절할 때 reason)만 */
export type CardAnswer =
  | { id: string; answers: { picked: number[]; text: string }[] }
  | { id: string; approve: boolean; reason?: string };
/** 스트림 사건: `data: <JSON>` 한 줄이 사건 하나. done이나 error가 마지막이다. */
export type AgentEvent =
  | { type: "text"; delta: string }
  | { type: "tool_start"; name: string; args?: unknown }
  | { type: "tool_end"; name: string; ok: boolean; error?: string }  // error: ok가 false일 때 도구가 낸 실패 글(2000자에서 자르고 "…")
  | ({ type: "done" } & MessageReply)
  | { type: "error"; message: string; status?: number }
  | CardEvent;  // cards: true로 밝힌 턴에서만 온다(붙는 스트림에서는 밝히지 않아도 온다)
/**
 * 도는 답에 붙은 스트림의 사건(GET /v1/sessions/<프로파일>/<세션>/stream). 글·도구 사건은 메시지 스트림과 같고 done·error는 없다.
 * gap: 기록이 길어(2 MiB) 앞부분을 버렸다(맨 앞에 한 번). end: 그 턴이 끝났다(마지막). 답의 마지막 모양(사용량, 오류)은 기록을 다시 읽어 얻는다.
 */
export type AttachEvent = Extract<AgentEvent, { type: "text" | "tool_start" | "tool_end" | "card" }> | { type: "gap" } | { type: "end" };
// ---- 자료 라이브러리 (GET /v1/library...) ----
export type LibraryCategory = { name: string; description: string; kind: "lot" | "library" | "code"; wiki: boolean };
/** pages: log.md를 뺀 위키 페이지 수. 읽지 못하면 null(code 카테고리는 항상 null) */
export type LibraryItem = { name: string; pages: number | null; wikiUpdatedAt: string | null };
export type WikiPageInfo = { path: string; title: string; bytes: number; updatedAt: string };
/** 검색에 걸린 위키 줄 하나. line: 1부터 세는 줄 번호, text: 그 줄(200자까지) */
export type SearchHit = { category: string; item: string; path: string; title: string; line: number; text: string };
/** truncated: 한도(50건, 한 페이지 5건, 페이지 2,000개, 3초)에 닿아 덜 찾았다 */
export type SearchResult = { results: SearchHit[]; truncated: boolean };
/** 위키가 꺼진 카테고리의 원본 파일 하나. path는 항목 폴더 기준(/ 포함 가능) */
export type SourceFileInfo = { path: string; bytes: number; updatedAt: string };
/** truncated: 2,000개나 8단계 아래 폴더에서 잘렸다 */
export type SourceFileList = { files: SourceFileInfo[]; truncated: boolean };
/** 원본 파일의 글. bytes: 파일 전체 크기, truncated: 앞 256 KiB만 왔다 */
export type SourceText = { path: string; bytes: number; content: string; truncated: boolean };
/** HTTP 오류 본문 */
export type ErrorBody = { error: string };

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export function agentClient(o: { url: string; key: string }) {
  const base = o.url.replace(/\/+$/, "");
  const call = async (method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<Response> => {
    const res = await fetch(base + path, {
      method, signal,
      headers: { authorization: `Bearer ${o.key}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) {
      const j = await res.json().catch(() => null) as Partial<ErrorBody> | null;
      throw new ApiError(res.status, j?.error ?? `HTTP ${res.status}`);
    }
    return res;
  };
  const json = async <T>(method: string, path: string, body?: unknown) => (await (await call(method, path, body)).json()) as T;
  const at = (s: { profile: string; id: string }) => `/v1/sessions/${encodeURIComponent(s.profile)}/${encodeURIComponent(s.id)}`;
  const enc = encodeURIComponent;
  const wikiAt = (category: string, item: string) => `/v1/library/${enc(category)}/${enc(item)}/wiki`;
  // SSE 응답의 `data:` 사건을 오는 대로 on에 넘긴다(묶음 사이 `: ping` 줄은 건너뛴다). on이 던지면 읽기를 멈춘다.
  const events = async (res: Response, on: (e: any) => void) => {
    const handle = (block: string) => {
      for (const line of block.split("\n")) {
        if (!line.startsWith("data:")) continue;
        let e: unknown;
        try { e = JSON.parse(line.slice(5).trimStart()); } catch { continue; }
        on(e);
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
  };

  return {
    /** 이 키로 쓸 수 있는 프로파일 */
    profiles: () => json<Profile[]>("GET", "/v1/profiles"),
    /** 프로파일의 세션 목록 */
    sessions: (profile: string) => json<Session[]>("GET", `/v1/sessions?profile=${encodeURIComponent(profile)}`),
    /** 새 세션. lot을 주면 그 lot에 묶인다. group을 주면 그 세션 묶음에 들고, workspace를 주지 않았으면 묶음의 워크스페이스를 쓴다 */
    createSession: (profile: string, opt: { lot?: string; name?: string; workspace?: string; group?: string } = {}) => json<Session>("POST", "/v1/sessions", { profile, ...opt }),
    /** 세션을 지운다. 이 세션이 일을 맡겨 만든 세션(parent가 이 세션)도 함께 지워진다 */
    deleteSession: async (s: { profile: string; id: string }) => { await call("DELETE", at(s)); },
    /** 이 세션이 일 나눠 맡기기로 맡긴 태스크 목록. 맡긴 적이 없으면 [] */
    tasks: async (s: { profile: string; id: string }) => (await json<{ tasks: TaskRecord[] }>("GET", `${at(s)}/tasks`)).tasks,
    /** 세션을 내 묶음으로 옮긴다. null은 묶음에서 뺀다. 내 세션만 옮길 수 있다 */
    moveSession: (s: { profile: string; id: string }, group: string | null) => json<Session>("PUT", `${at(s)}/group`, { group }),
    /** 내 세션 묶음 목록(이 프로파일) */
    sessionGroups: async (profile: string) => (await json<{ groups: SessionGroup[] }>("GET", `/v1/session-groups?profile=${enc(profile)}`)).groups,
    /** 이름은 1~60자, 같은 이름은 409, 50개를 넘으면 422 ApiError */
    createSessionGroup: (profile: string, g: { name: string; workspace?: string }) => json<SessionGroup>("POST", "/v1/session-groups", { profile, ...g }),
    /** 통째로 바꾼다: workspace를 빼면 지워진다 */
    updateSessionGroup: (profile: string, id: string, g: { name: string; workspace?: string }) => json<SessionGroup>("PUT", `/v1/session-groups/${enc(profile)}/${enc(id)}`, g),
    /** 묶음만 지운다. 그 안의 세션은 남는다 */
    deleteSessionGroup: async (profile: string, id: string) => { await call("DELETE", `/v1/session-groups/${enc(profile)}/${enc(id)}`); },
    /** 이 키로 볼 수 있는 라이브러리 카테고리 */
    library: async () => (await json<{ categories: LibraryCategory[] }>("GET", "/v1/library")).categories,
    /** 카테고리의 항목. 볼 수 없거나 없는 카테고리는 404 ApiError */
    libraryItems: async (category: string) => (await json<{ items: LibraryItem[] }>("GET", `/v1/library/${enc(category)}/items`)).items,
    /** 항목의 위키 페이지 목록 */
    wikiPages: async (category: string, item: string) => (await json<{ pages: WikiPageInfo[] }>("GET", wikiAt(category, item))).pages,
    /** 위키 페이지 본문. path는 wikiPages가 준 경로(/ 포함 가능) */
    wikiPage: (category: string, item: string, path: string) =>
      json<{ path: string; content: string }>("GET", `${wikiAt(category, item)}/${path.split("/").map(enc).join("/")}`),
    /** 볼 수 있는 위키에서 q(2~100자, 글자 그대로, 대소문자 무시)가 든 줄을 찾는다. 관문이 바쁘면 503 ApiError */
    searchWiki: (q: string, opt: { category?: string; item?: string } = {}) =>
      json<SearchResult>("GET", `/v1/library/search?${new URLSearchParams(Object.entries({ q, ...opt }).filter((e): e is [string, string] => e[1] !== undefined))}`),
    /** 위키가 꺼진 카테고리의 항목 원본 파일 목록. 관문의 원본 보기가 꺼져 있으면(LIBRARY_SOURCE_VIEW=true와 LIBRARY_ROOTS가 함께 있어야 켜짐) 404 ApiError(source view is off) */
    sourceFiles: (category: string, item: string) => json<SourceFileList>("GET", `/v1/library/${enc(category)}/${enc(item)}/files`),
    /** 원본 파일의 앞 256 KiB를 글로. 글 파일이 아니면 415 ApiError(not a text file) */
    sourceFile: (category: string, item: string, path: string) =>
      json<SourceText>("GET", `/v1/library/${enc(category)}/${enc(item)}/files/${path.split("/").map(enc).join("/")}`),
    /**
     * 메시지(문자열 또는 MessageRequest)를 보내고 MessageReply를 돌려준다. onEvent를 주면 글자·도구 호출이 오는 대로 받는다.
     * 항상 스트림으로 받는다: 한 번에 받는 방식은 답이 300초를 넘으면 fetch가 먼저 끊는다.
     */
    async send<T = unknown>(s: { profile: string; id: string }, msg: string | MessageRequest, onEvent?: (e: AgentEvent) => void): Promise<MessageReply<T>> {
      const req: MessageRequest = typeof msg === "string" ? { message: msg } : msg;
      const res = await call("POST", `${at(s)}/messages`, { ...req, stream: true });
      let done: MessageReply<T> | undefined;
      await events(res, (e: AgentEvent) => {
        onEvent?.(e);
        if (e.type === "error") throw new ApiError(e.status ?? 502, e.message);
        if (e.type === "done") { const { type: _, ...reply } = e; done = reply as MessageReply<T>; }
      });
      if (done === undefined) throw new ApiError(502, "stream ended without an answer");
      return done;
    },
    /** 세션 상태. running: 답이 도는 중. card: 답을 기다리는 카드(열림 사건. running이 참일 때만 있다). 화면을 다시 열 때 기다리는 카드를 찾는 데 쓴다 */
    status: (s: { profile: string; id: string }) => json<{ running: boolean; card?: OpenCard }>("GET", at(s)),
    /**
     * 확인 카드에 답한다(POST …/card, 204). 세션의 주인만 답할 수 있다(관리자도 다른 사람 세션은 403 forbidden).
     * 400 answer does not match the card, 404 card not found, 409 card already answered, 410 card expired는 ApiError다.
     * 카드가 닫혔는지는 이 호출이 아니라 스트림의 card 사건으로 안다.
     */
    answerCard: async (s: { profile: string; id: string }, answer: CardAnswer) => { await call("POST", `${at(s)}/card`, answer); },
    /**
     * 세션의 기록(Pi의 메시지 목록). 답이 도는 중이면 그 답이 끝날 때까지 기다린다.
     * live: 답이 끝나기를 기다리지 않고 지금까지를 준다(끝난 메시지까지. 흘러나오는 중인 글은 없으니 attach로 받는다). 에이전트가 뜨는 중이면
     * 뜰 때까지, 3초 안에 답하지 않으면 답이 끝날 때까지 기다린다. 이번 질문은 attach의 첫 사건 뒤에 읽어야 확실히 들어 있다
     */
    messages: async (s: { profile: string; id: string }, opt: { live?: boolean } = {}) =>
      (await json<{ messages: unknown[] }>("GET", `${at(s)}/messages${opt.live ? "?live=1" : ""}`)).messages,
    /**
     * 세션의 워크스페이스나 추가 경로에 있는 이미지 파일 하나(png·jpg·jpeg·gif·webp·svg, 8 MB까지)의 바이트와 `Content-Type`. 상대 경로는 세션의 워크스페이스 기준이다.
     * 없거나 못 읽는 모든 경우가 404 `image not found`(이유를 가르지 않는다), 8 MB를 넘으면 413, path가 비면 400이다.
     */
    image: async (s: { profile: string; id: string }, path: string) => {
      const res = await call("GET", `${at(s)}/image?path=${encodeURIComponent(path)}`);
      return { type: res.headers.get("content-type") ?? "", bytes: new Uint8Array(await res.arrayBuffer()) };
    },
    /**
     * 도는 답에 붙는다: 지금까지의 사건(앞을 버렸으면 먼저 gap)과 이후 사건을 onEvent로 받다가 end나 연결이 끊기면 돌아온다.
     * 도는 답이 없거나 그 답에 이미 32개가 붙어 있으면 바로 false. 읽지 않아 4 MiB가 쌓이면 서버가 끊는다(오류). 받기만 하므로 signal로 끊어도 답은 서버에서 계속 돈다(멈추려면 POST …/abort).
     */
    async attach(s: { profile: string; id: string }, onEvent: (e: AttachEvent) => void, signal?: AbortSignal): Promise<boolean> {
      const res = await call("GET", `${at(s)}/stream`, undefined, signal);
      if (res.status === 204) return false;
      await events(res, onEvent);
      return true;
    },
  };
}
