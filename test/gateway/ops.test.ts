import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createOps } from "../../src/gateway/ops.ts";
import { groupStore } from "../../src/gateway/session-groups.ts";
import type { Caller } from "../../src/shared/types.ts";
import { TOKEN, announce, fakeAgent, mkEnv } from "./env.ts";

async function setup() {
  const e = await mkEnv({ maxActive: [5] });
  const ops = createOps({ nfsRoot: e.nfsRoot, logRoot: e.logRoot, internalToken: TOKEN, keys: e.keys, users: e.users } as any, e.p, groupStore(e.p.sessionGroupsDir));
  const ctx = (subject: string, extra: Partial<Caller> = {}) => {
    const audits: { profile: string; id?: string; lot?: string }[] = [];
    const caller: Caller = { subject, profiles: ["p1"], admin: false, ...extra };
    return { c: { caller, audit: (a: { profile: string; id?: string; lot?: string }) => { audits.push(a); } }, audits };
  };
  return { e, ops, ctx };
}

test("sendMessage는 이벤트를 넘기고 마지막 done을 돌려줌", async () => {
  const { ops, ctx } = await setup();
  const { c } = ctx("alice");
  const made = await ops.createSession(c, { profile: "p1" });
  assert.equal(made.status, 200);
  const id = (made.body as any).id;
  const seen: any[] = [];
  const r = await ops.sendMessage(c, { profile: "p1", id, message: "hi" }, (ev) => seen.push(ev));
  assert.deepEqual(r, { status: 200, body: { text: "echo: hi" } });
  assert.ok(seen.some((x) => x.type === "text"));
  assert.equal(seen.filter((x) => x.type === "text").map((x) => x.delta).join(""), "echo: hi");
});

test("권한 없는 프로파일은 403을 던지고 서버를 부르지 않음", async () => {
  const { e, ops, ctx } = await setup();
  const before = e.hitCount();
  await assert.rejects(ops.createSession(ctx("alice").c, { profile: "p2" }), (err: any) => err.statusCode === 403 && err.message === "profile not allowed");
  assert.equal(e.hitCount(), before);
});

test("거부된 이름은 audit에 가지 않음", async () => {
  const { ops, ctx } = await setup();
  const { c, audits } = ctx("alice");
  await assert.rejects(ops.history(c, { profile: "p1", id: ".." }), (err: any) => err.statusCode === 400);
  assert.deepEqual(audits, []);
  const id = ((await ops.createSession(c, { profile: "p1" })).body as any).id;
  audits.length = 0;
  assert.equal((await ops.history(c, { profile: "p1", id })).status, 200);
  assert.deepEqual(audits, [{ profile: "p1", id }]);
});

test("abort는 204이고 body 없음", async () => {
  const { ops, ctx } = await setup();
  const { c } = ctx("alice");
  const id = ((await ops.createSession(c, { profile: "p1" })).body as any).id;
  const r = await ops.abort(c, { profile: "p1", id });
  assert.equal(r.status, 204);
  assert.equal(r.body, undefined);
});

test("없는 세션은 404 session not found", async () => {
  const { ops, ctx } = await setup();
  await assert.rejects(ops.history(ctx("alice").c, { profile: "p1", id: "nope" }), (err: any) => err.statusCode === 404 && err.message === "session not found");
});

test("깨진 SSE data 줄은 non-stream에서 502 invalid response (REST)", async () => {
  const { e } = await setup();
  const c = await e.call("POST", "/v1/sessions", e.k.alice, { profile: "p1" });
  announce(e, (await fakeAgent("bad-sse")).addr);
  const r = await e.call("POST", `/v1/sessions/p1/${c.json.id}/messages`, e.k.alice, { message: "x" });
  assert.equal(r.status, 502);
  assert.deepEqual(r.json, { error: "agent server sent an invalid response" });
});

test("onEvent에는 ownerAddr가 없고, onEvent가 던지면 502로 바뀌지 않음", async () => {
  const { e, ops, ctx } = await setup();
  const { c } = ctx("alice");
  const id = ((await ops.createSession(c, { profile: "p1" })).body as any).id;
  announce(e, (await fakeAgent("sse-owner")).addr);
  const seen: any[] = [];
  const r = await ops.sendMessage(c, { profile: "p1", id, message: "x" }, (ev) => seen.push(ev));
  assert.equal(r.status, 409);
  assert.ok(seen.length > 0 && seen.every((ev) => !("ownerAddr" in ev)));
  await assert.rejects(ops.sendMessage(c, { profile: "p1", id, message: "x" }, () => { throw new Error("boom"); }), (err: any) => err.message === "boom" && err.statusCode === undefined);
});

test("메시지 스트림이 조용해지면(에이전트 서버가 신호 없이 사라짐) 502로 끝남", async () => {
  const e = await mkEnv({ maxActive: [5] });
  let silent: string | undefined;
  const ops = createOps({ nfsRoot: e.nfsRoot, logRoot: e.logRoot, internalToken: TOKEN, keys: e.keys, users: e.users, _streamIdleMs: 200, _pick: async () => silent } as any, e.p, groupStore(e.p.sessionGroupsDir));
  const c = { caller: { subject: "alice", profiles: ["p1"], admin: false }, audit: () => {} };
  const id = ((await ops.createSession(c, { profile: "p1" })).body as any).id;
  const http = await import("node:http");
  const srv = http.createServer((_req, res) => { res.writeHead(200, { "content-type": "text/event-stream" }); res.write(": ping\n\n"); }); // then nothing
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  try {
    silent = `127.0.0.1:${(srv.address() as any).port}`;
    const t0 = Date.now();
    await assert.rejects(ops.sendMessage(c, { profile: "p1", id, message: "hi" }), (err: any) => err.statusCode === 502 && err.message === "agent server connection lost");
    assert.ok(Date.now() - t0 < 3000);
  } finally { srv.closeAllConnections(); srv.close(); }
});

test("세션 생성은 extraPaths를 에이전트 서버에 넘기고, 쓰기 경로는 감사 항목에 extraWrite로 남김", async () => {
  const e = await mkEnv();
  const f = await fakeAgent("extra");
  const ops = createOps({ nfsRoot: e.nfsRoot, logRoot: e.logRoot, internalToken: TOKEN, keys: e.keys, users: e.users, _pick: async () => f.addr } as any, e.p, groupStore(e.p.sessionGroupsDir));
  const { c, audits } = ((subject: string) => {
    const out: any[] = [];
    return { c: { caller: { subject, profiles: ["p1"], admin: false }, audit: (a: any) => { out.push(a); } } as any, audits: out };
  })("alice");
  const extraPaths = [{ path: "/data/work/a", write: true }, { path: "/data/work/b" }];
  const r = await ops.createSession(c, { profile: "p1", lot: "L1", extraPaths });
  assert.equal(r.status, 200);
  assert.deepEqual(f.hits.bodies, [{ lot: "L1", extraPaths }]);
  assert.deepEqual(audits.at(-1), { profile: "p1", lot: "L1", id: "s1", extraWrite: ["/data/work/a"] });
});

test("세션 생성의 workspace는 에이전트 서버에 넘기고, 감사 extraWrite에서는 응답의 workspace가 맨 앞, 같은 경로는 한 번", async () => {
  const e = await mkEnv();
  const f = await fakeAgent("extra");
  const ops = createOps({ nfsRoot: e.nfsRoot, logRoot: e.logRoot, internalToken: TOKEN, keys: e.keys, users: e.users, _pick: async () => f.addr } as any, e.p, groupStore(e.p.sessionGroupsDir));
  const audits: any[] = [];
  const c = { caller: { subject: "alice", profiles: ["p1"], admin: false }, audit: (a: any) => { audits.push(a); } } as any;
  const extraPaths = [{ path: "/data/work/a", write: true }, { path: "/data/work/b", write: true }];
  const r = await ops.createSession(c, { profile: "p1", workspace: "/data/work/a", extraPaths });
  assert.equal(r.status, 200);
  assert.deepEqual(f.hits.bodies, [{ workspace: "/data/work/a", extraPaths }]);
  assert.deepEqual(audits.at(-1), { profile: "p1", id: "s1", extraWrite: ["/data/work/a", "/data/work/b"] });
  f.hits.reply = { id: "s9", owner: "alice", workspace: "/data/work/r", extraPaths: [{ path: "/data/work/s", write: true }] };
  await ops.createSession(c, { profile: "p1", workspace: "/data/work/a", extraPaths: [{ path: "/data/work/x", write: true }] });
  assert.deepEqual(audits.at(-1), { profile: "p1", id: "s9", extraWrite: ["/data/work/r", "/data/work/s"] }, "audit takes the workspace from the response, not the request");
});

test("에이전트 서버가 4xx를 주면 workspace도 감사 extraWrite에 없음", async () => {
  const e = await mkEnv();
  const f = await fakeAgent("extra");
  const ops = createOps({ nfsRoot: e.nfsRoot, logRoot: e.logRoot, internalToken: TOKEN, keys: e.keys, users: e.users, _pick: async () => f.addr } as any, e.p, groupStore(e.p.sessionGroupsDir));
  const audits: any[] = [];
  const c = { caller: { subject: "alice", profiles: ["p1"], admin: false }, audit: (a: any) => { audits.push(a); } } as any;
  const r = await ops.createSession(c, { profile: "p1", workspace: "/data/work/a", extraPaths: [{ path: "/data/nope", write: true }] });
  assert.equal(r.status, 422);
  assert.deepEqual(audits, [{ profile: "p1" }]);
});

test("읽기 전용 extraPaths만 있으면 감사 항목에 extraWrite가 없음", async () => {
  const e = await mkEnv();
  const f = await fakeAgent("extra");
  const ops = createOps({ nfsRoot: e.nfsRoot, logRoot: e.logRoot, internalToken: TOKEN, keys: e.keys, users: e.users, _pick: async () => f.addr } as any, e.p, groupStore(e.p.sessionGroupsDir));
  const audits: any[] = [];
  const c = { caller: { subject: "alice", profiles: ["p1"], admin: false }, audit: (a: any) => { audits.push(a); } } as any;
  const r = await ops.createSession(c, { profile: "p1", extraPaths: [{ path: "/data/work/b" }] });
  assert.equal(r.status, 200);
  assert.deepEqual(audits, [{ profile: "p1" }]);
});

test("extraPaths 연산: 권한 있는 프로파일은 서버 답을 그대로, 없는 프로파일은 403", async () => {
  const e = await mkEnv();
  const f = await fakeAgent("extra");
  const ops = createOps({ nfsRoot: e.nfsRoot, logRoot: e.logRoot, internalToken: TOKEN, keys: e.keys, users: e.users, _pick: async () => f.addr } as any, e.p, groupStore(e.p.sessionGroupsDir));
  const c = { caller: { subject: "alice", profiles: ["p1"], admin: false }, audit: () => {} } as any;
  assert.deepEqual(await ops.extraPaths(c, { profile: "p1" }), { status: 200, body: { roots: ["/data/work"], sessionPaths: true, container: false, workspace: false } });
  await assert.rejects(ops.extraPaths(c, { profile: "p2" }), (err: any) => err.statusCode === 403);
});

test("feedback: 저장 실패는 오류 코드만 경고로 남기고 평가 내용은 남기지 않음", async () => {
  const e = await mkEnv({ maxActive: [5] });
  const logs: string[] = [];
  const ops = createOps({ nfsRoot: e.nfsRoot, logRoot: e.logRoot, internalToken: TOKEN, keys: e.keys, users: e.users } as any, e.p, groupStore(e.p.sessionGroupsDir), (m) => logs.push(m));
  const c = { caller: { subject: "alice", profiles: ["p1"], admin: false } as Caller, audit: () => {} };
  const id = ((await ops.createSession(c, { profile: "p1" })).body as any).id;
  writeFileSync(e.p.feedbackDir, "not a folder");
  await assert.rejects(ops.feedback(c, { profile: "p1", id, rating: "down", comment: "SECRET-C", question: "SECRET-Q", answer: "SECRET-A" }), (err: any) => err.statusCode === 503 && err.message === "feedback store unavailable");
  assert.equal(logs.length, 1);
  assert.match(logs[0], /^feedback write failed \([A-Z]+\)$/);
});

test("세션 생성: 감사 항목에는 응답의 workspace와 쓰기 경로가 남고, 응답에서는 extraPaths만 빠짐", async () => {
  const e = await mkEnv();
  const f = await fakeAgent("extra");
  const ops = createOps({ nfsRoot: e.nfsRoot, logRoot: e.logRoot, internalToken: TOKEN, keys: e.keys, users: e.users, _pick: async () => f.addr } as any, e.p, groupStore(e.p.sessionGroupsDir));
  const audits: any[] = [];
  const c = { caller: { subject: "alice", profiles: ["p1"], admin: false }, audit: (a: any) => { audits.push(a); } } as any;
  f.hits.reply = { id: "s9", owner: "alice", workspace: "/data/work/r", model: "m", extraPaths: [{ path: "/data/work/s", write: true }] };
  const r = await ops.createSession(c, { profile: "p1", extraPaths: [{ path: "/data/work/s", write: true }] });
  assert.deepEqual(audits.at(-1), { profile: "p1", id: "s9", extraWrite: ["/data/work/r", "/data/work/s"] });
  assert.deepEqual(r, { status: 200, body: { id: "s9", owner: "alice", workspace: "/data/work/r", model: "m" } });
});

test("세션 이름 바꾸기 답에도 extraPaths가 없음", async () => {
  const e = await mkEnv();
  const f = await fakeAgent("extra");
  const ops = createOps({ nfsRoot: e.nfsRoot, logRoot: e.logRoot, internalToken: TOKEN, keys: e.keys, users: e.users, _pick: async () => f.addr } as any, e.p, groupStore(e.p.sessionGroupsDir));
  const dir = e.p.sessionDir("p1", "s1");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "meta.json"), JSON.stringify({ id: "s1", profile: "p1", owner: "alice" }));
  const c = { caller: { subject: "alice", profiles: ["p1"], admin: false }, audit: () => {} } as any;
  f.hits.reply = { id: "s1", owner: "alice", name: "x", workspace: "/data/work/a", extraPaths: [{ path: "/data/work/a" }] };
  const r = await ops.rename(c, { profile: "p1", id: "s1", name: "x" });
  assert.deepEqual(r.body, { id: "s1", owner: "alice", name: "x", workspace: "/data/work/a" });
});
