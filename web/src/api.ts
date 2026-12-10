import { CROSS_SITE, crossSiteText } from "./login-error.ts";
import { parseSse } from "./sse.ts";

let onUnauthorized: () => void = () => {};
export const setOnUnauthorized = (f: () => void) => { onUnauthorized = f; };
export const unauthorized = () => onUnauthorized();

export async function api<T = unknown>(path: string, init: { method?: string; body?: unknown; noAuthRedirect?: boolean } = {}): Promise<T> {
  const res = await fetch(path, {
    method: init.method ?? "GET",
    credentials: "same-origin",
    ...(init.body !== undefined ? { headers: { "content-type": "application/json" }, body: JSON.stringify(init.body) } : {}),
  });
  if (res.status === 401 && !init.noAuthRedirect) onUnauthorized();
  if (!res.ok) {
    const j = await res.json().catch(() => null) as { error?: string } | null;
    throw Object.assign(new Error(j?.error ?? `HTTP ${res.status}`), { status: res.status });
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

// POST with stream:true and feed each SSE event to onEvent. signal drops the connection (the turn runs on), but only once the
// response head came: a request cut before it reached the gateway would lose the message the screen already cleared.
export async function sendStream(path: string, body: Record<string, unknown>, onEvent: (e: unknown) => void, signal?: AbortSignal): Promise<void> {
  const ac = new AbortController(), stop = () => ac.abort();
  const res = await fetch(path, {
    method: "POST", credentials: "same-origin", signal: ac.signal,
    headers: { "content-type": "application/json" }, body: JSON.stringify({ ...body, stream: true }),
  });
  if (res.status === 401) onUnauthorized();
  if (!res.ok || !res.body) {
    const j = await res.json().catch(() => null) as { error?: string } | null;
    throw Object.assign(new Error(j?.error ?? `HTTP ${res.status}`), { status: res.status });
  }
  if (signal?.aborted) stop(); else signal?.addEventListener("abort", stop);
  let ended = false; // saw a terminal done/error event
  const sse = parseSse((e) => { const t = (e as { type?: string })?.type; if (t === "done" || t === "error") ended = true; onEvent(e); });
  const dec = new TextDecoder(), reader = res.body.getReader();
  const cut = () => new Error("응답이 중간에 끊겼습니다");
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      sse.push(dec.decode(value, { stream: true }));
    }
  } catch (e) {
    if (signal?.aborted) throw e;
    if (!ended) throw cut();
  } finally { signal?.removeEventListener("abort", stop); }
  sse.push(dec.decode());
  sse.end();
  if (!ended) throw cut();
}

// GET the attach stream of a running turn. true: there was a stream (it ended with an end event or closed); false: nothing to attach to
// (204, 404 from an old server, any other status, no connection). Unlike sendStream a close without an end event is normal here.
export async function attachStream(path: string, onEvent: (e: unknown) => void, signal?: AbortSignal): Promise<boolean> {
  let res: Response;
  try { res = await fetch(path, { credentials: "same-origin", signal }); }
  catch (e) { if (signal?.aborted) throw e; return false; }
  if (res.status === 401) onUnauthorized();
  if (res.status !== 200 || !res.body) { await res.body?.cancel().catch(() => {}); return false; }
  let ended = false;
  const sse = parseSse((e) => { if (!ended) { onEvent(e); ended = (e as { type?: string })?.type === "end"; } });
  const dec = new TextDecoder(), reader = res.body.getReader();
  try {
    while (!ended) {
      const { done, value } = await reader.read();
      if (done) break;
      sse.push(dec.decode(value, { stream: true }));
    }
  } catch (e) { if (signal?.aborted) throw e; }
  if (!ended) { sse.push(dec.decode()); sse.end(); } else await reader.cancel().catch(() => {});
  return true;
}

// The session's Pi history. live: do not wait for a running turn (what it has so far; the answer streaming now is not in it).
export async function history(base: string, opt: { live?: boolean; signal?: AbortSignal } = {}): Promise<unknown[]> {
  const res = await fetch(`${base}/messages${opt.live ? "?live=1" : ""}`, { credentials: "same-origin", signal: opt.signal });
  if (res.status === 401) onUnauthorized();
  if (!res.ok) {
    const j = await res.json().catch(() => null) as { error?: string } | null;
    throw Object.assign(new Error(j?.error ?? `HTTP ${res.status}`), { status: res.status });
  }
  const h = await res.json() as unknown[] | { messages: unknown[] };
  return Array.isArray(h) ? h : h.messages;
}

export function errText(e: unknown): string {
  const x = e as { status?: number; message?: string };
  if (x.status === 503) return "잠시 후 다시 시도하세요 (503)";
  if (x.status === 403) return x.message === CROSS_SITE ? crossSiteText(globalThis.location?.origin ?? "") : "권한이 없습니다 (403)";
  return x.message ?? String(e);
}

// Profile environment variables, run paths and secret environment variables (admin). Secret values go out only in putSecret and are never read back.
const profileUrl = (name: string) => `/v1/admin/profiles/${encodeURIComponent(name)}`;
export const putProfileEnv = (name: string, body: { env: Record<string, string>; pathDirs: string[] }) =>
  api<{ env: Record<string, string>; pathDirs: string[] }>(`${profileUrl(name)}/env`, { method: "PUT", body });
export const secretNames = (name: string) => api<{ names: string[] }>(`${profileUrl(name)}/secrets`).then((r) => r.names);
export const putSecret = (name: string, variable: string, value: string) =>
  api<{ names: string[] }>(`${profileUrl(name)}/secrets/${encodeURIComponent(variable)}`, { method: "PUT", body: { value } }).then((r) => r.names);
export const deleteSecret = (name: string, variable: string) =>
  api<{ names: string[] }>(`${profileUrl(name)}/secrets/${encodeURIComponent(variable)}`, { method: "DELETE" }).then((r) => r.names);
// All of them, also an entry the gateway can no longer read (the way out of its "not valid in the secrets file" answer).
export const clearSecrets = (name: string) => api<{ names: string[] }>(`${profileUrl(name)}/secrets`, { method: "DELETE" }).then((r) => r.names);
export const sessionImageUrl = (profile: string, id: string, path: string): string => `/v1/sessions/${encodeURIComponent(profile)}/${encodeURIComponent(id)}/image?path=${encodeURIComponent(path)}`;
// The answer to a confirmation card (204). The card closes with a card event on the stream, not with this response.
export const answerCard = (base: string, body: unknown) => api<void>(`${base}/card`, { method: "POST", body });
