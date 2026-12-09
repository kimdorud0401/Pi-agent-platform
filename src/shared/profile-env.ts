// Profile environment variables (plain ones in profile.json, secret ones in the gateway's auth/profile-secrets.json) and run paths.
// One name rule for the gateway (save) and the agent server (session start). Imports nothing but node: modules.
import { Buffer } from "node:buffer";
import path from "node:path";

export const ENV_MAX = 20, ENV_VALUE_MAX = 4096, PATH_DIRS_MAX = 10;
// The secrets of one profile travel gateway -> agent server in this header (base64 JSON, as x-subscription), never on disk there.
// With x-subscription (HANDOFF_MAX 8192) both must fit Node's default 16 KiB header limit on the agent server: measured with the
// longest subject, profile and session names, about 6640 is left for this one; 6144 still carries one 4096-character ASCII value (about 1530 Hangul or 2290 `"` characters,
// since the JSON and UTF-8 bytes are what is base64-encoded).
export const SECRETS_HEADER = "x-profile-env", SECRETS_MAX = 6144;
// The revision of that set (gateway profile-env.ts): sent beside it, alone when the profile's secrets were all removed, never for a
// profile that never had any. The agent server ignores a hand-off older than the one it holds. At most 15 digits.
export const SECRETS_REV_HEADER = "x-profile-env-rev";
export const decodeRevision = (v: string): number | null => (/^[1-9][0-9]{0,14}$/.test(v) ? Number(v) : null);

const NAME_RE = /^[A-Z_][A-Z0-9_]*$/;
// Names the server sets itself, names that run code in the Pi process or in every shell it starts (BASH_ENV, ENV, SHELLOPTS/BASHOPTS
// with PS4; Windows: COMSPEC and PROGRAMFILES pick the shell), and names that redirect the container runtime client, whose own
// environment carries the secret values (DOCKER_*, CONTAINER_*, CONTAINERS_*, PODMAN_*, BUILDAH_*, XDG_*, REGISTRY_AUTH_FILE,
// TMPDIR, SSL_CERT_FILE/DIR, SSH_AUTH_SOCK). The screens keep a copy (test/shared/profile-env.test.ts compares them).
export const ENV_DENY = ["PATH", "HOME", "NO_PROXY", "NODE_OPTIONS", "NODE_PATH", "SYSTEMROOT", "USERPROFILE", "TEMP", "TMP",
  "BASH_ENV", "ENV", "SHELLOPTS", "BASHOPTS", "PS4", "COMSPEC", "PROGRAMFILES", "REGISTRY_AUTH_FILE", "TMPDIR", "SSL_CERT_FILE", "SSL_CERT_DIR", "SSH_AUTH_SOCK"];
export const ENV_DENY_PREFIX = ["PI_", "AGENT_", "LD_", "DYLD_", "DOCKER_", "CONTAINER_", "CONTAINERS_", "PODMAN_", "BUILDAH_", "XDG_"];
const DENY = new Set(ENV_DENY), DENY_PREFIX = ENV_DENY_PREFIX;

export const ENV_NAME_RULE = "must be 1-64 characters of A-Z, 0-9 and _, not starting with a digit";
export const ENV_NAME_RESERVED = "is reserved: the server sets it or it can run code in every session";
export const ENV_VALUE_RULE = `must be a string of at most ${ENV_VALUE_MAX} characters without line breaks or NUL`;

// null: the name may be used. Windows matches environment names without case, so the deny list does too.
export function envNameError(name: unknown): string | null {
  if (typeof name !== "string" || name.length > 64 || !NAME_RE.test(name)) return ENV_NAME_RULE;
  const n = name.toUpperCase();
  return DENY.has(n) || DENY_PREFIX.some((p) => n.startsWith(p)) ? ENV_NAME_RESERVED : null;
}
export const envValueOk = (v: unknown): v is string => typeof v === "string" && v.length <= ENV_VALUE_MAX && !/[\r\n\0]/.test(v);

// A name -> value object under the rules; null when it passes.
export function envShape(v: unknown): string | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return "must be an object of name -> value";
  const entries = Object.entries(v);
  if (entries.length > ENV_MAX) return `must have at most ${ENV_MAX} variables`;
  for (const [k, x] of entries) {
    const bad = envNameError(k);
    if (bad) return `name ${JSON.stringify(k)} ${bad}`;
    if (!envValueOk(x)) return `value of ${k} ${ENV_VALUE_RULE}`;
  }
  return null;
}

// Shape only (whether a folder exists inside RUN_PATH_ROOTS is the agent server's check at every start).
export function pathDirsShape(v: unknown): string | null {
  if (!Array.isArray(v)) return "must be an array";
  if (v.length > PATH_DIRS_MAX) return `must have at most ${PATH_DIRS_MAX} items`;
  if (new Set(v).size !== v.length) return "must not repeat a folder";
  for (const p of v) {
    // The separator would split one folder into two PATH entries; a control character has no place in a folder name on PATH.
    if (typeof p !== "string" || p.length > 1024 || !path.isAbsolute(p) || p.includes(path.delimiter) || /[\x00-\x1f\x7f]/.test(p)) {
      return "items must be absolute paths of at most 1024 characters without control characters or the path list separator";
    }
  }
  return null;
}

export function encodeSecrets(s: Record<string, string>): string | null {
  const v = Buffer.from(JSON.stringify(s)).toString("base64");
  return v.length > SECRETS_MAX ? null : v;
}

// Never throws; null for anything that is not a valid set (the whole header is then ignored).
export function decodeSecrets(v: string): Record<string, string> | null {
  let raw: unknown;
  try { raw = JSON.parse(Buffer.from(v, "base64").toString("utf8")); } catch { return null; }
  return envShape(raw) === null ? { ...(raw as Record<string, string>) } : null;
}
