import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, test } from "node:test";
import { answerCard, clearSecrets, deleteSecret, putProfileEnv, putSecret, secretNames, attachStream, history, sendStream } from "../../desktop/web/src/api.ts";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
// The body yields the chunks, then ends cleanly or fails like a cut connection.
const serve = (chunks: string[], cut = false) => {
  globalThis.fetch = async () => new Response(new ReadableStream({
    start(c) {
      for (const s of chunks) c.enqueue(new TextEncoder().encode(s));
      if (cut) c.error(new TypeError("network error")); else c.close();
    },
  }), { status: 200, headers: { "content-type": "text/event-stream" } });
};
const run = async () => { const got: unknown[] = []; await sendStream("/x", { message: "m" }, (e) => got.push(e)); return got; };

test("done 또는 error로 끝난 스트림은 정상", async () => {
  serve(['data: {"type":"text","delta":"a"}\n\n', 'data: {"type":"done","text":"a"}\n\n']);
  assert.equal((await run()).length, 2);
  serve(['data: {"type":"error","message":"x","status":500}\n\n']);
  assert.equal((await run()).length, 1);
});

test("끝 이벤트 없이 닫히거나 끊긴 스트림은 '응답이 중간에 끊겼습니다'", async () => {
  serve(['data: {"type":"text","delta":"a"}\n\n']);
  await assert.rejects(run(), /응답이 중간에 끊겼습니다/);
  serve(['data: {"type":"text","delta":"a"}\n\n'], true);
  await assert.rejects(run(), /응답이 중간에 끊겼습니다/);
});

// A real server: it reads the whole request, answers the head after headMs and one text event, then keeps the response open.
async function holdServer(headMs: number) {
  const got: string[] = [];
  let closed = false;
  const srv = http.createServer((req, res) => {
    let b = "";
    req.setEncoding("utf8").on("data", (c) => (b += c)).on("end", () => {
      got.push(b);
      setTimeout(() => { res.writeHead(200, { "content-type": "text/event-stream" }); res.write('data: {"type":"text","delta":"a"}\n\n'); }, headMs);
    });
    res.on("close", () => { closed = true; });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/m`;
  return { url, got, closed: () => closed, stop: () => { srv.closeAllConnections(); srv.close(); } };
}

test("sendStream: 머리가 오기 전에 화면을 떠나도 요청은 나가고, 머리가 온 뒤에야 연결을 끊는다", async () => {
  const s = await holdServer(100);
  try {
    const ac = new AbortController();
    const p = sendStream(s.url, { message: "m" }, () => {}, ac.signal);
    ac.abort(); // at 0 ms: before the request even left
    await assert.rejects(p, (e: Error) => e.name === "AbortError");
    assert.deepEqual(s.got.map((b) => JSON.parse(b)), [{ message: "m", stream: true }]); // the message reached the server
    for (let i = 0; i < 200 && !s.closed(); i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(s.closed(), true); // and the connection was dropped after the head
  } finally { s.stop(); }
});

test("sendStream: 머리가 온 뒤 떠나면 본문 읽기를 멈추고 연결을 끊는다", async () => {
  const s = await holdServer(0);
  try {
    const ac = new AbortController(), got: unknown[] = [];
    await assert.rejects(sendStream(s.url, { message: "m" }, (e) => { got.push(e); ac.abort(); }, ac.signal), (e: Error) => e.name === "AbortError");
    assert.deepEqual(got, [{ type: "text", delta: "a" }]);
    for (let i = 0; i < 200 && !s.closed(); i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(s.closed(), true);
  } finally { s.stop(); }
});

// ---- attachStream, history ----
const once = (status: number, chunks: string[], cut = false) => {
  globalThis.fetch = async () => status !== 200 ? new Response(null, { status }) : new Response(new ReadableStream({
    start(c) { for (const s of chunks) c.enqueue(new TextEncoder().encode(s)); if (cut) c.error(new TypeError("network error")); else c.close(); },
  }), { status: 200, headers: { "content-type": "text/event-stream" } });
};
const attach = async () => { const got: unknown[] = []; const had = await attachStream("/s", (e) => got.push(e)); return { had, got }; };

test("attachStream: 200이면 사건을 순서대로 넘기고 end에서 끝난다(end 뒤는 무시)", async () => {
  once(200, [": ping\n\n", 'data: {"type":"gap"}\n\ndata: {"type":"text","delta":"a"}\n\n', 'data: {"type":"end"}\n\ndata: {"type":"text","delta":"late"}\n\n']);
  assert.deepEqual(await attach(), { had: true, got: [{ type: "gap" }, { type: "text", delta: "a" }, { type: "end" }] });
});

test("attachStream: end 없이 닫히거나 끊겨도 오류가 아니다", async () => {
  once(200, ['data: {"type":"text","delta":"a"}\n\n']);
  assert.deepEqual(await attach(), { had: true, got: [{ type: "text", delta: "a" }] });
  once(200, ['data: {"type":"text","delta":"a"}\n\n'], true);
  assert.equal((await attach()).had, true);
});

test("attachStream: 200이 아니면(204, 404) 붙을 것이 없다는 false", async () => {
  for (const s of [204, 404, 500]) { once(s, []); assert.deepEqual(await attach(), { had: false, got: [] }); }
  globalThis.fetch = async () => { throw new TypeError("fetch failed"); };
  assert.equal((await attach()).had, false);
});

test("attachStream: 중단하면 AbortError를 던진다", async () => {
  const ac = new AbortController();
  globalThis.fetch = async (_u, init) => new Response(new ReadableStream({ start(c) { init?.signal?.addEventListener("abort", () => c.error(new DOMException("a", "AbortError"))); } }), { status: 200 });
  const p = attachStream("/s", () => {}, ac.signal);
  ac.abort();
  await assert.rejects(p, /a|abort/i);
});

test("history: live 옵션은 ?live=1을 붙이고, 배열과 {messages} 모두 받는다", async () => {
  const urls: string[] = [];
  globalThis.fetch = async (u) => { urls.push(String(u)); return Response.json({ messages: [1] }); };
  assert.deepEqual(await history("/b"), [1]);
  assert.deepEqual(await history("/b", { live: true }), [1]);
  assert.deepEqual(urls, ["/b/messages", "/b/messages?live=1"]);
  globalThis.fetch = async () => Response.json([2]);
  assert.deepEqual(await history("/b"), [2]);
  globalThis.fetch = async () => Response.json({ error: "x" }, { status: 403 });
  await assert.rejects(history("/b"), (e: { status?: number }) => e.status === 403);
});

test("프로파일 환경 변수 API: 경로, 메서드, 본문, 이름 인코딩", async () => {
  const seen: { url: string; method?: string; body?: string }[] = [];
  globalThis.fetch = async (u, init) => { seen.push({ url: String(u), method: init?.method, body: init?.body as string | undefined }); return Response.json(String(u).endsWith("/secrets") || String(u).includes("/secrets/") ? { names: ["B_TOKEN"] } : { env: {}, pathDirs: [] }); };
  await putProfileEnv("a b", { env: { X: "1" }, pathDirs: ["/d"] });
  assert.deepEqual(await secretNames("a b"), ["B_TOKEN"]);
  assert.deepEqual(await putSecret("a b", "B_TOKEN", "made-up"), ["B_TOKEN"]);
  assert.deepEqual(await deleteSecret("a b", "B_TOKEN"), ["B_TOKEN"]);
  assert.deepEqual(await clearSecrets("a b"), ["B_TOKEN"]);
  assert.deepEqual(seen.map((s) => [s.method, s.url]), [["PUT", "/v1/admin/profiles/a%20b/env"], ["GET", "/v1/admin/profiles/a%20b/secrets"], ["PUT", "/v1/admin/profiles/a%20b/secrets/B_TOKEN"], ["DELETE", "/v1/admin/profiles/a%20b/secrets/B_TOKEN"], ["DELETE", "/v1/admin/profiles/a%20b/secrets"]]);
  assert.deepEqual(JSON.parse(seen[0]!.body!), { env: { X: "1" }, pathDirs: ["/d"] });
  assert.deepEqual(JSON.parse(seen[2]!.body!), { value: "made-up" });
  assert.equal(seen[3]!.body, undefined);
  globalThis.fetch = async () => Response.json({ error: "X is already a plain environment variable of this profile" }, { status: 409 });
  await assert.rejects(putSecret("p", "X", "v"), (e: { status?: number; message: string }) => e.status === 409 && /already a plain/.test(e.message));
});

test("answerCard: POST …/card 본문 그대로, 204는 값 없음, 오류는 status가 붙는다", async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = async (url, init) => { seen.push({ url: String(url), init: init! }); return new Response(null, { status: 204 }); };
  assert.equal(await answerCard("/v1/sessions/p/s", { id: "c1", approve: true }), undefined);
  assert.equal(seen[0]!.url, "/v1/sessions/p/s/card");
  assert.equal(seen[0]!.init.method, "POST");
  assert.equal(seen[0]!.init.body, '{"id":"c1","approve":true}');
  globalThis.fetch = async () => new Response(JSON.stringify({ error: "card already answered" }), { status: 409 });
  await assert.rejects(answerCard("/x", { id: "c1" }), (e: { status?: number; message?: string }) => e.status === 409 && e.message === "card already answered");
});
