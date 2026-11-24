import { createServer, type IncomingHttpHeaders } from "node:http";

export type Recorded = { method: string; path: string; headers: IncomingHttpHeaders; body: any };
type Comment = { id: number; body: string; user: { login: string } };

export async function fakeGithub() {
  const state = {
    pull: {} as any as Record<string, unknown> | null,
    files: [] as { filename: string; patch?: string }[],
    comments: [] as Comment[],
    login: "bot",
    reviewStatus: 200,
    failures: 0,
    requests: [] as Recorded[],
  };
  let nextId = 1;
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const url = new URL(req.url!, "http://x");
      const raw = Buffer.concat(chunks).toString();
      state.requests.push({ method: req.method!, path: url.pathname + url.search, headers: req.headers, body: raw ? JSON.parse(raw) : undefined });
      const send = (status: number, body: unknown = {}) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
      if (state.failures > 0) { state.failures--; return send(500); }
      const page = <T>(all: T[]) => {
        const per = Number(url.searchParams.get("per_page") ?? 30), n = Number(url.searchParams.get("page") ?? 1);
        return all.slice((n - 1) * per, n * per);
      };
      const p = url.pathname;
      if (req.method === "GET" && p === "/user") return send(200, { login: state.login });
      if (req.method === "GET" && /^\/repos\/[^/]+\/[^/]+\/pulls\/\d+$/.test(p)) return state.pull ? send(200, state.pull) : send(404);
      if (req.method === "GET" && /\/pulls\/\d+\/files$/.test(p)) return send(200, page(state.files));
      if (req.method === "GET" && /\/issues\/\d+\/comments$/.test(p)) return send(200, page(state.comments));
      if (req.method === "POST" && /\/issues\/\d+\/comments$/.test(p)) {
        const c = { id: nextId++, body: state.requests.at(-1)!.body.body, user: { login: state.login } };
        state.comments.push(c);
        return send(201, c);
      }
      const patch = /\/issues\/comments\/(\d+)$/.exec(p);
      if (req.method === "PATCH" && patch) {
        const c = state.comments.find((x) => x.id === Number(patch[1]));
        if (!c) return send(404);
        c.body = state.requests.at(-1)!.body.body;
        return send(200, c);
      }
      if (req.method === "POST" && /\/pulls\/\d+\/reviews$/.test(p)) return send(state.reviewStatus);
      send(404);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return {
    url, state,
    seedComment: (body: string, login: string) => { const id = nextId++; state.comments.push({ id, body, user: { login } }); return id; },
    fail: (n: number) => { state.failures = n; },
    close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
}

export const openPull = (over: Record<string, unknown> = {}) => ({
  state: "open", draft: false, head: { sha: "a".repeat(40), repo: { full_name: "Team/Repo" } }, base: { ref: "main", repo: { full_name: "Team/Repo" } }, ...over,
});
