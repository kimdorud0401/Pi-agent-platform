import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { decodeLine, detectHead, pickEncoding } from "./decode.ts";

// Bytes [start, end); lines[i] is line firstLine + i. enc: the file's encoding as decoded (undefined: every line so far is ASCII).
// notes[i]: tag of line i ("enc:<name>" another candidate, "bytes" some bytes kept as \xNN); fallback/escaped count them.
export type Chunk = { start: number; end: number; firstLine: number; lines: string[]; enc?: string; fallback: number; escaped: number; notes: Record<number, string> };
// rangeBytes: raw bytes per range (the first line is always taken); lineBytes: bytes kept of one line; enc: the file's saved encoding.
export type ReadOpts = { rangeBytes: number; lineBytes: number; encodings: string[]; enc?: string; flushTail: boolean };

export const HEAD_BYTES = 4096;
export const LINE_BYTES = 8192;
const BLOCK = 64 * 1024;
const MARK = "…(잘림)";

export async function readChunk(file: string, offset: number, linesBefore: number, o: ReadOpts): Promise<Chunk | null> {
  const fh = await open(file, "r");
  try {
    const size = (await fh.stat()).size;
    if (offset >= size) return null;
    let enc = o.enc;
    if (enc === undefined) {
      const head = Buffer.alloc(Math.min(HEAD_BYTES, size));
      const { bytesRead } = await fh.read(head, 0, head.length, 0);
      enc = detectHead(head.subarray(0, bytesRead));
    }
    // UTF-16: a line ends only at 0A 00 (le) / 00 0A (be) on an even file position. Line starts and blocks stay even.
    const wide = enc === "utf-16le" ? 1 : enc === "utf-16be" ? 2 : 0;

    let win = Buffer.alloc(0); // 64KB block at file position winAt
    let winAt = offset;
    const windowAt = async (p: number): Promise<Buffer> => {
      if (p < winAt || p >= winAt + win.length) {
        const b = Buffer.alloc(BLOCK);
        const { bytesRead } = await fh.read(b, 0, BLOCK, p);
        win = b.subarray(0, bytesRead);
        winAt = p;
      }
      const w = win.subarray(p - winAt);
      return w.length > size - p ? w.subarray(0, size - p) : w; // bytes past the size seen first are not given (would disagree with end)
    };
    const lineEnd = (w: Buffer): { at: number; next: number } | null => {
      for (let i = w.indexOf(10); i >= 0; i = w.indexOf(10, i + 1)) {
        if (wide === 0) return { at: i, next: i + 1 };
        if (wide === 1 && i % 2 === 0 && i + 1 < w.length && w[i + 1] === 0) return { at: i, next: i + 2 };
        if (wide === 2 && i % 2 === 1 && w[i - 1] === 0) return { at: i - 1, next: i + 1 };
      }
      return null;
    };

    // Skips to the line end, keeping only the first lineBytes bytes. terminated false: no line end yet
    const readLine = async (start: number) => {
      const parts: Buffer[] = [];
      let kept = 0;
      let cut = false;
      let p = start;
      for (;;) {
        const w = await windowAt(p);
        if (w.length === 0) return { bytes: Buffer.concat(parts), cut, terminated: false, next: p };
        const nl = lineEnd(w);
        const seg = nl ? w.subarray(0, nl.at) : w;
        const room = o.lineBytes - kept;
        if (seg.length > room) cut = true;
        if (room > 0) {
          const take = seg.subarray(0, room);
          parts.push(take);
          kept += take.length;
        }
        if (nl) return { bytes: Buffer.concat(parts), cut, terminated: true, next: p + nl.next };
        p += w.length;
      }
    };

    const raw: { bytes: Buffer; cut: boolean }[] = [];
    let end = offset;
    while (end < size) {
      const ln = await readLine(end);
      if (!ln.terminated) {
        if (raw.length === 0 && o.flushTail) {
          raw.push(ln);
          end = size;
        }
        break;
      }
      if (raw.length > 0 && ln.next - offset > o.rangeBytes) break;
      raw.push(ln);
      end = ln.next;
    }
    if (raw.length === 0) return null;

    if (!wide) enc = pickEncoding(raw.map((r) => r.bytes), o.encodings, enc);
    const use = enc ?? o.encodings[0];
    const c: Chunk = { start: offset, end, firstLine: linesBefore + 1, lines: [], enc, fallback: 0, escaped: 0, notes: {} };
    for (const r of raw) {
      const d = decodeLine(r.bytes, use, o.encodings, r.cut);
      let s = d.text;
      if (r.cut) s += MARK;
      else if (s.endsWith("\r")) s = s.slice(0, -1);
      if (d.tag) {
        c.notes[c.lines.length] = d.tag;
        if (d.tag === "bytes") c.escaped++;
        else c.fallback++;
      }
      c.lines.push(s);
    }
    return c;
  } finally {
    await fh.close();
  }
}

// sha256 hex of the first len bytes (fewer when the file is shorter)
export async function headHash(file: string, len: number): Promise<string> {
  const fh = await open(file, "r");
  try {
    const buf = Buffer.alloc(Math.min(len, (await fh.stat()).size));
    let n = 0;
    while (n < buf.length) {
      const { bytesRead } = await fh.read(buf, n, buf.length - n, n);
      if (bytesRead === 0) break;
      n += bytesRead;
    }
    return createHash("sha256").update(buf.subarray(0, n)).digest("hex");
  } finally {
    await fh.close();
  }
}
