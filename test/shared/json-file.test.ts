import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readJson, writeJson } from "../../src/shared/json-file.ts";

const dir = await mkdtemp(join(tmpdir(), "json-file-test-"));
const f = join(dir, "x.json");
after(() => rm(dir, { recursive: true, force: true }));

test("없는 파일은 null", async () => assert.equal(await readJson(join(dir, "none.json")), null));
test("쓰고 읽기", async () => { await writeJson(f, { a: 1 }); assert.deepEqual(await readJson(f), { a: 1 }); });
test("깨진 파일은 예외", async () => { await writeFile(f, "{"); await assert.rejects(readJson(f)); });
test("쓰기 후 임시 파일이 남지 않음", async () => { await writeJson(f, {}); assert.deepEqual(await readdir(dir), ["x.json"]); });
