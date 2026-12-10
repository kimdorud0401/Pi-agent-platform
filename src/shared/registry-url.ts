// The registry as http(s) with a trailing "/" (lockProblem compares by prefix: without it "…npmjs.org.evil/" would pass); null when unusable.
// No credentials, query or fragment: the address is shown on the admin screen and written to logs.
export function parseRegistry(s: string): string | null {
  let u: URL;
  try { u = new URL(s); } catch { return null; }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.search || u.hash) return null;
  return u.href.endsWith("/") ? u.href : `${u.href}/`;
}
