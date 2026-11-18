import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { listModelRefs, splitRef } from "../../src/shared/models.ts";

test("listModelRefs: 여러 provider, models 없는 provider, 깨진 JSON은 빈 배열", async () => {
  const d = mkdtempSync(path.join(tmpdir(), "models-test-"));
  try {
    assert.deepEqual(await listModelRefs(d), []);
    writeFileSync(path.join(d, "models.json"), JSON.stringify({ providers: { a: { models: [{ id: "x" }, { id: "y/z" }, { name: "no id" }] }, b: { baseUrl: "u" }, c: { models: [{ id: "k" }] } } }));
    assert.deepEqual(await listModelRefs(d), ["a/x", "a/y/z", "c/k"]);
    writeFileSync(path.join(d, "models.json"), "{broken");
    assert.deepEqual(await listModelRefs(d), []);
    writeFileSync(path.join(d, "models.json"), JSON.stringify({ providers: [] }));
    assert.deepEqual(await listModelRefs(d), []);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("splitRef: a/b/c → provider a, id b/c; 슬래시 없음은 null", () => {
  assert.deepEqual(splitRef("a/b/c"), { provider: "a", id: "b/c" });
  for (const r of ["abc", "/x", "x/", ""]) assert.equal(splitRef(r), null, r);
});
