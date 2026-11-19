import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { mkEnv } from "./env.ts";

const put = (e: Awaited<ReturnType<typeof mkEnv>>, name: string, addr: string, ageMs: number) => {
  mkdirSync(e.p.serversDir, { recursive: true });
  writeFileSync(path.join(e.p.serversDir, name), JSON.stringify({ addr, active: 3, updatedAt: new Date(Date.now() - ageMs).toISOString() }));
};

test("healthz: 503 with no server, 200 with a fresh one, no auth, nothing leaked", async () => {
  const e = await mkEnv();
  let r = await e.call("GET", "/healthz");
  assert.equal(r.status, 503);
  assert.deepEqual(r.json, { ok: false, reason: "no agent server" });
  put(e, "a.json", "10.1.2.3:8081", 0);
  r = await e.call("GET", "/healthz");
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { ok: true });
  assert.ok(!r.text.includes("10.1.2.3"));
});

test("healthz: storage error gives 503", async () => {
  const e = await mkEnv();
  writeFileSync(e.p.serversDir, "x"); // a file where the directory should be: readdir fails with ENOTDIR
  const r = await e.call("GET", "/healthz");
  assert.equal(r.status, 503);
  assert.deepEqual(r.json, { ok: false, reason: "storage unavailable" });
});

test("admin servers lists a stale row between 30 s and 24 h, ignores older", async () => {
  const e = await mkEnv();
  put(e, "old.json", "10.0.0.1:1", 60_000);
  put(e, "ancient.json", "10.0.0.2:1", 25 * 3600_000);
  const r = await e.call("GET", "/v1/admin/servers", e.k.admin);
  assert.equal(r.status, 200);
  assert.equal(r.json.length, 1);
  const { updatedAt, ...rest } = r.json[0];
  assert.deepEqual(rest, { addr: "10.0.0.1:1", active: 3, max: null, ok: false, stale: true });
  assert.ok(updatedAt);
  assert.equal((await e.call("GET", "/healthz")).status, 503);
});
