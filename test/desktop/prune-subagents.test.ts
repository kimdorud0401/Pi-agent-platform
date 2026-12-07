import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
// @ts-expect-error plain JS modules without type declarations
import { PRUNED_FILES, pruneSubagents } from "../../desktop/lib/prune-subagents.mjs";

const root = mkdtempSync(path.join(tmpdir(), "cowork-prune-"));
after(() => rmSync(root, { recursive: true, force: true }));
const KEEP = ["agents/worker.md", "agents/scout.md", "agents/delegate.md", "package.json", "bundle/index.js"];
const make = (name: string, files: string[]) => {
  const dir = path.join(root, name);
  for (const f of files) { mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); writeFileSync(path.join(dir, f), "x"); }
  return dir;
};

test("지울 파일은 다른 CLI를 띄우는 내장 에이전트 여섯 개뿐", () => {
  assert.deepEqual([...PRUNED_FILES].sort(), ["claude-code", "codex-exec", "cursor-agent"].flatMap((n) => [`agents/${n}-writer.md`, `agents/${n}.md`]).sort());
});

test("목록의 파일만 지우고 나머지는 그대로", () => {
  const dir = make("a", [...PRUNED_FILES, ...KEEP]);
  assert.deepEqual([...pruneSubagents(dir)].sort(), [...PRUNED_FILES].sort());
  assert.deepEqual(readdirSync(path.join(dir, "agents")).sort(), ["delegate.md", "scout.md", "worker.md"]);
  for (const f of KEEP) assert.ok(existsSync(path.join(dir, f)), f);
});

test("이미 없는 파일이나 없는 폴더는 건너뜀(두 번 해도 같음)", () => {
  const dir = make("b", [...PRUNED_FILES.slice(0, 2), ...KEEP]);
  assert.equal(pruneSubagents(dir).length, 2);
  assert.deepEqual(pruneSubagents(dir), []);
  assert.deepEqual(pruneSubagents(path.join(root, "nope")), []);
});
