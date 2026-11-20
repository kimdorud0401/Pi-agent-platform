import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("wiki-check.mjs summarizes a temp wiki", () => {
  const d = mkdtempSync(join(tmpdir(), "wikicheck-"));
  try {
    const [wiki, logs, usage] = ["wiki", "logs", "usage"].map((n) => join(d, n));
    mkdirSync(join(wiki, "issues"), { recursive: true }); mkdirSync(logs); mkdirSync(usage);
    writeFileSync(join(logs, "a.log"), "l1\nl2\nl3"); // 3 lines, no trailing newline
    writeFileSync(join(wiki, "issues", "i1.md"), "see a.log:3 and a.log:4 and gone.log:1");
    writeFileSync(join(wiki, "overview.md"), "a.log:1");
    writeFileSync(join(usage, "2026-01-x.jsonl"), [
      { subject: "log-structurer", inputTokens: 100, outputTokens: 50 },
      { subject: "other", inputTokens: 999, outputTokens: 999 },
    ].map((u) => JSON.stringify(u)).join("\n") + "\n");
    const svc = join(d, "svc.log");
    writeFileSync(svc, [
      JSON.stringify({ msg: "wiki turn", tools: { read: 2, grep: 1 }, rangeCalls: 1, logDirCalls: 1, wikiCalls: 1 }),
      "not json",
      JSON.stringify({ msg: "wiki turn", tools: { write: 2 }, rangeCalls: 1, logDirCalls: 0, wikiCalls: 1 }),
    ].join("\n"));
    const r = JSON.parse(execFileSync(process.execPath, ["tools/bench/wiki-check.mjs", wiki, logs, usage, svc], { encoding: "utf8" }));
    assert.equal(r.issuePages, 1);
    assert.deepEqual(r.issueList, ["issues/i1.md"]);
    assert.equal(r.citations, 4);
    assert.equal(r.validCitations, 2);
    assert.equal(r.tokens, 150);
    assert.equal(r.tools, 5);
    assert.equal(r.rangeCalls, 2);
    assert.equal(r.logDirCalls, 1);
    assert.equal(r.wikiCalls, 2);
  } finally { rmSync(d, { recursive: true, force: true }); }
});
