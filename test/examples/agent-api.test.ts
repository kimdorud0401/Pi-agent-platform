import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { ApiError, agentClient, type AttachEvent, type CardAnswer } from "../../examples/agent-api/client.ts";

const held = { closed: false }; // the open /hold/stream response: closed once the client let go
const seen: { method: string; url: string; auth?: string; body: string }[] = [];
const sse = (...events: unknown[]) => events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
const card1 = { id: "c1", state: "open", kind: "approval", expiresAt: "2026-12-11T05:30:00.000Z", title: "지웁니다", rows: [{ name: "폴더", value: "tmp" }] } as const;
const srv = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c)).on("end", () => {
    seen.push({ method: req.method!, url: req.url!, auth: req.headers.authorization, body });
    const json = (code: number, o: unknown) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(o));
    if (req.headers.authorization !== "Bearer ak_ok") return json(401, { error: "unauthorized" });
    if (req.url === "/v1/profiles") return json(200, [{ name: "p1" }]);
    if (req.method === "POST" && req.url === "/v1/sessions") return json(200, { id: "s1", ...JSON.parse(body) });
    if (req.url!.startsWith("/v1/session-groups")) return req.method === "GET" ? json(200, { groups: [{ id: "g1", name: "a" }] }) : req.method === "DELETE" ? void res.writeHead(204).end() : json(req.method === "POST" ? 201 : 200, { id: "g1", ...JSON.parse(body) });
    if (req.url!.endsWith("/group")) return json(200, { id: "s1", profile: "p1", ...(JSON.parse(body).group ? { group: JSON.parse(body).group } : {}) }); // as the gateway: no group key once taken out
    if (req.method === "GET" && req.url === "/v1/sessions/p1/s1") return json(200, { running: true, card: card1 });
    if (req.method === "POST" && req.url!.endsWith("/card")) return JSON.parse(body).id === "gone" ? json(404, { error: "card not found" }) : void res.writeHead(204).end();
    if (req.method === "DELETE") return void res.writeHead(204).end();
    if (req.url!.endsWith("/idle/stream")) return void res.writeHead(204).end();
    if (req.url!.endsWith("/hold/stream")) { held.closed = false; res.on("close", () => { held.closed = true; }); return void res.writeHead(200, { "content-type": "text/event-stream" }).write(`data: ${JSON.stringify({ type: "text", delta: "a" })}\n\n`); } // stays open
    if (req.url!.endsWith("/stream")) return void res.writeHead(200, { "content-type": "text/event-stream" }).end(": ping\n\n" + sse({ type: "gap" }, { type: "text", delta: "a" }, { type: "end" }));
    if (req.url!.includes("/image?")) return req.url!.includes("nope") ? json(404, { error: "image not found" }) : void res.writeHead(200, { "content-type": "image/png" }).end(Buffer.from([0x89, 0x50, 0xff, 0x00]));
    if (req.method === "GET" && req.url!.includes("/messages")) return json(200, { messages: [{ role: "user", content: "q" }] });
    res.writeHead(200, { "content-type": "text/event-stream" });
    if (req.url!.includes("/cards/")) return void res.end(sse({ type: "card", ...card1 }, { type: "tool_start", name: "ask_user" }, { type: "card", id: "c1", state: "approved" }, { type: "done", text: "ok" }));
    if (req.url!.includes("/bad/")) return void res.end(sse({ type: "error", message: "model down", status: 503 }));
    // 묶음 중간, "안"의 바이트 사이에서 끊어 보낸다
    const all = Buffer.from(": ping\n\n" + sse({ type: "text", delta: "안" }, { type: "tool_start", name: "read" }, { type: "done", text: "안녕", structured: { ok: true }, contextPct: 3, usage: { input: 5, output: 2 } }));
    const cut = all.indexOf(Buffer.from("안")) + 1;
    res.write(all.subarray(0, cut));
    setTimeout(() => res.end(all.subarray(cut)), 10);
  });
});
await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
after(() => srv.close());
const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/`;

test("예제 모듈: 키를 Bearer로 보내고, 스트림을 이어 붙여 답을 돌려줌", async () => {
  const api = agentClient({ url, key: "ak_ok" });
  assert.deepEqual(await api.profiles(), [{ name: "p1" }]);
  const s = await api.createSession("p1", { lot: "L7" });
  assert.deepEqual(JSON.parse(seen.at(-1)!.body), { profile: "p1", lot: "L7" });
  const types: string[] = [];
  assert.deepEqual(await api.send<{ ok: boolean }>(s, { message: "hi", timeoutSec: 5 }, (e) => void types.push(e.type === "text" ? `text:${e.delta}` : e.type)), { text: "안녕", structured: { ok: true }, contextPct: 3, usage: { input: 5, output: 2 } });
  assert.deepEqual(types, ["text:안", "tool_start", "done"]);
  assert.deepEqual(JSON.parse(seen.at(-1)!.body), { message: "hi", timeoutSec: 5, stream: true });
  assert.equal(seen.at(-1)!.url, "/v1/sessions/p1/s1/messages");
  await api.deleteSession(s);
  assert.ok(seen.every((r) => r.auth === "Bearer ak_ok"));
});

test("예제 모듈: HTTP 오류와 스트림 안의 오류는 ApiError", async () => {
  await assert.rejects(agentClient({ url, key: "ak_no" }).profiles(), (e) => e instanceof ApiError && e.status === 401 && e.message === "unauthorized");
  await assert.rejects(agentClient({ url, key: "ak_ok" }).send({ profile: "bad", id: "s" }, "x"), (e) => e instanceof ApiError && e.status === 503 && e.message === "model down");
});

test("예제 모듈: 세션 묶음 목록·만들기·고치기·지우기와 세션 옮기기의 경로와 본문", async () => {
  const api = agentClient({ url, key: "ak_ok" });
  const last = () => { const r = seen.at(-1)!; return [r.method, r.url, r.body ? JSON.parse(r.body) : undefined]; };
  assert.deepEqual(await api.sessionGroups("p 1"), [{ id: "g1", name: "a" }]);
  assert.deepEqual(last(), ["GET", "/v1/session-groups?profile=p%201", undefined]);
  await api.createSessionGroup("p1", { name: "a", workspace: "/w" });
  assert.deepEqual(last(), ["POST", "/v1/session-groups", { profile: "p1", name: "a", workspace: "/w" }]);
  await api.updateSessionGroup("p1", "g1", { name: "b" });
  assert.deepEqual(last(), ["PUT", "/v1/session-groups/p1/g1", { name: "b" }]);
  await api.deleteSessionGroup("p1", "g1");
  assert.deepEqual(last(), ["DELETE", "/v1/session-groups/p1/g1", undefined]);
  await api.createSession("p1", { group: "g1", workspace: "/w" });
  assert.deepEqual(last(), ["POST", "/v1/sessions", { profile: "p1", group: "g1", workspace: "/w" }]);
  assert.equal((await api.moveSession({ profile: "p1", id: "s1" }, "g1")).group, "g1");
  assert.deepEqual(await api.moveSession({ profile: "p1", id: "s1" }, null), { id: "s1", profile: "p1" }); // no group key
  assert.deepEqual(last(), ["PUT", "/v1/sessions/p1/s1/group", { group: null }]);
});

test("예제 모듈: 세션 그림은 경로를 인코딩해 바이트와 형식을 주고, 오류는 ApiError", async () => {
  const api = agentClient({ url, key: "ak_ok" });
  const s = { profile: "p1", id: "s1" };
  const r = await api.image(s, "out/차트 1.png");
  assert.deepEqual([seen.at(-1)!.method, seen.at(-1)!.url], ["GET", `/v1/sessions/p1/s1/image?path=${encodeURIComponent("out/차트 1.png")}`]);
  assert.equal(r.type, "image/png");
  assert.deepEqual([...r.bytes], [0x89, 0x50, 0xff, 0x00]);
  await assert.rejects(api.image(s, "nope.png"), (e: any) => e.status === 404 && e.message === "image not found");
});

test("예제 모듈: 기록 읽기(live는 ?live=1)와 도는 답에 붙기(없으면 false)", async () => {
  const api = agentClient({ url, key: "ak_ok" });
  const s = { profile: "p1", id: "s1" };
  assert.deepEqual(await api.messages(s), [{ role: "user", content: "q" }]);
  assert.deepEqual([seen.at(-1)!.method, seen.at(-1)!.url], ["GET", "/v1/sessions/p1/s1/messages"]);
  await api.messages(s, { live: true });
  assert.equal(seen.at(-1)!.url, "/v1/sessions/p1/s1/messages?live=1");
  const got: AttachEvent[] = [];
  assert.equal(await api.attach(s, (e) => void got.push(e)), true);
  assert.deepEqual(got, [{ type: "gap" }, { type: "text", delta: "a" }, { type: "end" }]);
  assert.deepEqual([seen.at(-1)!.method, seen.at(-1)!.url], ["GET", "/v1/sessions/p1/s1/stream"]);
  assert.equal(await api.attach({ profile: "p1", id: "idle" }, () => assert.fail("no events")), false);
});

test("예제 모듈: attach의 onEvent가 던지면 그 오류로 돌아오고 연결을 닫는다", async () => {
  const api = agentClient({ url, key: "ak_ok" });
  await assert.rejects(api.attach({ profile: "p1", id: "hold" }, () => { throw new Error("stop here"); }), /stop here/);
  for (let i = 0; i < 200 && !held.closed; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(held.closed, true);
});

test("예제 모듈: cards는 본문에 실리고 card 사건이 onEvent로 오며, status와 answerCard의 경로·본문, 오류는 ApiError", async () => {
  const api = agentClient({ url, key: "ak_ok" });
  const s = { profile: "p1", id: "s1" };
  const got: unknown[] = [];
  await api.send({ profile: "p1", id: "cards" }, { message: "hi", cards: true }, (e) => void got.push(e));
  assert.deepEqual(JSON.parse(seen.at(-1)!.body), { message: "hi", cards: true, stream: true });
  assert.deepEqual(got.map((e: any) => e.type === "card" ? `card:${e.state}` : e.type), ["card:open", "tool_start", "card:approved", "done"]);
  await api.send(s, "plain");
  assert.equal("cards" in JSON.parse(seen.at(-1)!.body), false); // not declared: same as before
  assert.deepEqual(await api.status(s), { running: true, card: card1 });
  assert.deepEqual([seen.at(-1)!.method, seen.at(-1)!.url], ["GET", "/v1/sessions/p1/s1"]);
  for (const a of [{ id: "c1", approve: false, reason: "다른 폴더" }, { id: "c1", answers: [{ picked: [0], text: "" }] }] as CardAnswer[]) {
    assert.equal(await api.answerCard(s, a), undefined);
    assert.deepEqual([seen.at(-1)!.method, seen.at(-1)!.url, JSON.parse(seen.at(-1)!.body)], ["POST", "/v1/sessions/p1/s1/card", a]);
  }
  await assert.rejects(api.answerCard(s, { id: "gone", approve: true }), (e) => e instanceof ApiError && e.status === 404 && e.message === "card not found");
});
