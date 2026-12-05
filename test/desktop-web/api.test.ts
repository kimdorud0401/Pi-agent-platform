import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { sendStream } from "../../desktop/web/src/api.ts";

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
