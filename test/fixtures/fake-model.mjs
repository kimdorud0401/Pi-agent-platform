// Fake OpenAI-compatible chat-completions server (SSE) for tests.
// Mode "stall": the answer's first chunk goes out at once, the rest only after release() (a turn held mid-stream).
import http from "node:http";

export async function startFakeModel() {
  let mode = "ok";
  const bodies = [];
  const toolQueue = [];
  const held = []; // "stall" answers waiting for release()
  const server = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => {
      try {
        bodies.push(JSON.parse(b || "{}"));
      } catch {
        bodies.push({});
      }
      if (mode === "hang") return; // never answer; close() destroys the socket
      if (mode === "fail") {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "fake model failure" } }));
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      const chunk = (delta, fin = null) =>
        res.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", model: "fake", choices: [{ index: 0, delta, finish_reason: fin }] })}\n\n`);
      const call = toolQueue.shift();
      if (mode === "emptyLength" || mode === "thinkingLength") { // cut off by the token limit before any text (thinkingLength: while thinking)
        chunk({ role: "assistant", ...(mode === "thinkingLength" ? { reasoning_content: "thinking about it" } : {}) });
        chunk({}, "length");
      } else if (call && call.name !== "__text__") { // queueToolCall("__text__", {}) queues a plain text answer
        chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call_${bodies.length}`, type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } }] });
        chunk({}, "tool_calls");
      } else {
        chunk({ role: "assistant", content: `reply ${bodies.length} ` });
        if (mode === "stall") return void held.push(() => { chunk({ content: "from the fake model" }); chunk({}, "stop"); finish(); });
        chunk({ content: "from the fake model" });
        chunk({}, "stop");
      }
      finish();
      function finish() {
        res.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", model: "fake", choices: [], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } })}\n\n`);
        res.end("data: [DONE]\n\n");
      }
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  return {
    port,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    calls: () => bodies.length,
    bodies: () => bodies,
    lastBody: () => bodies.at(-1),
    setMode: (m) => void (mode = m),
    queueToolCall: (name, args) => void toolQueue.push({ name, args }),
    release: () => { for (const f of held.splice(0)) f(); },
    close: () =>
      new Promise((r) => {
        server.close(() => r());
        server.closeAllConnections();
      }),
  };
}
