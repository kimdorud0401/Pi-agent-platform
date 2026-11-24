import { MARKER, addedLines, type Finding } from "./review-text.ts";

export type Pull = { open: boolean; draft: boolean; head: string; base: string; fork: boolean };
export type Github = {
  pull(repo: string, number: number): Promise<Pull | null>;
  files(repo: string, number: number): Promise<Map<string, Set<number>>>;
  upsertSummary(repo: string, number: number, body: string): Promise<void>;
  postInline(repo: string, number: number, head: string, findings: Finding[]): Promise<boolean>;
};

const TAGS = { critical: "**심각**", warning: "**경고**", suggestion: "**제안**" };
const MAX_PAGES = 30, MAX_BODY = 60000; // one over-long comment makes GitHub reject the whole review

// Thrown errors carry only the status, "network" or "timeout": never the token or the URL.
export function githubClient(o: { apiUrl: string; token: string; fetch?: typeof fetch; retryMs?: number; timeoutMs?: number }): Github {
  const doFetch = o.fetch ?? fetch, retryMs = o.retryMs ?? 1000, timeoutMs = o.timeoutMs ?? 30000;
  let login: string | undefined;

  async function call(method: string, path: string, body?: unknown): Promise<{ status: number; data: any }> {
    let last = "network";
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, retryMs));
      const ctl = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, timeoutMs);
      try {
        const res = await doFetch(o.apiUrl + path, {
          method, signal: ctl.signal,
          headers: { authorization: `Bearer ${o.token}`, accept: "application/vnd.github+json", ...(body === undefined ? {} : { "content-type": "application/json" }) },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        const data = await res.json().catch(() => undefined);
        if (res.status < 500) return { status: res.status, data };
        last = String(res.status);
      } catch { last = timedOut ? "timeout" : "network"; } finally { clearTimeout(timer); }
    }
    throw new Error(last);
  }
  const ok = async (method: string, path: string, body?: unknown) => {
    const r = await call(method, path, body);
    if (r.status >= 300) throw new Error(String(r.status));
    return r.data;
  };
  async function* pages(path: string): AsyncGenerator<any[]> {
    for (let page = 1; page <= MAX_PAGES; page++) {
      const items = await ok("GET", `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
      if (!Array.isArray(items) || !items.length) return;
      yield items;
      if (items.length < 100) return;
    }
  }

  return {
    async pull(repo, number) {
      const r = await call("GET", `/repos/${repo}/pulls/${number}`);
      if (r.status === 404) return null;
      if (r.status >= 300) throw new Error(String(r.status));
      const p = r.data, headRepo = p.head?.repo?.full_name, baseRepo = p.base?.repo?.full_name;
      return {
        open: p.state === "open", draft: p.draft === true, head: p.head.sha, base: p.base.ref,
        fork: typeof headRepo !== "string" || typeof baseRepo !== "string" || headRepo.toLowerCase() !== baseRepo.toLowerCase(),
      };
    },
    async files(repo, number) {
      const out = new Map<string, Set<number>>();
      for await (const items of pages(`/repos/${repo}/pulls/${number}/files`)) for (const f of items) out.set(f.filename, addedLines(f.patch));
      return out;
    },
    async upsertSummary(repo, number, body) {
      if (!login) {
        const l = (await ok("GET", "/user"))?.login;
        if (typeof l !== "string" || !l) throw new Error("no login");
        login = l;
      }
      for await (const items of pages(`/repos/${repo}/issues/${number}/comments`)) {
        const mine = items.find((c) => typeof c.body === "string" && c.body.startsWith(MARKER) && c.user?.login === login);
        if (mine) { await ok("PATCH", `/repos/${repo}/issues/comments/${mine.id}`, { body }); return; }
      }
      await ok("POST", `/repos/${repo}/issues/${number}/comments`, { body });
    },
    async postInline(repo, number, head, findings) {
      const comments = findings.map((f) => ({ path: f.path, line: f.line, side: "RIGHT", body: `${TAGS[f.severity]} ${f.body}`.slice(0, MAX_BODY) }));
      const r = await call("POST", `/repos/${repo}/pulls/${number}/reviews`, { commit_id: head, event: "COMMENT", comments });
      if (r.status === 422) return false;
      if (r.status >= 300) throw new Error(String(r.status));
      return true;
    },
  };
}
