import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import http from "node:http";
import type net from "node:net";
import path from "node:path";
import { test } from "node:test";
import { announce, fakeAgent, freePort, mkEnv, mkSession, promptReached } from "./env.ts";

const URL = "/v1/admin/profiles/p1/restart";

test("관리자 아니면 403, 키 없으면 401, 없는 프로파일은 404", async () => {
  const e = await mkEnv({ maxActive: [5] });
  assert.equal((await e.call("POST", URL, e.k.alice)).status, 403);
  assert.equal((await e.call("POST", URL)).status, 401);
  assert.equal((await e.call("POST", "/v1/admin/profiles/nope/restart", e.k.admin)).status, 404);
});

test("실제 서버 둘의 합산, 응답 없는 서버·구버전(404) 서버·숫자 없는 409와 200 응답은 failed", async () => {
  const e = await mkEnv({ maxActive: [5, 5] });
  // Each server holds one idle and one running session, so only a sum (not the last answer) gives 2 and 2.
  const hangs = [];
  for (const a of e.agents) {
    const idle = await mkSession(e, "p1"), run = await mkSession(e, "p1");
    await a.mgr.send("p1", idle, "hi");
    hangs.push({ a, run, done: a.mgr.send("p1", run, "__hang__").catch(() => {}) });
  }
  for (const h of hangs) await promptReached(e, "p1", h.run, "__hang__"); // both turns running, so the abort below is not lost
  const r = await e.call("POST", URL, e.k.admin);
  assert.deepEqual(r.json, { restarted: 2, busy: 2, failed: 0 });
  for (const h of hangs) { await h.a.mgr.abort("p1", h.run); await h.done; }
  assert.ok((await e.auditLines()).some((x) => x.method === "POST" && x.target === "p1"));
  const urls: string[] = [];
  const old = http.createServer((q, s) => { urls.push(q.url ?? ""); q.resume().on("end", () => s.writeHead(404).end()); }); // older agent server: no restart route
  await new Promise<void>((r) => old.listen(0, "127.0.0.1", r));
  try {
    announce(e, `127.0.0.1:${(old.address() as net.AddressInfo).port}`);
    writeFileSync(path.join(e.p.serversDir, "dead.json"), JSON.stringify({ addr: `127.0.0.1:${await freePort()}`, active: 0, updatedAt: new Date().toISOString() })); // registered, refuses connections
    const busy = await fakeAgent("busy"); // answers 409 JSON: no restarted/busy numbers
    const other = await fakeAgent("extra"); // answers 200 JSON without the numbers
    for (const [f, s] of [["busy", busy], ["other", other]] as const) writeFileSync(path.join(e.p.serversDir, `${f}.json`), JSON.stringify({ addr: s.addr, active: 0, updatedAt: new Date().toISOString() }));
    assert.deepEqual((await e.call("POST", URL, e.k.admin)).json, { restarted: 2, busy: 0, failed: 4 }); // the aborted runs left two idle processes
    assert.deepEqual(urls, ["/internal/profiles/p1/restart"]);
    for (const s of [busy, other]) assert.deepEqual(s.hits.urls, ["/internal/profiles/p1/restart"]);
  } finally { old.closeAllConnections(); old.close(); }
});
