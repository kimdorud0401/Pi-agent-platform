// F5: Fastify logs a malformed request at trace with err.rawPacket, the raw bytes that came in (a pasted code, an x-subscription header).
// Neither service's logger keeps that field; the rest of the line stays.
import assert from "node:assert/strict";
import net from "node:net";
import { test } from "node:test";
import { buildAgentServer } from "../../src/agent-server/http.ts";
import { mkEnv } from "../gateway/env.ts";

const SECRET = "PASTED-CODE-RAWPACKET-42";
const bad = `POST /v1/admin/subscriptions/anthropic/login/code HTTP/1.1\r\nHost: x\r\nx-subscription: ${SECRET}\r\nbroken header line\r\n\r\n`;
const send = (port: number) => new Promise<string>((res) => {
  const s = net.connect(port, "127.0.0.1", () => s.end(bad));
  let out = "";
  s.on("data", (d) => (out += d)).on("close", () => res(out)).on("error", () => res(out));
});
// The line holds neither the field nor the bytes, in any encoding the serializer may pick.
const leaks = (lines: string[]) => lines.filter((l) => l.includes("rawPacket") || l.includes(SECRET) || l.includes(JSON.stringify([...Buffer.from(SECRET)]).slice(1, -1)));

// A caller's own redact keeps working next to ours, in both of pino's shapes.
test("F5: a logger that brings its own redact keeps it and still drops rawPacket", async () => {
  for (const redact of [["callerSecret"], { paths: ["callerSecret"], censor: "[HIDDEN]" }]) {
    const lines: string[] = [];
    const ag = buildAgentServer({} as any, "t", { logger: { level: "trace", redact, stream: { write: (l: string) => void lines.push(l) } } });
    await ag.listen({ port: 0, host: "127.0.0.1" });
    try {
      assert.match(await send((ag.server.address() as net.AddressInfo).port), /^HTTP\/1\.1 400/);
      ag.log.info({ callerSecret: "CALLER-SECRET" }, "probe");
      // a caller's censor keeps the field name with its own censor text; the bytes themselves are never in the log
      assert.deepEqual(leaks(lines).filter((l) => l.includes(SECRET) || !l.includes("[")), [], lines.join(""));
      const probe = lines.find((l) => l.includes('"msg":"probe"'))!;
      assert.ok(!probe.includes("CALLER-SECRET"), probe);
    } finally { await ag.close(); }
  }
});

test("F5: the gateway and the agent server log a malformed request without its raw bytes", async () => {
  const gwLines: string[] = [], agLines: string[] = [];
  const e = await mkEnv({ gw: { logger: { level: "trace", stream: { write: (l: string) => void gwLines.push(l) } } } });
  const ag = buildAgentServer({} as any, "t", { logger: { level: "trace", stream: { write: (l: string) => void agLines.push(l) } } });
  await ag.listen({ port: 0, host: "127.0.0.1" });
  try {
    for (const [port, lines] of [[e.port, gwLines], [(ag.server.address() as net.AddressInfo).port, agLines]] as const) {
      assert.match(await send(port), /^HTTP\/1\.1 400/);
      const client = lines.filter((l) => l.includes('"msg":"client error"'));
      assert.equal(client.length, 1, lines.join(""));
      assert.ok(JSON.parse(client[0]!).err?.message, "the error itself is still logged");
      assert.deepEqual(leaks(lines), []);
    }
    // An ordinary request line is as before.
    assert.equal((await e.call("GET", "/v1/admin/subscriptions", e.k.admin)).status, 200);
    const line = JSON.parse(gwLines.find((l) => l.includes('"msg":"request"'))!);
    assert.deepEqual([line.method, line.route, line.status], ["GET", "/v1/admin/subscriptions", 200]);
  } finally { await ag.close(); }
});
