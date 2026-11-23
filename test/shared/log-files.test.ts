import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listLogFiles, MAX_LOG_DEPTH } from "../../src/shared/log-files.ts";

const root = await mkdtemp(join(tmpdir(), "log-files-"));
after(() => rm(root, { recursive: true, force: true }));

test("하위 폴더의 파일까지, '/'로 이은 상대 경로를 이름순으로", async () => {
  const dir = join(root, "a");
  await mkdir(join(dir, "sub", "deep"), { recursive: true });
  await writeFile(join(dir, "z.log"), "12");
  await writeFile(join(dir, "sub", "a.log"), "123");
  await writeFile(join(dir, "sub", "deep", "b.log"), "");
  const m = await listLogFiles(dir);
  assert.deepEqual([...m.keys()], ["sub/a.log", "sub/deep/b.log", "z.log"]);
  assert.equal(m.get("sub/a.log")!.size, 3);
  assert.deepEqual([...(await listLogFiles(join(root, "none"))).keys()], []);
});

test("심볼릭 링크 폴더는 따라가지 않고, 너무 깊은 폴더는 읽지 않음", async (t) => {
  const dir = join(root, "b");
  const deep = join(dir, ...Array.from({ length: MAX_LOG_DEPTH + 1 }, (_, i) => `d${i}`));
  await mkdir(deep, { recursive: true });
  await writeFile(join(deep, "too-deep.log"), "x");
  await writeFile(join(deep, "..", "ok.log"), "x");
  const m = await listLogFiles(dir);
  assert.deepEqual([...m.keys()].map((k) => k.split("/").pop()), ["ok.log"]);
  const outside = join(root, "outside");
  await mkdir(outside, { recursive: true });
  await writeFile(join(outside, "secret.log"), "x");
  try { await symlink(outside, join(dir, "link"), process.platform === "win32" ? "junction" : "dir"); } catch { return t.skip("symlink not permitted"); }
  assert.ok(![...(await listLogFiles(dir)).keys()].some((k) => k.includes("secret")));
});
