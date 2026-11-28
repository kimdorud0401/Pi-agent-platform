import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import http from "node:http";
import type net from "node:net";
import path from "node:path";
import { test } from "node:test";
import { announce, freePort, mkEnv, mkSession } from "./env.ts";

const URL = "/v1/admin/profiles/p1/restart";

test("관리자 아니면 403, 키 없으면 401, 없는 프로파일은 404", async () => {
  const e = await mkEnv({ maxActive: [5] });
  assert.equal((await e.call("POST", URL, e.k.alice)).status, 403);
  assert.equal((await e.call("POST", URL)).status, 401);
  assert.equal((await e.call("POST", "/v1/admin/profiles/nope/restart", e.k.admin)).status, 404);
});

test("실제 서버 둘의 합산, 응답 없는 서버와 구버전(404) 서버는 failed", async () => {
  const e = await mkEnv({ maxActive: [5, 5] });
  const a = await mkSession(e, "p1");
  assert.equal((await e.call("POST", `/v1/sessions/p1/${a}/messages`, e.k.admin, { message: "hi", stream: false })).status, 200);
  const r = await e.call("POST", URL, e.k.admin);
  assert.deepEqual(r.json, { restarted: 1, busy: 0, failed: 0 });
  assert.ok((await e.auditLines()).some((x) => x.method === "POST" && x.target === "p1"));
  const urls: string[] = [];
  const old = http.createServer((q, s) => { urls.push(q.url ?? ""); q.resume().on("end", () => s.writeHead(404).end()); }); // older agent server: no restart route
  await new Promise<void>((r) => old.listen(0, "127.0.0.1", r));
  try {
    announce(e, `127.0.0.1:${(old.address() as net.AddressInfo).port}`);
    writeFileSync(path.join(e.p.serversDir, "dead.json"), JSON.stringify({ addr: `127.0.0.1:${await freePort()}`, active: 0, updatedAt: new Date().toISOString() })); // registered, refuses connections
    assert.deepEqual((await e.call("POST", URL, e.k.admin)).json, { restarted: 0, busy: 0, failed: 2 });
    assert.deepEqual(urls, ["/internal/profiles/p1/restart"]);
  } finally { old.closeAllConnections(); old.close(); }
});
