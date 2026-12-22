import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildAgentServer } from "../../src/agent-server/http.ts";
import { piAdapter } from "../../src/agent-server/pi-adapter.ts";
import { NotFoundError, NotOwnerError, SessionManager } from "../../src/agent-server/session-manager.ts";
import { ResponseFormatError } from "../../src/agent-server/session-runner.ts";
import { paths } from "../../src/shared/paths.ts";
import { encodeSecrets, SECRETS_HEADER, SECRETS_REV_HEADER } from "../../src/shared/profile-env.ts";

const TOKEN = "secret-token";
const H = { "x-internal-token": TOKEN, "x-caller-subject": "alice" };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const meta = { id: "s1", profile: "p1", owner: "alice", createdAt: "t", lastUsedAt: "t" };

// Fake manager: records calls; `send` is scripted per test.
function fake(send?: (...a: any[]) => Promise<any>) {
  const calls: { m: string; args: any[] }[] = [];
  const rec = (m: string, r: any) => (...args: any[]) => { calls.push({ m, args }); return r(...args); };
  const manager: any = {
    activeCount: 3,
    list: rec("list", async () => [meta]),
    create: rec("create", async (i: any) => ({ ...meta, ...i })),
    get: rec("get", async () => meta),
    extraPathInfo: rec("extraPathInfo", async () => ({ roots: ["/r"], sessionPaths: true, container: false, workspace: false })),
    running: () => false,
    attach: () => null,
    send: rec("send", send ?? (async () => ({ text: "hi" }))),
    history: rec("history", async () => [{ role: "user" }]),
    abort: rec("abort", async () => {}),
    remove: rec("remove", async () => {}),
    scriptBundles: rec("scriptBundles", async () => ["b1", "b2"]),
    setProfileSecrets: rec("setProfileSecrets", () => {}),
    pendingCard: () => undefined,
    answerCard: rec("answerCard", () => {}),
  };
  return { manager, calls };
}

test("GET /internal/scripts는 토큰이 있어야 하고 묶음 이름만 돌려준다", async () => {
  const app = build(fake());
  assert.equal((await app.inject({ method: "GET", url: "/internal/scripts" })).statusCode, 401);
  const r = await app.inject({ method: "GET", url: "/internal/scripts", headers: { "x-internal-token": TOKEN } });
  assert.deepEqual([r.statusCode, r.json()], [200, { bundles: ["b1", "b2"] }]);
});
const build = (f: ReturnType<typeof fake>, opts: any = {}) => buildAgentServer(f.manager, TOKEN, { maxActive: 50, ...opts });
const sse = (body: string) => body.split("\n\n").filter((b) => b.startsWith("data: ")).map((b) => JSON.parse(b.slice(6)));
const post = (app: any, url: string, payload: any, headers: any = H) => app.inject({ method: "POST", url, headers, payload });

test("토큰 없으면 401", async () => {
  const app = build(fake());
  for (const h of [{}, { "x-internal-token": "wrong" }, { "x-internal-token": TOKEN + "x" }, { "x-internal-token": "short" }]) {
    const r = await app.inject({ method: "GET", url: "/internal/health", headers: h });
    assert.equal(r.statusCode, 401);
  }
  assert.equal((await app.inject({ method: "GET", url: "/internal/health", headers: H })).statusCode, 200);
  // runs before body parsing: a bad body without a token is still 401
  const r = await app.inject({ method: "POST", url: "/internal/sessions/p1", payload: "{bad", headers: { "content-type": "application/json" } });
  assert.equal(r.statusCode, 401);
});

test("세션 생성, 메시지 전송, 이력 조회", async () => {
  const f = fake();
  const app = build(f);
  assert.deepEqual((await app.inject({ method: "GET", url: "/internal/health", headers: H })).json(), { active: 3, max: 50 });
  assert.equal((await app.inject({ method: "GET", url: "/internal/sessions/p1", headers: H })).json()[0].id, "s1");
  const c = await post(app, "/internal/sessions/p1", { lot: "L1", name: "n" });
  assert.equal(c.statusCode, 200);
  assert.deepEqual(f.calls.find((x) => x.m === "create")!.args[0], { profile: "p1", lot: "L1", name: "n", owner: "alice" });
  assert.equal((await app.inject({ method: "GET", url: "/internal/sessions/p1/s1", headers: H })).json().id, "s1");
  const m = await post(app, "/internal/sessions/p1/s1/messages", { message: "hello", timeoutSec: 5 });
  assert.equal(m.statusCode, 200);
  const h = await app.inject({ method: "GET", url: "/internal/sessions/p1/s1/messages", headers: H });
  assert.deepEqual(h.json(), { messages: [{ role: "user" }] });
  assert.equal((await post(app, "/internal/sessions/p1/s1/abort", undefined)).statusCode, 204);
  assert.equal((await post(app, "/internal/sessions/p1/s1/copy", {})).statusCode, 404); // no copy route any more
  for (const kind of ["base", "copy", "plain"]) assert.equal((await post(app, "/internal/sessions/p1", { kind, lot: "L1" })).statusCode, 200); // old gateways still send kind: accepted, ignored
  assert.ok(f.calls.filter((x) => x.m === "create").every((x) => !("kind" in x.args[0])));
  assert.equal((await post(app, "/internal/sessions/p1", { kind: "weird" })).statusCode, 400);
  assert.equal((await app.inject({ method: "DELETE", url: "/internal/sessions/p1/s1", headers: H })).statusCode, 204);
  assert.deepEqual(f.calls.find((x) => x.m === "remove")!.args, ["p1", "s1"]);
});

test("메시지 응답은 text 이벤트들 뒤에 done이 오는 SSE", async () => {
  const f = fake(async (_p, _i, _m, o) => {
    o.onEvent({ type: "text", delta: "a" });
    o.onEvent({ type: "text", delta: "b" });
    return { text: "ab", structured: { x: 1 } };
  });
  const r = await post(build(f), "/internal/sessions/p1/s1/messages", { message: "hi" });
  assert.equal(r.statusCode, 200);
  assert.match(String(r.headers["content-type"]), /^text\/event-stream/);
  assert.equal(r.headers["cache-control"], "no-cache");
  assert.deepEqual(sse(r.body), [
    { type: "text", delta: "a" }, { type: "text", delta: "b" }, { type: "done", text: "ab", structured: { x: 1 } },
  ]);
});

test("오래 걸리는 요청에 ping 줄이 섞여 옴", async () => {
  const f = fake(async () => { await sleep(70); return { text: "late" }; });
  const r = await post(build(f, { pingMs: 20 }), "/internal/sessions/p1/s1/messages", { message: "hi" });
  assert.ok((r.body.match(/^: ping$/gm) ?? []).length >= 2, r.body);
  assert.deepEqual(sse(r.body), [{ type: "done", text: "late" }]);
});

test("NotOwnerError는 409와 ownerAddr (SSE 아님)", async () => {
  const f = fake(async () => { throw new NotOwnerError("other:1"); });
  const r = await post(build(f), "/internal/sessions/p1/s1/messages", { message: "hi" });
  assert.equal(r.statusCode, 409);
  assert.match(String(r.headers["content-type"]), /json/);
  assert.equal(r.json().ownerAddr, "other:1");
  assert.ok(r.json().error);
});

test("없는 세션은 404", async () => {
  const f = fake();
  f.manager.get = async () => { throw new NotFoundError('session "zz" not found'); };
  const r = await build(f).inject({ method: "GET", url: "/internal/sessions/p1/zz", headers: H });
  assert.equal(r.statusCode, 404);
  assert.match(r.json().error, /not found/);
});

test("이름에 %2e%2e 가 있으면 400", async () => {
  const f = fake();
  const app = build(f);
  for (const url of ["/internal/sessions/p1/%2e%2e", "/internal/sessions/a%2fb/s1"]) {
    const r = await app.inject({ method: "GET", url, headers: H });
    assert.equal(r.statusCode, 400, url);
  }
  
  // the router may also collapse /p1/%2e%2e/messages to another path; either way nothing reaches the manager
  assert.ok((await post(app, "/internal/sessions/p1/%2e%2e/messages", { message: "x" })).statusCode >= 400);
  assert.equal(f.calls.length, 0);
});

test("1MB 넘는 본문은 413", async () => {
  const f = fake();
  const r = await post(build(f), "/internal/sessions/p1/s1/messages", { message: "x".repeat(1_200_000) });
  assert.equal(r.statusCode, 413);
  assert.equal(f.calls.length, 0);
});

test("알 수 없는 예외는 500이고 메시지를 숨김", async () => {
  const f = fake(async () => { throw new Error("db password is hunter2"); });
  const app = build(f);
  const r = await post(app, "/internal/sessions/p1/s1/messages", { message: "hi" });
  assert.equal(r.statusCode, 500);
  assert.deepEqual(r.json(), { error: "internal error" });
  f.manager.get = async () => { throw new Error("secret path /x/y"); };
  const g = await app.inject({ method: "GET", url: "/internal/sessions/p1/s1", headers: H });
  assert.equal(g.statusCode, 500);
  assert.deepEqual(g.json(), { error: "internal error" });
});

test("메시지 경로는 summaryFile을 넘기지 않고, 추가 속성은 400", async () => {
  const f = fake();
  const app = build(f);
  assert.equal((await post(app, "/internal/sessions/p1/s1/messages", { message: "hi", timeoutSec: 9 })).statusCode, 200);
  const opts = f.calls.find((x) => x.m === "send")!.args[3];
  assert.equal(opts.timeoutSec, 9);
  assert.ok(!("summaryFile" in opts));
  const before = f.calls.length;
  for (const body of [{ message: "hi", summaryFile: "/etc/passwd" }, { message: "" }, {}, { message: "hi", timeoutSec: 0 }, { message: "hi", timeoutSec: 3601 }, { message: "hi", timeoutSec: 1.5 }]) {
    assert.equal((await post(app, "/internal/sessions/p1/s1/messages", body)).statusCode, 400, JSON.stringify(body));
  }
  assert.equal(f.calls.length, before);
});

test("?noWait=1은 send·history에 noWait로 가고, 바쁜 세션의 409는 SSE가 아닌 JSON", async () => {
  const f = fake(async () => { throw Object.assign(new Error("session is busy"), { statusCode: 409 }); });
  const app = build(f);
  const r = await post(app, "/internal/sessions/p1/s1/messages?noWait=1", { message: "hi" });
  assert.equal(r.statusCode, 409);
  assert.deepEqual(r.json(), { error: "session is busy" });
  assert.equal(f.calls.find((x) => x.m === "send")!.args[3].noWait, true);
  await post(app, "/internal/sessions/p1/s1/messages", { message: "hi" });
  assert.equal(f.calls.filter((x) => x.m === "send")[1].args[3].noWait, undefined);
  await app.inject({ method: "GET", url: "/internal/sessions/p1/s1/messages?noWait=1", headers: H });
  await app.inject({ method: "GET", url: "/internal/sessions/p1/s1/messages", headers: H });
  assert.deepEqual(f.calls.filter((x) => x.m === "history").map((x) => x.args[2]), [true, false]);
});

test("이벤트 시작 뒤의 오류는 status가 있는 SSE error 이벤트", async () => {
  const f = fake(async (_p, _i, _m, o) => { o.onEvent({ type: "text", delta: "a" }); throw new ResponseFormatError("raw-answer"); });
  const r = await post(build(f), "/internal/sessions/p1/s1/messages", { message: "hi" });
  assert.equal(r.statusCode, 200);
  const ev = sse(r.body);
  assert.deepEqual(ev[0], { type: "text", delta: "a" });
  assert.equal(ev[1].type, "error");
  assert.equal(ev[1].status, 502);
  assert.equal(ev[1].raw, "raw-answer");
  const g = fake(async (_p, _i, _m, o) => { o.onEvent({ type: "text", delta: "a" }); throw new Error("boom internals"); });
  const e = sse((await post(build(g), "/internal/sessions/p1/s1/messages", { message: "hi" })).body)[1];
  assert.equal(e.status, 500);
  assert.ok(!JSON.stringify(e).includes("boom"));
});

test("create에 x-caller-subject가 없으면 400", async () => {
  const f = fake();
  const app = build(f);
  const h = { "x-internal-token": TOKEN };
  assert.equal((await post(app, "/internal/sessions/p1", {}, h)).statusCode, 400);
  assert.equal(f.calls.length, 0);
});

test("통합: 실제 SessionManager와 fake-pi로 세션 생성 후 메시지", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "http-test-"));
  const p = paths(path.join(root, "nfs"), path.join(root, "logs"));
  const prof = p.profileDir("p1");
  mkdirSync(path.join(prof, "agent", "skills"), { recursive: true });
  writeFileSync(path.join(prof, "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.5.2", model: "internal/fake", idleTimeoutSec: 600 }));
  const manager = new SessionManager({
    nfsRoot: path.join(root, "nfs"), logRoot: path.join(root, "logs"), serverId: "t1", addr: "t1:1", maxActive: 5,
    extraPathRoots: [], localRunDir: path.join(root, "local"), adapters: { pi: piAdapter },
    cliPathFor: () => path.resolve(import.meta.dirname, "../fixtures/fake-pi.mjs"), leaseTtlMs: 3000, renewMs: 300,
  });
  const app = buildAgentServer(manager, TOKEN, { maxActive: 5 });
  try {
    await manager.start();
    const c = await post(app, "/internal/sessions/p1", {});
    assert.equal(c.statusCode, 200);
    const id = c.json().id;
    const r = await post(app, `/internal/sessions/p1/${id}/messages`, { message: "hello" });
    assert.equal(r.statusCode, 200);
    const ev = sse(r.body);
    assert.deepEqual({ ...ev.at(-1), usage: undefined, at: undefined }, { type: "done", text: "echo: hello", contextPct: 12.3, usage: undefined, at: undefined }); // done carries the context %
    assert.ok(ev.some((e) => e.type === "text"));
    // x-caller-subject becomes the usage line's subject; without it "-"
    const anon = await post(app, `/internal/sessions/p1/${id}/messages`, { message: "again" }, { "x-internal-token": TOKEN });
    assert.equal(anon.statusCode, 200);
    const bad = await post(app, `/internal/sessions/p1/${id}/messages`, { message: "x" }, { "x-internal-token": TOKEN, "x-caller-subject": "%E0%A4%A" });
    assert.equal(bad.statusCode, 400);
    await manager._usageFlush();
    const lines = readdirSync(p.usageDir).flatMap((f) => readFileSync(path.join(p.usageDir, f), "utf8").trim().split("\n").map((l) => JSON.parse(l)));
    assert.deepEqual(lines.map((l) => [l.subject, l.sessionId, l.inputTokens]), [["alice", id, 100], ["-", id, 100]]);
  } finally {
    await app.close();
    await manager.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test("x-caller-subject는 퍼센트 인코딩된 값을 풀어서 사용", async () => {
  const f = fake();
  const r = await post(build(f), "/internal/sessions/p1", {}, { "x-internal-token": TOKEN, "x-caller-subject": encodeURIComponent("홍길동") });
  assert.equal(r.statusCode, 200);
  assert.equal(f.calls.find((x) => x.m === "create")!.args[0].owner, "홍길동");
  const bad = await post(build(f), "/internal/sessions/p1", {}, { "x-internal-token": TOKEN, "x-caller-subject": "%E0%A4%A" });
  assert.equal(bad.statusCode, 400);
});

test("C1: 어댑터의 done/error 이벤트는 전달되지 않고 종료 이벤트는 하나", async () => {
  const f = fake(async (_p, _i, _m, o) => {
    o.onEvent({ type: "text", delta: "a" });
    o.onEvent({ type: "done", text: "first-invalid" });
    return { text: "final", structured: { ok: true } };
  });
  const ev = sse((await post(build(f), "/internal/sessions/p1/s1/messages", { message: "hi" })).body);
  assert.deepEqual(ev, [{ type: "text", delta: "a" }, { type: "done", text: "final", structured: { ok: true } }]);
  const g = fake(async (_p, _i, _m, o) => { o.onEvent({ type: "error", message: "raw adapter text" }); throw new ResponseFormatError("r"); });
  const e = sse((await post(build(g), "/internal/sessions/p1/s1/messages", { message: "hi" })).body);
  assert.equal(e.length, 1); // the adapter's error still opened the stream, only the real one is written
  assert.equal(e[0].status, 502);
  assert.ok(!JSON.stringify(e).includes("raw adapter text"));
});

test("I4: 시작 실패의 stderr 끝부분은 로그에만 남고 응답 본문에는 없음", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "http-i4-"));
  const p = paths(path.join(root, "nfs"), path.join(root, "logs"));
  mkdirSync(path.join(p.profileDir("p1"), "agent"), { recursive: true });
  writeFileSync(path.join(p.profileDir("p1"), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.5.2", model: "internal/fake" }));
  const manager = new SessionManager({
    nfsRoot: path.join(root, "nfs"), logRoot: path.join(root, "logs"), serverId: "t1", addr: "t1:1", maxActive: 5,
    extraPathRoots: [], localRunDir: path.join(root, "local"), adapters: { pi: piAdapter },
    cliPathFor: () => path.resolve(import.meta.dirname, "../fixtures/fake-pi.mjs"), leaseTtlMs: 3000, renewMs: 300,
  });
  const lines: string[] = [];
  const app = buildAgentServer(manager, TOKEN, { logger: { level: "info", stream: { write: (s: string) => void lines.push(s) } } });
  try {
    await manager.start();
    const id = (await post(app, "/internal/sessions/p1", { id: "x-failstart" })).json().id;
    const r = await post(app, `/internal/sessions/p1/${id}/messages`, { message: "hello" });
    assert.equal(r.statusCode, 502);
    assert.deepEqual(r.json(), { error: "agent failed to start" });
    assert.ok(!r.body.includes("bad agent dir"), r.body);
    assert.ok(lines.some((l) => l.includes("bad agent dir")), "the stderr tail is in the log");
  } finally {
    await app.close();
    await manager.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test("턴 도중 끝난 Pi의 종료 코드는 로그에만 남고 응답은 502 agent process exited", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "http-crash-"));
  const p = paths(path.join(root, "nfs"), path.join(root, "logs"));
  mkdirSync(path.join(p.profileDir("p1"), "agent"), { recursive: true });
  writeFileSync(path.join(p.profileDir("p1"), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.5.2", model: "internal/fake" }));
  const manager = new SessionManager({
    nfsRoot: path.join(root, "nfs"), logRoot: path.join(root, "logs"), serverId: "t1", addr: "t1:1", maxActive: 5,
    extraPathRoots: [], localRunDir: path.join(root, "local"), adapters: { pi: piAdapter },
    cliPathFor: () => path.resolve(import.meta.dirname, "../fixtures/fake-pi.mjs"), leaseTtlMs: 3000, renewMs: 300,
  });
  const lines: string[] = [];
  const app = buildAgentServer(manager, TOKEN, { logger: { level: "info", stream: { write: (s: string) => void lines.push(s) } } });
  try {
    await manager.start();
    const id = (await post(app, "/internal/sessions/p1", {})).json().id;
    const r = await post(app, `/internal/sessions/p1/${id}/messages`, { message: "__crash__" });
    // The stream has begun, so the 502 comes as its error event.
    assert.ok(r.body.includes("agent process exited") && r.body.includes("502") && !r.body.includes("exit code"), r.body);
    assert.ok(lines.some((l) => l.includes("exit code 1")), "the exit code is in the log");
  } finally {
    await app.close();
    await manager.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test("I5: cli.js가 없으면 502 'agent failed to start', 경로는 로그에만", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "http-i5-"));
  const p = paths(path.join(root, "nfs"), path.join(root, "logs"));
  mkdirSync(path.join(p.profileDir("p1"), "agent"), { recursive: true });
  writeFileSync(path.join(p.profileDir("p1"), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.5.2", model: "internal/fake" }));
  const missing = path.join(root, "no-such-runtime", "cli.js");
  const manager = new SessionManager({
    nfsRoot: path.join(root, "nfs"), logRoot: path.join(root, "logs"), serverId: "t1", addr: "t1:1", maxActive: 5,
    extraPathRoots: [], localRunDir: path.join(root, "local"), adapters: { pi: piAdapter }, cliPathFor: () => missing, leaseTtlMs: 3000, renewMs: 300,
  });
  const lines: string[] = [];
  const app = buildAgentServer(manager, TOKEN, { logger: { level: "info", stream: { write: (s: string) => void lines.push(s) } } });
  try {
    await manager.start();
    const id = (await post(app, "/internal/sessions/p1", {})).json().id;
    const r = await post(app, `/internal/sessions/p1/${id}/messages`, { message: "hello" });
    assert.equal(r.statusCode, 502);
    assert.deepEqual(r.json(), { error: "agent failed to start" });
    assert.ok(!r.body.includes("no-such-runtime"), r.body);
    assert.ok(lines.some((l) => l.includes("no-such-runtime")), "the detail is in the log");
  } finally {
    await app.close();
    await manager.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test("PUT …/model: 200과 meta, 본문 오류 400, 없는 세션 404", async () => {
  const f = fake();
  f.manager.setModel = async (profile: string, id: string, model: string) => {
    f.calls.push({ m: "setModel", args: [profile, id, model] });
    if (id === "gone") throw new NotFoundError(`session "${id}" not found`);
    return { ...meta, model };
  };
  const app = build(f);
  const put = (url: string, payload: any) => app.inject({ method: "PUT", url, headers: H, payload });
  const r = await put("/internal/sessions/p1/s1/model", { model: "internal/m2" });
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().model, "internal/m2");
  assert.deepEqual(f.calls.at(-1)!.args, ["p1", "s1", "internal/m2"]);
  for (const bad of [{}, { model: "" }, { model: "a/b", x: 1 }, { model: "a/" + "x".repeat(300) }]) assert.equal((await put("/internal/sessions/p1/s1/model", bad)).statusCode, 400);
  assert.equal((await put("/internal/sessions/p1/gone/model", { model: "internal/m2" })).statusCode, 404);
  assert.equal((await put("/internal/sessions/p1/..%2Fx/model", { model: "internal/m2" })).statusCode, 400);
});

test("PUT …/name: 200과 meta, 본문 오류 400, 없는 세션 404", async () => {
  const f = fake();
  (f.manager as any).rename = async (profile: string, id: string, name: string) => {
    f.calls.push({ m: "rename", args: [profile, id, name] });
    if (id === "gone") throw new NotFoundError(`session "${id}" not found`);
    return { ...meta, name };
  };
  const app = build(f);
  const put = (url: string, payload: any) => app.inject({ method: "PUT", url, headers: H, payload });
  const r = await put("/internal/sessions/p1/s1/name", { name: "새 이름" });
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().name, "새 이름");
  assert.deepEqual(f.calls.at(-1)!.args, ["p1", "s1", "새 이름"]);
  for (const bad of [{}, { name: "" }, { name: "a", x: 1 }, { name: "x".repeat(101) }]) assert.equal((await put("/internal/sessions/p1/s1/name", bad)).statusCode, 400);
  assert.equal((await put("/internal/sessions/p1/gone/name", { name: "a" })).statusCode, 404);
});

test("메시지: x-caller-subject를 send에 넘기고(없으면 '-'), done 이벤트에 contextPct(null도)", async () => {
  const f = fake(async (_p: string, _i: string, _m: string, o: any) => ({ text: "hi", usage: { inputTokens: 1, outputTokens: 1, cost: 0, contextPct: o.subject === "-" ? null : 42.5 } }));
  const app = build(f);
  const a = await post(app, "/internal/sessions/p1/s1/messages", { message: "x" }, { ...H, "x-caller-subject": encodeURIComponent("홍길동") });
  assert.deepEqual(sse(a.body).at(-1), { type: "done", text: "hi", contextPct: 42.5, usage: { input: 1, output: 1 } }); // B3: the turn's tokens ride on done
  const b = await post(app, "/internal/sessions/p1/s1/messages", { message: "x" }, { "x-internal-token": TOKEN });
  assert.deepEqual(sse(b.body).at(-1), { type: "done", text: "hi", contextPct: null, usage: { input: 1, output: 1 } });
  assert.deepEqual(f.calls.filter((c) => c.m === "send").map((c) => c.args[3].subject), ["홍길동", "-"]);
});

test("추가 경로: 생성 본문 검사와 조회 경로", async () => {
  const f = fake();
  const app = build(f);
  const url = "/internal/sessions/p1";
  assert.equal((await post(app, url, { extraPaths: [{ path: "/a", write: true }] })).statusCode, 200);
  assert.deepEqual(f.calls.find((c) => c.m === "create")!.args[0].extraPaths, [{ path: "/a", write: true }]);
  for (const bad of [Array(9).fill({ path: "/a" }), [{ path: "" }], [{ path: "/a", x: 1 }], [{ write: true }]]) {
    assert.equal((await post(app, url, { extraPaths: bad })).statusCode, 400);
  }
  const r = await app.inject({ method: "GET", url: "/internal/extra-paths/p1", headers: H });
  assert.deepEqual(r.json(), { roots: ["/r"], sessionPaths: true, container: false, workspace: false });
  assert.equal((await app.inject({ method: "GET", url: "/internal/extra-paths/..%2Fx", headers: H })).statusCode, 400);
});

test("workspace: 생성 본문의 workspace는 create에 닿고, 문자열이 아니면 400", async () => {
  const f = fake();
  const app = build(f);
  const url = "/internal/sessions/p1";
  assert.equal((await post(app, url, { workspace: "/w/a" })).statusCode, 200);
  assert.equal(f.calls.find((c) => c.m === "create")!.args[0].workspace, "/w/a");
  for (const bad of [{}, "", "x".repeat(1025)]) assert.equal((await post(app, url, { workspace: bad })).statusCode, 400);
});

test("세션 묶음: 만들기는 group을 넘기고, PUT …/group은 문자열이나 null만 받아 넘김", async () => {
  const f = fake();
  f.manager.setGroup = async (profile: string, id: string, group: string | null) => {
    f.calls.push({ m: "setGroup", args: [profile, id, group] });
    if (id === "gone") throw new NotFoundError(`session "${id}" not found`);
    return { ...meta, ...(group ? { group } : {}) };
  };
  const app = build(f);
  assert.equal((await post(app, "/internal/sessions/p1", { group: "g1" })).statusCode, 200);
  assert.deepEqual(f.calls.find((x) => x.m === "create")!.args[0], { profile: "p1", group: "g1", owner: "alice" });
  const put = (url: string, payload: any) => app.inject({ method: "PUT", url, headers: H, payload });
  const r = await put("/internal/sessions/p1/s1/group", { group: "g1" });
  assert.deepEqual([r.statusCode, r.json().group], [200, "g1"]);
  assert.equal((await put("/internal/sessions/p1/s1/group", { group: null })).statusCode, 200);
  assert.deepEqual(f.calls.filter((x) => x.m === "setGroup").map((x) => x.args), [["p1", "s1", "g1"], ["p1", "s1", null]]);
  for (const bad of [{}, { group: "" }, { group: "g", x: 1 }, { group: "x".repeat(201) }]) assert.equal((await put("/internal/sessions/p1/s1/group", bad)).statusCode, 400);
  assert.equal((await put("/internal/sessions/p1/gone/group", { group: null })).statusCode, 404);
});

test("x-subscription: handed to the relay once the session is owned, never on other routes, never in the log", async () => {
  const value = Buffer.from(JSON.stringify({ anthropic: { rev: 3, access: "sk-ant-oat01-LEAKCHECK", expires: 1 } })).toString("base64");
  const got: string[] = [];
  const relay = { accept: (v: string) => void got.push(v) };
  let logged = "";
  const stream = { write: (s: string) => void (logged += s) };
  // The send double plays the manager: it reports ownership, then answers.
  const f = fake(async (_p, _i, _m, opts) => { opts.onOwned?.(); return { text: "hi" }; });
  const app = build(f, { relay, logger: { level: "info", stream } });
  const h = { ...H, "x-subscription": value };
  assert.equal((await post(app, "/internal/sessions/p1/s1/messages", { message: "hi" }, h)).statusCode, 200);
  assert.deepEqual(got, [value]);
  await app.inject({ method: "GET", url: "/internal/sessions/p1/s1/history", headers: h });
  await app.inject({ method: "PUT", url: "/internal/sessions/p1/s1/model", headers: h, payload: { model: "a/b" } });
  assert.equal(got.length, 1);
  assert.equal(logged.includes(value) || logged.includes("LEAKCHECK"), false);
  assert.equal((await post(app, "/internal/sessions/p1/s1/messages", { message: "hi" })).statusCode, 200); // no header: as before
  assert.equal(got.length, 1);
  // Another server owns the session: the manager throws before onOwned, so the hand-off is not taken.
  const g = fake(async () => { throw new NotOwnerError("other:1"); });
  const app2 = build(g, { relay });
  assert.equal((await post(app2, "/internal/sessions/p1/s1/messages", { message: "hi" }, h)).statusCode, 409);
  assert.equal(got.length, 1);
});

test("x-profile-env: taken on message and history once owned (absent: an empty set), ignored when bad, never elsewhere, never in the log", async () => {
  const value = encodeSecrets({ GH_TOKEN: "ghp-LEAKCHECK-made-up" })!;
  let logged = "";
  const f = fake(async (_p, _i, _m, opts) => { opts.onOwned?.(); return { text: "hi" }; });
  f.manager.history = async (_p: string, _i: string, _n: boolean, _l: boolean, onOwned?: () => void) => { onOwned?.(); return []; };
  const app = build(f, { logger: { level: "trace", stream: { write: (s: string) => void (logged += s) } } });
  const taken = () => f.calls.filter((c) => c.m === "setProfileSecrets").map((c) => c.args);
  const h = { ...H, [SECRETS_HEADER]: value };
  assert.equal((await post(app, "/internal/sessions/p1/s1/messages", { message: "hi" }, h)).statusCode, 200);
  assert.equal((await app.inject({ method: "GET", url: "/internal/sessions/p1/s1/messages", headers: h })).statusCode, 200);
  assert.deepEqual(taken(), [["p1", { GH_TOKEN: "ghp-LEAKCHECK-made-up" }, undefined], ["p1", { GH_TOKEN: "ghp-LEAKCHECK-made-up" }, undefined]]); // no revision: an older gateway
  await app.inject({ method: "PUT", url: "/internal/sessions/p1/s1/model", headers: h, payload: { model: "a/b" } });
  await app.inject({ method: "GET", url: "/internal/sessions/p1/s1", headers: h });
  assert.equal(taken().length, 2); // other routes never take it
  assert.equal((await post(app, "/internal/sessions/p1/s1/messages", { message: "hi" })).statusCode, 200);
  assert.deepEqual(taken()[2], ["p1", {}, undefined]); // no header: the profile has none now
  assert.equal((await post(app, "/internal/sessions/p1/s1/messages", { message: "hi" }, { ...h, [SECRETS_REV_HEADER]: "1765000000000" })).statusCode, 200);
  assert.deepEqual(taken()[3], ["p1", { GH_TOKEN: "ghp-LEAKCHECK-made-up" }, 1765000000000]); // the revision goes to the manager, which drops an older one
  for (const bad of ["%%%", encodeSecrets({ PATH: "x" } as any) ?? "x", Buffer.from('{"A":"a\\nb"}').toString("base64")]) {
    assert.equal((await post(app, "/internal/sessions/p1/s1/messages", { message: "hi" }, { ...H, [SECRETS_HEADER]: bad })).statusCode, 200); // the message still runs
  }
  for (const rev of ["0", "-1", "1e3", "1".repeat(16)]) await post(app, "/internal/sessions/p1/s1/messages", { message: "hi" }, { ...h, [SECRETS_REV_HEADER]: rev }); // not a revision: nothing taken
  assert.equal(taken().length, 4);
  assert.ok(logged.includes("profile secrets hand-off ignored"));
  assert.ok(!logged.includes("LEAKCHECK") && !logged.includes(value));
  // Another server owns the session: nothing is taken.
  const g = fake(async () => { throw new NotOwnerError("other:1"); });
  assert.equal((await post(build(g), "/internal/sessions/p1/s1/messages", { message: "hi" }, h)).statusCode, 409);
  assert.deepEqual(g.calls.filter((c) => c.m === "setProfileSecrets"), []);
});

test("GET .../tasks는 맡긴 일 목록을 돌려주고, /internal/health는 ALLOW_ORCHESTRATION일 때만 orchestration을 알린다", async () => {
  const f = fake();
  const t = [{ id: "t1", title: "a", session: "c1", state: "running", createdAt: "x", startedAt: "x", now: "tool: bash" }];
  f.manager.tasks = async (profile: string, id: string) => { f.calls.push({ m: "tasks", args: [profile, id] }); return t; };
  const app = build(f);
  const r = await app.inject({ method: "GET", url: "/internal/sessions/p1/s1/tasks", headers: H });
  assert.deepEqual([r.statusCode, r.json()], [200, { tasks: t }]);
  assert.deepEqual(f.calls.at(-1), { m: "tasks", args: ["p1", "s1"] });
  assert.equal((await app.inject({ method: "GET", url: "/internal/sessions/p1/..%2Fx/tasks", headers: H })).statusCode, 400);
  assert.deepEqual((await app.inject({ method: "GET", url: "/internal/health", headers: H })).json(), { active: 3, max: 50 });
  const on = build(f, { orchestration: true });
  assert.deepEqual((await on.inject({ method: "GET", url: "/internal/health", headers: H })).json(), { active: 3, max: 50, orchestration: true });
});

test("GET …/stream: 턴이 없으면 204, 있으면 쌓인 사건을 먼저 보내고 이어서 보내다 end에서 닫고, 기다리는 동안 ping", async () => {
  const f = fake();
  const app = build(f, { pingMs: 20 });
  const none = await app.inject({ method: "GET", url: "/internal/sessions/p1/s1/stream", headers: H });
  assert.deepEqual([none.statusCode, none.body], [204, ""]);
  assert.equal((await app.inject({ method: "GET", url: "/internal/sessions/p1/..%2Fx/stream", headers: H })).statusCode, 400);
  let sub!: (e: any) => void, offs = 0;
  f.manager.attach = (profile: string, id: string, s: (e: any) => void) => {
    f.calls.push({ m: "attach", args: [profile, id] });
    s({ type: "gap" });
    s({ type: "text", delta: "ab" });
    sub = s;
    return () => { offs++; };
  };
  const r = app.inject({ method: "GET", url: "/internal/sessions/p1/s1/stream", headers: H });
  await sleep(60);
  sub({ type: "tool_end", name: "bash", ok: false, error: "boom" });
  sub({ type: "end" });
  const res = await r;
  assert.equal(res.statusCode, 200);
  assert.match(String(res.headers["content-type"]), /^text\/event-stream/);
  assert.deepEqual(sse(res.body), [{ type: "gap" }, { type: "text", delta: "ab" }, { type: "tool_end", name: "bash", ok: false, error: "boom" }, { type: "end" }]);
  assert.match(res.body, /: ping\n\n/);
  assert.deepEqual(f.calls.find((x) => x.m === "attach")!.args, ["p1", "s1"]);
  assert.equal(offs, 1); // the closed response unsubscribes too (no-op once ended)
});

test("GET …/stream: 클라이언트가 끊으면 구독만 끊는다", async () => {
  const f = fake();
  let offs = 0;
  f.manager.attach = (_p: string, _i: string, s: (e: any) => void) => { s({ type: "text", delta: "a" }); return () => { offs++; }; };
  const app = build(f);
  await app.listen({ port: 0, host: "127.0.0.1" });
  try {
    const port = (app.server.address() as { port: number }).port;
    const first = await new Promise<string>((res, rej) => {
      const q = http.get({ host: "127.0.0.1", port, path: "/internal/sessions/p1/s1/stream", headers: H }, (m) => {
        m.setEncoding("utf8").once("data", (c: string) => { res(c); q.destroy(); });
      });
      q.on("error", () => {});
      setTimeout(() => rej(new Error("no data")), 5000);
    });
    assert.match(first, /"delta":"a"/);
    for (let i = 0; i < 100 && offs === 0; i++) await sleep(10);
    assert.equal(offs, 1);
  } finally { await app.close(); }
});

test("GET …/stream: 처리기에 닿기 전에 연결이 닫혔으면 바로 구독을 끊는다", async () => {
  const f = fake();
  let offs = 0, attached = 0;
  f.manager.attach = () => { attached++; return () => { offs++; }; };
  const app = build(f);
  // The client is gone before the route runs: its "close" already fired, so a listener added in the route never hears it.
  app.addHook("preHandler", async (req, reply) => {
    if (!req.url.endsWith("/stream")) return;
    const closed = new Promise((r) => reply.raw.once("close", r));
    req.raw.socket.destroy();
    await closed;
  });
  await app.listen({ port: 0, host: "127.0.0.1" });
  try {
    const port = (app.server.address() as { port: number }).port;
    const q = http.get({ host: "127.0.0.1", port, path: "/internal/sessions/p1/s1/stream", headers: H });
    q.on("error", () => {});
    for (let i = 0; i < 200 && attached === 0; i++) await sleep(10);
    assert.equal(attached, 1);
    assert.equal(offs, 1);
  } finally { await app.close(); }
});

test("GET …/stream: 읽지 않는 클라이언트는 보내지 못한 것이 4 MiB를 넘으면 끊고(구독 해제), 다른 클라이언트는 끝까지 받는다", async () => {
  const f = fake();
  const subs = new Set<(e: any) => void>();
  let offs = 0;
  f.manager.attach = (_p: string, _i: string, s: (e: any) => void) => { subs.add(s); return () => { if (subs.delete(s)) offs++; }; };
  const app = build(f);
  await app.listen({ port: 0, host: "127.0.0.1" });
  let slow: net.Socket | undefined;
  try {
    const port = (app.server.address() as { port: number }).port;
    // A reader that never reads: a raw socket, paused.
    slow = net.connect(port, "127.0.0.1");
    slow.on("error", () => {});
    slow.write(`GET /internal/sessions/p1/s1/stream HTTP/1.1\r\nhost: x\r\n${Object.entries(H).map(([k, v]) => `${k}: ${v}\r\n`).join("")}\r\n`);
    slow.pause();
    let text = "", ended = false;
    http.get({ host: "127.0.0.1", port, path: "/internal/sessions/p1/s1/stream", headers: H }, (m) => {
      m.setEncoding("utf8").on("data", (c: string) => (text += c)).on("end", () => (ended = true));
    }).on("error", () => {});
    for (let i = 0; i < 200 && subs.size < 2; i++) await sleep(10);
    assert.equal(subs.size, 2);
    const chunk = { type: "text", delta: "x".repeat(256 * 1024) };
    let sent = 0;
    for (; offs === 0 && sent < 256; sent++) { for (const s of [...subs]) s(chunk); await new Promise((r) => setImmediate(r)); }
    assert.equal(offs, 1, `still subscribed after ${sent} chunks`); // dropped long before 64 MiB
    assert.equal(subs.size, 1);
    for (const s of [...subs]) s({ type: "end" });
    for (let i = 0; i < 500 && !ended; i++) await sleep(10);
    assert.equal(ended, true);
    assert.deepEqual(sse(text).at(-1), { type: "end" });
    assert.equal(sse(text).length, sent + 1); // the reading client missed nothing
  } finally { slow?.destroy(); app.server.closeAllConnections(); await app.close(); }
});

test("확인 카드: ?cards=1만 send의 cards가 되고, 본문의 cards는 400", async () => {
  const f = fake();
  const app = build(f);
  assert.equal((await post(app, "/internal/sessions/p1/s1/messages?cards=1", { message: "a" })).statusCode, 200);
  assert.equal((await post(app, "/internal/sessions/p1/s1/messages?cards=0", { message: "b" })).statusCode, 200);
  assert.equal((await post(app, "/internal/sessions/p1/s1/messages", { message: "c" })).statusCode, 200);
  assert.deepEqual(f.calls.filter((x) => x.m === "send").map((x) => x.args[3].cards), [true, undefined, undefined]);
  assert.equal((await post(app, "/internal/sessions/p1/s1/messages", { message: "d", cards: true })).statusCode, 400);
});

test("확인 카드: 상태는 기다리는 카드가 있을 때만 card를 싣는다", async () => {
  const f = fake();
  const app = build(f);
  const get = async () => (await app.inject({ method: "GET", url: "/internal/sessions/p1/s1", headers: H })).json();
  assert.equal("card" in (await get()), false);
  const card = { type: "card", id: "c1", state: "open", kind: "approval", expiresAt: "t", title: "x", rows: [] };
  f.manager.running = () => true;
  f.manager.pendingCard = (p: string, i: string) => (p === "p1" && i === "s1" ? card : undefined);
  assert.deepEqual(await get(), { ...meta, running: true, card });
  // The turn ends (its card gone, running false) while the metadata is read: the answer is the state after, never the card of one turn beside the running of the next
  f.manager.get = async () => { f.manager.running = () => false; f.manager.pendingCard = () => undefined; return meta; };
  assert.deepEqual(await get(), { ...meta, running: false });
});

test("확인 카드: POST /card는 본문을 넘기고 204, 스키마 밖은 400, 관리자의 오류는 그 상태와 글", async () => {
  const f = fake();
  const app = build(f);
  const url = "/internal/sessions/p1/s1/card";
  const body = { id: "c1", answers: [{ picked: [0, 4], text: "x" }] };
  assert.equal((await post(app, url, body)).statusCode, 204);
  assert.equal((await post(app, url, { id: "c1", approve: false, reason: "r" })).statusCode, 204);
  assert.deepEqual(f.calls.filter((x) => x.m === "answerCard").map((x) => x.args), [["p1", "s1", body], ["p1", "s1", { id: "c1", approve: false, reason: "r" }]]);
  for (const bad of [{}, { id: "" }, { id: "c1", x: 1 }, { id: "c1", answers: [] }, { id: "c1", answers: Array(5).fill({ picked: [0] }) }, { id: "c1", answers: [{ picked: [5] }] },
    { id: "c1", answers: [{ picked: [0, 1, 2, 3, 4, 0] }] }, { id: "c1", answers: [{ picked: [0], y: 1 }] }, { id: "c1", answers: [{ text: "x".repeat(1001) }] }, { id: "c1", reason: "x".repeat(501) }, { id: "c1", approve: "yes" },
    // what Fastify's default coercion would accept as the right type
    { id: "c1", approve: 1 }, { id: "c1", approve: "true" }, { id: "c1", approve: [true] }, { id: "c1", approve: null }, { id: 5, approve: true }, { id: "c1", approve: false, reason: 1 },
    { id: "c1", answers: [{ picked: ["1"] }] }, { id: "c1", answers: [{ picked: 1 }] }, { id: "c1", answers: [{ text: true }] }, { id: "c1", answers: { picked: [0] } }]) {
    assert.equal((await post(app, url, bad)).statusCode, 400, JSON.stringify(bad));
  }
  assert.equal(f.calls.filter((x) => x.m === "answerCard").length, 2);
  for (const [code, msg] of [[404, "card not found"], [409, "card already answered"], [410, "card expired"], [400, "answer does not match the card"]] as const) {
    f.manager.answerCard = () => { throw Object.assign(new Error(msg), { statusCode: code }); };
    const r = await post(app, url, { id: "c1", approve: true });
    assert.deepEqual([r.statusCode, r.json()], [code, { error: msg }]);
  }
  assert.equal((await post(app, "/internal/sessions/p1/%2e%2e/card", { id: "c1", approve: true })).statusCode >= 400, true);
});
