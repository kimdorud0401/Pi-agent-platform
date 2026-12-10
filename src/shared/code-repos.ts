import { assertName } from "./names.ts";

export type CodeRepo = { name: string; url: string; branch: string };

const MAX_URL = 2000, MAX_BRANCH = 200;

// label: CODE_REPOS_FILE for the hand-written file, code-repos.json for the registry the admin screen writes.
export function parseCodeRepos(text: string, label = "CODE_REPOS_FILE"): CodeRepo[] {
  const bad = (why: string): never => { throw new Error(`${label}: ${why}`); };
  let v: unknown;
  try { v = JSON.parse(text); } catch { return bad("not valid JSON"); }
  if (!Array.isArray(v)) return bad("must be an array");
  const seen = new Set<string>();
  return v.map((it, i) => {
    if (typeof it !== "object" || it === null || Array.isArray(it)) return bad(`item ${i} must be an object`);
    const { name, url, branch } = it as Record<string, unknown>;
    if (typeof name !== "string") return bad(`item ${i}: name must be a string`);
    try { assertName("repository", name); } catch (e: any) { return bad(`item ${i}: ${e.message}`); }
    if (typeof url !== "string" || !url) return bad(`item ${i}: url must be a non-empty string`);
    // A password or token in the url would end up in shared storage and logs; the message does not echo the url.
    // http(s): any userinfo may be a token; other schemes: only user:secret (ssh://git@host stays valid).
    // The first class leaves out ":" so the match is linear; it matches the same urls as [^/?#@]*:[^/?#@]*@.
    // A registry url over the limit skips this: checkManagedRepo refuses it on length before any regex.
    const overLong = label === "code-repos.json" && url.length > MAX_URL;
    if (!overLong && (/^https?:\/\/[^/?#]*@/i.test(url) || /^[a-z][a-z0-9+.-]*:\/\/[^/?#@:]*:[^/?#@]*@/i.test(url))) return bad(`item ${i}: url must not contain credentials`);
    if (typeof branch !== "string" || !branch) return bad(`item ${i}: branch must be a non-empty string`);
    if (seen.has(name)) return bad(`duplicate name "${name}"`);
    seen.add(name);
    return { name, url, branch };
  });
}

// A git branch name: the registry's branch and code_pr's base. Length first, so no regex sees a long value.
export const validBranch = (b: string) =>
  b.length > 0 && b.length <= MAX_BRANCH && /^[A-Za-z0-9._/-]+$/.test(b) && !/^[-/]|\.\.|\/\/|@\{|[/.]$|\.lock$/.test(b);

export const MAX_MANAGED_REPOS = 50;
// Registry entries only (the admin screen writes them, the gateway account owns the folder): the url must be a remote git address,
// or with local (CODE_LOCAL_REPOS=true) an absolute folder. Anything git could run or read in another way (ext::, file://, -option,
// a network or device path, an option-like host) is refused. Returns the reason, never echoing the url; null when the entry is allowed.
export function checkManagedRepo(r: CodeRepo, o: { local: boolean }): string | null {
  if (r.url.length > MAX_URL) return `url is longer than ${MAX_URL} characters`;
  if (r.branch.length > MAX_BRANCH) return `branch is longer than ${MAX_BRANCH} characters`;
  if (!validBranch(r.branch)) return "branch must be a valid git branch name (A-Z a-z 0-9 . _ / -)";
  const u = r.url;
  if (/[?#]/.test(u)) return "url must not contain ? or #";
  // Host: not -, [ or % first (an option, an IPv6 literal, an escaped -). User (ssh and scp only): A-Za-z0-9._-, not - first.
  const remote = !/[\x00-\x20\x7f]/.test(u) && (
    /^(?:https?:\/\/|ssh:\/\/(?:[A-Za-z0-9._][A-Za-z0-9._-]*@)?)[^-[%/@][^/@]*(?:\/.*)?$/i.test(u) || // scheme://[user@]host[/path]
    /^[A-Za-z0-9._][A-Za-z0-9._-]*@[^-[%@:/\\][^@:/\\]*:.+$/.test(u)); // user@host:path (scp form)
  // Not //host, \\host, /\host or \/host: Windows reads two leading slashes of either kind as a network or device path.
  const folder = o.local && !/[\x00-\x1f\x7f]/.test(u) && /^(?:[A-Za-z]:[\\/]|\/(?![\\/]))/.test(u);
  if (remote || folder) return null;
  return o.local ? "url must be https://, http://, ssh://, user@host:path or an absolute folder path" : "url must be https://, http://, ssh:// or user@host:path";
}
