import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createLimiter } from "../../src/gateway/limits.ts";
import { paths } from "../../src/shared/paths.ts";
import { dirs, mkEnv, mkSession } from "./env.ts";

const DAY = 86_400_000;
const T0 = Date.parse("2026-11-19T12:00:00Z");
const line = (at: string, profile: string, subject: string, inputTokens: number, outputTokens: number, cost: number) =>
  JSON.stringify({ at, profile, sessionId: "s", subject, inputTokens, outputTokens, cost, contextPct: null }) + "\n";
const tmpPaths = () => { const d = mkdtempSync(path.join(tmpdir(), "limits-test-")); dirs.push(d); const p = paths(path.join(d, "nfs"), path.join(d, "logs")); mkdirSync(p.usageDir, { recursive: true }); mkdirSync(p.authDir, { recursive: true }); return p; };
const putLimits = (p: ReturnType<typeof paths>, v: unknown) => writeFileSync(path.join(p.authDir, "limits.json"), typeof v === "string" ? v : JSON.stringify(v));

test("사용자·프로파일 한도: 넘으면 scope, 어제 치 무시, 사용자별 값이 기본값보다 우선, 한도 없으면 통과", async () => {
  const p = tmpPaths();
  writeFileSync(path.join(p.usageDir, "2026-11-a.jsonl"),
    line("2026-11-19T01:00:00Z", "p1", "alice", 60, 40, 0.5) + line("2026-11-18T23:59:59Z", "p1", "bob", 1e6, 1e6, 99)); // bob's is yesterday
  const lim = createLimiter(p, { now: () => T0, log: () => {} });
  assert.equal(await lim.check("alice", "p1"), null); // no limits.json
  putLimits(p, { userDefault: { tokens: 100 } });
  assert.equal(await lim.check("alice", "p1"), "user"); // 100 >= 100
  assert.equal(await lim.check("bob", "p1"), null);
  putLimits(p, { userDefault: { tokens: 100 }, users: { alice: { cost: 1 } } }); // replaces the default whole
  assert.equal(await lim.check("alice", "p1"), null);
  putLimits(p, { users: { alice: { cost: 0.5 } } });
  assert.equal(await lim.check("alice", "p1"), "user");
  putLimits(p, { profiles: { p1: { tokens: 50 } } });
  assert.equal(await lim.check("bob", "p1"), "profile");
  assert.equal(await lim.check("bob", "p2"), null);
  writeFileSync(path.join(p.usageDir, "2026-11-b.jsonl"), line("2026-11-19T02:00:00Z", "p1", "constructor", 5, 0, 0));
  putLimits(p, { userDefault: { tokens: 5 }, users: {} });
  const fresh = createLimiter(p, { now: () => T0, log: () => {} }); // the first limiter's usage is cached
  assert.equal(await fresh.check("constructor", "p1"), "user"); // own keys only: Object.prototype.constructor is not a per-user entry
});

test("사용량은 60초 캐시: 그 안에는 새 줄을 못 보고, 지나면 다시 읽는다. 날짜가 바뀌면 바로 새로", async () => {
  const p = tmpPaths();
  putLimits(p, { userDefault: { tokens: 10 } });
  let t = T0;
  const lim = createLimiter(p, { now: () => t, log: () => {} });
  assert.equal(await lim.check("alice", "p1"), null);
  writeFileSync(path.join(p.usageDir, "2026-11-a.jsonl"), line("2026-11-19T12:00:00Z", "p1", "alice", 10, 0, 0));
  t += 59_000;
  assert.equal(await lim.check("alice", "p1"), null);
  t += 1_000;
  assert.equal(await lim.check("alice", "p1"), "user");
  t = Date.parse("2026-11-20T00:00:01Z");
  assert.equal(await lim.check("alice", "p1"), null); // a new UTC day
});

test("읽기 실패는 통과하고 경고를 남긴다", async () => {
  const p = tmpPaths();
  const logs: string[] = [];
  const lim = createLimiter(p, { now: () => T0, log: (m) => logs.push(m) });
  putLimits(p, "{broken");
  assert.equal(await lim.check("alice", "p1"), null);
  assert.equal(logs.length, 1);
  const p2 = tmpPaths();
  putLimits(p2, { userDefault: { tokens: 1 } });
  rmSync(p2.usageDir, { recursive: true });
  writeFileSync(p2.usageDir, "x"); // a file where the folder should be
  const lim2 = createLimiter(p2, { now: () => T0, log: (m) => logs.push(m) });
  assert.equal(await lim2.check("alice", "p1"), null);
  assert.equal(logs.length, 2);
});

const today = () => new Date().toISOString().slice(0, 10);

test("관문: 한도를 넘으면 HTTP·SSE·MCP 모두 429와 scope, 에이전트 서버에는 가지 않는다", async () => {
  const e = await mkEnv({ maxActive: [2] });
  const id = await mkSession(e, "p1");
  mkdirSync(e.p.usageDir, { recursive: true });
  writeFileSync(path.join(e.p.usageDir, `${today().slice(0, 7)}-x.jsonl`), line(`${today()}T00:00:00Z`, "p1", "root", 5, 5, 0.01));
  assert.equal((await e.call("PUT", "/v1/admin/limits", e.k.admin, { users: { root: { tokens: 10 } } })).status, 200);
  const before = e.hitCount();
  const r = await e.call("POST", `/v1/sessions/p1/${id}/messages`, e.k.admin, { message: "hi" });
  assert.equal(r.status, 429);
  assert.deepEqual(r.json, { error: "daily usage limit reached", scope: "user" });
  const s = await e.call("POST", `/v1/sessions/p1/${id}/messages`, e.k.admin, { message: "hi", stream: true });
  assert.equal(s.status, 429);
  assert.equal(s.json.scope, "user");
  const c = new Client({ name: "t", version: "0" });
  await c.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${e.port}/mcp`), { requestInit: { headers: { authorization: "Bearer " + e.k.admin } } }));
  after(() => c.close().catch(() => {}));
  const m: any = await c.callTool({ name: "send_message", arguments: { profile: "p1", id, message: "hi" } });
  assert.equal(m.isError, true);
  assert.match(m.content[0].text, /error 429: daily usage limit reached/);
  assert.equal(e.hitCount(), before); // nothing reached the agent server

  // profile scope: limits.json is re-read on change, the cached usage stays
  assert.equal((await e.call("PUT", "/v1/admin/limits", e.k.admin, { profiles: { p1: { cost: 0.01 } } })).status, 200);
  assert.equal((await e.call("POST", `/v1/sessions/p1/${id}/messages`, e.k.admin, { message: "hi" })).json.scope, "profile");
  assert.equal(e.hitCount(), before);

  assert.equal((await e.call("PUT", "/v1/admin/limits", e.k.admin, {})).status, 200);
  const ok = await e.call("POST", `/v1/sessions/p1/${id}/messages`, e.k.admin, { message: "hi" });
  assert.equal(ok.status, 200);
  assert.ok(e.hitCount() > before);
});

test("GET|PUT /v1/admin/limits: 관리자만, 문서 전체를 엄격히 검증", async () => {
  const e = await mkEnv();
  assert.deepEqual((await e.call("GET", "/v1/admin/limits", e.k.admin)).json, {});
  assert.equal((await e.call("GET", "/v1/admin/limits", e.k.alice)).status, 403);
  assert.equal((await e.call("PUT", "/v1/admin/limits", e.k.alice, {})).status, 403);
  const doc = { userDefault: { tokens: 1000 }, users: { "홍길동 1": { cost: 2.5 } }, profiles: { p1: { tokens: 5, cost: 1 } } };
  assert.equal((await e.call("PUT", "/v1/admin/limits", e.k.admin, doc)).status, 200);
  assert.deepEqual((await e.call("GET", "/v1/admin/limits", e.k.admin)).json, doc);
  const bad = [
    { extra: 1 }, { userDefault: { tokens: 0 } }, { userDefault: { tokens: 1.5 } }, { userDefault: { tokens: 1e13 } },
    { userDefault: { cost: 0 } }, { userDefault: { cost: 1e7 } }, { userDefault: { other: 1 } }, { userDefault: {} },
    { users: { ["x".repeat(201)]: { tokens: 1 } } }, { users: { "a\nb": { tokens: 1 } } }, { profiles: { "../x": { tokens: 1 } } },
    { profiles: Object.fromEntries(Array.from({ length: 2001 }, (_, i) => [`p${i}`, { tokens: 1 }])) },
  ];
  for (const b of bad) assert.equal((await e.call("PUT", "/v1/admin/limits", e.k.admin, b)).status, 400, JSON.stringify(b).slice(0, 80));
  assert.deepEqual((await e.call("GET", "/v1/admin/limits", e.k.admin)).json, doc); // nothing written
  writeFileSync(path.join(e.p.authDir, "limits.json"), "{broken");
  assert.equal((await e.call("GET", "/v1/admin/limits", e.k.admin)).status, 422);
});

// 증분 읽기: onRead로 읽은 바이트 범위를 본다.
const incr = (limitTokens: number) => {
  const p = tmpPaths();
  putLimits(p, { userDefault: { tokens: limitTokens } });
  const reads: [string, number, number][] = [];
  let t = T0;
  const lim = createLimiter(p, { now: () => t, log: () => {}, onRead: (n, from, len) => reads.push([n, from, len]) });
  return { p, f: path.join(p.usageDir, "2026-11-a.jsonl"), reads, lim, tick: () => { t += 60_000; }, setNow: (v: number) => { t = v; } };
};

test("덧붙은 줄만 읽는다: 앞서 읽은 바이트는 다시 읽지 않는다", async () => {
  const { f, reads, lim, tick } = incr(100);
  const l1 = line("2026-11-19T01:00:00Z", "p", "alice", 40, 0, 0);
  writeFileSync(f, l1);
  assert.equal(await lim.check("alice", "p"), null);
  assert.deepEqual(reads, [["2026-11-a.jsonl", 0, l1.length]]);
  const l2 = line("2026-11-19T02:00:00Z", "p", "alice", 60, 0, 0);
  appendFileSync(f, l2);
  tick();
  assert.equal(await lim.check("alice", "p"), "user"); // 40 + 60
  assert.deepEqual(reads[1], ["2026-11-a.jsonl", l1.length, l2.length]);
  tick();
  await lim.check("alice", "p");
  assert.equal(reads.length, 2); // nothing appended: nothing read
});

test("쓰는 중인 반쪽 줄은 완성된 뒤 한 번만 센다", async () => {
  const { f, lim, tick } = incr(100);
  const l = line("2026-11-19T01:00:00Z", "p", "alice", 60, 0, 0);
  writeFileSync(f, l.slice(0, 30));
  assert.equal(await lim.check("alice", "p"), null);
  appendFileSync(f, l.slice(30));
  tick();
  assert.equal(await lim.check("alice", "p"), null); // 60 < 100: counted once
  appendFileSync(f, line("2026-11-19T01:30:00Z", "p", "alice", 39, 0, 0));
  tick();
  assert.equal(await lim.check("alice", "p"), null); // 99, not 159
  appendFileSync(f, line("2026-11-19T01:40:00Z", "p", "alice", 1, 0, 0));
  tick();
  assert.equal(await lim.check("alice", "p"), "user");
});

test("줄어들거나 바뀐 파일은 처음부터 다시 읽되 이중으로 세지 않는다", async () => {
  const { f, p, lim, tick } = incr(100);
  writeFileSync(path.join(p.usageDir, "2026-11-b.jsonl"), line("2026-11-19T01:00:00Z", "p", "alice", 30, 0, 0));
  writeFileSync(f, line("2026-11-19T01:00:00Z", "p", "alice", 50, 0, 0) + line("2026-11-19T01:01:00Z", "p", "alice", 10, 0, 0));
  assert.equal(await lim.check("alice", "p"), null); // 90
  writeFileSync(f, line("2026-11-19T03:00:00Z", "p", "alice", 5, 0, 0)); // rewritten smaller than the offset
  tick();
  assert.equal(await lim.check("alice", "p"), null); // 30 + 5, not 125
  appendFileSync(f, line("2026-11-19T03:01:00Z", "p", "alice", 64, 0, 0));
  tick();
  assert.equal(await lim.check("alice", "p"), null); // 99
  appendFileSync(f, line("2026-11-19T03:02:00Z", "p", "alice", 1, 0, 0));
  tick();
  assert.equal(await lim.check("alice", "p"), "user");
  // A new file under the same name, larger than the old offset: only the inode tells. The old one is moved away, not deleted: some file
  // systems (ext4) give a deleted file's inode to the next new file.
  renameSync(f, path.join(p.usageDir, "..", "replaced"));
  writeFileSync(f, (line("2026-11-19T04:00:00Z", "p", "alice", 1, 0, 0) + line("2026-11-19T04:00:01Z", "p", "alice", 0, 0, 0)).repeat(3));
  tick();
  assert.equal(await lim.check("alice", "p"), null); // 30 + 3, not 100+
});

test("날짜가 바뀌면 합계를 비우고 읽은 위치는 둔다", async () => {
  const { f, reads, lim, setNow } = incr(100);
  const l1 = line("2026-11-19T01:00:00Z", "p", "alice", 100, 0, 0);
  writeFileSync(f, l1);
  assert.equal(await lim.check("alice", "p"), "user");
  const l2 = line("2026-11-20T00:00:05Z", "p", "alice", 10, 0, 0);
  appendFileSync(f, l2);
  setNow(Date.parse("2026-11-20T00:00:10Z"));
  assert.equal(await lim.check("alice", "p"), null); // yesterday's 100 is gone, today's 10 is counted
  assert.deepEqual(reads[1], ["2026-11-a.jsonl", l1.length, l2.length]); // earlier bytes not read again
});

test("겹친 검사는 읽기 하나를 같이 기다린다", async () => {
  const { f, reads, lim } = incr(100);
  writeFileSync(f, line("2026-11-19T01:00:00Z", "p", "alice", 60, 0, 0));
  assert.deepEqual(await Promise.all([lim.check("alice", "p"), lim.check("alice", "p"), lim.check("bob", "p")]), [null, null, null]);
  assert.equal(reads.length, 1);
});

test("읽다가 던져도 이미 더한 줄은 다음에 다시 더하지 않는다", async () => {
  const { f, p } = incr(100);
  let reads = 0, t = T0;
  const lim = createLimiter(p, { now: () => t, log: () => {}, onRead: () => { if (++reads === 2) throw new Error("EIO"); } });
  const l1 = line("2026-11-19T01:00:00Z", "p", "alice", 60, 0, 0), l2 = line("2026-11-19T01:30:00Z", "p", "alice", 30, 0, 0);
  writeFileSync(f, l1 + l2.slice(0, 20)); // the second read of this file is the half-written tail
  assert.equal(await lim.check("alice", "p"), null); // the throw lets the message through
  assert.equal(reads, 2);
  appendFileSync(f, l2.slice(20));
  t += 60_000;
  assert.equal(await lim.check("alice", "p"), null); // 60 + 30, not 60 + 60 + 30
});

test("자정을 넘긴 검사는 어제 읽기가 끝나길 기다렸다가 오늘 합계를 본다", async () => {
  const { f, p } = incr(100);
  let t = T0, gate: (() => void) | null = null, first = true;
  const lim = createLimiter(p, { now: () => t, log: () => {}, onRead: () => first ? ((first = false), new Promise<void>((r) => { gate = r; })) : undefined });
  writeFileSync(f, line("2026-11-19T01:00:00Z", "p", "alice", 100, 0, 0));
  const day1 = lim.check("alice", "p"); // blocked inside its read
  while (!gate) await new Promise((r) => setTimeout(r, 5));
  t = Date.parse("2026-11-20T00:00:10Z");
  const day2 = lim.check("alice", "p");
  await new Promise((r) => setTimeout(r, 20));
  (gate as () => void)();
  assert.equal(await day1, "user");
  assert.equal(await day2, null); // yesterday's 100 is not today's
});
