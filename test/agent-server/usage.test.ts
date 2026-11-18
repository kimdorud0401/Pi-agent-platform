import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { appendUsage, pruneUsage } from "../../src/agent-server/usage.ts";

const line = { at: "2026-11-18T10:00:00.000Z", profile: "p1", sessionId: "s1", subject: "u", inputTokens: 1, outputTokens: 2, cost: 0.5, contextPct: null };

test("appendUsage: 폴더를 만들고 UTC 월·정리된 서버 id로 파일 이름", async () => {
  const dir = path.join(mkdtempSync(path.join(tmpdir(), "usage-")), "usage");
  try {
    await appendUsage(dir, "[::1]:8081", line);
    await appendUsage(dir, "[::1]:8081", { ...line, at: "2026-12-01T00:00:00.000Z" });
    assert.deepEqual(readdirSync(dir).sort(), ["2026-11-___1__8081.jsonl", "2026-12-___1__8081.jsonl"]);
    assert.deepEqual(JSON.parse(readFileSync(path.join(dir, "2026-11-___1__8081.jsonl"), "utf8")), line);
  } finally { rmSync(path.dirname(dir), { recursive: true, force: true }); }
});

test("pruneUsage: 400일 지난 달의 파일만 지우고, 시계가 앞서도 최신 파일 기준 400일은 남김", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "usage-"));
  try {
    for (const n of ["2025-09-a.jsonl", "2025-10-a.jsonl", "2025-11-b.jsonl", "2026-11-a.jsonl", "notes.txt"]) writeFileSync(path.join(dir, n), "");
    mkdirSync(path.join(dir, "2020-01-dir.jsonl"));
    const now = Date.parse("2026-11-18T00:00:00Z"); // minus 400 days = 2025-10-14: months before 2025-10 go
    assert.deepEqual(await pruneUsage(dir, now), ["2025-09-a.jsonl"]);
    assert.deepEqual(await pruneUsage(dir, Date.parse("2030-01-01T00:00:00Z")), []); // newest file 2026-11 keeps 2025-10 and later
    assert.deepEqual(readdirSync(dir).sort(), ["2020-01-dir.jsonl", "2025-10-a.jsonl", "2025-11-b.jsonl", "2026-11-a.jsonl", "notes.txt"]);
    assert.deepEqual(await pruneUsage(path.join(dir, "none"), now), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("M5: 첫 기록 뒤 폴더가 지워져도 다시 만들어 기록", async () => {
  const dir = path.join(mkdtempSync(path.join(tmpdir(), "usage-")), "usage");
  try {
    await appendUsage(dir, "s", line);
    rmSync(dir, { recursive: true, force: true });
    await appendUsage(dir, "s", line);
    assert.deepEqual(readdirSync(dir), ["2026-11-s.jsonl"]);
  } finally { rmSync(path.dirname(dir), { recursive: true, force: true }); }
});
