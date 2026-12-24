import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { crc32, deflateRawSync, gzipSync, zstdCompressSync } from "node:zlib";
// @ts-expect-error a plain JS module without type declarations
import { unpack, untar, unzipStored } from "../../desktop/lib/unpack.mjs";

function tar(files: Record<string, string | null>) { // null: a folder
  const blocks = Object.entries(files).flatMap(([name, body]) => {
    const h = Buffer.alloc(512), data = Buffer.from(body ?? "");
    h.write(name, 0); h.write(data.length.toString(8).padStart(11, "0"), 124); h.write(body === null ? "5" : "0", 156); h.write("ustar", 257);
    return [h, data, Buffer.alloc((512 - (data.length % 512)) % 512)];
  });
  return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}
function zip(files: Record<string, Buffer>, method = 0) {
  const local: Buffer[] = [], central: Buffer[] = [];
  let at = 0;
  for (const [name, raw] of Object.entries(files)) {
    const data = method ? deflateRawSync(raw) : raw, n = Buffer.from(name), extra = Buffer.alloc(4), l = Buffer.alloc(30), c = Buffer.alloc(46);
    l.write("PK\x03\x04", 0, "latin1"); l.writeUInt16LE(method, 8); l.writeUInt16LE(n.length, 26); l.writeUInt16LE(extra.length, 28); // sizes left 0 here, as a streamed zip does
    c.write("PK\x01\x02", 0, "latin1"); c.writeUInt16LE(method, 10); c.writeUInt32LE(crc32(raw), 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    local.push(l, n, extra, data); central.push(c, n);
    at += 30 + n.length + extra.length + data.length;
  }
  const list = Buffer.concat(central), end = Buffer.alloc(22);
  end.write("PK\x05\x06", 0, "latin1"); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(list.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...local, list, end]);
}
const text = (m: Map<string, Buffer>) => Object.fromEntries([...m].map(([k, v]) => [k, v.toString()]));

test("unpack: .tgz와 .conda에서 파일만 이름으로 꺼냄", () => {
  const long = "x".repeat(1500);
  assert.deepEqual(text(unpack("a.tgz", gzipSync(tar({ "package/": null, "package/bin/rg.exe": long, "package/empty": "", "package/LICENSE": "MIT" })))), { "package/bin/rg.exe": long, "package/empty": "", "package/LICENSE": "MIT" });
  assert.deepEqual(text(unpack("a.crate", gzipSync(tar({ "a-1.0.0/COPYING": "both" })))), { "a-1.0.0/COPYING": "both" });
  assert.deepEqual(text(unpack("a.conda", zip({ "metadata.json": Buffer.from("{}"), "pkg-a.tar.zst": zstdCompressSync(tar({ "bin/fd.exe": "fd" })), "info-a.tar.zst": zstdCompressSync(tar({ "info/licenses/L": "MIT" })) }))), { "bin/fd.exe": "fd", "info/licenses/L": "MIT" });
});

test("unpack: 모르는 형식, 잘린 tar, 압축된 zip은 오류", () => {
  assert.throws(() => unpack("a.7z", Buffer.alloc(0)), /unknown kind/);
  assert.throws(() => untar(tar({ a: "x".repeat(600) }).subarray(0, 700)), /broken tar/);
  assert.throws(() => unzipStored(Buffer.from("no")), /not a zip/);
  assert.throws(() => unzipStored(zip({ a: Buffer.from("aaaa") }, 8)), /only stored/);
});

test("windows-tools.json: https 주소와 sha256이 있고 rg.exe와 fd.exe, 라이선스를 꺼냄", () => {
  const list = JSON.parse(readFileSync(path.resolve(import.meta.dirname, "../../desktop/windows-tools.json"), "utf8")) as { url: string; sha256: string; files: Record<string, string> }[];
  for (const p of list) { assert.match(p.url, /^https:\/\/[^?#]+\.(tgz|crate|conda)$/); assert.match(p.sha256, /^[0-9a-f]{64}$/); assert.ok(Object.keys(p.files).some((f) => f.startsWith("licenses/"))); }
  // rg.exe comes in Microsoft's wrapper package, whose LICENSE is the wrapper's: ripgrep's own notices must be shipped too
  for (const f of ["licenses/ripgrep-COPYING.txt", "licenses/ripgrep-LICENSE-MIT.txt", "licenses/ripgrep-UNLICENSE.txt", "licenses/fd.txt"]) assert.ok(list.some((p) => f in p.files), f);
  assert.deepEqual(list.flatMap((p) => Object.keys(p.files)).filter((f) => f.startsWith("bin/")).sort(), ["bin/fd.exe", "bin/rg.exe"]);
});
