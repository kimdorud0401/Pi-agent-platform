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

// POST with stream:true and feed each SSE event to onEvent.
export async function sendStream(path: string, body: Record<string, unknown>, onEvent: (e: unknown) => void, signal?: AbortSignal): Promise<void> {
  const res = await fetch(path, {
    method: "POST", credentials: "same-origin", signal,
    headers: { "content-type": "application/json" }, body: JSON.stringify({ ...body, stream: true }),
  });
  if (res.status === 401) onUnauthorized();
  if (!res.ok || !res.body) {
    const j = await res.json().catch(() => null) as { error?: string } | null;
    throw Object.assign(new Error(j?.error ?? `HTTP ${res.status}`), { status: res.status });
  }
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
  }
  sse.push(dec.decode());
  sse.end();
  if (!ended) throw cut();
}

export function errText(e: unknown): string {
  const x = e as { status?: number; message?: string };
  if (x.status === 503) return "잠시 후 다시 시도하세요 (503)";
  if (x.status === 403) return x.message === CROSS_SITE ? crossSiteText(globalThis.location?.origin ?? "") : "권한이 없습니다 (403)";
  return x.message ?? String(e);
}
