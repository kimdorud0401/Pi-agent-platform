// Real-Pi contract: a command (stdio) MCP server registered and assigned through the admin API is started by Pi with the arguments
// and environment values exactly as typed (needs env PI_CLI).
import assert from "node:assert/strict";
import http from "node:http";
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

const TOKEN = "internal-secret", PW = "pw-secret1";
const SERVER = path.resolve(import.meta.dirname, "../fixtures/mcp-stdio-server.mjs");
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("실제 Pi: 화면으로 등록·배정한 명령 서버가 뜨고, 인자와 환경 변수 값($, 맨 앞 !)이 적은 그대로 전달됨", { skip: !process.env.PI_CLI, timeout: 120_000 }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), "cmd-mcp-pi-"));
  const nfsRoot = path.join(root, "nfs"), logRoot = path.join(root, "logs");
  const p = paths(nfsRoot, logRoot);
  const keys = new KeyStore(path.join(p.authDir, "keys.json")), users = new UserStore(path.join(p.authDir, "users.json"), []);
  const key = (await keys.issue({ subject: "root", profiles: ["a"], admin: true })).key;
  await users.setPassword("root", PW);
  const model = await startFakeModel();
  const pids = new Set<number>();
  const adapter = { ...piAdapter, start: async (spec: any) => { const h = await piAdapter.start(spec); pids.add((h as any).pid); return h; } };
  const cfg = { nfsRoot, logRoot, serverId: "srv", addr: "", maxActive: 10, extraPathRoots: [], localRunDir: path.join(root, "local"), adapters: { pi: adapter }, cliPathFor: () => process.env.PI_CLI!, leaseTtlMs: 30_000, renewMs: 500 };
  const mgr = new SessionManager(cfg);
  const app = buildAgentServer(mgr, TOKEN, { maxActive: 10 });
  await app.listen({ port: 0, host: "127.0.0.1" });
  cfg.addr = `127.0.0.1:${(app.server.address() as net.AddressInfo).port}`;
  await mgr.start();
  const gw = buildGateway({ nfsRoot, logRoot, internalToken: TOKEN, keys, users, mcpCommandServers: true });
  await gw.listen({ port: 0, host: "127.0.0.1" });
  const port = (gw.server.address() as net.AddressInfo).port;
  const call = (method: string, url: string, body?: unknown) => new Promise<{ status: number; text: string; json: any }>((res, rej) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const r = http.request({ host: "127.0.0.1", port, method, path: url, headers: { authorization: `Bearer ${key}`, ...(data ? { "content-type": "application/json", "content-length": Buffer.byteLength(data) } : {}) } }, (m) => {
      let text = "";
      m.setEncoding("utf8").on("data", (c) => (text += c)).on("end", () => { let json: any; try { json = JSON.parse(text); } catch {} res({ status: m.statusCode!, text, json }); });
    });
    r.on("error", rej);
    r.end(data);
  });
  try {
    const dir = p.profileDir("a");
    mkdirSync(path.join(dir, "agent"), { recursive: true });
    writeFileSync(path.join(dir, "agent", "models.json"), JSON.stringify({ providers: { internal: { baseUrl: model.baseUrl, api: "openai-completions", apiKey: "dummy", models: [{ id: "fake" }] } } }));
    writeFileSync(path.join(dir, "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1.5.2", model: "internal/fake", piContextFiles: false, piExtensions: false, idleTimeoutSec: 2, piMcp: false }));
    // $NOPE names no variable: unescaped, Pi would refuse to start the server (E7-0).
    const args = [SERVER, "--root", "$NOPE/x", "!bang"], env = { E_KEY: "a$NOPE$b", E_BANG: "!echo hi" };
    const reg = await call("POST", "/v1/admin/mcp-servers", { name: "files", command: process.execPath, args, env, password: PW });
    assert.equal(reg.status, 201, reg.text);
    const put = await call("PUT", "/v1/admin/profiles/a/mcp", { servers: ["files"] });
    assert.equal(put.status, 200, put.text);
    const s = await call("POST", "/v1/sessions", { profile: "a" });
    assert.equal(s.status, 200, s.text);
    model.queueToolCall("mcp__files__show", {});
    const r = await call("POST", `/v1/sessions/a/${s.json.id}/messages`, { message: "show", stream: false, timeoutSec: 60 });
    assert.equal(r.status, 200, r.text);
    const out = JSON.stringify((model.lastBody().messages ?? []).filter((x: any) => x.role === "tool").map((x: any) => x.content));
    const shown = JSON.parse(JSON.parse(out)[0]);
    assert.deepEqual(shown, { argv: args.slice(1), env }, out);
  } finally {
    await gw.close().catch(() => {}); await app.close().catch(() => {}); await mgr.stop().catch(() => {});
    await model.close();
    for (let i = 0; i < 50 && [...pids].some(alive); i++) await sleep(100);
    rmSync(root, { recursive: true, force: true });
  }
});
