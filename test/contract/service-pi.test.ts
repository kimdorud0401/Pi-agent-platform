// End-to-end contract: gateway -> two agent servers -> real Pi (needs env PI_CLI). Public HTTP API only.
// Pid tracking: the agent servers get a thin adapter that records every pid the real Pi adapter starts.
import assert from "node:assert/strict";
import http from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import net from "node:net";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildAgentServer } from "../../src/agent-server/http.ts";
import { piAdapter } from "../../src/agent-server/pi-adapter.ts";
import { SessionManager } from "../../src/agent-server/session-manager.ts";
import { buildGateway } from "../../src/gateway/http.ts";
import { KeyStore } from "../../src/gateway/keys.ts";
import { UserStore } from "../../src/gateway/users.ts";
import { paths } from "../../src/shared/paths.ts";
import { startFakeModel } from "../fixtures/fake-model.mjs";

const TOKEN = "internal-secret";
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const freePort = () => new Promise<number>((res) => {
  const s = net.createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); });
});

test("실제 Pi: 관문 -> 에이전트 서버 둘 -> Pi 전체 흐름", { skip: !process.env.PI_CLI, timeout: 60_000 }, async () => {
  const model = await startFakeModel();
  const root = mkdtempSync(path.join(tmpdir(), "svc-pi-"));
  const nfsRoot = path.join(root, "nfs"), logRoot = path.join(root, "logs");
  const p = paths(nfsRoot, logRoot);
  mkdirSync(path.join(p.profileDir("p"), "agent"), { recursive: true });
  writeFileSync(path.join(p.profileDir("p"), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.5.2", model: "internal/fake" }));
  writeFileSync(path.join(p.profileDir("p"), "agent", "models.json"),
    JSON.stringify({ providers: { internal: { baseUrl: model.baseUrl, api: "openai-completions", apiKey: "dummy", models: [{ id: "fake" }] } } }));
  const keys = new KeyStore(path.join(p.authDir, "keys.json"));
  const issue = async (subject: string, extra: object = {}) => (await keys.issue({ subject, profiles: ["p"], ...extra })).key;
  const writer = await issue("wendy", { canWriteBaseSession: true });
  const alice = await issue("alice");
  const bob = await issue("bob");

  const pids = new Set<number>();
  const adapter = { ...piAdapter, start: async (spec: any) => { const h = await piAdapter.start(spec); pids.add((h as any).pid); return h; } };
  const closers: (() => Promise<unknown>)[] = [];
  try {
    for (let i = 0; i < 2; i++) {
      const port = await freePort();
      const mgr = new SessionManager({
        nfsRoot, logRoot, serverId: `srv${i}`, addr: `127.0.0.1:${port}`, maxActive: 10, localRunDir: path.join(root, `local${i}`),
        adapters: { pi: adapter }, cliPathFor: () => process.env.PI_CLI!,
      });
      const app = buildAgentServer(mgr, TOKEN, { maxActive: 10 });
      await mgr.start();
      await app.listen({ port, host: "127.0.0.1" });
      closers.push(async () => { await app.close(); await mgr.stop(); });
    }
    const gw = buildGateway({ nfsRoot, logRoot, internalToken: TOKEN, keys, users: new UserStore(path.join(p.authDir, "users.json"), []) });
    await gw.listen({ port: 0, host: "127.0.0.1" });
    closers.push(() => gw.close());
    const gwPort = (gw.server.address() as net.AddressInfo).port;
    const call = (method: string, url: string, key: string, body?: unknown) => new Promise<{ status: number; text: string; json: any }>((res, rej) => {
      const data = body === undefined ? undefined : JSON.stringify(body);
      const r = http.request({ host: "127.0.0.1", port: gwPort, method, path: url, headers: { authorization: `Bearer ${key}`, ...(data ? { "content-type": "application/json", "content-length": Buffer.byteLength(data) } : {}) } }, (m) => {
        let text = "";
        m.setEncoding("utf8").on("data", (c) => (text += c)).on("end", () => {
          let json: any; try { json = JSON.parse(text); } catch {}
          res({ status: m.statusCode!, text, json });
        });
      });
      r.on("error", rej);
      r.end(data);
    });

    // 1. base session: two non-stream messages, both answers in history
    const base = await call("POST", "/v1/sessions", writer, { profile: "p", base: true, lot: "L1" });
    assert.equal(base.status, 200, base.text);
    const bid = base.json.id as string;
    for (const msg of ["base one", "base two"]) {
      const r = await call("POST", `/v1/sessions/p/${bid}/messages`, writer, { message: msg, stream: false });
      assert.equal(r.status, 200, r.text);
      assert.match(r.json.text, /from the fake model/);
    }
    const h1 = await call("GET", `/v1/sessions/p/${bid}/messages`, writer);
    assert.equal(h1.status, 200, h1.text);
    assert.ok(h1.text.includes("base one") && h1.text.includes("base two"));
    assert.equal((h1.text.match(/from the fake model/g) ?? []).length, 2, "two assistant answers");

    // 2. copy with a user key, stream to the copy; base history unchanged
    const cp = await call("POST", `/v1/sessions/p/${bid}/copy`, alice, { name: "mine" });
    assert.equal(cp.status, 200, cp.text);
    const cid = cp.json.id as string;
    const s = await call("POST", `/v1/sessions/p/${cid}/messages`, alice, { message: "copy only", stream: true });
    assert.equal(s.status, 200, s.text);
    const ev = s.text.split("\n\n").filter((b) => b.startsWith("data: ")).map((b) => JSON.parse(b.slice(6)));
    assert.ok(ev.some((e) => e.type === "text"), "streamed text events");
    assert.equal(ev.at(-1).type, "done", s.text);
    assert.match(ev.at(-1).text, /from the fake model/);
    const h2 = await call("GET", `/v1/sessions/p/${bid}/messages`, writer);
    assert.equal(h2.text, h1.text, "base history unchanged");
    assert.ok((await call("GET", `/v1/sessions/p/${cid}/messages`, alice)).text.includes("base one"), "copy carries base history");

    // 3. permissions
    assert.equal((await call("POST", `/v1/sessions/p/${bid}/messages`, alice, { message: "no" })).status, 403);
    const other = await call("GET", `/v1/sessions/p/${cid}/messages`, bob);
    assert.equal(other.status, 403, other.text);

    // 4. lot summary is prepended to the next message the model sees
    mkdirSync(p.lotOut("L1"), { recursive: true });
    writeFileSync(path.join(p.lotOut("L1"), "summary.md"), "SUMMARY-BODY");
    const r4 = await call("POST", `/v1/sessions/p/${cid}/messages`, alice, { message: "after summary" });
    assert.equal(r4.status, 200, r4.text);
    const lastUser = [...(model.lastBody().messages ?? [])].reverse().find((m: any) => m.role === "user");
    const content = typeof lastUser.content === "string" ? lastUser.content : lastUser.content.map((c: any) => c.text ?? "").join("");
    assert.ok(content.startsWith("[lot 현황 요약]"), content);
    assert.ok(content.includes("SUMMARY-BODY") && content.includes("after summary"));

    // 5. owner deletes the copy; it leaves the list
    assert.equal((await call("DELETE", `/v1/sessions/p/${cid}`, alice)).status, 204);
    const list = await call("GET", "/v1/sessions?profile=p", alice);
    assert.ok(!list.json.some((x: any) => x.id === cid), list.text);

    // 5b. MCP: create -> message -> history, same stack and same real Pi
    const client = new Client({ name: "contract", version: "0.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${gwPort}/mcp`), { requestInit: { headers: { authorization: `Bearer ${alice}` } } }));
    assert.equal((await client.listTools()).tools.length, 7); // the SDK client checks structuredContent against outputSchema only after listTools
    const created: any = await client.callTool({ name: "create_session", arguments: { profile: "p" } });
    assert.notEqual(created.isError, true, JSON.stringify(created));
    assert.equal(created.structuredContent.owner, "alice");
    const mid = created.structuredContent.id as string;
    const sent: any = await client.callTool({ name: "send_message", arguments: { profile: "p", id: mid, message: "mcp one" } });
    assert.notEqual(sent.isError, true, JSON.stringify(sent));
    assert.match(sent.structuredContent.text, /from the fake model/);
    const hist: any = await client.callTool({ name: "get_history", arguments: { profile: "p", id: mid } });
    assert.notEqual(hist.isError, true, JSON.stringify(hist));
    const histText = JSON.stringify(hist.structuredContent.messages);
    assert.ok(histText.includes("mcp one") && histText.includes("from the fake model"), histText);
    await client.close();

    // 6. stop everything; no Pi process started by this test survives
    assert.ok(pids.size > 0, "tracked at least one Pi pid");
    assert.ok([...pids].some(alive), "a tracked Pi was still running before shutdown");
  } finally {
    for (const c of closers.reverse()) await c().catch(() => {});
    await model.close();
    rmSync(root, { recursive: true, force: true });
  }
  for (let i = 0; i < 50 && [...pids].some(alive); i++) await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual([...pids].filter(alive), [], "all tracked Pi processes are gone");
});
