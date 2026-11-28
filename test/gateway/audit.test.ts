import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createAudit, pruneAudit, readAudit } from "../../src/gateway/audit.ts";
import { buildGateway } from "../../src/gateway/http.ts";
import { KeyStore } from "../../src/gateway/keys.ts";
import { UserStore } from "../../src/gateway/users.ts";
import { paths } from "../../src/shared/paths.ts";
import { dirs, mkEnv } from "./env.ts";

const tmp = () => { const d = mkdtempSync(path.join(tmpdir(), "audit-test-")); dirs.push(d); return d; };
const wide = { from: "2000-01-01", to: "2999-12-31", limit: 1000 };

test("관리 변경은 한 줄씩 기록되고 본문·키·비밀번호가 없음", async () => {
  const e = await mkEnv();
  const put = await e.call("PUT", "/v1/admin/users/carol", e.k.admin, { profiles: ["p2-secret-body"], chat: true });
  assert.equal(put.status, 200);
  const issued = await e.call("POST", "/v1/admin/keys", e.k.admin, { subject: "dora", profiles: ["p1"] });
  const pw = await e.call("PUT", "/v1/admin/users/carol/password", e.k.admin, { password: "hunter2-pw" });
  assert.equal(pw.status, 204);
  const l = await e.auditLines();
  assert.deepEqual(l.map((x) => [x.event, x.subject, x.method, x.route, x.status, x.target]), [
    ["admin", "root", "PUT", "/v1/admin/users/:subject", 200, "carol"],
    ["admin", "root", "POST", "/v1/admin/keys", 201, "dora"],
    ["admin", "root", "PUT", "/v1/admin/users/:subject/password", 204, "carol"],
  ]);
  const text = readdirSync(e.p.auditDir).map((f) => readFileSync(path.join(e.p.auditDir, f), "utf8")).join("");
  for (const s of [issued.json.key, "hunter2-pw", "p2-secret-body", e.k.admin]) assert.ok(!text.includes(s));
  assert.match(readdirSync(e.p.auditDir)[0], /^\d{4}-\d{2}-\d{2}-gw\.jsonl$/);
});

test("키 고치기는 target이 키 id로 끝까지 기록됨", async () => {
  const e = await mkEnv();
  const id = (await e.call("POST", "/v1/admin/keys", e.k.admin, { subject: "dora", profiles: ["p1"] })).json.id;
  assert.equal((await e.call("PUT", `/v1/admin/keys/${id}`, e.k.admin, { admin: true })).status, 200);
  const l = (await e.auditLines()).filter((x) => x.method === "PUT");
  assert.deepEqual(l.map((x) => [x.route, x.target, x.status]), [["/v1/admin/keys/:id", id, 200]]);
});

test("GET과 인증 안 된 요청은 기록하지 않음, 비관리자의 관리 변경 시도는 403으로 기록", async () => {
  const e = await mkEnv();
  await e.call("GET", "/v1/admin/users", e.k.admin);
  await e.call("PUT", "/v1/admin/users/x", undefined, { chat: true });
  await e.call("PUT", "/v1/admin/users/x", "not-a-key", { chat: true });
  assert.equal((await e.call("PUT", "/v1/admin/users/x", e.k.alice, { chat: true })).status, 403);
  const l = await e.auditLines();
  assert.deepEqual(l.map((x) => [x.subject, x.status]), [["alice", 403]]);
});

test("조회: 기간·subject·limit, 최신순, 여러 인스턴스 파일 병합, 깨진 줄 무시", async () => {
  const dir = tmp();
  const line = (at: string, subject: string, target?: string) => JSON.stringify({ at, event: "admin", subject, method: "PUT", route: "/v1/admin/x", status: 200, ...(target ? { target } : {}) });
  writeFileSync(path.join(dir, "2026-11-17-hostA-8080.jsonl"), [line("2026-11-17T01:00:00.000Z", "a"), "{broken", line("2026-11-17T03:00:00.000Z", "b", "a")].join("\n") + "\n");
  writeFileSync(path.join(dir, "2026-11-17-hostB-8080.jsonl"), line("2026-11-17T02:00:00.000Z", "a") + "\n");
  writeFileSync(path.join(dir, "2026-11-18-hostA-8080.jsonl"), line("2026-11-18T01:00:00.000Z", "c") + "\n");
  writeFileSync(path.join(dir, "notes.txt"), "x");
  const all = await readAudit(dir, { from: "2026-11-17", to: "2026-11-18", limit: 100 });
  assert.deepEqual(all.entries.map((x) => x.at.slice(5, 13)), ["11-18T01", "11-17T03", "11-17T02", "11-17T01"]);
  assert.equal(all.truncated, false);
  assert.equal((await readAudit(dir, { from: "2026-11-17", to: "2026-11-17", limit: 100 })).entries.length, 3);
  assert.deepEqual((await readAudit(dir, { ...wide, subject: "a" })).entries.map((x) => x.subject), ["b", "a", "a"]); // subject or target
  const cut = await readAudit(dir, { ...wide, limit: 2 });
  assert.equal(cut.entries.length, 2); assert.equal(cut.truncated, true);
  assert.deepEqual((await readAudit(path.join(dir, "none"), wide)).entries, []);
});

test("조회 라우트: 기본 7일, 검증(from>to·93일·limit 1001·형식)은 400, 비관리자 403", async () => {
  const e = await mkEnv();
  await e.call("PUT", "/v1/admin/users/carol", e.k.admin, { chat: true });
  await e.auditLines(); // flush
  const r = await e.call("GET", "/v1/admin/audit", e.k.admin);
  assert.equal(r.status, 200); assert.equal(r.json.entries.length, 1); assert.equal(r.json.truncated, false);
  assert.equal((await e.call("GET", "/v1/admin/audit?subject=carol", e.k.admin)).json.entries.length, 1);
  assert.equal((await e.call("GET", "/v1/admin/audit?subject=zed", e.k.admin)).json.entries.length, 0);
  // Default range: today and the 6 days before (UTC), not the 7th.
  const ago = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
  for (const n of [6, 7]) writeFileSync(path.join(e.p.auditDir, `${ago(n)}-old.jsonl`), JSON.stringify({ at: `${ago(n)}T12:00:00.000Z`, event: "admin", subject: "root", method: "PUT", route: "/v1/admin/x", status: 200 }) + "\n");
  const days = (await e.call("GET", "/v1/admin/audit", e.k.admin)).json.entries.map((x: any) => x.at.slice(0, 10));
  assert.ok(days.includes(ago(6)) && !days.includes(ago(7)), JSON.stringify(days));
  for (const q of ["from=2026-11-18&to=2026-11-17", "from=2026-01-01&to=2026-04-03", "limit=1001", "from=nope", "from=2026-02-31&to=2026-03-01", "bogus=1"])
    assert.equal((await e.call("GET", `/v1/admin/audit?${q}`, e.k.admin)).status, 400, q);
  const rr = await e.call("GET", "/v1/admin/audit?from=2026-01-01&to=2026-04-02", e.k.admin); assert.equal(rr.status, 200, rr.text); // 92 days
  assert.equal((await e.call("GET", "/v1/admin/audit", e.k.alice)).status, 403);
});

test("정리: 90일 넘은 파일만 지우고 이름이 다른 파일·폴더는 그대로", async () => {
  const dir = tmp();
  const now = Date.parse("2026-11-18T12:00:00Z");
  for (const n of ["2026-08-19-gw.jsonl", "2026-08-20-gw.jsonl", "2026-11-18-gw.jsonl", "2020-01-01-notes.txt", "old.jsonl"]) writeFileSync(path.join(dir, n), "{}\n");
  mkdirSync(path.join(dir, "2020-01-01-dir.jsonl"));
  assert.deepEqual(await pruneAudit(dir, now), ["2026-08-19-gw.jsonl"]);
  assert.deepEqual(readdirSync(dir).sort(), ["2020-01-01-dir.jsonl", "2020-01-01-notes.txt", "2026-08-20-gw.jsonl", "2026-11-18-gw.jsonl", "old.jsonl"]);
});

test("하루 한도는 로그인 실패·잠금에만 적용되고 관리 변경은 막히지 않으며 한 번만 알림", async () => {
  const dir = tmp(), logs: string[] = [];
  const a = createAudit(dir, "h:1", { maxBytesPerDay: 300, log: (m) => logs.push(m), now: () => Date.parse("2026-11-18T00:00:00Z") });
  for (let i = 0; i < 10; i++) a.record({ event: "login_failed", subject: "-", method: "POST", route: "/auth/key-login", status: 401 });
  for (let i = 0; i < 3; i++) a.record({ event: "lockout", subject: "-", method: "POST", route: "/auth/password-login", status: 401 }); // after the cap: dropped too
  for (let i = 0; i < 3; i++) a.record({ event: "admin", subject: "root", method: "PUT", route: "/v1/admin/x", status: 200 });
  a.record({ event: "key_reveal", subject: "root", method: "GET", route: "/v1/admin/keys/:id/key", status: 200 });
  await a.flush();
  assert.equal(logs.length, 1);
  const files = readdirSync(dir);
  assert.deepEqual(files, ["2026-11-18-h_1.jsonl"]); // instance sanitized
  const ev = readFileSync(path.join(dir, files[0]), "utf8").trim().split("\n").map((l) => JSON.parse(l).event);
  assert.equal(ev.filter((x) => x === "admin").length, 3);
  assert.equal(ev.filter((x) => x === "key_reveal").length, 1);
  assert.equal(ev.filter((x) => x === "lockout").length, 0);
  const f = ev.filter((x) => x === "login_failed").length;
  assert.equal(f, 2); // each login_failed line is 126 bytes at this clock, so two fit under 300
});

test("조회는 최신 파일부터 읽고 limit만 남김: 파일 여러 개·줄 많아도 최신 limit줄", async () => {
  const dir = tmp();
  const line = (at: string, n: number) => JSON.stringify({ at, event: "admin", subject: "s" + n, method: "PUT", route: "/v1/admin/x", status: 200 });
  for (let d = 1; d <= 20; d++) {
    const day = "2026-10-" + String(d).padStart(2, "0");
    const rows = Array.from({ length: 500 }, (_, i) => line(day + "T" + String(i % 24).padStart(2, "0") + ":" + String(i % 60).padStart(2, "0") + ":00." + String(i).padStart(3, "0") + "Z", d));
    writeFileSync(path.join(dir, day + "-gw.jsonl"), rows.join("\n") + "\n");
  }
  const r = await readAudit(dir, { from: "2026-10-01", to: "2026-10-31", limit: 5 });
  assert.equal(r.entries.length, 5); assert.equal(r.truncated, true);
  assert.ok(r.entries.every((e) => e.subject === "s20")); // newest day only
  assert.ok(r.entries[0].at >= r.entries[4].at);
});

test("조회: 파일이 너무 크면 끝부분만 읽고 첫 줄(잘린 줄)은 버리며 truncated", async () => {
  const dir = tmp();
  const rows = Array.from({ length: 50 }, (_, i) => JSON.stringify({ at: "2026-11-18T00:00:" + String(i).padStart(2, "0") + ".000Z", event: "admin", subject: "s", method: "PUT", route: "/v1/admin/x", status: 200 }));
  writeFileSync(path.join(dir, "2026-11-18-gw.jsonl"), rows.join("\n") + "\n");
  const r = await readAudit(dir, { ...wide, readCap: 700 });
  assert.equal(r.truncated, true);
  assert.ok(r.entries.length > 0 && r.entries.length < 50);
  assert.equal(r.entries[0].at, "2026-11-18T00:00:49.000Z"); // newest kept, every kept line parsed whole
});

test("정리: 시계가 앞서가도 가장 새 파일보다 90일 안쪽은 지우지 않음", async () => {
  const dir = tmp();
  for (const n of ["2026-06-01-gw.jsonl", "2026-11-17-gw.jsonl"]) writeFileSync(path.join(dir, n), "{}\n");
  assert.deepEqual(await pruneAudit(dir, Date.parse("2027-06-01T00:00:00Z")), ["2026-06-01-gw.jsonl"]); // 06-01 is >90 days before the newest file
  writeFileSync(path.join(dir, "2026-10-01-gw.jsonl"), "{}\n");
  assert.deepEqual(await pruneAudit(dir, Date.parse("2027-06-01T00:00:00Z")), []); // 10-01 is within 90 days of 11-17
  assert.deepEqual(await pruneAudit(path.join(dir, "none"), Date.now()), []);
});

test("기록 실패는 요청을 실패시키지 않음", async () => {
  const root = tmp(), logs: string[] = [];
  const p = paths(path.join(root, "nfs"), path.join(root, "logs"));
  mkdirSync(p.authDir, { recursive: true });
  writeFileSync(p.auditDir, "i am a file");
  const keys = new KeyStore(path.join(p.authDir, "keys.json"));
  const admin = (await keys.issue({ subject: "root", profiles: [], admin: true })).key;
  const audit = createAudit(p.auditDir, "gw", { log: (m) => logs.push(m) });
  const gw = buildGateway({ nfsRoot: path.join(root, "nfs"), logRoot: path.join(root, "logs"), internalToken: "t", keys, users: new UserStore(path.join(p.authDir, "users.json"), []), _audit: audit });
  try {
    const r = await gw.inject({ method: "PUT", url: "/v1/admin/users/carol", headers: { authorization: `Bearer ${admin}` }, payload: { chat: true } });
    assert.equal(r.statusCode, 200);
    await audit.flush();
    assert.equal(logs.length, 1);
  } finally { await gw.close(); }
});

test("감사 항목의 배열 값(extraWrite)도 원소마다 200자로 잘림", async () => {
  const dir = tmp();
  const a = createAudit(dir, "gw");
  a.record({ event: "session_paths", subject: "alice", method: "POST", route: "/v1/sessions", status: 200, extraWrite: ["/" + "a".repeat(300), "/b"] });
  await a.flush();
  const [e] = (await readAudit(dir, { from: "2000-01-01", to: "2999-12-31", limit: 10 })).entries;
  assert.deepEqual(e.extraWrite, ["/" + "a".repeat(199), "/b"]);
});
