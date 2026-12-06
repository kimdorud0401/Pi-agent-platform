/**
 * Whether the user logged in to the window is an admin: the gateway's /auth/me, asked with the window session's cookies.
 * Any failure (no cookie, not logged in, gateway down, a body without admin: true) is "no".
 * @param {string} url the gateway origin
 * @param {{ name: string, value: string }[]} cookies the window session's cookies for that origin
 * @param {typeof globalThis.fetch} [fetch]
 */
export async function isAdmin(url, cookies, fetch = globalThis.fetch) {
  try {
    const res = await fetch(`${url}/auth/me`, { headers: { cookie: cookies.map((c) => `${c.name}=${c.value}`).join("; ") }, signal: AbortSignal.timeout(5000) });
    return res.ok && (await res.json())?.admin === true;
  } catch { return false; }
}
