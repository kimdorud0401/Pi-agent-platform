import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
// @ts-expect-error plain JS examples without type declarations
import { ApiError, agentWeb } from "../../examples/web-client/agent-web.js";
// @ts-expect-error
import { createServer } from "../../examples/web-client/server.mjs";

// 가짜 관문: 받은 요청을 적어 두고, 메시지에는 묶음 중간에서 끊은 스트림으로 답한다.
const held = { closed: false }; // the open /hold/stream response: closed once the client let go
const seen: { method: string; url: string; headers: http.IncomingHttpHeaders; body: string }[] = [];
const card1 = { id: "c1", state: "open", kind: "approval", expiresAt: "2026-12-11T05:30:00.000Z", title: "지웁니다", rows: [{ name: "폴더", value: "tmp" }] };
const gw = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c)).on("end", () => {
    seen.push({ method: req.method!, url: req.url!, headers: req.headers, body });
    const json = (code: number, o: unknown) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(o));
    if (req.url === "/auth/me") return req.headers.authorization || req.headers.cookie ? json(200, { subject: "alice", admin: false, profiles: ["p1"] }) : json(401, { error: "unauthorized" });
    if (req.url === "/auth/password-login") return void res.writeHead(204, { "set-cookie": "agent_session=x; HttpOnly" }).end();
    if (req.url === "/v1/profiles") return json(200, [{ name: "p1" }]);
    if (req.url === "/v1/sessions") return json(200, { id: "s1", ...JSON.parse(body) });
    if (req.url!.startsWith("/v1/session-groups")) return req.method === "GET" ? json(200, { groups: [{ id: "g1", name: "a" }] }) : req.method === "DELETE" ? void res.writeHead(204).end() : json(req.method === "POST" ? 201 : 200, { id: "g1", ...JSON.parse(body) });
    if (req.url!.endsWith("/group")) return json(200, { id: "s1", profile: "p1", ...(JSON.parse(body).group ? { group: JSON.parse(body).group } : {}) }); // as the gateway: no group key once taken out
    if (req.method === "GET" && req.url === "/v1/sessions/p1/s1") return json(200, { running: true, card: card1 });
    if (req.method === "POST" && req.url!.endsWith("/card")) return JSON.parse(body).id === "gone" ? json(404, { error: "card not found" }) : void res.writeHead(204).end();
    if (req.url!.endsWith("/idle/stream")) return void res.writeHead(204).end();
    if (req.url!.endsWith("/hold/stream")) { held.closed = false; res.on("close", () => { held.closed = true; }); return void res.writeHead(200, { "content-type": "text/event-stream" }).write(`data: ${JSON.stringify({ type: "text", delta: "a" })}\n\n`); } // stays open
    if (req.url!.endsWith("/stream")) return void res.writeHead(200, { "content-type": "text/event-stream" }).end(`data: ${JSON.stringify({ type: "text", delta: "a" })}\n\n: ping\n\ndata: ${JSON.stringify({ type: "end" })}\n\n`);
    if (req.url!.includes("/image?")) return req.url!.includes("nope") ? json(404, { error: "image not found" }) : void res.writeHead(200, { "content-type": "image/png" }).end(Buffer.from([0x89, 0x50, 0xff, 0x00]));
    if (req.method === "GET" && req.url!.includes("/messages")) return json(200, { messages: [{ role: "user", content: "q" }] });
    if (req.url!.endsWith("/cards/messages")) return void res.writeHead(200, { "content-type": "text/event-stream" }).end([{ type: "card", ...card1 }, { type: "card", id: "c1", state: "approved" }, { type: "done", text: "ok" }].map((e) => `data: ${JSON.stringify(e)}

`).join(""));
    if (req.url!.endsWith("/messages")) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      const all = Buffer.from(`data: ${JSON.stringify({ type: "text", delta: "안" })}\n\ndata: ${JSON.stringify({ type: "done", text: "안녕", usage: { input: 1, output: 2 } })}\n\n`);
      res.write(all.subarray(0, 20));
      return void setTimeout(() => res.end(all.subarray(20)), 10);
    }
    json(404, { error: "not found" });
  });
});
const listen = (s: http.Server) => new Promise<string>((r) => s.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)));
const gwUrl = await listen(gw);
const withKey = createServer({ agentUrl: gwUrl, key: "ak_secret" }), plain = createServer({ agentUrl: gwUrl });
const keyUrl = await listen(withKey), plainUrl = await listen(plain);
after(() => { for (const s of [gw, withKey, plain]) { s.closeAllConnections(); s.close(); } });

test("웹 예제(키 방식): 서버가 키를 붙이고 쿠키는 넘기지 않음, 모듈이 스트림 답을 돌려줌", async () => {
  const api = agentWeb({ base: keyUrl });
  assert.equal((await api.me()).subject, "alice");
  const s = await api.createSession("p1", { name: "n" });
  const types: string[] = [];
  assert.deepEqual(await api.send(s, { message: "hi", timeoutSec: 5 }, (e: any) => void types.push(e.type)), { text: "안녕", usage: { input: 1, output: 2 } });
  assert.deepEqual(types, ["text", "done"]);
  assert.deepEqual(JSON.parse(seen.at(-1)!.body), { message: "hi", timeoutSec: 5, stream: true });
  await fetch(keyUrl + "/v1/profiles", { headers: { cookie: "agent_session=stolen" } });
  assert.equal(seen.at(-1)!.headers.authorization, "Bearer ak_secret");
  assert.equal(seen.at(-1)!.headers.cookie, undefined);
});

test("웹 예제(키 방식): 다른 사이트에서 온 변경 요청은 관문에 넘기지 않음", async () => {
  const n = seen.length;
  const post = (origin: string) => fetch(keyUrl + "/v1/sessions", { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ profile: "p1" }) });
  assert.equal((await post("https://evil.example")).status, 403);
  assert.equal(seen.length, n);
  assert.equal((await post(keyUrl)).status, 200);
});

test("웹 예제(쿠키 방식): 쿠키와 Origin을 그대로 넘기고 키는 붙이지 않음", async () => {
  const api = agentWeb({ base: plainUrl });
  assert.equal(await api.me(), null);
  const r = await fetch(plainUrl + "/auth/password-login", { method: "POST", headers: { origin: plainUrl, "content-type": "application/json" }, body: JSON.stringify({ id: "a", password: "b" }) });
  assert.equal(r.status, 204);
  assert.match(r.headers.get("set-cookie") ?? "", /agent_session=x/);
  assert.equal(seen.at(-1)!.headers.origin, plainUrl);
  await fetch(plainUrl + "/v1/profiles", { headers: { cookie: "agent_session=x" } });
  assert.equal(seen.at(-1)!.headers.cookie, "agent_session=x");
  assert.equal(seen.at(-1)!.headers.authorization, undefined);
  await assert.rejects(agentWeb({ base: plainUrl }).sessions("p1"), (e: any) => e instanceof ApiError && e.status === 404);
});

test("웹 예제: 화면 파일 두 개만 내고 그 밖은 404", async () => {
  const n = seen.length;
  assert.match(await (await fetch(plainUrl + "/")).text(), /agent-web\.js/);
  assert.match((await fetch(plainUrl + "/agent-web.js")).headers.get("content-type") ?? "", /javascript/);
  for (const p of ["/server.mjs", "/../client.ts", "/README.md"]) assert.equal((await fetch(plainUrl + p)).status, 404, p);
  assert.equal(seen.length, n);
});

test("웹 예제: 세션 묶음과 세션 옮기기를 서버가 관문으로 넘김", async () => {
  const api = agentWeb({ base: keyUrl });
  const last = () => { const r = seen.at(-1)!; return [r.method, r.url, r.body ? JSON.parse(r.body) : undefined]; };
  assert.deepEqual(await api.sessionGroups("p1"), [{ id: "g1", name: "a" }]);
  assert.deepEqual(last(), ["GET", "/v1/session-groups?profile=p1", undefined]);
  await api.createSessionGroup("p1", { name: "a" });
  assert.deepEqual(last(), ["POST", "/v1/session-groups", { profile: "p1", name: "a" }]);
  await api.updateSessionGroup("p1", "g1", { name: "b", workspace: "/w" });
  assert.deepEqual(last(), ["PUT", "/v1/session-groups/p1/g1", { name: "b", workspace: "/w" }]);
  await api.deleteSessionGroup("p1", "g1");
  assert.deepEqual(last(), ["DELETE", "/v1/session-groups/p1/g1", undefined]);
  await api.createSession("p1", { group: "g1", workspace: "/w" });
  assert.deepEqual(last(), ["POST", "/v1/sessions", { profile: "p1", group: "g1", workspace: "/w" }]);
  assert.equal((await api.moveSession({ profile: "p1", id: "s1" }, "g1")).group, "g1");
  assert.deepEqual(last(), ["PUT", "/v1/sessions/p1/s1/group", { group: "g1" }]);
  assert.deepEqual(await api.moveSession({ profile: "p1", id: "s1" }, null), { id: "s1", profile: "p1" }); // no group key
  assert.deepEqual(last(), ["PUT", "/v1/sessions/p1/s1/group", { group: null }]);
});

test("웹 예제: 세션 그림의 바이트가 서버를 거쳐 그대로 오고, 오류는 ApiError", async () => {
  const api = agentWeb({ base: keyUrl });
  const s = { profile: "p1", id: "s1" };
  const b = await api.image(s, "out/차트 1.png");
  assert.equal(seen.at(-1)!.url, `/v1/sessions/p1/s1/image?path=${encodeURIComponent("out/차트 1.png")}`);
  assert.equal(b.type, "image/png");
  assert.deepEqual([...new Uint8Array(await b.arrayBuffer())], [0x89, 0x50, 0xff, 0x00]);
  await assert.rejects(api.image(s, "nope.png"), (e: any) => e.status === 404);
});

test("웹 예제: 기록 읽기(live는 ?live=1)와 도는 답에 붙기를 서버가 관문으로 넘김", async () => {
  const api = agentWeb({ base: keyUrl });
  const s = { profile: "p1", id: "s1" };
  assert.deepEqual(await api.messages(s), [{ role: "user", content: "q" }]);
  assert.equal(seen.at(-1)!.url, "/v1/sessions/p1/s1/messages");
  await api.messages(s, { live: true });
  assert.equal(seen.at(-1)!.url, "/v1/sessions/p1/s1/messages?live=1");
  const got: unknown[] = [];
  assert.equal(await api.attach(s, (e: unknown) => void got.push(e)), true);
  assert.deepEqual(got, [{ type: "text", delta: "a" }, { type: "end" }]);
  assert.deepEqual([seen.at(-1)!.method, seen.at(-1)!.url], ["GET", "/v1/sessions/p1/s1/stream"]);
  assert.equal(await api.attach({ profile: "p1", id: "idle" }, () => assert.fail("no events")), false);
});

test("웹 예제: attach의 onEvent가 던지면 그 오류로 돌아오고 연결을 닫는다", async () => {
  const api = agentWeb({ base: gwUrl });
  await assert.rejects(api.attach({ profile: "p1", id: "hold" }, () => { throw new Error("stop here"); }), /stop here/);
  for (let i = 0; i < 200 && !held.closed; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(held.closed, true);
});

test("웹 예제: cards는 본문에 실리고 card 사건이 오며, status와 answerCard를 서버가 관문으로 넘기고 오류는 ApiError", async () => {
  const api = agentWeb({ base: keyUrl });
  const s = { profile: "p1", id: "s1" };
  const got: string[] = [];
  await api.send({ profile: "p1", id: "cards" }, { message: "hi", cards: true }, (e: any) => void got.push(e.type === "card" ? `card:${e.state}` : e.type));
  assert.deepEqual(JSON.parse(seen.at(-1)!.body), { message: "hi", cards: true, stream: true });
  assert.deepEqual(got, ["card:open", "card:approved", "done"]);
  assert.deepEqual(await api.status(s), { running: true, card: card1 });
  assert.deepEqual([seen.at(-1)!.method, seen.at(-1)!.url], ["GET", "/v1/sessions/p1/s1"]);
  for (const a of [{ id: "c1", approve: false, reason: "다른 폴더" }, { id: "c1", answers: [{ picked: [0], text: "" }] }]) {
    assert.equal(await api.answerCard(s, a), undefined);
    assert.deepEqual([seen.at(-1)!.method, seen.at(-1)!.url, JSON.parse(seen.at(-1)!.body)], ["POST", "/v1/sessions/p1/s1/card", a]);
  }
  await assert.rejects(api.answerCard(s, { id: "gone", approve: true }), (e: any) => e instanceof ApiError && e.status === 404 && e.message === "card not found");
});
