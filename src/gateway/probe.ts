// Shared by the connection tests (profile model-test, registry fetch-models).

// False when either URL does not parse.
export const sameOrigin = (a: string, b: string): boolean => { try { return new URL(a).origin === new URL(b).origin; } catch { return false; } };

// Masks each secret (raw, JSON-escaped, URL-encoded) in the whole text; callers truncate afterwards so a secret straddling the cut cannot leak a fragment.
// Longest first, so a secret that contains another one is masked whole.
export const scrubber = (keys: string[]): ((s: string) => string) => {
  const variants = [...new Set(keys.filter((k) => k && k !== "none").flatMap((k) => [k, JSON.stringify(k).slice(1, -1), encodeURIComponent(k)]))].sort((a, b) => b.length - a.length);
  return (s) => variants.reduce((t, v) => t.split(v).join("***"), s);
};

// Reads about max bytes of the body (whole chunks), then cancels the rest.
export async function readHead(r: Response, max: number): Promise<string> {
  const rd = r.body?.getReader(); if (!rd) return "";
  const chunks: Uint8Array[] = []; let n = 0;
  while (n < max) { const { done, value } = await rd.read(); if (done) break; chunks.push(value); n += value.length; }
  await rd.cancel().catch(() => {});
  return Buffer.concat(chunks).toString("utf8");
}
