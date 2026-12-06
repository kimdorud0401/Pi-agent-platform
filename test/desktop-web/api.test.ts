import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { attachStream, history, sendStream } from "../../desktop/web/src/api.ts";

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

test("sendStream: 이미 중단된 신호는 무시하고 보낸다(읽기를 기다리는 사이 화면을 떠나도 메시지는 간다), 살아 있는 신호는 넘긴다", async () => {
  const sent: Array<AbortSignal | undefined> = [];
  globalThis.fetch = async (_u, init) => {
    if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError"); // what fetch does with an aborted signal
    sent.push(init?.signal ?? undefined);
    return new Response('data: {"type":"done","text":"a"}\n\n', { status: 200 });
  };
  const gone = new AbortController();
  gone.abort();
  await sendStream("/x", { message: "m" }, () => {}, gone.signal);
  const live = new AbortController();
  await sendStream("/x", { message: "m" }, () => {}, live.signal);
  assert.deepEqual(sent, [undefined, live.signal]);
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
