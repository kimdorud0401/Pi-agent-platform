// 브라우저용 모듈: 화면과 같은 주소(/v1, /auth)로 관문을 부른다. 빌드 없이 <script type="module">로 쓴다.
// 화면과 관문의 주소가 다르면 브라우저가 직접 부를 수 없으므로(CORS 없음), 화면을 내는 서버가 /v1과 /auth를 관문으로 넘겨야 한다
// (이 폴더의 server.mjs, 또는 nginx). 인증 키는 이 파일에 넣지 않는다: 로그인 쿠키를 쓰거나, 서버가 키를 붙인다.

/**
 * @typedef {{ id: string, profile: string, owner: string, lot?: string, name?: string, filesDir?: "pi", model?: string, workspace?: string, group?: string, contextPct?: number, parent?: string, task?: string, createdAt: string, lastUsedAt: string }} Session group: 세션 묶음 id(지워진 묶음의 id는 묶음 없음으로 본다). parent, task: 다른 세션이 일을 맡겨 만든 세션이면 그 세션의 id와 태스크 제목
 * @typedef {{ id: string, title: string, session?: string, state: "queued" | "running" | "done" | "failed" | "stopped" | "timeout", createdAt: string, startedAt?: string, endedAt?: string, now?: string, reason?: string }} TaskRecord 일 나눠 맡기기로 세션이 맡긴 태스크 하나. session: 맡은 세션 id(메시지를 받기 전에 실패해 그 세션을 지운 태스크에는 없다). now: 도는 동안의 마지막 도구("tool: <이름>")나 답의 끝 200자. reason: done이 아닌 태스크가 끝난 까닭(알려진 오류가 아니면 "internal error")
 * @typedef {{ id: string, name: string, workspace?: string }} SessionGroup 내 세션 묶음 하나(프로파일마다 따로). workspace: 이 묶음에서 만드는 세션의 기본 워크스페이스
 * @typedef {{ name: string, agent: string, model: string, models: string[] }} Profile
 * @typedef {{ message: string, timeoutSec?: number, files?: string[], cards?: boolean }} MessageRequest cards: true면 이 턴에서 card 사건을 그리고 answerCard로 답할 수 있다고 밝힌다(확인 카드). 안 밝히면 에이전트는 카드를 띄우지 않는다. stream과 함께만(send는 늘 stream)
 * @typedef {{ type: "card", id: string, state: "open", kind: "question", expiresAt: string, questions: { question: string, options: string[], multiple: boolean }[] }
 *   | { type: "card", id: string, state: "open", kind: "approval", expiresAt: string, title: string, rows: { name: string, value: string }[], note?: string }} OpenCard 답을 기다리는 확인 카드(열림 사건). expiresAt은 서버 시계라 보여 주기만 한다
 * @typedef {OpenCard | { type: "card", id: string, state: "answered", answers: { picked: number[], text: string }[] }
 *   | { type: "card", id: string, state: "approved" | "no_answer" | "cancelled" } | { type: "card", id: string, state: "rejected", reason: string }} CardEvent 카드 하나는 같은 id로 열림 한 번, 닫힘 한 번. answered의 picked는 선택지 번호(0부터), text는 직접 입력
 * @typedef {{ id: string, answers: { picked: number[], text: string }[] } | { id: string, approve: boolean, reason?: string }} CardAnswer 질문 카드는 answers만, 승인 카드는 approve(와 거절할 때 reason)만
 * @typedef {{ text: string, structured?: unknown, at?: number, contextPct?: number | null, usage?: { input: number, output: number } }} MessageReply at은 턴이 끝난 서버 시각(ms)
 * @typedef {{ type: "text", delta: string } | { type: "tool_start", name: string, args?: unknown } | { type: "tool_end", name: string, ok: boolean, error?: string }
 *   | ({ type: "done" } & MessageReply) | { type: "error", message: string, status?: number } | CardEvent} AgentEvent tool_end의 error: ok가 false일 때 도구가 낸 실패 글(2000자에서 자르고 "…")
 * @typedef {{ type: "text", delta: string } | { type: "tool_start", name: string, args?: unknown } | { type: "tool_end", name: string, ok: boolean, error?: string }
 *   | CardEvent | { type: "gap" } | { type: "end" }} AttachEvent 도는 답에 붙은 스트림(…/stream)의 사건. done·error는 없다. gap: 기록이 길어(2 MiB) 앞부분을 버렸다(맨 앞에 한 번). end: 그 턴이 끝났다(마지막)
 * @typedef {{ name: string, description: string, kind: "lot" | "library" | "code", wiki: boolean }} LibraryCategory
 * @typedef {{ name: string, pages: number | null, wikiUpdatedAt: string | null }} LibraryItem pages: log.md를 뺀 위키 페이지 수(읽지 못하면 null)
 * @typedef {{ path: string, title: string, bytes: number, updatedAt: string }} WikiPageInfo
 * @typedef {{ category: string, item: string, path: string, title: string, line: number, text: string }} SearchHit line: 1부터 세는 줄 번호, text: 그 줄(200자까지)
 * @typedef {{ results: SearchHit[], truncated: boolean }} SearchResult truncated: 한도(50건, 한 페이지 5건, 페이지 2,000개, 3초)에 닿아 덜 찾았다
 * @typedef {{ path: string, bytes: number, updatedAt: string }} SourceFileInfo 위키가 꺼진 카테고리의 원본 파일 하나(path는 항목 폴더 기준)
 * @typedef {{ files: SourceFileInfo[], truncated: boolean }} SourceFileList truncated: 2,000개나 8단계 아래 폴더에서 잘렸다
 * @typedef {{ path: string, bytes: number, content: string, truncated: boolean }} SourceText bytes: 파일 전체 크기, truncated: 앞 256 KiB만 왔다
 */

export class ApiError extends Error {
  /** @param {number} status @param {string} message */
  constructor(status, message) { super(message); this.status = status; }
}

/** @param {{ base?: string, onUnauthorized?: () => void }} [o] base: API가 붙은 경로 앞부분(기본은 같은 주소의 루트) */
export function agentWeb(o = {}) {
  const base = (o.base ?? "").replace(/\/+$/, "");
  /** @param {string} method @param {string} path @param {unknown} [body] @param {AbortSignal} [signal] */
  const call = async (method, path, body, signal) => {
    const res = await fetch(base + path, {
      method, credentials: "same-origin", signal,
      ...(body !== undefined ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
    });
    if (res.status === 401) o.onUnauthorized?.();
    if (!res.ok) {
      const j = await res.json().catch(() => null);
      throw new ApiError(res.status, j?.error ?? `HTTP ${res.status}`);
    }
    return res;
  };
  /** @param {string} method @param {string} path @param {unknown} [body] */
  const json = async (method, path, body) => (await call(method, path, body)).json();
  /** @param {{ profile: string, id: string }} s */
  const at = (s) => `/v1/sessions/${encodeURIComponent(s.profile)}/${encodeURIComponent(s.id)}`;

  const enc = encodeURIComponent;
  /** @param {string} category @param {string} item */
  const wikiAt = (category, item) => `/v1/library/${enc(category)}/${enc(item)}/wiki`;
  /**
   * SSE 응답의 `data:` 사건을 오는 대로 on에 넘긴다(`: ping` 줄은 건너뛴다). on이 던지면 읽기를 멈춘다.
   * @param {Response} res @param {(e: any) => void} on
   */
  const events = async (res, on) => {
    /** @param {string} block */
    const handle = (block) => {
      for (const line of block.split("\n")) {
        if (!line.startsWith("data:")) continue;
        let e;
        try { e = JSON.parse(line.slice(5).trimStart()); } catch { continue; }
        on(e);
      }
    };
    let buf = "";
    const dec = new TextDecoder(), reader = res.body.getReader();
    try {
      for (;;) {
        const { done: end, value } = await reader.read();
        if (end) break;
        buf = (buf + dec.decode(value, { stream: true })).replace(/\r\n/g, "\n");
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) { handle(buf.slice(0, i)); buf = buf.slice(i + 2); }
      }
      handle(buf + dec.decode());
    } finally { reader.cancel().catch(() => {}); reader.releaseLock(); } // also when on throws: close the connection, free the body
  };

  return {
    /** 아이디·비밀번호 로그인(쿠키). 서버가 키를 붙이는 구성에서는 부르지 않는다. @param {string} id @param {string} password */
    login: async (id, password) => { await call("POST", "/auth/password-login", { id, password }); },
    logout: async () => { await call("POST", "/auth/logout"); },
    /** 지금 사용자. 로그인하지 않았으면 null. @returns {Promise<{ subject: string, admin: boolean, profiles: string[], chat: boolean, hasPassword: boolean } | null>} */
    me: async () => {
      const res = await fetch(base + "/auth/me", { credentials: "same-origin" });
      return res.ok ? res.json() : null;
    },
    /** @returns {Promise<Profile[]>} */
    profiles: () => json("GET", "/v1/profiles"),
    /** @param {string} profile @returns {Promise<Session[]>} */
    sessions: (profile) => json("GET", `/v1/sessions?profile=${encodeURIComponent(profile)}`),
    /** group: 그 세션 묶음에 넣고, workspace가 없으면 묶음의 워크스페이스를 쓴다. @param {string} profile @param {{ lot?: string, name?: string, workspace?: string, group?: string }} [opt] @returns {Promise<Session>} */
    createSession: (profile, opt = {}) => json("POST", "/v1/sessions", { profile, ...opt }),
    /** 세션을 지운다. 이 세션이 일을 맡겨 만든 세션(parent가 이 세션)도 함께 지워진다. @param {{ profile: string, id: string }} s */
    deleteSession: async (s) => { await call("DELETE", at(s)); },
    /** 이 세션이 일 나눠 맡기기로 맡긴 태스크 목록(맡긴 적이 없으면 []). @param {{ profile: string, id: string }} s @returns {Promise<TaskRecord[]>} */
    tasks: async (s) => (await json("GET", `${at(s)}/tasks`)).tasks,
    /** 내 세션을 내 묶음으로 옮긴다. null은 묶음에서 뺀다. @param {{ profile: string, id: string }} s @param {string | null} group @returns {Promise<Session>} */
    moveSession: (s, group) => json("PUT", `${at(s)}/group`, { group }),
    /** 내 세션 묶음 목록. @param {string} profile @returns {Promise<SessionGroup[]>} */
    sessionGroups: async (profile) => (await json("GET", `/v1/session-groups?profile=${enc(profile)}`)).groups,
    /** 이름은 1~60자, 같은 이름은 409, 50개를 넘으면 422. @param {string} profile @param {{ name: string, workspace?: string }} g @returns {Promise<SessionGroup>} */
    createSessionGroup: (profile, g) => json("POST", "/v1/session-groups", { profile, ...g }),
    /** 통째로 바꾼다(workspace를 빼면 지워진다). @param {string} profile @param {string} id @param {{ name: string, workspace?: string }} g @returns {Promise<SessionGroup>} */
    updateSessionGroup: (profile, id, g) => json("PUT", `/v1/session-groups/${enc(profile)}/${enc(id)}`, g),
    /** 묶음만 지운다(세션은 남는다). @param {string} profile @param {string} id */
    deleteSessionGroup: async (profile, id) => { await call("DELETE", `/v1/session-groups/${enc(profile)}/${enc(id)}`); },
    /** 볼 수 있는 라이브러리 카테고리. @returns {Promise<LibraryCategory[]>} */
    library: async () => (await json("GET", "/v1/library")).categories,
    /** 카테고리의 항목. 볼 수 없거나 없는 카테고리는 404 ApiError. @param {string} category @returns {Promise<LibraryItem[]>} */
    libraryItems: async (category) => (await json("GET", `/v1/library/${enc(category)}/items`)).items,
    /** 항목의 위키 페이지 목록. @param {string} category @param {string} item @returns {Promise<WikiPageInfo[]>} */
    wikiPages: async (category, item) => (await json("GET", wikiAt(category, item))).pages,
    /** 위키 페이지 본문. path는 wikiPages가 준 경로(/ 포함 가능). @param {string} category @param {string} item @param {string} path @returns {Promise<{ path: string, content: string }>} */
    wikiPage: (category, item, path) => json("GET", `${wikiAt(category, item)}/${path.split("/").map(enc).join("/")}`),
    /**
     * 볼 수 있는 위키에서 q(2~100자, 글자 그대로, 대소문자 무시)가 든 줄을 찾는다. 관문이 바쁘면 503 ApiError.
     * @param {string} q @param {{ category?: string, item?: string }} [opt] @returns {Promise<SearchResult>}
     */
    searchWiki: (q, opt = {}) => json("GET", `/v1/library/search?${new URLSearchParams(Object.entries({ q, ...opt }).filter((e) => e[1] !== undefined))}`),
    /** 위키가 꺼진 카테고리의 항목 원본 파일 목록. 관문의 원본 보기가 꺼져 있으면(LIBRARY_SOURCE_VIEW=true와 LIBRARY_ROOTS가 함께 있어야 켜짐) 404 ApiError(source view is off). @param {string} category @param {string} item @returns {Promise<SourceFileList>} */
    sourceFiles: (category, item) => json("GET", `/v1/library/${enc(category)}/${enc(item)}/files`),
    /** 원본 파일의 앞 256 KiB를 글로. 글 파일이 아니면 415 ApiError(not a text file). @param {string} category @param {string} item @param {string} path @returns {Promise<SourceText>} */
    sourceFile: (category, item, path) => json("GET", `/v1/library/${enc(category)}/${enc(item)}/files/${path.split("/").map(enc).join("/")}`),
    /** 실행 중인 답을 멈춘다. @param {{ profile: string, id: string }} s */
    abort: async (s) => { await call("POST", `${at(s)}/abort`); },
    /**
     * 메시지를 보내고 답을 돌려준다. onEvent로 글자·도구 호출을 오는 대로 받는다.
     * signal로 끊으면 받기만 멈춘다(실행은 서버에서 계속된다. 멈추려면 abort).
     * @param {{ profile: string, id: string }} s @param {string | MessageRequest} msg
     * @param {(e: AgentEvent) => void} [onEvent] @param {AbortSignal} [signal] @returns {Promise<MessageReply>}
     */
    async send(s, msg, onEvent, signal) {
      const res = await call("POST", `${at(s)}/messages`, { ...(typeof msg === "string" ? { message: msg } : msg), stream: true }, signal);
      /** @type {MessageReply | undefined} */
      let done;
      await events(res, (e) => {
        onEvent?.(e);
        if (e.type === "error") throw new ApiError(e.status ?? 502, e.message);
        if (e.type === "done") { const { type: _, ...reply } = e; done = reply; }
      });
      if (!done) throw new ApiError(502, "stream ended without an answer");
      return done;
    },
    /** 세션 상태. running: 답이 도는 중. card: 답을 기다리는 카드(열림 사건, running이 참일 때만). 화면을 다시 열 때 기다리는 카드를 찾는다. @param {{ profile: string, id: string }} s @returns {Promise<{ running: boolean, card?: OpenCard }>} */
    status: (s) => json("GET", at(s)),
    /**
     * 확인 카드에 답한다(204). 세션의 주인만 답할 수 있다(관리자도 다른 사람 세션은 403). 400 answer does not match the card, 404 card not found, 409 card already answered, 410 card expired는 ApiError.
     * 닫힘은 이 호출이 아니라 스트림의 card 사건으로 안다.
     * @param {{ profile: string, id: string }} s @param {CardAnswer} answer
     */
    answerCard: async (s, answer) => { await call("POST", `${at(s)}/card`, answer); },
    /**
     * 세션의 기록(Pi의 메시지 목록). 답이 도는 중이면 그 답이 끝날 때까지 기다린다.
     * live: 답이 끝나기를 기다리지 않고 지금까지를 준다(끝난 메시지까지. 흘러나오는 중인 글은 없으니 attach로 받는다). 에이전트가 뜨는 중이면
     * 뜰 때까지, 3초 안에 답하지 않으면 답이 끝날 때까지 기다린다. 이번 질문은 attach의 첫 사건 뒤에 읽어야 확실히 들어 있다.
     * @param {{ profile: string, id: string }} s @param {{ live?: boolean }} [opt] @returns {Promise<unknown[]>}
     */
    messages: async (s, opt = {}) => (await json("GET", `${at(s)}/messages${opt.live ? "?live=1" : ""}`)).messages,
    /**
     * 세션의 워크스페이스나 추가 경로에 있는 이미지 파일 하나(png·jpg·jpeg·gif·webp·svg, 8 MB까지). 상대 경로는 세션의 워크스페이스 기준이다. 없거나 못 읽으면 404 `image not found`, 8 MB를 넘으면 413.
     * @param {{ profile: string, id: string }} s @param {string} path @returns {Promise<Blob>}
     */
    image: async (s, path) => (await call("GET", `${at(s)}/image?path=${enc(path)}`)).blob(),
    /**
     * 도는 답에 붙는다: 지금까지의 사건(앞을 버렸으면 먼저 gap)과 이후 사건을 onEvent로 받다가 end나 연결이 끊기면 돌아온다.
     * 도는 답이 없거나 그 답에 이미 32개가 붙어 있으면 바로 false. 읽지 않아 4 MiB가 쌓이면 서버가 끊는다(오류). signal로 끊으면 받기만 멈춘다(답은 서버에서 계속 돈다. 멈추려면 abort).
     * @param {{ profile: string, id: string }} s @param {(e: AttachEvent) => void} onEvent @param {AbortSignal} [signal] @returns {Promise<boolean>}
     */
    async attach(s, onEvent, signal) {
      const res = await call("GET", `${at(s)}/stream`, undefined, signal);
      if (res.status === 204) return false;
      await events(res, onEvent);
      return true;
    },
  };
}
