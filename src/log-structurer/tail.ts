import { createHash } from "node:crypto";
import { open } from "node:fs/promises";

export type Chunk = { start: number; end: number; firstLine: number; lines: string[] }; // 바이트 [start, end), lines[i]는 firstLine + i번 줄
export type ReadOpts = { chunkChars: number; encoding: string; flushTail: boolean };

export const HEAD_BYTES = 4096;
const BLOCK = 64 * 1024;
const MARK = "…(잘림)";

// 줄 하나는 앞 cap바이트만 메모리에 둔다. 글자 하나가 최대 4바이트라 chunkChars 글자는 항상 들어간다.
export async function readChunk(file: string, offset: number, linesBefore: number, o: ReadOpts): Promise<Chunk | null> {
  const fh = await open(file, "r");
  try {
    const size = (await fh.stat()).size;
    if (offset >= size) return null;
    const dec = new TextDecoder(o.encoding);
    const cap = o.chunkChars * 4 + 8;

    let win = Buffer.alloc(0); // 파일 위치 winAt부터의 64KB 블록
    let winAt = offset;
    const windowAt = async (p: number): Promise<Buffer> => {
      if (p < winAt || p >= winAt + win.length) {
        const b = Buffer.alloc(BLOCK);
        const { bytesRead } = await fh.read(b, 0, BLOCK, p);
        win = b.subarray(0, bytesRead);
        winAt = p;
      }
      const w = win.subarray(p - winAt);
      return w.length > size - p ? w.subarray(0, size - p) : w; // 처음 본 크기 밖 바이트는 모델에 주지 않는다(end와 어긋남 방지)
    };

    // 줄 끝 \n까지 건너뛰며 앞 cap바이트만 모은다. \n이 없으면 terminated false
    const readLine = async (start: number) => {
      const parts: Buffer[] = [];
      let kept = 0;
      let dropped = false;
      let p = start;
      for (;;) {
        const w = await windowAt(p);
        if (w.length === 0) return { bytes: Buffer.concat(parts), dropped, terminated: false, next: p };
        const nl = w.indexOf(10);
        const seg = nl < 0 ? w : w.subarray(0, nl);
        const room = cap - kept;
        if (seg.length > room) dropped = true;
        if (room > 0) {
          const take = seg.subarray(0, room);
          parts.push(take);
          kept += take.length;
        }
        if (nl >= 0) return { bytes: Buffer.concat(parts), dropped, terminated: true, next: p + nl + 1 };
        p += w.length;
      }
    };

    const textOf = (bytes: Buffer, dropped: boolean): string => {
      let s = dec.decode(bytes);
      if (!dropped && s.endsWith("\r")) s = s.slice(0, -1);
      return dropped || s.length > o.chunkChars ? s.slice(0, o.chunkChars) + MARK : s;
    };

    const lines: string[] = [];
    let used = 0;
    let end = offset;
    let p = offset;
    while (p < size) {
      const ln = await readLine(p);
      if (!ln.terminated) {
        if (lines.length === 0 && o.flushTail) {
          return { start: offset, end: size, firstLine: linesBefore + 1, lines: [textOf(ln.bytes, ln.dropped)] };
        }
        break;
      }
      const text = textOf(ln.bytes, ln.dropped);
      if (lines.length > 0 && used + text.length > o.chunkChars) break;
      lines.push(text);
      used += text.length;
      p = ln.next;
      end = p;
    }
    return lines.length === 0 ? null : { start: offset, end, firstLine: linesBefore + 1, lines };
  } finally {
    await fh.close();
  }
}

// 앞 len바이트(파일이 더 짧으면 있는 만큼)의 sha256 hex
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
