import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { readUsage } from "../../src/gateway/usage.ts";
import { dirs, mkEnv } from "./env.ts";

const tmp = () => { const d = mkdtempSync(path.join(tmpdir(), "usage-test-")); dirs.push(d); return d; };
const L = (at: string, profile: string, subject: string, i: number, o: number, cost: unknown) => JSON.stringify({ at, profile, sessionId: "s", subject, inputTokens: i, outputTokens: o, cost, contextPct: 1 });

function fill(dir: string) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "2026-11-a_1.jsonl"), [
    L("2026-11-01T00:00:00Z", "p1", "alice", 100, 10, 0.1), L("2026-11-02T00:00:00Z", "p2", "alice", 50, 5, 0.3),
    "{broken", "", JSON.stringify({ nope: 1 }), L("2026-11-30T23:59:59Z", "p1", "bob", 1, 1, "x"), // cost "x" counts as 0
  ].join("\n") + "\n");
  writeFileSync(path.join(dir, "2026-11-b_2.jsonl"), L("2026-11-05T00:00:00Z", "p1", "bob", 10, 1, 0.1000004) + "\n");
  writeFileSync(path.join(dir, "2026-10-a_1.jsonl"), L("2026-10-31T00:00:00Z", "p1", "alice", 999, 9, 9) + "\n"); // outside the range
  writeFileSync(path.join(dir, "2026-11-notes.txt"), L("2026-11-05T00:00:00Z", "p9", "z", 1, 1, 1) + "\n"); // not a usage file name
}

test("합계: 프로파일별·사용자별, 기간 밖 줄 제외, 여러 서버 파일 병합, 깨진 줄 무시", async () => {
  const dir = path.join(tmp(), "usage");
  fill(dir);
  const q = { from: "2026-11-01", to: "2026-11-30" } as const;
  const byProfile = await readUsage(dir, { ...q, groupBy: "profile" });
  assert.deepEqual(byProfile.rows, [
    { key: "p2", turns: 1, inputTokens: 50, outputTokens: 5, cost: 0.3 },
    { key: "p1", turns: 3, inputTokens: 111, outputTokens: 12, cost: 0.2 },
  ]);
  assert.deepEqual(byProfile.total, { turns: 4, inputTokens: 161, outputTokens: 17, cost: 0.5 });
  assert.equal(byProfile.truncated, false);
  const bySubject = await readUsage(dir, { ...q, groupBy: "subject" });
  assert.deepEqual(bySubject.rows.map((r) => [r.key, r.turns, r.inputTokens]), [["alice", 2, 150], ["bob", 2, 11]]);
  const byDay = await readUsage(dir, { ...q, groupBy: "day" }); // oldest first, days without a line left out
  assert.deepEqual(byDay.rows.map((r) => [r.key, r.turns, r.inputTokens]), [["2026-11-01", 1, 100], ["2026-11-02", 1, 50], ["2026-11-05", 1, 10], ["2026-11-30", 1, 1]]);
  // a one-day range filters by the line's UTC date, not the file's month
  assert.equal((await readUsage(dir, { from: "2026-11-30", to: "2026-11-30", groupBy: "profile" })).total.turns, 1);
  // read cap: only the tail of a big file is read, and the result says so
  const small = await readUsage(dir, { ...q, groupBy: "profile", readCap: 120 });
  assert.equal(small.truncated, true);
});

test("키가 5,000개를 넘으면 나머지는 (기타)에 모으고 truncated", async () => {
  const dir = tmp();
  writeFileSync(path.join(dir, "2026-11-a.jsonl"), Array.from({ length: 5003 }, (_, i) => L("2026-11-01T00:00:00Z", "p", `u${i}`, 1, 1, 0)).join("\n"));
  const r = await readUsage(dir, { from: "2026-11-01", to: "2026-11-30", groupBy: "subject" });
  assert.equal(r.rows.length, 5001);
  assert.equal(r.rows.find((x) => x.key === "(기타)")!.turns, 3);
  assert.equal(r.total.turns, 5003);
  assert.equal(r.truncated, true);
});

test("폴더가 없으면 빈 결과", async () => {
  assert.deepEqual(await readUsage(path.join(tmp(), "none"), { from: "2026-11-01", to: "2026-11-30", groupBy: "profile" }), { rows: [], total: { turns: 0, inputTokens: 0, outputTokens: 0, cost: 0 }, truncated: false });
});

test("검증: 잘못된 날짜·groupBy·367일 → 400, 비관리자 403", async () => {
  const e = await mkEnv();
  fill(e.p.usageDir);
  const r = await e.call("GET", "/v1/admin/usage?from=2026-11-01&to=2026-11-30&groupBy=subject", e.k.admin);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.rows.map((x: any) => x.key), ["alice", "bob"]);
  assert.equal((await e.call("GET", "/v1/admin/usage?from=2026-11-01&to=2026-11-30&groupBy=day", e.k.admin)).json.rows[0].key, "2026-11-01");
  const d = await e.call("GET", "/v1/admin/usage", e.k.admin); // default: last 30 days by profile
  assert.equal(d.status, 200);
  assert.deepEqual(Object.keys(d.json).sort(), ["rows", "total", "truncated"]);
  for (const q of ["from=2026-11-18&to=2026-11-17", "from=2025-01-01&to=2026-01-02", "groupBy=lot", "from=2026-02-31&to=2026-03-01", "from=nope", "bogus=1"])
    assert.equal((await e.call("GET", `/v1/admin/usage?${q}`, e.k.admin)).status, 400, q);
  assert.equal((await e.call("GET", "/v1/admin/usage?from=2025-01-01&to=2026-01-01", e.k.admin)).status, 200); // 366 days
  assert.equal((await e.call("GET", "/v1/admin/usage", e.k.alice)).status, 403);
});
