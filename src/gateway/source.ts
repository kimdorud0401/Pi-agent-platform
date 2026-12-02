import { constants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { decodeLine, detectHead, isUtf16, pickEncoding, tryDecode } from "../log-structurer/decode.ts";
import { RUN_DIR_MARKERS } from "../shared/extra-paths.ts";
import { MAX_LOG_DEPTH } from "../shared/log-files.ts";
import { fail } from "./ops.ts";

// The source view of a wiki-less category: what one listing or one read may take.
// depth: folders below the item folder, as the log structurer reads them; head: the bytes that decide text or not.
export const SOURCE = { depth: MAX_LOG_DEPTH, files: 2000, read: 256 * 1024, head: 8192 } as const;
const ENCODINGS = ["utf-8", "euc-kr"]; // the log structurer's default LOG_ENCODINGS
export type SourceFile = { path: string; bytes: number; updatedAt: string };

// A file path as the listing gives it: "/"-separated names, none empty, "." or "..", no backslash or control character
// (and no ":" on Windows, where it names a stream), at most SOURCE.depth folders. Absolute paths fail on their empty first name.
export function isSourcePath(rel: string): boolean {
  const segs = rel.split("/");
  return segs.length <= SOURCE.depth + 1 && segs.every((s) => s !== "" && s !== "." && s !== ".." && s.length <= 255 && !/[\\\x00-\x1f\x7f]/.test(s) && !(process.platform === "win32" && s.includes(":")));
}

const MARKERS: string[] = Object.values(RUN_DIR_MARKERS);
// dir holds a run-folder marker; any error but "not there" counts as holding one, so a doubt never opens a folder.
export const hasMarker = async (dir: string) => {
  for (const m of MARKERS) if (await lstat(join(dir, m)).then(() => true, (e) => e?.code !== "ENOENT" && e?.code !== "ENOTDIR")) return true;
  return false;
};
// dir, or a folder above it up to the filesystem root, holds a run-folder marker.
export async function inRunDir(dir: string): Promise<boolean> {
  for (let d = dir; ; d = dirname(d)) {
    if (await hasMarker(d)) return true;
    if (dirname(d) === d) return false;
  }
}

// Regular files below dir, by name, depth first; no symlink is followed or listed (withFileTypes reports a link as a link).
// A folder holding a run-folder marker is neither listed nor entered, and a file with another hard link is left out.
// truncated: a file past SOURCE.files, or a folder below SOURCE.depth, was left out.
// shortcut: folders are walked until the file cap with no cap on folders or entries; add one if items hold huge empty trees.
export async function listSource(dir: string): Promise<{ files: SourceFile[]; truncated: boolean }> {
  const files: SourceFile[] = [];
  let truncated = false;
  const walk = async (rel: string, depth: number): Promise<void> => {
    const entries = await readdir(join(dir, rel), { withFileTypes: true }).catch((e) => { if (e?.code === "ENOENT" || e?.code === "ENOTDIR") return []; throw e; });
    if (entries.some((d) => MARKERS.includes(d.name))) return;
    for (const d of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (!isSourcePath(r)) continue; // a name the read route would refuse is not offered
      if (d.isDirectory()) {
        if (depth < SOURCE.depth) await walk(r, depth + 1); else truncated = true;
      } else if (d.isFile()) {
        if (files.length >= SOURCE.files) { truncated = true; return; }
        const s = await lstat(join(dir, r)).catch(() => null); // gone or swapped since the listing: left out
        if (s?.isFile() && s.nlink === 1) files.push({ path: r, bytes: s.size, updatedAt: new Date(s.mtimeMs).toISOString() });
      }
      if (truncated && files.length >= SOURCE.files) return;
    }
  };
  await walk("", 0);
  return { files, truncated };
}

// Text of a file's first bytes with the log structurer's decoders. A UTF-16 BOM reads as UTF-16; otherwise a NUL in the head
// means not text (null). Other text goes line by line in the candidate that fails on the fewest lines (pickEncoding), each
// failing line in another candidate. cut: the buffer ends at the read cap, so its last character may be incomplete.
export function sourceText(b: Buffer, cut: boolean): string | null {
  const head = b.subarray(0, SOURCE.head), enc = detectHead(head);
  if (isUtf16(enc) && ((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff))) return decodeLine(b.subarray(0, b.length - (b.length % 2)), enc!, [], cut).text;
  if (head.includes(0)) return null;
  const lines: Buffer[] = [];
  for (let i = 0, j: number; i <= b.length; i = j + 1) { j = b.indexOf(10, i); if (j < 0) j = b.length; lines.push(b.subarray(i, j)); }
  // A cut last line fails in its right encoding too, so it does not vote unless it is all there is.
  const last = lines.at(-1)!, fits = (c: string) => [0, 1, 2, 3].some((k) => k <= last.length && tryDecode(last.subarray(0, last.length - k), c) !== null);
  const use = pickEncoding(cut ? lines.slice(0, -1) : lines, ENCODINGS, enc) ?? (cut ? ENCODINGS.find(fits) : undefined) ?? "utf-8";
  return lines.map((l, i) => decodeLine(l, use, ENCODINGS, cut && i === lines.length - 1).text).join("\n");
}

// The first SOURCE.read bytes of a regular file as text; the caller has checked the path chain.
export async function readSource(file: string): Promise<{ bytes: number; content: string; truncated: boolean }> {
  // O_NOFOLLOW: a link swapped in as the file itself is refused (ELOOP). O_NONBLOCK: a FIFO or device swapped in opens at once
  // instead of holding a libuv thread, and fstat refuses it. Windows has neither flag.
  const fh = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)).catch((e) => { if (e?.code === "ENOENT" || e?.code === "ENOTDIR" || e?.code === "ELOOP" || e?.code === "ENXIO") throw fail(404, "file not found"); throw e; });
  try {
    const st = await fh.stat();
    // A second hard link can make a file outside the item look like one inside it.
    if (!st.isFile() || st.nlink !== 1) throw fail(404, "file not found");
    const buf = Buffer.alloc(Math.min(SOURCE.read, st.size));
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    const truncated = st.size > bytesRead;
    const content = sourceText(buf.subarray(0, bytesRead), truncated);
    if (content === null) throw fail(415, "not a text file");
    return { bytes: st.size, content, truncated };
  } finally { await fh.close(); }
}
