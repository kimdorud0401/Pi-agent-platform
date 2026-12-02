import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { bridgeSender } from "../../src/gateway/schedules.ts";
import { fakeMessenger, mkBridge } from "./env.ts";

const nfsRoot = mkdtempSync(path.join(tmpdir(), "bridge-send-"));
after(() => rmSync(nfsRoot, { recursive: true, force: true }));
const base = { gatewayUrl: "http://127.0.0.1:9", bridgeKey: "k", nfsRoot };
const send = (port: number, body: string, token?: string) => new Promise<{ status: number; text: string }>((res, rej) => {
  const r = http.request({ host: "127.0.0.1", port, method: "POST", path: "/internal/send", headers: { "content-type": "application/json", ...(token !== undefined ? { "x-internal-token": token } : {}) } }, (m) => {
    let text = "";
    m.setEncoding("utf8").on("data", (c) => (text += c)).on("end", () => res({ status: m.statusCode!, text }));
  });
  r.on("error", rej);
  r.end(body);
});

test("/internal/send: 맞는 토큰이면 메신저로 보내고 긴 글은 나눔; 틀린 토큰·빈 몸은 거절", async () => {
  const m = await fakeMessenger();
  const b = await mkBridge({ ...base, replyUrl: m.url, internalToken: "secret-token", maxReplyChars: 10 });
  const body = JSON.stringify({ conversation: "c1", text: "첫째 줄\n둘째 줄이 깁니다" });
  for (const t of [undefined, "", "secret-tokeX", "secret-token-longer"]) assert.equal((await send(b.port, body, t)).status, 401);
  assert.equal(m.got.length, 0);
  assert.equal((await send(b.port, "{not json", "secret-token")).status, 400);
  assert.equal((await send(b.port, JSON.stringify({ conversation: "c1", text: "" }), "secret-token")).status, 400);
  assert.equal((await send(b.port, JSON.stringify({ conversation: "x".repeat(201), text: "a" }), "secret-token")).status, 400);
  assert.equal((await send(b.port, body, "secret-token")).status, 204);
  assert.deepEqual(m.got, [{ conversation: "c1", text: "첫째 줄\n" }, { conversation: "c1", text: "둘째 줄이 깁니다" }]);
  assert.ok(m.signed.every(Boolean));

  // The gateway side: the same route through bridgeSender, and a refused token is a failed send.
  await bridgeSender(`http://127.0.0.1:${b.port}/`, "secret-token")("c2", "짧은 답");
  assert.deepEqual(m.got.at(-1), { conversation: "c2", text: "짧은 답" });
  await assert.rejects(bridgeSender(`http://127.0.0.1:${b.port}`, "wrong")("c2", "x"), /messenger bridge answered 401/);
  await assert.rejects(bridgeSender("http://127.0.0.1:9", "t")("c2", "x"), /messenger bridge unreachable/);
});

test("/internal/send: 메신저가 실패하면 502, INTERNAL_TOKEN이 없으면 경로가 없음", async () => {
  const bad = await fakeMessenger("500");
  const b = await mkBridge({ ...base, replyUrl: bad.url, internalToken: "secret-token" });
  assert.deepEqual(await send(b.port, JSON.stringify({ conversation: "c1", text: "a" }), "secret-token"), { status: 502, text: JSON.stringify({ error: "messenger send failed" }) });
  const off = await mkBridge({ ...base, replyUrl: bad.url });
  assert.equal((await send(off.port, JSON.stringify({ conversation: "c1", text: "a" }), "")).status, 404);
});
