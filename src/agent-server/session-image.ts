import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { inside, resolveReal } from "../shared/extra-paths.ts";

export const IMAGE_MAX = 8 * 1024 * 1024;
export const IMAGE_HEADERS = {
  "x-content-type-options": "nosniff",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  "cache-control": "private, no-cache",
} as const;
const TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml" };
// Equivalent to SVG_START in web/src/md.ts, the screen's rule.
const SVG_START = /^\s*(?:<\?xml[^>]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg(?=[\s>])/i;
const startsWith = (b: Buffer, sig: string, at = 0) => b.subarray(at, at + sig.length).toString("latin1") === sig;
const MAGIC: Record<string, (b: Buffer) => boolean> = {
  "image/png": (b) => startsWith(b, "\x89PNG\r\n\x1a\n"),
  "image/jpeg": (b) => startsWith(b, "\xff\xd8\xff"),
  "image/gif": (b) => startsWith(b, "GIF87a") || startsWith(b, "GIF89a"),
  "image/webp": (b) => startsWith(b, "RIFF") && startsWith(b, "WEBP", 8),
  "image/svg+xml": (b) => SVG_START.test(b.toString("utf8")),
};
const notFound = () => Object.assign(new Error("image not found"), { statusCode: 404 }); // one answer for every failure: no probing

// One image file of a session: a relative path resolves against cwd, and the real path must lie inside cwd or an extra path.
// Read-only: creates nothing. Anything unsafe is refused before the first filesystem call (a UNC path would reach out over SMB).
export async function readSessionImage(cwd: string, extra: string[], raw: string): Promise<{ type: string; bytes: Buffer }> {
  const win = process.platform === "win32";
  if (raw.length > 4096 || raw.includes("\0") || /^[\/]{2}/.test(raw) || (win && raw.replace(/^[a-z]:/i, "").includes(":"))) throw notFound();
  const abs = path.resolve(cwd, raw);
  const type = TYPES[path.extname(abs).toLowerCase()];
  if (!type) throw notFound();
  const real = resolveReal(abs);
  if (![cwd, ...extra].some((r) => inside(real, resolveReal(r)))) throw notFound();
  const st = await stat(real).catch(() => null);
  if (!st?.isFile()) throw notFound();
  if (st.size > IMAGE_MAX) throw Object.assign(new Error("image is larger than 8 MB"), { statusCode: 413 });
  const bytes = await readFile(real).catch(() => null);
  if (!bytes || !MAGIC[type]!(bytes)) throw notFound();
  if (bytes.length > IMAGE_MAX) throw Object.assign(new Error("image is larger than 8 MB"), { statusCode: 413 }); // grew after the stat
  return { type, bytes };
}
