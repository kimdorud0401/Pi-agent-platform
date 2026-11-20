// Decoding log line bytes (improve5 R6): never U+FFFD; a line that fails in the file's encoding tries the other
// candidates, then each run of bytes >= 0x80, and bytes nothing can read are kept as \xNN.

export const isUtf16 = (e: string | undefined) => e === "utf-16le" || e === "utf-16be";

// Canonical WHATWG name (windows-949 → euc-kr); throws on a name this Node does not know.
export const encodingName = (e: string) => new TextDecoder(e.trim(), { fatal: true }).encoding;

// Node 24's ICU euc-kr is plain KS X 1001: no CP949 (UHC) syllables such as 똠, and fatal mode passes 0x81–0xA0 as C1 controls.
// So "euc-kr" is decoded here: KS X 1001 cells from Node, plus the 8,822 UHC syllables, which fill these slots in code-point order.
let uhc: Uint16Array | undefined;
function uhcTable(): Uint16Array {
  if (uhc) return uhc;
  const t = new Uint16Array(65536);
  const ks = new TextDecoder("euc-kr", { fatal: true });
  const taken = new Set<number>();
  for (let a = 0xa1; a <= 0xfe; a++) {
    for (let b = 0xa1; b <= 0xfe; b++) {
      try {
        const s = ks.decode(Uint8Array.of(a, b));
        if (s.length === 1) { t[(a << 8) | b] = s.charCodeAt(0); taken.add(s.charCodeAt(0)); }
      } catch { /* empty cell */ }
    }
  }
  let c = 0xac00;
  for (let a = 0x81; a <= 0xc6; a++) {
    for (let b = 0x41; b <= (a <= 0xa0 ? 0xfe : 0xa0); b++) {
      if ((b > 0x5a && b < 0x61) || (b > 0x7a && b < 0x81)) continue;
      while (taken.has(c)) c++;
      if (c > 0xd7a3) return (uhc = t);
      t[(a << 8) | b] = c++;
    }
  }
  return (uhc = t);
}

const u16 = new TextDecoder("utf-16le");
function cp949(b: Uint8Array): string | null {
  const t = uhcTable();
  const out = new Uint16Array(b.length);
  let n = 0;
  for (let i = 0; i < b.length; i++) {
    const x = b[i];
    if (x < 0x80) { out[n++] = x; continue; }
    const u = i + 1 < b.length ? t[(x << 8) | b[i + 1]] : 0;
    if (!u) return null;
    out[n++] = u;
    i++;
  }
  return u16.decode(out.subarray(0, n));
}

const decoders = new Map<string, TextDecoder>();
export function tryDecode(b: Uint8Array, enc: string): string | null {
  if (enc === "euc-kr") return cp949(b);
  let d = decoders.get(enc);
  if (!d) decoders.set(enc, (d = new TextDecoder(enc, { fatal: true })));
  try {
    return d.decode(b);
  } catch {
    return null;
  }
}

const hex = (b: Uint8Array) => Array.from(b, (x) => "\\x" + x.toString(16).toUpperCase().padStart(2, "0")).join("");
const ascii = (b: Uint8Array) => b.every((x) => x < 0x80);

// tag: "enc:<name>" read with another candidate, "bytes" some bytes kept as \xNN.
export type Decoded = { text: string; tag?: string };

// cut: the line was cut at the byte cap, so its last character may be incomplete; up to 3 end bytes are dropped first.
export function decodeLine(b: Uint8Array, enc: string, cands: string[], cut = false): Decoded {
  for (let k = 0; k <= (cut ? Math.min(3, b.length) : 0); k++) {
    const s = tryDecode(b.subarray(0, b.length - k), enc);
    if (s !== null) return { text: s };
  }
  if (isUtf16(enc)) return { text: hex(b), tag: "bytes" };
  const others = cands.filter((c) => c !== enc && !isUtf16(c));
  for (const c of others) {
    const s = tryDecode(b, c);
    if (s !== null) return { text: s, tag: `enc:${c}` };
  }
  // Run by run: each run of bytes >= 0x80, also with the next byte (a CP949 trail byte can be ASCII).
  const order = [enc, ...others];
  let text = "", used: string | undefined, escaped = false;
  for (let i = 0; i < b.length;) {
    let j = i;
    if (b[i] < 0x80) {
      while (j < b.length && b[j] < 0x80) j++;
      text += String.fromCharCode(...b.subarray(i, j));
      i = j;
      continue;
    }
    while (j < b.length && b[j] >= 0x80) j++;
    let hit: { s: string; c: string; end: number } | undefined;
    for (const end of [j, j + 1]) {
      if (end > b.length) break;
      for (const c of order) {
        const s = tryDecode(b.subarray(i, end), c);
        if (s !== null) { hit = { s, c, end }; break; }
      }
      if (hit) break;
    }
    if (hit) {
      text += hit.s;
      if (hit.c !== enc) used ??= hit.c;
      i = hit.end;
    } else {
      text += hex(b.subarray(i, j));
      escaped = true;
      i = j;
    }
  }
  return { text, tag: escaped ? "bytes" : used ? `enc:${used}` : undefined };
}

// From the first bytes of the file: a BOM, or UTF-16 without BOM when more than 30% of the bytes are 0x00.
export function detectHead(head: Uint8Array): string | undefined {
  if (head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) return "utf-8";
  if (head[0] === 0xff && head[1] === 0xfe) return "utf-16le";
  if (head[0] === 0xfe && head[1] === 0xff) return "utf-16be";
  let even = 0, odd = 0;
  for (let i = 0; i < head.length; i++) if (head[i] === 0) i % 2 ? odd++ : even++;
  if (head.length && (even + odd) / head.length > 0.3) return odd >= even ? "utf-16le" : "utf-16be";
  return undefined;
}

// Encoding for a range of line bytes. Without a current one: the candidate that fails on the fewest non-ASCII lines (ties by
// list order), undefined when every line is ASCII. With one: switch when more than half of the non-ASCII lines fail in it and
// read in the same other candidate.
export function pickEncoding(lines: Uint8Array[], cands: string[], current?: string): string | undefined {
  const hi = lines.filter((l) => !ascii(l));
  const list = cands.filter((c) => !isUtf16(c));
  if (!hi.length || !list.length) return current;
  const ok = (c: string) => hi.map((l) => tryDecode(l, c) !== null);
  if (current === undefined) {
    let best = list[0], fewest = Infinity;
    for (const c of list) {
      const f = ok(c).filter((x) => !x).length;
      if (f < fewest) { best = c; fewest = f; }
    }
    return best;
  }
  const cur = ok(current);
  for (const c of list) {
    if (c === current) continue;
    const o = ok(c);
    if (hi.filter((_, i) => !cur[i] && o[i]).length > hi.length / 2) return c;
  }
  return current;
}
