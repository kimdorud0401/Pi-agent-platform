import assert from "node:assert/strict";
import { symlinkSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { isPagePath, scanWiki } from "../../src/shared/wiki.ts";

const root = await mkdtemp(join(tmpdir(), "shared-wiki-"));
after(() => rm(root, { recursive: true, force: true }));

test("isPagePath", () => {
  for (const ok of ["index.md", "issues/vacuum-leak.md", "a/b/c/d/e.md", "x.y_z-1.md"]) assert.equal(isPagePath(ok), true, ok);
  for (const bad of ["", "index.txt", "../x.md", "a/../x.md", "./x.md", "a//x.md", "/x.md", "a\\x.md", "이슈.md", "a/b/c/d/e/f.md", "a b.md", "..md/x.md"])
    assert.equal(isPagePath(bad), bad === "..md/x.md", bad);
});

test("scanWiki: .md 일반 파일만 페이지, 나머지는 other, 없는 폴더는 빈 목록", async (t) => {
  const w = join(root, "w");
  await mkdir(join(w, "issues"), { recursive: true });
  await writeFile(join(w, "index.md"), "# 목차\n");
  await writeFile(join(w, "issues", "a.md"), "x");
  await writeFile(join(w, "x.txt"), "x");
  await writeFile(join(w, "이슈.md"), "x");
  const s = await scanWiki(w);
  assert.deepEqual(s.pages.map((p) => p.path).sort(), ["index.md", "issues/a.md"]);
  assert.deepEqual(s.other.sort(), ["x.txt", "이슈.md"].sort());
  assert.equal(s.pages.find((p) => p.path === "index.md")!.bytes, Buffer.byteLength("# 목차\n"));
  assert.deepEqual(await scanWiki(join(root, "none")), { pages: [], other: [] });
  try {
    symlinkSync(join(w, "issues"), join(w, "link"), process.platform === "win32" ? "junction" : "dir");
  } catch {
    return t.skip("symlink를 만들 수 없는 환경");
  }
  const s2 = await scanWiki(w);
  assert.ok(s2.other.includes("link"));
  assert.ok(!s2.pages.some((p) => p.path.startsWith("link/")));
});
