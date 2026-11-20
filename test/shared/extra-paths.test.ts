import assert from "node:assert/strict";
import { after, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { extraPathsShape, mergeExtraPaths, parseExtraRoots, resolveExtraPaths } from "../../src/shared/extra-paths.ts";

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "extra-paths-")));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const roots = path.join(tmp, "roots");
const forbidden = path.join(tmp, "forbidden");
fs.mkdirSync(path.join(roots, "a", "sub"), { recursive: true });
fs.mkdirSync(path.join(forbidden, "x"), { recursive: true });
fs.writeFileSync(path.join(roots, "a", "file.txt"), "x");
fs.symlinkSync(path.join(forbidden, "x"), path.join(roots, "link"), "junction");
const abs = (n: string) => path.join(tmp, n);
const real = (p: string) => fs.realpathSync(p);

test("extraPathsShape", () => {
  assert.equal(extraPathsShape([{ path: abs("a") }, { path: abs("b"), write: true }]), null);
  for (const bad of [{}, [{ path: "rel/x" }], [{ path: abs("a"), write: "yes" }], [{ path: abs("a") + path.delimiter + "x" }],
    [{ path: abs("a") + "\0" }], [{ path: abs("x".repeat(1100)) }], Array(9).fill({ path: abs("a") }), [{ path: abs("a"), extra: 1 }]])
    assert.equal(typeof extraPathsShape(bad), "string");
});
test("mergeExtraPaths: 같은 경로는 한 번, 쓰기가 이김", () => {
  assert.deepEqual(mergeExtraPaths([{ path: abs("a") }], [{ path: abs("a"), write: true }, { path: abs("b") }]), [{ path: abs("a"), write: true }, { path: abs("b") }]);
});
test("parseExtraRoots", () => {
  assert.deepEqual(parseExtraRoots(undefined, [forbidden]), []);
  assert.deepEqual(parseExtraRoots(roots, [forbidden]), [roots]);
  assert.throws(() => parseExtraRoots("rel", [forbidden]));
  assert.throws(() => parseExtraRoots(path.join(forbidden, "x"), [forbidden])); // inside
  assert.throws(() => parseExtraRoots(tmp, [forbidden])); // contains
});
test("resolveExtraPaths", async () => {
  assert.deepEqual(await resolveExtraPaths([{ path: path.join(roots, "a", "sub"), write: true }], [roots], [forbidden]), [{ path: real(path.join(roots, "a", "sub")), write: true }]);
  const is422 = (e: any) => e.statusCode === 422;
  await assert.rejects(resolveExtraPaths([{ path: path.join(roots, "a") }], [], [forbidden]), is422); // feature off
  await assert.rejects(resolveExtraPaths([{ path: path.join(roots, "missing") }], [roots], [forbidden]), is422);
  await assert.rejects(resolveExtraPaths([{ path: path.join(roots, "a", "file.txt") }], [roots], [forbidden]), is422); // a file
  await assert.rejects(resolveExtraPaths([{ path: tmp }], [roots], [forbidden]), is422); // outside the roots
  await assert.rejects(resolveExtraPaths([{ path: path.join(roots, "a", "..", "..", "forbidden") }], [roots], [forbidden]), is422);
  await assert.rejects(resolveExtraPaths([{ path: path.join(roots, "link") }], [roots], [forbidden]), is422); // junction into forbidden
});
