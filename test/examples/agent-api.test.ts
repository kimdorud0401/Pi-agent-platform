import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { ApiError, agentClient } from "../../examples/agent-api/client.ts";

const seen: { method: string; url: string; auth?: string; body: string }[] = [];
const sse = (...events: unknown[]) => events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
const srv = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c)).on("end", () => {
    seen.push({ method: req.method!, url: req.url!, auth: req.headers.authorization, body });
    const json = (code: number, o: unknown) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(o));
    if (req.headers.authorization !== "Bearer ak_ok") return json(401, { error: "unauthorized" });
    if (req.url === "/v1/profiles") return json(200, [{ name: "p1" }]);
    if (req.method === "POST" && req.url === "/v1/sessions") return json(200, { id: "s1", ...JSON.parse(body) });
    if (req.method === "DELETE") return void res.writeHead(204).end();
    res.writeHead(200, { "content-type": "text/event-stream" });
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
