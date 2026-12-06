import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { test } from "node:test";
import { announce, fakeAgent, mkEnv, promptReached, sleep, sseEvents } from "./env.ts";

type Env = Awaited<ReturnType<typeof mkEnv>>;
const mine = async (e: Env) => (await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1" })).json.id as string;
// An open GET whose body grows as it comes: `text()` so far, `done` when the response ends, `close()` drops it.
function open(e: Env, url: string, key: string) {
  let text = "", status = 0;
  let req!: http.ClientRequest;
  const done = new Promise<void>((res) => {
    req = http.get({ host: "127.0.0.1", port: e.port, path: url, headers: { authorization: `Bearer ${key}` } }, (m) => {
      status = m.statusCode!;
      m.setEncoding("utf8").on("data", (c) => (text += c)).on("end", () => res()).on("error", () => res());
    });
    req.on("error", () => res());
  });
  return { done, text: () => text, status: () => status, close: () => req.destroy() };
}
const until = async (cond: () => boolean, ms = 5000) => { for (const end = Date.now() + ms; !cond(); await sleep(10)) if (Date.now() > end) throw new Error("timeout"); };

test("GET …/stream: 쉬는 세션은 임대·프로세스 없이 204, 남은 기록 읽기와 같은 403, 없는 세션 404", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const id = await mine(e);
  const r = await e.call("GET", `/v1/sessions/p1/${id}/stream`, e.k.alice);
  assert.deepEqual([r.status, r.text], [204, ""]);
  assert.equal((await e.call("GET", `/v1/sessions/p1/${id}/stream`, e.k.admin)).status, 204);
  const [hist, att] = [await e.call("GET", `/v1/sessions/p1/${id}/messages`, e.k.bob), await e.call("GET", `/v1/sessions/p1/${id}/stream`, e.k.bob)];
  assert.deepEqual([att.status, att.json], [hist.status, hist.json]);
  assert.deepEqual(att.json, { error: "forbidden" });
  assert.equal((await e.call("GET", "/v1/sessions/p1/nope/stream", e.k.alice)).status, 404);
  assert.equal(existsSync(path.join(e.p.sessionDir("p1", id), "lease.json")), false);
  assert.equal(e.agents[0]!.mgr.activeCount, 0);
  assert.equal((await e.auditLines()).filter((l) => String(l.route).endsWith("/stream")).length, 0);
});

test("GET …/stream: 도는 턴의 지금까지 사건을 임대 소유 서버에서 받고, 턴이 끝나면 end로 닫힌다(done·error 없음)", async (t) => {
  const e = await mkEnv({ maxActive: [5, 5] });
  const id = await mine(e);
  const owner = e.agents[1]!.mgr; // not the server the default pick would choose
  const run = owner.send("p1", id, "__partial__");
  run.catch(() => {});
  t.after(() => owner.abort("p1", id).catch(() => {})); // a failed check must not leave the turn (and app.close()) hanging
  await promptReached(e, "p1", id, "__partial__");
  const s = open(e, `/v1/sessions/p1/${id}/stream`, e.k.alice);
  await until(() => s.text().includes("tool_end"));
  assert.equal(s.status(), 200);
  await owner.abort("p1", id);
  await s.done;
  assert.deepEqual(sseEvents(s.text()), [
    { type: "text", delta: "part" },
    { type: "tool_start", name: "bash", args: { command: "ls" } },
    { type: "tool_end", name: "bash", ok: false, error: "boom" },
    { type: "end" },
  ]);
  await run.catch(() => {});
  assert.equal((await e.call("GET", `/v1/sessions/p1/${id}/stream`, e.k.alice)).status, 204);
});

test("GET …/stream: 호출자가 떠나면 에이전트 서버의 구독도 끊기고, 세션을 지우면 열린 스트림이 end로 닫힌다", async (t) => {
  const e = await mkEnv({ maxActive: [5] });
  const id = await mine(e);
  const m = e.agents[0]!.mgr;
  const run = m.send("p1", id, "__partial__");
  run.catch(() => {});
  t.after(() => m.abort("p1", id).catch(() => {})); // a failed check must not leave the turn (and app.close()) hanging
  await promptReached(e, "p1", id, "__partial__");
  const subs = () => (m as any).turns.get(`p1/${id}`)?.subs.size ?? 0;
  const gone = open(e, `/v1/sessions/p1/${id}/stream`, e.k.alice);
  await until(() => gone.text().includes("tool_end"));
  assert.equal(subs(), 1);
  gone.close();
  await until(() => subs() === 0);
  const kept = open(e, `/v1/sessions/p1/${id}/stream`, e.k.alice);
  await until(() => kept.text().includes("tool_end"));
  assert.equal((await e.call("DELETE", `/v1/sessions/p1/${id}`, e.k.alice)).status, 204);
  await kept.done;
  assert.deepEqual(sseEvents(kept.text()).at(-1), { type: "end" });
  await run.catch(() => {});
});

test("GET …/messages?live=1: 도는 턴 중에도 바로 답하고, live가 없으면 턴 뒤에 답한다. 에이전트 호출은 live 없이 409", async (t) => {
  const e = await mkEnv({ maxActive: [5] });
  const id = await mine(e);
  assert.equal((await e.call("GET", `/v1/sessions/p1/${id}/messages?live=1`, e.k.alice)).status, 200); // no turn: as before
  const m = e.agents[0]!.mgr;
  const run = m.send("p1", id, "__partial__");
  run.catch(() => {});
  t.after(() => m.abort("p1", id).catch(() => {})); // a failed check must not leave the turn (and app.close()) hanging
  await promptReached(e, "p1", id, "__partial__");
  const t0 = Date.now();
  const live = await e.call("GET", `/v1/sessions/p1/${id}/messages?live=1`, e.k.alice);
  assert.equal(live.status, 200);
  assert.ok(Date.now() - t0 < 2500, "answered without waiting for the turn");
  assert.ok(live.json.messages.some((x: any) => x.role === "user" && x.content === "__partial__"));
  assert.equal((await e.call("GET", `/v1/sessions/p1/${id}/messages?live=1`, e.k.bob)).status, 403);
  assert.equal((await e.call("GET", `/v1/sessions/p1/${id}/messages?live=1`, e.k.alice, undefined, { "x-agent-call": "1" })).status, 409);
  let plain = false;
  const waited = e.call("GET", `/v1/sessions/p1/${id}/messages`, e.k.alice).then((r) => { plain = true; return r; });
  await sleep(300);
  assert.equal(plain, false);
  await m.abort("p1", id);
  await run.catch(() => {});
  assert.equal((await waited).status, 200);
});

test("GET …/stream: 사건이 아직 없는 턴도 바로 200으로 열리고, 끝나면 end만 받는다", async (t) => {
  const e = await mkEnv({ maxActive: [5] });
  const id = await mine(e);
  const m = e.agents[0]!.mgr;
  const run = m.send("p1", id, "__hang__");
  run.catch(() => {});
  t.after(() => m.abort("p1", id).catch(() => {})); // a failed check must not leave the turn (and app.close()) hanging
  await promptReached(e, "p1", id, "__hang__");
  const s = open(e, `/v1/sessions/p1/${id}/stream`, e.k.alice);
  await until(() => s.status() === 200, 2000); // not after the first 15 s ping
  assert.deepEqual(sseEvents(s.text()), []);
  await m.abort("p1", id);
  await s.done;
  assert.deepEqual(sseEvents(s.text()), [{ type: "end" }]);
  await run.catch(() => {});
});

test("메시지 스트림 호출자가 턴 도중 끊어도 턴은 끝까지 돌고 답이 기록에 남고 사용량이 기록된다", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const id = await mine(e);
  let got = "";
  const req = http.request({ host: "127.0.0.1", port: e.port, method: "POST", path: `/v1/sessions/p1/${id}/messages`, headers: { authorization: `Bearer ${e.k.alice}`, "content-type": "application/json" } }, (m) => { m.setEncoding("utf8").on("data", (c) => (got += c)).on("error", () => {}); });
  req.on("error", () => {});
  req.end(JSON.stringify({ message: "__slowtext__", stream: true }));
  await until(() => got.includes('"text"'));
  const m = e.agents[0]!.mgr;
  assert.ok((m as any).turns.get(`p1/${id}`), "the turn is still running when the caller leaves");
  req.destroy(); // the screen left: its POST connection is dropped mid-turn
  await until(() => (m as any).turns.get(`p1/${id}`) === undefined, 8000); // the turn ran to its end
  const h = await e.call("GET", `/v1/sessions/p1/${id}/messages`, e.k.alice);
  assert.ok(JSON.stringify(h.json.messages).includes("echo: __slowtext__"));
  await m._usageFlush();
  const u = await e.call("GET", "/v1/admin/usage?groupBy=subject", e.k.admin);
  assert.deepEqual(u.json.rows.map((r: any) => [r.key, r.turns]), [["alice", 1]]);
  assert.equal((await e.call("GET", `/v1/sessions/p1/${id}/stream`, e.k.alice)).status, 204);
});

test("GET …/stream: 읽지 않는 호출자는 보내지 못한 것이 4 MiB를 넘으면 관문이 끊고 에이전트 서버 쪽 요청도 끊는다", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const id = await mine(e); // never used, so not yet leased to the real agent
  const flood = await fakeAgent("sse-flood");
  announce(e, flood.addr);
  const slow = net.connect(e.port, "127.0.0.1");
  slow.on("error", () => {});
  let closed = false;
  slow.on("close", () => { closed = true; });
  try {
    slow.write(`GET /v1/sessions/p1/${id}/stream HTTP/1.1\r\nhost: x\r\nauthorization: Bearer ${e.k.alice}\r\n\r\n`);
    slow.pause(); // never reads
    await until(() => flood.hits.done > 0, 30_000); // the upstream was dropped long before its 256 MiB
    assert.deepEqual(flood.hits.urls, [`/internal/sessions/p1/${id}/stream`]);
    slow.resume(); // drain what the kernel holds: the gateway closed its side
    await until(() => closed, 10_000);
  } finally { slow.destroy(); }
});
