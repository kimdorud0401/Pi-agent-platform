export class BadNameError extends Error {
  statusCode = 400;
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

// Names become path segments, so reject anything that could escape the NFS folder.
export function assertName(kind: string, value: string): void {
  const max = kind === "session" ? 96 : 64;
  if (value.length > max || !NAME.test(value) || value.includes("..")) {
    throw new BadNameError(`invalid ${kind} name`);
  }
}

const SUBJECT_RE = /^[^\x00-\x1f\x7f]{1,128}$/; // no control characters
// "__proto__" cannot be stored as an own key of a plain object.
export const validSubject = (s: string) => SUBJECT_RE.test(s) && s !== "__proto__";

// Windows device names (also with an extension): never valid as a file name on an SMB/NTFS share.
export const DEVICE_RE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
// Separates a message from the attached files' absolute paths; web/src/history.ts and the auto name cut at it.
export const ATTACH_MARK = "\n\n[첨부 파일]\n";
// A user-given file name as one safe path segment. Idempotent: the gateway re-runs it on names the agent server returned.
export function uploadName(raw: string): string {
  let s = raw.normalize("NFC").replace(/[^\p{L}\p{N}._-]/gu, "_");
  if (DEVICE_RE.test(s)) s = `_${s}`;
  const chars = Array.from(s.replace(/^\./, "_")).slice(0, 100);
  while (Buffer.byteLength(chars.join("")) > 255) chars.pop(); // Linux limits a name to 255 bytes (100 Hangul are 300)
  s = chars.join("").replace(/\.+$/, ""); // Windows drops trailing dots
  return s || "file";
}

export const NAME_MAX = 100, AUTO_NAME_MAX = 40;
// One line, no control characters, at most max characters (code points, so a cut never splits an emoji); longer gets "…".
export function cleanName(text: string, max: number): string {
  const chars = Array.from(text.replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim());
  return chars.length > max ? `${chars.slice(0, max).join("").trimEnd()}…` : chars.join("");
}
