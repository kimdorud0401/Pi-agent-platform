import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { entryOk, extNameOk, readExtension } from "../../src/shared/extension-library.ts";

const lib = mkdtempSync(path.join(tmpdir(), "ext-lib-"));
after(() => rmSync(lib, { recursive: true, force: true }));
const put = (name: string, meta: unknown, files: Record<string, string> = {}) => {
  mkdirSync(path.join(lib, name), { recursive: true });
  if (meta !== undefined) writeFileSync(path.join(lib, name, "meta.json"), typeof meta === "string" ? meta : JSON.stringify(meta));
  for (const [f, t] of Object.entries(files)) { mkdirSync(path.dirname(path.join(lib, name, f)), { recursive: true }); writeFileSync(path.join(lib, name, f), t); }
};

test("entryOk: / 로 나눈 평범한 이름만, 폴더 밖이나 절대 경로·역슬래시·콜론은 거절", () => {
  for (const e of ["a.ts", "node_modules/pkg", "node_modules/@scope/pkg", "node_modules/a~b"]) assert.equal(entryOk(e), true, e);
  for (const e of ["", "../a", "a/../b", "/a", "a\b", "C:a", "a//b", "./a", 5, null]) assert.equal(entryOk(e), false, String(e));
});

test("readExtension: 파일과 npm 확장의 경로, meta.json 없음·깨짐·진입점 없음은 오류 문장", async () => {
  put("f1", { kind: "file", file: "x.ts", entry: "x.ts", carries: { skills: false, prompts: false }, size: 3, addedAt: "2026-12-06T00:00:00.000Z" }, { "x.ts": "abc" });
  const f = await readExtension(lib, "f1");
  assert.ok(f.ok && f.path === path.join(lib, "f1", "x.ts") && f.meta.kind === "file" && f.meta.size === 3, JSON.stringify(f));
  put("n1", { kind: "npm", package: "@s/p", version: "1.0.0", entry: "node_modules/@s/p", carries: { skills: true } }, { "node_modules/@s/p/package.json": "{}" });
  const n = await readExtension(lib, "n1");
  assert.ok(n.ok && n.path === path.join(lib, "n1", "node_modules", "@s", "p") && n.meta.carries.skills && !n.meta.carries.prompts, JSON.stringify(n));
  put("m0", undefined);
  put("m1", "{bad");
  put("m2", { kind: "file", file: "x.ts", entry: "../f1/x.ts" });
  put("m3", { kind: "file", file: "x.ts", entry: "x.ts" });
  put("m4", { kind: "npm", entry: "x" }, { x: "" });
  const errs = await Promise.all(["m0", "m1", "m2", "m3", "m4", "Bad"].map((n) => readExtension(lib, n)));
  assert.deepEqual(errs.map((r) => (r.ok ? "ok" : r.error)), [
    "meta.json이 없습니다", "meta.json이 올바른 JSON이 아닙니다", "meta.json의 entry가 폴더 안의 상대 경로가 아닙니다",
    "진입점이 없습니다: x.ts", "meta.json에 package나 version이 없습니다", "확장 이름이 규칙에 맞지 않습니다",
  ]);
});

test("extNameOk: Windows 장치 이름(con, nul, com1 …)은 공유 폴더에 만들 수 없어 거절", () => {
  for (const n of ["con", "nul", "aux", "prn", "com1", "lpt9"]) assert.equal(extNameOk(n), false, n);
  for (const n of ["con-x", "my-nul", "com10", "lpt"]) assert.equal(extNameOk(n), true, n);
});

test("readExtension: 보관함의 이름이 링크나 파일이면 쓰지 않음(링크 끝의 경로를 읽지 않음)", async (t) => {
  put("real", { kind: "file", file: "x.ts", entry: "x.ts" }, { "x.ts": "" });
  writeFileSync(path.join(lib, "plain"), "");
  assert.deepEqual(await readExtension(lib, "plain"), { ok: false, error: "보관함의 확장이 폴더가 아닙니다(링크나 파일은 쓰지 않습니다)" });
  try { symlinkSync(path.join(lib, "real"), path.join(lib, "lnk"), "junction"); } catch { return void t.skip("cannot create a directory link"); }
  assert.deepEqual(await readExtension(lib, "lnk"), { ok: false, error: "보관함의 확장이 폴더가 아닙니다(링크나 파일은 쓰지 않습니다)" });
  assert.equal((await readExtension(lib, "real")).ok, true);
});

test("readExtension: meta.json이 일반 파일이 아니거나, 진입점의 실제 경로가 확장 폴더 밖이면 쓰지 않음(안쪽 링크도 따라가 확인)", async (t) => {
  const out = mkdtempSync(path.join(tmpdir(), "ext-out-"));
  after(() => rmSync(out, { recursive: true, force: true }));
  mkdirSync(path.join(out, "pkg")); writeFileSync(path.join(out, "pkg", "index.ts"), "");
  put("md", undefined); mkdirSync(path.join(lib, "md", "meta.json"));
  assert.deepEqual(await readExtension(lib, "md"), { ok: false, error: "meta.json이 일반 파일이 아닙니다(링크는 쓰지 않습니다)" });
  // an npm entry whose folder is a junction to outside the library, and one to a folder inside the same extension
  put("jout", { kind: "npm", package: "p", version: "1.0.0", entry: "node_modules/p" });
  put("jin", { kind: "npm", package: "p", version: "1.0.0", entry: "node_modules/p" }, { "real/index.ts": "" });
  mkdirSync(path.join(lib, "jout", "node_modules")); mkdirSync(path.join(lib, "jin", "node_modules"));
  try { symlinkSync(path.join(out, "pkg"), path.join(lib, "jout", "node_modules", "p"), "junction"); } catch { return void t.skip("cannot create a directory link"); }
  symlinkSync(path.join(lib, "jin", "real"), path.join(lib, "jin", "node_modules", "p"), "junction");
  assert.deepEqual(await readExtension(lib, "jout"), { ok: false, error: "진입점이 확장 폴더 밖을 가리킵니다(링크는 쓰지 않습니다): node_modules/p" });
  const jin = await readExtension(lib, "jin");
  assert.ok(jin.ok && jin.path === path.join(lib, "jin", "node_modules", "p"), JSON.stringify(jin)); // the path Pi gets is not the resolved one
});

test("readExtension: meta.json이 파일 링크면 쓰지 않음(Windows는 심볼릭 링크 권한이 있어야 돈다)", async (t) => {
  const out = mkdtempSync(path.join(tmpdir(), "ext-out-"));
  after(() => rmSync(out, { recursive: true, force: true }));
  writeFileSync(path.join(out, "meta.json"), JSON.stringify({ kind: "file", file: "x.ts", entry: "x.ts" }));
  put("mlink", undefined, { "x.ts": "" });
  try { symlinkSync(path.join(out, "meta.json"), path.join(lib, "mlink", "meta.json"), "file"); } catch { return void t.skip("cannot create a file link"); }
  assert.deepEqual(await readExtension(lib, "mlink"), { ok: false, error: "meta.json이 일반 파일이 아닙니다(링크는 쓰지 않습니다)" });
});
