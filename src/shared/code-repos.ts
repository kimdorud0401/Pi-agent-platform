import { REGISTRY_MAX_BYTES } from "./json-file.ts";
import { assertName } from "./names.ts";

export type CodeRepo = { name: string; url: string; branch: string };

const MAX_URL = 2000, MAX_BRANCH = 200;
export const MAX_MANAGED_REPOS = 50;
const notObject = (it: unknown) => typeof it !== "object" || it === null || Array.isArray(it);

// label: CODE_REPOS_FILE for the hand-written file, code-repos.json for the registry the admin screen writes. The registry alone has
// the size and item limits and names unique ignoring letter case (Windows gives Api and api one folder under agent/code).
// managed: also checkManagedRepo per entry. skip (the agent server's registry read): an entry breaking a rule is reported and left
// out on its own; only a file that is not a JSON array of objects, or over a limit, still fails as a whole.
export function parseCodeRepos(text: string, label = "CODE_REPOS_FILE", managed?: { local: boolean; skip?: (i: number, name: string | null, why: string) => void }): CodeRepo[] {
  const bad = (why: string): never => { throw new Error(`${label}: ${why}`); };
  const registry = label === "code-repos.json";
  if (registry && Buffer.byteLength(text) > REGISTRY_MAX_BYTES) return bad("file is larger than 1 MiB");
  let v: unknown;
  try { v = JSON.parse(text); } catch { return bad("not valid JSON"); }
  if (!Array.isArray(v)) return bad("must be an array");
  if (registry && v.length > MAX_MANAGED_REPOS) return bad(`at most ${MAX_MANAGED_REPOS} items`);
  if (managed?.skip && v.some(notObject)) return bad(`item ${v.findIndex(notObject)} must be an object`);
  const seen = new Set<string>(), out: CodeRepo[] = [];
  for (const [i, it] of v.entries()) {
    if (notObject(it)) return bad(`item ${i} must be an object`);
    const { name, url, branch } = it as Record<string, unknown>;
    let nameWhy: string | null = typeof name === "string" ? null : "name must be a string";
    try { if (!nameWhy) assertName("repository", name as string); } catch (e: any) { nameWhy = e.message; }
    const why = nameWhy ?? entryProblem(url, branch) ?? (managed ? checkManagedRepo({ name, url, branch } as CodeRepo, managed) : null);
    const key = registry ? String(name).toLowerCase() : String(name);
    const dup = !why && seen.has(key) ? `duplicate name "${name}"` : null;
    if (why || dup) {
      if (!managed?.skip) return bad(why ? `item ${i}: ${why}` : dup!);
      managed.skip(i, nameWhy ? null : (name as string), why || dup!);
      continue;
    }
    seen.add(key);
    out.push({ name: name as string, url: url as string, branch: branch as string });
  }
  return out;
}

// The rules the hand-written file has always had; the reason never echoes the url.
function entryProblem(url: unknown, branch: unknown): string | null {
  if (typeof url !== "string" || !url) return "url must be a non-empty string";
  // A password or token in the url would end up in shared storage and logs.
  // http(s): any userinfo may be a token; other schemes: only user:secret (ssh://git@host stays valid).
  // The first class leaves out ":" so the match is linear (no length guard needed); it matches the same urls as [^/?#@]*:[^/?#@]*@.
  if (/^https?:\/\/[^/?#]*@/i.test(url) || /^[a-z][a-z0-9+.-]*:\/\/[^/?#@:]*:[^/?#@]*@/i.test(url)) return "url must not contain credentials";
  if (typeof branch !== "string" || !branch) return "branch must be a non-empty string";
  return null;
}

// A git branch name: the registry's branch and code_pr's base. Within A-Za-z0-9._/- it is what `git check-ref-format --branch` takes:
// no component starting with . or ending with .lock, no .., //, leading - or /, trailing / or ., and not HEAD. Length first, so no regex sees a long value.
export const validBranch = (b: string) =>
  b.length > 0 && b.length <= MAX_BRANCH && /^[A-Za-z0-9._/-]+$/.test(b) && b !== "HEAD" && !/^[-/]|\.\.|\/\/|[/.]$|(?:^|\/)\.|\.lock(?:\/|$)/.test(b);

// Host: an allowlist, so nothing ssh or a shell could read as an option or a command (no %, $, `, ;, [, space); not - first.
const HOST = "[A-Za-z0-9._][A-Za-z0-9._-]*";
const SCHEME_URL = new RegExp(`^(?:https?://|ssh://(?:${HOST}@)?)${HOST}(?::\\d+)?(?:/.*)?$`); // scheme://[user@]host[:port][/path], scheme in lowercase
const SCP_URL = new RegExp(`^${HOST}@${HOST}:.+$`); // user@host:path
// A folder: C:/… or C:\… (not C://, a url with scheme "C" to git) or /…, but not //host, \\host, /\host or \/host (Windows reads two
// leading slashes of either kind as a network or device path). No : after the drive: git reads C:/a:b as an ssh address.
const FOLDER = /^(?:[A-Za-z]:(?!\/\/)[\\/]|\/(?![\\/]))[^:\x00-\x1f\x7f]*$/;

// Registry entries only (the admin screen writes them, the gateway account owns the folder): the url must be a remote git address,
// or with local (CODE_LOCAL_REPOS=true) an absolute folder. Anything git could run or read in another way (ext::, file://, -option,
// a network or device path, an option-like host) is refused. Returns the reason, never echoing the url; null when the entry is allowed.
export function checkManagedRepo(r: CodeRepo, o: { local: boolean }): string | null {
  if (r.url.length > MAX_URL) return `url is longer than ${MAX_URL} characters`;
  if (r.branch.length > MAX_BRANCH) return `branch is longer than ${MAX_BRANCH} characters`;
  if (!validBranch(r.branch)) return "branch must be a valid git branch name (A-Z a-z 0-9 . _ / -)";
  const u = r.url;
  if (o.local && FOLDER.test(u)) return null; // a folder may hold ? and #
  if (/[?#]/.test(u)) return "url must not contain ? or #";
  if (!/[\x00-\x20\x7f]/.test(u) && (SCHEME_URL.test(u) || SCP_URL.test(u))) return null;
  return o.local ? "url must be https://, http://, ssh://, user@host:path or an absolute folder path" : "url must be https://, http://, ssh:// or user@host:path";
}
