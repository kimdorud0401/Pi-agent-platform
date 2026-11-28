import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import http from "node:http";
import type net from "node:net";
import path from "node:path";
import { test } from "node:test";
import { readLease } from "../../src/shared/lease.ts";
import { mkEnv, promptReached } from "./env.ts";

const mine = async (e: Awaited<ReturnType<typeof mkEnv>>) => (await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1" })).json.id as string;

test("GET /v1/sessions/:profile/:id: 남의 세션 403, 없는 세션 404, 쉬는 세션은 임대·프로세스 없이 false", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const id = await mine(e);
  assert.equal((await e.call("GET", `/v1/sessions/p1/${id}`, e.k.bob)).status, 403);
  assert.equal((await e.call("GET", "/v1/sessions/p1/nope", e.k.alice)).status, 404);
  const r = await e.call("GET", `/v1/sessions/p1/${id}`, e.k.alice);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { running: false }); // nothing but the flag
  assert.equal((await e.call("GET", `/v1/sessions/p1/${id}`, e.k.admin)).json.running, false);
  assert.equal(existsSync(path.join(e.p.sessionDir("p1", id), "lease.json")), false);
  assert.equal(e.agents[0]!.mgr.activeCount, 0);
});

test("GET /v1/sessions/:profile/:id: 턴을 돌리는 임대 소유 서버에 물어 true", async () => {
  const e = await mkEnv({ maxActive: [5, 5] });
  const id = await mine(e);
  const owner = e.agents[1]!.mgr; // not the server the default pick would choose
  const run = owner.send("p1", id, "__hang__");
  await promptReached(e, "p1", id, "__hang__"); // the turn is really running (and the abort below cannot come first)
  assert.equal((await readLease(path.join(e.p.sessionDir("p1", id), "lease.json")))?.addr, e.agents[1]!.addr);
  assert.deepEqual((await e.call("GET", `/v1/sessions/p1/${id}`, e.k.alice)).json, { running: true });
  await owner.abort("p1", id);
  await run.catch(() => {});
  assert.deepEqual((await e.call("GET", `/v1/sessions/p1/${id}`, e.k.alice)).json, { running: false });
});

test("GET /v1/sessions/:profile/:id: running이 없는 구버전 에이전트 서버는 false", async () => {
  const old = http.createServer((_q, res) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ id: "x" })); });
  await new Promise<void>((r) => old.listen(0, "127.0.0.1", r));
  const addr = `127.0.0.1:${(old.address() as net.AddressInfo).port}`;
  try {
    const e = await mkEnv({ maxActive: [5], pick: () => async (_p, id) => (id ? addr : undefined) });
    const id = await mine(e);
    const r = await e.call("GET", `/v1/sessions/p1/${id}`, e.k.alice);
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { running: false });
  } finally {
    old.closeAllConnections(); old.close();
  }
});
