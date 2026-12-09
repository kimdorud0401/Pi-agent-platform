import fs from "node:fs";
import path from "node:path";
import { inside, resolveReal } from "../shared/extra-paths.ts";

export const IMAGE_MAX = 8 * 1024 * 1024;
export const IMAGE_HEADERS = {
  "x-content-type-options": "nosniff",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  "cache-control": "private, no-cache",
} as const;
const TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml" };
// Equivalent to SVG_START in web/src/visual.ts, the screen's rule. A comment body cannot contain "-->", so there is one way to match (no backtracking blow-up).
const SVG_START = /^\s*(?:<\?xml[^>]*\?>\s*)?(?:<!--(?:[^-]|-(?!->))*-->\s*)*<svg(?=[\s>])/i;
const startsWith = (b: Buffer, sig: string, at = 0) => b.subarray(at, at + sig.length).toString("latin1") === sig;
const MAGIC: Record<string, (b: Buffer) => boolean> = {
  "image/png": (b) => startsWith(b, "\x89PNG\r\n\x1a\n"),
  "image/jpeg": (b) => startsWith(b, "\xff\xd8\xff"),
  "image/gif": (b) => startsWith(b, "GIF87a") || startsWith(b, "GIF89a"),
  "image/webp": (b) => startsWith(b, "RIFF") && startsWith(b, "WEBP", 8),
  // Only the first 256 KB (the screen's SVG limit): the pattern overflows the regexp stack on a comment of megabytes (an SVG starting later is refused).
  "image/svg+xml": (b) => SVG_START.test(b.subarray(0, 256 * 1024).toString("utf8")),
};
// Windows device names (CON, NUL, COM1, …; COM0/LPT0 too, as Microsoft lists them) name a device in any folder and with any
// extension; refused on every platform.
const DEVICE = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i;
const notFound = () => Object.assign(new Error("image not found"), { statusCode: 404 }); // one answer for every failure: no probing
const tooBig = () => Object.assign(new Error("image is larger than 8 MB"), { statusCode: 413 });

// One image file of a session: a relative path resolves against cwd, and the real path must lie inside cwd or an extra path.
// Read-only: creates nothing. Anything unsafe is refused before the first filesystem call: two leading separators of either kind
// (\\host\share, //host, \/host, \\?\UNC\…, \\.\pipe\…) would reach out over SMB, on every platform.
export async function readSessionImage(cwd: string, extra: string[], raw: string): Promise<{ type: string; bytes: Buffer }> {
  const win = process.platform === "win32";
  if (raw.length > 4096 || raw.includes("\0") || /^[\\/]{2}/.test(raw) || (win && raw.replace(/^[a-z]:/i, "").includes(":"))) throw notFound();
  if (raw.replace(/^[a-z]:/i, "").split(/[\\/]/).some((c) => DEVICE.test(c))) throw notFound(); // C:con.png is con.png in C:'s folder
  const abs = path.resolve(cwd, raw);
  const type = TYPES[path.extname(abs).toLowerCase()];
  if (!type) throw notFound();
  const roots = [cwd, ...extra].map(resolveReal);
  const allowed = (p: string) => roots.some((r) => inside(p, r));
  const real = resolveReal(abs);
  if (!allowed(real)) throw notFound();
  // O_NONBLOCK: a FIFO named x.png would otherwise hold a thread until a writer comes; fstat below refuses it.
  const fh = await fs.promises.open(real, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0)).catch(() => null);
  if (!fh) throw notFound();
  try {
    const st = await fh.stat({ bigint: true });
    if (!st.isFile()) throw notFound();
    // The path may have changed between the check and the open: what it names now must be inside and be the opened file.
    const again = resolveReal(abs);
    const now = allowed(again) ? await fs.promises.stat(again, { bigint: true }).catch(() => null) : null;
    if (!now || now.dev !== st.dev || now.ino !== st.ino) throw notFound();
    if (st.size > IMAGE_MAX) throw tooBig();
    const size = Number(st.size);
    const buf = Buffer.allocUnsafe(size + 1); // one byte past the fstat size tells a file that grew after it
    let n = 0;
    for (let r; n < buf.length && (r = (await fh.read(buf, n, buf.length - n, null)).bytesRead) > 0;) n += r;
    if (n > IMAGE_MAX) throw tooBig();
    if (n > size) throw notFound(); // grew while read: not the file that was checked
    const bytes = buf.subarray(0, n);
    let ok = false;
    try { ok = MAGIC[type]!(bytes); } catch {} // every failure of the check is the same 404
    if (!ok) throw notFound();
    return { type, bytes };
  } finally {
    await fh.close().catch(() => {});
  }
}
