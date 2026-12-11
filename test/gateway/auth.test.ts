import assert from "node:assert/strict";
import http from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { createAudit, readAudit } from "../../src/gateway/audit.ts";
import { buildGateway } from "../../src/gateway/http.ts";
import type { GatewayConfig } from "../../src/gateway/http.ts";
import { KeyStore } from "../../src/gateway/keys.ts";
import { signSession } from "../../src/gateway/session-cookie.ts";
import { UserStore } from "../../src/gateway/users.ts";
import { paths } from "../../src/shared/paths.ts";

const SECRET = "x".repeat(40), ORIGIN = "https://chat.example.com";
const dirs: string[] = [], closers: (() => Promise<unknown>)[] = [];
after(async () => { for (const c of closers) await c().catch(() => {}); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

type Res = { status: number; headers: http.IncomingHttpHeaders; json: any };
function base(adminSubjects: string[] = []) {
  const root = mkdtempSync(path.join(tmpdir(), "auth-test-"));
  dirs.push(root);
  const nfsRoot = path.join(root, "nfs"), logRoot = path.join(root, "logs");
  const p = paths(nfsRoot, logRoot);
  mkdirSync(path.join(p.profileDir("p1"), "agent"), { recursive: true });
  writeFileSync(path.join(p.profileDir("p1"), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1", model: "internal/fake" }));
  return { nfsRoot, logRoot, keys: new KeyStore(path.join(p.authDir, "keys.json")), users: new UserStore(path.join(p.authDir, "users.json"), adminSubjects) };
}
// shared: reuse another env's stores to model a second gateway instance
async function mk(login: Partial<NonNullable<GatewayConfig["login"]>> | null = {}, shared?: ReturnType<typeof base>) {
  const b = shared ?? base();
  const lines: any[] = [];
  const dir = paths(b.nfsRoot, b.logRoot).auditDir, audit = createAudit(dir, "gw");
  const auditLines = async () => { await audit.flush(); return (await readAudit(dir, { from: "2000-01-01", to: "2999-12-31", limit: 1000 })).entries.reverse(); };
  const gw = buildGateway({ _audit: audit, nfsRoot: b.nfsRoot, logRoot: b.logRoot, internalToken: "t", keys: b.keys, users: b.users, ...(login ? { login: { secret: SECRET, publicUrl: ORIGIN, ttlMs: 3_600_000, secure: true, keyLogin: true, ...login } } : {}) });
  (gw.log as any).info = (o: any) => lines.push(o);
  await gw.listen({ port: 0, host: "127.0.0.1" });
  closers.push(() => gw.close());
  const port = (gw.server.address() as net.AddressInfo).port;
  const call = (method: string, url: string, headers: Record<string, string> = {}, body?: unknown) => new Promise<Res>((res, rej) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const r = http.request({ host: "127.0.0.1", port, method, path: url, headers: { ...headers, ...(data ? { "content-type": "application/json", "content-length": String(Buffer.byteLength(data)) } : {}) } }, (m) => {
      let text = "";
      m.setEncoding("utf8").on("data", (c) => (text += c)).on("end", () => { let json: any; try { json = JSON.parse(text); } catch {} res({ status: m.statusCode!, headers: m.headers, json }); });
    });
    r.on("error", rej); r.end(data);
  });
  return { ...b, call, lines, gw, auditLines, auditDir: dir };
}
const O = { origin: ORIGIN };
const cookieOf = (r: Res) => String(r.headers["set-cookie"]).split(";")[0];
async function login(e: Awaited<ReturnType<typeof mk>>, subject = "alice") {
  const key = (await e.keys.issue({ subject, profiles: ["p1"] })).key;
  await e.users.put(subject, { profiles: ["p1"], chat: true }); // key login grants nothing; an admin grants web permissions
  const r = await e.call("POST", "/auth/key-login", O, { key });
  return { r, key, cookie: cookieOf(r) };
}

test("PUBLIC_URL에 주소 여러 개: 적힌 주소는 모두 통과, 그 밖은 403", async () => {
  const e = await mk({ publicUrl: `${ORIGIN}, https://chat2.example.com:8443/` });
  const key = (await e.keys.issue({ subject: "alice", profiles: ["p1"] })).key;
  for (const origin of [ORIGIN, "https://chat2.example.com:8443"]) assert.equal((await e.call("POST", "/auth/key-login", { origin }, { key })).status, 204, origin);
  for (const origin of ["https://chat2.example.com", "https://evil.example"]) assert.equal((await e.call("POST", "/auth/key-login", { origin }, { key })).status, 403, origin);
  assert.equal((await e.call("POST", "/auth/key-login", {}, { key })).status, 403); // Origin 없음
});

test("키 로그인 → 쿠키로 /v1/profiles", async () => {
  const e = await mk();
  const { r, cookie } = await login(e);
  assert.equal(r.status, 204);
  const sc = String(r.headers["set-cookie"]);
  for (const a of ["HttpOnly", "SameSite=Lax", "Path=/", "Max-Age=3600", "Secure"]) assert.ok(sc.includes(a), sc);
  const g = await e.call("GET", "/v1/profiles", { cookie });
  assert.equal(g.status, 200); assert.equal(g.json[0].name, "p1");
});

test("secure=false면 Secure 없음", async () => {
  const e = await mk({ secure: false });
  assert.ok(!String((await login(e)).r.headers["set-cookie"]).includes("Secure"));
});

test("키 로그인은 키 권한을 쓰지 않음: 처음 로그인하면 권한 없이 등록, 이후 권한은 users.json이 정함", async () => {
  const e = await mk();
  const key = (await e.keys.issue({ subject: "dave", profiles: ["p1"], admin: true })).key;
  const r = await e.call("POST", "/auth/key-login", O, { key });
  assert.equal(r.status, 204);
  const cookie = cookieOf(r);
  assert.deepEqual((await e.call("GET", "/auth/me", { cookie })).json, { subject: "dave", admin: false, profiles: [], chat: false, hasPassword: false });
  assert.equal((await e.call("GET", "/v1/sessions?profile=p1", { cookie })).status, 403);
  await e.users.put("dave", { profiles: ["p1"], chat: true });
  assert.notEqual((await e.call("GET", "/v1/sessions?profile=p1", { cookie })).status, 403);
});

test("관리자가 삭제한 사용자는 관리자 키로 다시 로그인해도 권한 없이 등록", async () => {
  const e = await mk();
  const key = (await e.keys.issue({ subject: "bob", profiles: ["p1"], admin: true })).key;
  await e.users.put("bob", { admin: true, profiles: ["p1"] });
  await e.users.remove("bob");
  const r = await e.call("POST", "/auth/key-login", O, { key });
  assert.equal(r.status, 204);
  const me = await e.call("GET", "/auth/me", { cookie: cookieOf(r) });
  assert.deepEqual([me.json.admin, me.json.profiles], [false, []]);
});

test("disabled 사용자의 Bearer는 401, 기록 없는 Bearer는 키 권한 그대로", async () => {
  const e = await mk();
  const key = (await e.keys.issue({ subject: "erin", profiles: ["p1"] })).key;
  assert.equal((await e.call("GET", "/v1/profiles", { authorization: `Bearer ${key}` })).status, 200);
  await e.users.put("erin", { disabled: true });
  assert.equal((await e.call("GET", "/v1/profiles", { authorization: `Bearer ${key}` })).status, 401);
  assert.equal((await e.call("GET", "/auth/me", { authorization: `Bearer ${key}` })).status, 401);
  await e.users.put("erin", { disabled: false });
  const ok = await e.call("GET", "/v1/profiles", { authorization: `Bearer ${key}` });
  assert.equal(ok.status, 200);
  assert.equal(ok.json[0].name, "p1"); // the key's own profiles, not the record's (empty)
});

test("ADMIN_SUBJECTS는 disabled 기록이 있어도 Bearer가 동작", async () => {
  const e = await mk({}, base(["root"]));
  const key = (await e.keys.issue({ subject: "root", profiles: ["p1"] })).key;
  await e.users.put("root", { disabled: true });
  assert.equal((await e.call("GET", "/v1/profiles", { authorization: `Bearer ${key}` })).status, 200);
});

test("disabled·삭제된 사용자, 변조·만료 쿠키 401", async () => {
  const e = await mk();
  const a = await login(e, "alice"), b = await login(e, "bob");
  await e.users.put("alice", { disabled: true });
  await e.users.remove("bob");
  assert.equal((await e.call("GET", "/v1/profiles", { cookie: a.cookie })).status, 401);
  assert.equal((await e.call("GET", "/v1/profiles", { cookie: b.cookie })).status, 401);
  const c = await login(e, "carol");
  assert.equal((await e.call("GET", "/v1/profiles", { cookie: c.cookie.slice(0, -2) + "AA" })).status, 401);
  const expired = `agent_session=${signSession(SECRET, "carol", Date.now() - 10_000, 1000)}`;
  assert.equal((await e.call("GET", "/v1/profiles", { cookie: expired })).status, 401);
});

test("disabled 사용자의 키 로그인은 403, 쿠키 없음", async () => {
  const e = await mk();
  const { key } = await login(e);
  await e.users.put("alice", { disabled: true });
  const r = await e.call("POST", "/auth/key-login", O, { key });
  assert.equal(r.status, 403);
  assert.equal(r.headers["set-cookie"], undefined);
});

test("Bearer가 있으면 쿠키 무시", async () => {
  const e = await mk();
  const { cookie } = await login(e);
  assert.equal((await e.call("GET", "/v1/profiles", { cookie, authorization: "Bearer wrong" })).status, 401);
});

test("쿠키 POST의 Origin이 다르거나 없으면 403", async () => {
  const e = await mk();
  const { cookie, key } = await login(e);
  // no agent servers: create -> 503, unknown session -> 404
  const reqs: [string, string, unknown, number][] = [["POST", "/v1/sessions", { profile: "p1" }, 503], ["POST", "/v1/sessions/p1/abc/messages", { message: "x" }, 404], ["DELETE", "/v1/sessions/p1/abc", undefined, 404],
    ["POST", "/v1/sessions/p1/abc/card", { id: "c1", approve: true }, 404]]; // a card answer is a cookie POST like the others
  for (const [m, u, b, want] of reqs) {
    assert.equal((await e.call(m, u, { cookie }, b)).status, 403, `${m} ${u} no origin`);
    assert.equal((await e.call(m, u, { cookie, origin: "https://evil.example" }, b)).status, 403, `${m} ${u} bad origin`);
    const ok = await e.call(m, u, { cookie, ...O }, b);
    assert.equal(ok.status, want, `${m} ${u} same origin`);
    const bearer = await e.call(m, u, { authorization: `Bearer ${key}` }, b);
    assert.equal(bearer.status, want, `${m} ${u} bearer`);
  }
});

test("다른 관문 인스턴스(같은 비밀값)에서도 쿠키 유효", async () => {
  const e = await mk();
  const { cookie } = await login(e);
  const e2 = await mk({}, e);
  assert.equal((await e2.call("GET", "/v1/profiles", { cookie })).status, 200);
});

test("KEY_LOGIN=false면 /auth/key-login 404", async () => {
  const e = await mk({ keyLogin: false });
  assert.equal((await e.call("POST", "/auth/key-login", O, { key: "k" })).status, 404);
});

test("login 설정이 없으면 /auth/* 404, Bearer는 동작", async () => {
  const e = await mk(null);
  const key = (await e.keys.issue({ subject: "alice", profiles: ["p1"] })).key;
  assert.equal((await e.call("POST", "/auth/key-login", O, { key })).status, 404);
  assert.equal((await e.call("GET", "/auth/me")).status, 404);
  assert.equal((await e.call("GET", "/v1/profiles", { authorization: `Bearer ${key}` })).status, 200);
  assert.equal((await e.call("GET", "/v1/profiles", { cookie: "agent_session=x" })).status, 401);
});

test("key-login: 잘못된 키 401, Origin 불일치 403, 이상한 본문 400", async () => {
  const e = await mk();
  assert.equal((await e.call("POST", "/auth/key-login", O, { key: "ak_bad" })).status, 401);
  const key = (await e.keys.issue({ subject: "alice", profiles: ["p1"] })).key;
  assert.equal((await e.call("POST", "/auth/key-login", {}, { key })).status, 403);
  assert.equal((await e.call("POST", "/auth/key-login", O, { key, extra: 1 })).status, 400);
});

test("/auth/me, logout", async () => {
  const e = await mk();
  const { cookie, key } = await login(e);
  const me = await e.call("GET", "/auth/me", { cookie });
  assert.equal(me.status, 200);
  assert.deepEqual(me.json, { subject: "alice", admin: false, profiles: ["p1"], chat: true, hasPassword: false });
  assert.equal((await e.call("GET", "/auth/me", { authorization: `Bearer ${key}` })).status, 200);
  assert.equal((await e.call("GET", "/auth/me")).status, 401);
  assert.equal((await e.call("POST", "/auth/logout", {})).status, 403);
  const out = await e.call("POST", "/auth/logout", O);
  assert.equal(out.status, 204);
  assert.ok(String(out.headers["set-cookie"]).includes("Max-Age=0"));
});

test("감사 로그에 쿠키 값·키 원문이 없음", async () => {
  const e = await mk();
  const { cookie, key } = await login(e);
  await e.call("GET", "/v1/profiles", { cookie });
  await e.call("GET", "/auth/me", { authorization: `Bearer ${key}` });
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(e.lines.length >= 3);
  const all = JSON.stringify(e.lines);
  assert.ok(!all.includes(cookie.split("=")[1]) && !all.includes(key));
});

test("감사 로그: key-login·logout에 subject, 관리자 변경에 대상", async () => {
  const e = await mk({}, base(["root"]));
  const { cookie } = await login(e, "alice");
  await e.call("POST", "/auth/logout", { ...O, cookie });
  await e.call("POST", "/auth/key-login", O, { key: "ak_bad" });
  const admin = (await e.keys.issue({ subject: "root", profiles: [], admin: true })).key;
  const H = { authorization: `Bearer ${admin}` };
  await e.call("PUT", "/v1/admin/users/bob", H, { profiles: ["p1"] });
  await e.call("DELETE", "/v1/admin/users/bob", H);
  await e.call("GET", "/v1/admin/profiles/p1", H);
  const k = await e.call("POST", "/v1/admin/keys", H, { subject: "carol", profiles: [] });
  await e.call("DELETE", `/v1/admin/keys/${k.json.id}`, H);
  await e.call("DELETE", "/v1/admin/keys/ak_secret_raw_value", H);
  await new Promise((r) => setTimeout(r, 50));
  const line = (method: string, route: string) => e.lines.filter((l) => l.method === method && l.route === route);
  assert.deepEqual(line("POST", "/auth/key-login").map((l) => [l.subject, l.status]), [["alice", 204], ["-", 401]]);
  assert.equal(line("POST", "/auth/logout")[0].subject, "alice");
  assert.deepEqual(line("PUT", "/v1/admin/users/:subject").map((l) => [l.subject, l.target]), [["root", "bob"]]);
  assert.equal(line("DELETE", "/v1/admin/users/:subject")[0].target, "bob");
  assert.equal(line("GET", "/v1/admin/profiles/:name")[0].target, "p1");
  assert.equal(line("POST", "/v1/admin/keys")[0].target, "carol");
  assert.deepEqual(line("DELETE", "/v1/admin/keys/:id").map((l) => [l.target, l.status]), [[k.json.id, 204], [undefined, 404]]);
  assert.ok(!JSON.stringify(e.lines).includes("ak_secret_raw_value"));
});

test("쿠키만 있는 /mcp 요청은 401, Bearer면 통과", async () => {
  const e = await mk();
  const { key, cookie } = await login(e);
  const INIT = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } };
  assert.equal((await e.call("POST", "/mcp", { cookie, ...O, accept: "application/json, text/event-stream" }, INIT)).status, 401);
  assert.equal((await e.call("POST", "/mcp", { authorization: "Bearer " + key, accept: "application/json, text/event-stream" }, INIT)).status, 200);
});

test("비밀번호 로그인: 맞으면 쿠키, 틀리면 401, Origin 불일치 403, disabled 403", async () => {
  const e = await mk();
  await e.users.put("pw1", { profiles: ["p1"], chat: true });
  await e.users.setPassword("pw1", "secret1");
  assert.equal((await e.call("POST", "/auth/password-login", O, { id: "pw1", password: "bad" })).status, 401);
  assert.equal((await e.call("POST", "/auth/password-login", O, { id: "nobody", password: "secret1" })).status, 401);
  assert.equal((await e.call("POST", "/auth/password-login", {}, { id: "pw1", password: "secret1" })).status, 403);
  const r = await e.call("POST", "/auth/password-login", O, { id: "pw1", password: "secret1" });
  assert.equal(r.status, 204);
  assert.equal((await e.call("GET", "/v1/profiles", { cookie: cookieOf(r) })).status, 200);
  await e.users.put("pw1", { disabled: true });
  assert.equal((await e.call("POST", "/auth/password-login", O, { id: "pw1", password: "secret1" })).status, 403);
});

test("기본 관리자 admin/pass00으로 로그인해 관리 화면 사용, 비밀번호 변경", async () => {
  const e = await mk();
  await e.users.ensureDefaultAdmin();
  const r = await e.call("POST", "/auth/password-login", O, { id: "admin", password: "pass00" });
  assert.equal(r.status, 204);
  const cookie = cookieOf(r);
  assert.equal((await e.call("GET", "/auth/me", { cookie })).json.admin, true);
  assert.equal((await e.call("PUT", "/v1/admin/users/admin/password", { cookie, ...O }, { password: "abc" })).status, 400); // too short
  assert.equal((await e.call("PUT", "/v1/admin/users/admin/password", { cookie, ...O }, { password: "newpass1" })).status, 204);
  assert.equal((await e.call("POST", "/auth/password-login", O, { id: "admin", password: "pass00" })).status, 401);
  const users = (await e.call("GET", "/v1/admin/users", { cookie })).json;
  assert.equal(users[0].hasPassword, true);
  assert.equal(JSON.stringify(users).includes("scrypt"), false);
});

test("chat 꺼진 쿠키 사용자는 /v1 403, 켜면 통과, Bearer는 영향 없음", async () => {
  const e = await mk();
  const { key, cookie } = await login(e, "frank");
  await e.users.put("frank", { chat: false });
  const me = await e.call("GET", "/auth/me", { cookie });
  assert.equal(me.json.chat, false);
  assert.equal((await e.call("GET", "/v1/profiles", { cookie })).status, 403);
  assert.equal((await e.call("GET", "/v1/profiles", { authorization: `Bearer ${key}` })).status, 200);
  await e.users.put("frank", { chat: true });
  assert.equal((await e.call("GET", "/v1/profiles", { cookie })).status, 200);
});

test("관리자는 저장된 키를 다시 볼 수 있고 일반 사용자는 403", async () => {
  const b = base(["root"]);
  const keys = new KeyStore(path.join(paths(b.nfsRoot, b.logRoot).authDir, "keys.json"), SECRET);
  const e = await mk({}, { ...b, keys });
  const admin = (await keys.issue({ subject: "root", profiles: ["p1"], admin: true })).key;
  const H = { authorization: `Bearer ${admin}` };
  const { id, key } = await keys.issue({ subject: "gina", profiles: ["p1"] });
  const r = await e.call("GET", `/v1/admin/keys/${id}/key`, H);
  assert.equal(r.status, 200);
  assert.equal(r.json.key, key);
  assert.equal(r.headers["cache-control"], "no-store");
  assert.equal((await e.call("GET", "/v1/admin/keys/00000000/key", H)).status, 404);
  assert.equal((await e.call("GET", `/v1/admin/keys/${id}/key`, { authorization: `Bearer ${key}` })).status, 403);
  assert.equal((await e.call("GET", "/v1/admin/keys", H)).json.find((k: any) => k.id === id).stored, true);
});

test("/auth/password: 현재 비밀번호가 맞으면 204 후 새 비밀번호로 로그인, 틀리면 401, Origin 없으면 403, 짧으면 400", async () => {
  const e = await mk();
  await e.users.put("pw2", { profiles: ["p1"], chat: true });
  await e.users.setPassword("pw2", "secret1");
  const cookie = cookieOf(await e.call("POST", "/auth/password-login", O, { id: "pw2", password: "secret1" }));
  assert.equal((await e.call("GET", "/auth/me", { cookie })).json.hasPassword, true);
  const change = (h: Record<string, string>, current: string, password: string) => e.call("POST", "/auth/password", h, { current, password });
  assert.equal((await change({ cookie, ...O }, "wrong", "newpass1")).status, 401);
  assert.equal((await change({ cookie }, "secret1", "newpass1")).status, 403);
  assert.equal((await change({ cookie, ...O }, "secret1", "abc")).status, 400);
  assert.equal((await change({ cookie, ...O }, "secret1", "newpass1")).status, 204);
  assert.equal((await e.call("POST", "/auth/password-login", O, { id: "pw2", password: "secret1" })).status, 401);
  assert.equal((await e.call("POST", "/auth/password-login", O, { id: "pw2", password: "newpass1" })).status, 204);
});

test("비밀번호 로그인 5회 연속 실패는 5분 잠금(429), 시간이 지나면 해제, 성공하면 횟수 초기화", async () => {
  const b = base();
  let t = 1_000_000;
  const gw = buildGateway({ nfsRoot: b.nfsRoot, logRoot: b.logRoot, internalToken: "t", keys: b.keys, users: b.users, _now: () => t, login: { secret: SECRET, publicUrl: ORIGIN, ttlMs: 3_600_000, secure: true, keyLogin: false } });
  await gw.listen({ port: 0, host: "127.0.0.1" });
  closers.push(() => gw.close());
  const call = async (id: string, password: string) => (await gw.inject({ method: "POST", url: "/auth/password-login", headers: O, payload: { id, password } })).statusCode;
  await b.users.put("pw3", { profiles: ["p1"], chat: true });
  await b.users.setPassword("pw3", "secret1");
  for (let i = 0; i < 3; i++) assert.equal(await call("pw3", "bad"), 401);
  assert.equal(await call("pw3", "secret1"), 204); // success resets the count
  for (let i = 0; i < 5; i++) assert.equal(await call("pw3", "bad"), 401);
  assert.equal(await call("pw3", "secret1"), 429);
  assert.equal(await call("other", "secret1"), 401); // other ids are not locked
  t += 5 * 60_000 + 1;
  assert.equal(await call("pw3", "secret1"), 204);
});

test("동시에 보낸 틀린 비밀번호도 횟수에 들어가 잠기고, 잠긴 뒤에는 맞는 비밀번호도 429", async () => {
  const e = await mk();
  await e.users.put("pw4", { profiles: ["p1"], chat: true });
  await e.users.setPassword("pw4", "secret1");
  const rs = await Promise.all(Array.from({ length: 6 }, (_, i) => e.call("POST", "/auth/password-login", O, { id: "pw4", password: `bad${i}` })));
  assert.ok(rs.some((r) => r.status === 429), rs.map((r) => r.status).join());
  assert.equal((await e.call("POST", "/auth/password-login", O, { id: "pw4", password: "secret1" })).status, 429);
});

test("/auth/password도 5회 연속 실패하면 429(맞는 비밀번호도)", async () => {
  const e = await mk();
  await e.users.put("pw5", { profiles: ["p1"], chat: true });
  await e.users.setPassword("pw5", "secret1");
  const cookie = cookieOf(await e.call("POST", "/auth/password-login", O, { id: "pw5", password: "secret1" }));
  const change = (current: string) => e.call("POST", "/auth/password", { cookie, ...O }, { current, password: "newpass1" });
  for (let i = 0; i < 5; i++) assert.equal((await change("bad")).status, 401);
  assert.equal((await change("secret1")).status, 429);
});

test("감사: 키 로그인은 성공 login, 틀린 키는 subject '-'의 login_failed이고 키 원문은 파일에 없음", async () => {
  const e = await mk();
  const { key } = await login(e, "alice");
  assert.equal((await e.call("POST", "/auth/key-login", O, { key: "wrong-key-" + key })).status, 401);
  const l = await e.auditLines();
  assert.deepEqual(l.map((x) => [x.event, x.subject, x.route, x.status]), [["login", "alice", "/auth/key-login", 204], ["login_failed", "-", "/auth/key-login", 401]]);
  assert.ok(!l.some((x) => "target" in x));
  const text = readFileSync(path.join(e.auditDir, readdirSync(e.auditDir)[0]), "utf8");
  assert.ok(!text.includes(key));
});

test("감사: 비밀번호 로그인 login, 실패 login_failed(target=아이디), 5번째 실패 lockout, 잠긴 뒤 요청은 기록 없음", async () => {
  const e = await mk();
  await e.users.put("pw1", { profiles: ["p1"], chat: true });
  await e.users.setPassword("pw1", "secret1");
  const go = (password: string) => e.call("POST", "/auth/password-login", O, { id: "pw1", password });
  assert.equal((await go("secret1")).status, 204);
  for (let i = 0; i < 5; i++) assert.equal((await go("bad-password")).status, 401);
  assert.equal((await go("secret1")).status, 429);
  const l = await e.auditLines();
  assert.deepEqual(l.map((x) => x.event), ["login", "login_failed", "login_failed", "login_failed", "login_failed", "lockout"]);
  assert.deepEqual(l.map((x) => x.target), Array(6).fill("pw1"));
  assert.equal(l[0].subject, "pw1"); assert.equal(l[1].subject, "-");
  const text = JSON.stringify(l);
  assert.ok(!text.includes("secret1") && !text.includes("bad-password"));
});

test("감사: 본인 비밀번호 변경은 password_change, 틀리면 password_change_failed, 관리자 키 보기는 key_reveal(target=키 id)", async () => {
  const e = await mk();
  await e.users.put("pw2", { profiles: ["p1"], chat: true });
  await e.users.setPassword("pw2", "secret1");
  const cookie = cookieOf(await e.call("POST", "/auth/password-login", O, { id: "pw2", password: "secret1" }));
  await e.call("POST", "/auth/password", { cookie, ...O }, { current: "wrong", password: "newpass1" });
  await e.call("POST", "/auth/password", { cookie, ...O }, { current: "secret1", password: "newpass1" });
  const l = (await e.auditLines()).filter((x) => x.route === "/auth/password");
  assert.deepEqual(l.map((x) => [x.event, x.subject, x.status]), [["password_change_failed", "pw2", 401], ["password_change", "pw2", 204]]);
  assert.ok(!JSON.stringify(l).includes("newpass1"));
});

test("감사: 키 보기(GET)는 key_reveal로 기록하고 본문 키는 없음, 못 찾으면 기록 없음", async () => {
  const b = base(["root"]);
  const keys = new KeyStore(path.join(paths(b.nfsRoot, b.logRoot).authDir, "keys.json"), SECRET);
  const e = await mk({}, { ...b, keys });
  const H = { authorization: `Bearer ${(await keys.issue({ subject: "root", profiles: ["p1"], admin: true })).key}` };
  const { id, key } = await keys.issue({ subject: "gina", profiles: ["p1"] });
  assert.equal((await e.call("GET", "/v1/admin/keys/00000000/key", H)).status, 404);
  assert.equal((await e.call("GET", `/v1/admin/keys/${id}/key`, H)).status, 200);
  const l = await e.auditLines();
  assert.deepEqual(l.map((x) => [x.event, x.subject, x.method, x.route, x.target]), [["key_reveal", "root", "GET", "/v1/admin/keys/:id/key", id]]);
  assert.ok(!JSON.stringify(l).includes(key));
});

test("쿠키 관리자의 PUT /v1/admin/library: Origin이 없거나 다르면 403이고 파일은 그대로", async () => {
  const e = await mk(), p = paths(e.nfsRoot, e.logRoot);
  const key = (await e.keys.issue({ subject: "root", profiles: [], admin: true })).key;
  await e.users.put("root", { admin: true, chat: true });
  const cookie = cookieOf(await e.call("POST", "/auth/key-login", O, { key }));
  const body = { categories: [] };
  assert.equal((await e.call("PUT", "/v1/admin/library", { cookie }, body)).status, 403);
  assert.equal((await e.call("PUT", "/v1/admin/library", { cookie, origin: "https://evil.example" }, body)).status, 403);
  assert.equal(existsSync(p.libraryFile), false);
  assert.equal((await e.call("PUT", "/v1/admin/library", { cookie, ...O }, body)).status, 200);
  assert.equal(existsSync(p.libraryFile), true);
});
