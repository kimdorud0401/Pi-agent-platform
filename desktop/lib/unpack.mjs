// Reads the two archives rg.exe and fd.exe come in, without a tar or unzip program of the PC: an npm .tgz, a crates.io .crate (the same thing under another name; ripgrep's own licence comes from it) and a conda .conda (a zip of .tar.zst files, stored without compression).
import { gunzipSync, zstdDecompressSync } from "node:zlib";

/** @param {Buffer} tar @returns {Map<string, Buffer>} the regular files by name (no long-name extensions) */
export function untar(tar) {
  const files = new Map(), text = (a, b) => { const s = tar.toString("utf8", a, b), end = s.indexOf("\0"); return end < 0 ? s : s.slice(0, end); };
  for (let at = 0; at + 512 <= tar.length && tar[at] !== 0;) {
    const size = parseInt(text(at + 124, at + 136).trim() || "0", 8), prefix = text(at + 257, at + 262) === "ustar" ? text(at + 345, at + 500) : "", type = String.fromCharCode(tar[at + 156]);
    if (Number.isNaN(size) || at + 512 + size > tar.length) throw new Error("a broken tar archive");
    if (type === "0" || type === "\0") files.set((prefix ? `${prefix}/` : "") + text(at, at + 100), tar.subarray(at + 512, at + 512 + size));
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

/** @param {Buffer} zip @returns {Map<string, Buffer>} */
export function unzipStored(zip) {
  const files = new Map(), end = zip.lastIndexOf(Buffer.from("PK\x05\x06", "latin1"));
  if (end < 0) throw new Error("not a zip archive");
  let at = zip.readUInt32LE(end + 16); // the list of entries, which has the sizes even when an entry's own header does not
  for (let n = zip.readUInt16LE(end + 10); n > 0; n--) {
    const method = zip.readUInt16LE(at + 10), size = zip.readUInt32LE(at + 24), nameLen = zip.readUInt16LE(at + 28), head = zip.readUInt32LE(at + 42), name = zip.toString("utf8", at + 46, at + 46 + nameLen);
    if (method !== 0) throw new Error(`${name} is compressed; only stored entries are read`);
    const data = head + 30 + zip.readUInt16LE(head + 26) + zip.readUInt16LE(head + 28);
    files.set(name, zip.subarray(data, data + size));
    at += 46 + nameLen + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return files;
}

/** @param {string} name the archive's file name @param {Buffer} data @returns {Map<string, Buffer>} */
export function unpack(name, data) {
  if (name.endsWith(".tgz") || name.endsWith(".crate")) return untar(gunzipSync(data));
  if (name.endsWith(".conda")) return new Map([...unzipStored(data)].filter(([n]) => n.endsWith(".tar.zst")).flatMap(([, d]) => [...untar(zstdDecompressSync(d))]));
  throw new Error(`${name}: an archive of an unknown kind`);
}
