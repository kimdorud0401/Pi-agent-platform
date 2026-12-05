import "../fixtures/subscription/offline.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import net from "node:net";
import { mkdtempSync, existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createRelay, type Relay } from "../../src/agent-server/subscription-relay.ts";
import { encodeHandoff } from "../../src/shared/subscription.ts";
import { startFakeProvider } from "../fixtures/subscription/fake-provider.mjs";

const REAL = "sk-ant-oat01-REALTOKEN-xyz", CODEX = "x.cGF5bG9hZA.REALCODEX";
const FAR = Date.now() + 3_600_000;

// A scripted upstream: records what arrives, answers as `mode` says.
type Seen = { method: string; url: string; headers: http.IncomingHttpHeaders; body: Buffer };
let mode: "ok" | "stream" | "429" | "302" | "hang" | "echoheader" = "ok";
let closedUp = 0;
const seen: Seen[] = [];
const upstream = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    seen.push({ method: req.method!, url: req.url!, headers: req.headers, body: Buffer.concat(chunks) });
    if (mode === "429") return void res.writeHead(429, { "retry-after": "7", "set-cookie": "a=b", "x-leak": REAL }).end(`{"leak":"${REAL}"}`);
    if (mode === "302") return void res.writeHead(302, { location: "http://example.invalid/" }).end();
    if (mode === "echoheader") return void res.writeHead(200, { "x-echo": `Bearer ${REAL}`, "x-keep": "1", "set-cookie": "c=d" }).end("ok");
    if (mode === "hang") { res.on("close", () => closedUp++); res.writeHead(200); res.write("first"); return; }
    if (mode === "stream") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      let i = 0;
      const t = setInterval(() => { res.write(`chunk${i}`); if (++i === 3) { clearInterval(t); res.end(); } }, 200);
      return;
    }
    res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
  });
});
await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
const UP = `http://127.0.0.1:${(upstream.address() as net.AddressInfo).port}`;
const logs: string[] = [];
let now = Date.now();
function make(extra: Parameters<typeof createRelay>[0] = {}): Relay {
  return createRelay({ upstreams: { anthropic: `${UP}/api.anthropic.com/v1/messages?beta=true`, "openai-codex": `${UP}/chatgpt.com/backend-api/codex/responses` }, log: (m) => logs.push(m), now: () => now, ...extra });
}
const relay = make();
after(async () => { await relay.close(); upstream.closeAllConnections(); upstream.close(); });

type Res = { status: number; headers: http.IncomingHttpHeaders; body: string; chunks: { at: number; text: string }[] };
function call(base: string, o: { method?: string; path?: string; token?: string; headers?: http.OutgoingHttpHeaders; body?: Buffer | string; onFirst?: () => void }): Promise<Res> {
  return new Promise((resolve, reject) => {
    const u = new URL(base);
    const req = http.request({ host: u.hostname, port: u.port, method: o.method ?? "POST", path: o.path ?? "/v1/messages?beta=true", headers: { ...(o.token ? { authorization: `Bearer ${o.token}` } : {}), ...o.headers } }, (res) => {
      const chunks: Res["chunks"] = [];
      let body = "";
      res.on("data", (d) => { chunks.push({ at: Date.now(), text: String(d) }); body += d; if (chunks.length === 1) o.onFirst?.(); });
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body, chunks }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end(o.body ?? "{}");
  });
}
const give = (r: Relay, h: Parameters<typeof encodeHandoff>[0]) => r.accept(encodeHandoff(h)!);
let rev = 1;
const login = (r: Relay, access = REAL, expires = FAR) => give(r, { anthropic: { rev: ++rev, access, expires }, "openai-codex": { rev: rev, access: CODEX, expires, accountId: "acct-REAL" } });

test("the port opens at the first register, not before", async () => {
  const r = make();
  assert.equal(r.address(), null);
  const reg = await r.register("anthropic");
  assert.equal(reg.baseUrl, r.address());
  assert.match(reg.baseUrl, /^http:\/\/127\.0\.0\.1:\d+$/);
  await r.close();
});

test("only the exact target passes; anything else is 404 and nothing reaches the upstream", async () => {
  const { token, baseUrl } = await relay.register("anthropic");
  login(relay);
  seen.length = 0;
  for (const [method, path] of [["POST", "/v1/messages"], ["POST", "/v1/messages?beta=true&x=1"], ["POST", "/v1/%6dessages?beta=true"], ["POST", "//v1/messages?beta=true"],
    ["GET", "/v1/messages?beta=true"], ["POST", "http://evil/v1/messages?beta=true"], ["POST", "/codex/responses"]] as const) {
    const r = await call(baseUrl, { method, path, token });
    assert.equal(r.status, 404, `${method} ${path}`);
  }
  assert.equal((await call(baseUrl, { token: "sk-ant-oat01-unregistered" })).status, 404);
  assert.equal(seen.length, 0);
  assert.equal((await call(baseUrl, { token })).status, 200);
  assert.equal(seen.length, 1);
});

test("the real token and account id replace the dummy; headers and body bytes pass as they are", async () => {
  const a = await relay.register("anthropic"), c = await relay.register("openai-codex");
  login(relay);
  seen.length = 0;
  const body = Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x00, 0xff, 0x10]); // zstd-looking bytes
  await call(a.baseUrl, { token: a.token, body, headers: { "anthropic-beta": "oauth-2025", cookie: "s=1", "x-drop": "1", connection: "x-drop", "content-type": "application/octet-stream" } });
  assert.equal(seen[0]!.headers.authorization, `Bearer ${REAL}`);
  assert.equal(seen[0]!.headers["anthropic-beta"], "oauth-2025");
  assert.equal(seen[0]!.headers.cookie, undefined);
  assert.equal(seen[0]!.headers["x-drop"], undefined);
  assert.notEqual(seen[0]!.headers.host, new URL(a.baseUrl).host);
  assert.deepEqual(seen[0]!.body, body);
  assert.equal(seen[0]!.url, "/api.anthropic.com/v1/messages?beta=true");
  await call(c.baseUrl, { path: "/codex/responses", token: c.token, headers: { "chatgpt-account-id": "session" } });
  assert.equal(seen[1]!.headers.authorization, `Bearer ${CODEX}`);
  assert.equal(seen[1]!.headers["chatgpt-account-id"], "acct-REAL");
});

test("two authorization headers are 400", async () => {
  const { token, baseUrl } = await relay.register("anthropic");
  login(relay);
  seen.length = 0;
  const u = new URL(baseUrl);
  const out = await new Promise<string>((resolve) => {
    const s = net.connect(Number(u.port), "127.0.0.1", () => s.write(`POST /v1/messages?beta=true HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${token}\r\nAuthorization: Bearer ${token}\r\nContent-Length: 2\r\n\r\n{}`));
    let b = "";
    s.on("data", (d) => (b += d));
    s.on("close", () => resolve(b));
  });
  assert.match(out, /^HTTP\/1.1 400/);
  assert.equal(seen.length, 0);
});

test("a stream arrives in pieces", async () => {
  const { token, baseUrl } = await relay.register("anthropic");
  login(relay);
  mode = "stream";
  const r = await call(baseUrl, { token });
  mode = "ok";
  assert.equal(r.body, "chunk0chunk1chunk2");
  assert.equal(r.chunks.length, 3);
  assert.ok(r.chunks[2]!.at - r.chunks[0]!.at >= 250);
});

test("a client that leaves ends the upstream call", async () => {
  const { token, baseUrl } = await relay.register("anthropic");
  login(relay);
  mode = "hang";
  closedUp = 0;
  const u = new URL(baseUrl);
  await new Promise<void>((resolve) => {
    const req = http.request({ host: u.hostname, port: u.port, method: "POST", path: "/v1/messages?beta=true", headers: { authorization: `Bearer ${token}` } }, (res) => { res.once("data", () => { req.destroy(); resolve(); }); });
    req.on("error", () => {});
    req.end("{}");
  });
  for (let i = 0; i < 50 && !closedUp; i++) await new Promise((r) => setTimeout(r, 40));
  mode = "ok";
  assert.equal(closedUp, 1);
});

test("no login and an expired token are two different 401s, and nothing goes upstream", async () => {
  const r = make();
  const { token, baseUrl } = await r.register("anthropic");
  seen.length = 0;
  let res = await call(baseUrl, { token });
  assert.equal(res.status, 401);
  assert.match(res.body, /subscription-login-required/);
  give(r, { anthropic: { rev: 1, access: REAL, expires: now - 1 } });
  res = await call(baseUrl, { token });
  assert.equal(res.status, 401);
  assert.match(res.body, /subscription-token-expired/);
  assert.equal(JSON.parse(res.body).type, "error");
  assert.equal(seen.length, 0);
  assert.equal(res.body.includes(REAL), false);
  const c = await r.register("openai-codex");
  assert.match((await call(c.baseUrl, { path: "/codex/responses", token: c.token })).body, /"code":"subscription-login-required"/);
  await r.close();
});

test("a failing upstream answer is replaced; only the status and retry-after stay", async () => {
  const { token, baseUrl } = await relay.register("anthropic");
  login(relay);
  mode = "429";
  const r = await call(baseUrl, { token });
  assert.equal(r.status, 429);
  assert.equal(r.headers["retry-after"], "7");
  assert.equal(r.headers["set-cookie"], undefined);
  assert.equal(r.headers["x-leak"], undefined);
  assert.equal(r.body.includes(REAL), false);
  assert.match(r.body, /upstream 429/);
  mode = "302";
  const f = await call(baseUrl, { token });
  assert.equal(f.status, 302);
  assert.match(f.body, /upstream 302/);
  assert.equal(f.headers.location, undefined);
  mode = "echoheader";
  const h = await call(baseUrl, { token });
  assert.equal(h.headers["x-echo"], undefined);
  assert.equal(h.headers["x-keep"], "1");
  assert.equal(h.headers["set-cookie"], undefined);
  mode = "ok";
});

test("an upgrade request is 404", async () => {
  const { baseUrl } = await relay.register("anthropic");
  const u = new URL(baseUrl);
  const out = await new Promise<string>((resolve) => {
    const s = net.connect(Number(u.port), "127.0.0.1", () => s.write("GET /v1/messages?beta=true HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n"));
    let b = "";
    s.on("data", (d) => (b += d));
    s.on("close", () => resolve(b));
  });
  assert.match(out, /^HTTP\/1.1 404/);
});

test("the concurrency limit answers 503", async () => {
  const r = make({ maxConcurrent: 2 });
  const { token, baseUrl } = await r.register("anthropic");
  give(r, { anthropic: { rev: 1, access: REAL, expires: FAR } });
  mode = "hang";
  const u = new URL(baseUrl);
  const open: http.ClientRequest[] = [];
  for (let i = 0; i < 2; i++) await new Promise<void>((resolve) => {
    const req = http.request({ host: u.hostname, port: u.port, method: "POST", path: "/v1/messages?beta=true", headers: { authorization: `Bearer ${token}` } }, (res) => res.once("data", () => resolve()));
    req.on("error", () => {});
    req.end("{}");
    open.push(req);
  });
  assert.equal((await call(baseUrl, { token })).status, 503);
  for (const q of open) q.destroy();
  mode = "ok";
  await r.close();
});

test("release removes one token; a re-registered token survives the old release", async () => {
  const first = await relay.register("anthropic");
  login(relay);
  assert.equal((await call(first.baseUrl, { token: first.token })).status, 200);
  first.release();
  assert.equal((await call(first.baseUrl, { token: first.token })).status, 404);
  const second = await relay.register("anthropic");
  assert.equal((await call(second.baseUrl, { token: second.token })).status, 200);
  first.release();
  assert.equal((await call(second.baseUrl, { token: second.token })).status, 200);
});

test("rev: lower and equal values are ignored, a higher one without a token clears, garbage does not throw", async () => {
  const r = make();
  const { token, baseUrl } = await r.register("anthropic");
  give(r, { anthropic: { rev: 5, access: REAL, expires: FAR } });
  seen.length = 0;
  give(r, { anthropic: { rev: 4, access: "sk-other", expires: FAR } });
  give(r, { anthropic: { rev: 3 } });
  give(r, { anthropic: { rev: 5, access: "sk-same-rev", expires: FAR } });
  await call(baseUrl, { token });
  assert.equal(seen[0]!.headers.authorization, `Bearer ${REAL}`);
  logs.length = 0;
  assert.doesNotThrow(() => r.accept("%%%"));
  assert.ok(logs.includes("subscription hand-off ignored: all"));
  assert.equal((await call(baseUrl, { token })).status, 200);
  give(r, { anthropic: { rev: 6 } });
  assert.equal((await call(baseUrl, { token })).status, 401);
  give(r, { anthropic: { rev: 6, access: REAL, expires: FAR } }); // same rev as the clear: still cleared
  assert.equal((await call(baseUrl, { token })).status, 401);
  await r.close();
});

test("Review Focus 4: a logout during a stream does not cut it; the next call is told to log in", async () => {
  const r = make();
  const { token, baseUrl } = await r.register("anthropic");
  give(r, { anthropic: { rev: 1, access: REAL, expires: FAR } });
  mode = "stream";
  const res = await call(baseUrl, { token, onFirst: () => give(r, { anthropic: { rev: 2 } }) });
  mode = "ok";
  assert.equal(res.body, "chunk0chunk1chunk2");
  const next = await call(baseUrl, { token });
  assert.equal(next.status, 401);
  assert.match(next.body, /subscription-login-required/);
  await r.close();
});

test("no log line holds a token or the header value", async () => {
  const value = encodeHandoff({ anthropic: { rev: 99, access: REAL, expires: FAR } })!;
  logs.length = 0;
  relay.accept(value);
  relay.accept(value.slice(0, 20));
  const text = logs.join("\n");
  for (const s of [REAL, CODEX, value]) assert.equal(text.includes(s), false);
});

// The built-in upstreams, through the offline guard: the fake provider answers when FAKE_PROVIDER_URL is set; without it the guard cuts the call.
function child(env: Record<string, string | undefined>): Promise<{ out: string; guard: string }> {
  const dir = mkdtempSync(join(tmpdir(), "relay-default-"));
  const guard = join(dir, "guard.log");
  const script = `
    const { createRelay } = await import(${JSON.stringify(new URL("../../src/agent-server/subscription-relay.ts", import.meta.url).href)});
    const http = await import("node:http");
    const r = createRelay();
    r.accept(${JSON.stringify(encodeHandoff({ anthropic: { rev: 1, access: "a-real", expires: Date.now() + 1e7 }, "openai-codex": { rev: 1, access: "x.y.z", expires: Date.now() + 1e7, accountId: "acct" } }))});
    const go = async (id, path) => { const t = await r.register(id); const u = new URL(t.baseUrl);
      return new Promise((res) => { const q = http.request({ host: u.hostname, port: u.port, method: "POST", path, headers: { authorization: "Bearer " + t.token } }, (x) => { x.resume(); x.on("end", () => res(x.statusCode)); }); q.end("{}"); }); };
    console.log(await go("anthropic", "/v1/messages?beta=true"), await go("openai-codex", "/codex/responses"));
    await r.close();`;
  return new Promise((resolve) => {
    const c = spawn(process.execPath, ["--import", new URL("../fixtures/subscription/offline.mjs", import.meta.url).href, "--input-type=module", "-e", script], { env: Object.fromEntries(Object.entries({ ...process.env, GUARD_LOG: guard, ...env }).filter(([, v]) => v !== undefined)) as NodeJS.ProcessEnv });
    let out = "";
    c.stdout.on("data", (d) => (out += d));
    c.stderr.on("data", (d) => (out += d));
    c.on("close", () => { const g = existsSync(guard) ? readFileSync(guard, "utf8") : ""; rmSync(dir, { recursive: true, force: true }); resolve({ out: out.trim(), guard: g }); });
  });
}

test("the built-in upstream addresses reach the fake provider, and without it the guard cuts the call (502)", async () => {
  const fake = await startFakeProvider();
  try {
    const a = await child({ FAKE_PROVIDER_URL: fake.url });
    assert.equal(a.guard, "");
    assert.equal(a.out, "200 200");
    assert.ok(fake.seen.some((s) => s.url === "/api.anthropic.com/v1/messages?beta=true"));
    assert.ok(fake.seen.some((s) => s.url === "/chatgpt.com/backend-api/codex/responses"));
    const b = await child({ FAKE_PROVIDER_URL: undefined });
    assert.match(b.guard, /BLOCKED api\.anthropic\.com:443/);
    assert.equal(b.out, "502 502");
  } finally { fake.close(); }
});

test("an upstream that goes silent past the idle limit is cut", async () => {
  const r = make({ idleMs: 150 });
  const { token, baseUrl } = await r.register("anthropic");
  give(r, { anthropic: { rev: 1, access: REAL, expires: FAR } });
  mode = "hang";
  closedUp = 0;
  const u = new URL(baseUrl);
  const ended = await new Promise<boolean>((resolve) => {
    const req = http.request({ host: u.hostname, port: u.port, method: "POST", path: "/v1/messages?beta=true", headers: { authorization: `Bearer ${token}` } }, (res) => { res.on("data", () => {}); res.on("close", () => resolve(true)); res.on("error", () => {}); });
    req.on("error", () => resolve(true));
    req.end("{}");
  });
  mode = "ok";
  assert.ok(ended);
  await r.close();
});

// A one-off upstream for the review fixes below.
async function oneShot(handler: http.RequestListener): Promise<{ url: string; close(): void }> {
  const s = http.createServer(handler);
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(s.address() as net.AddressInfo).port}`, close: () => { s.closeAllConnections(); s.close(); } };
}

test("A1: retry-after passes only as 1-6 digits or an HTTP date, never holding the real token", async () => {
  let ra = "";
  const up = await oneShot((req, res) => { req.resume(); req.on("end", () => res.writeHead(429, { "retry-after": ra }).end()); });
  const r = make({ upstreams: { anthropic: `${up.url}/v1/messages?beta=true` } });
  const { token, baseUrl } = await r.register("anthropic");
  give(r, { anthropic: { rev: 1, access: REAL, expires: FAR } });
  const cases: [string, string | undefined][] = [
    [`Bearer ${REAL}`, undefined], [REAL, undefined], ["7", "7"], ["123456", "123456"], ["1234567", undefined], ["7 x", undefined],
    ["Wed, 21 Oct 2015 07:28:00 GMT", "Wed, 21 Oct 2015 07:28:00 GMT"], ["Wed, 21 Oct 2015 07:28:00 GMT " + REAL, undefined],
  ];
  for (const [sent, want] of cases) {
    ra = sent;
    const res = await call(baseUrl, { token });
    assert.equal(res.status, 429);
    assert.equal(res.headers["retry-after"], want, sent);
  }
  await r.close(); up.close();
});

test("B1: nothing thrown while forwarding leaves the listener; the client gets the fixed 502 and the count is released", async () => {
  const r = make({ upstreams: { anthropic: "not a url" }, maxConcurrent: 1 });
  const { token, baseUrl } = await r.register("anthropic");
  give(r, { anthropic: { rev: 1, access: REAL, expires: FAR } });
  for (let i = 0; i < 2; i++) { // the second call would be 503 if the first had kept its slot
    const res = await call(baseUrl, { token });
    assert.equal(res.status, 502);
    assert.match(res.body, /upstream 502/);
  }
  await r.close();
});

test("B8: a partial hand-off item does not clear the held token", async () => {
  const r = make();
  const { token, baseUrl } = await r.register("anthropic");
  give(r, { anthropic: { rev: 1, access: REAL, expires: FAR } });
  r.accept(Buffer.from(JSON.stringify({ anthropic: { rev: 2, expires: FAR } })).toString("base64"));
  assert.equal((await call(baseUrl, { token })).status, 200);
  give(r, { anthropic: { rev: 2, access: REAL, expires: FAR } }); // the partial item did not take rev 2
  assert.equal((await call(baseUrl, { token })).status, 200);
  await r.close();
});

test("B9: response headers named by the upstream's Connection header are dropped", async () => {
  const up = await oneShot((req, res) => { req.resume(); req.on("end", () => res.writeHead(200, { connection: "x-hop", "x-hop": "1", "x-keep": "1" }).end("ok")); });
  const r = make({ upstreams: { anthropic: `${up.url}/v1/messages?beta=true` } });
  const { token, baseUrl } = await r.register("anthropic");
  give(r, { anthropic: { rev: 1, access: REAL, expires: FAR } });
  const res = await call(baseUrl, { token });
  assert.equal(res.status, 200);
  assert.equal(res.headers["x-hop"], undefined);
  assert.equal(res.headers["x-keep"], "1");
  await r.close(); up.close();
});

test("B9: the connect limit covers a TLS handshake that never finishes", async () => {
  const sockets: net.Socket[] = [];
  const mute = net.createServer((s) => { sockets.push(s); }); // accepts TCP, never speaks TLS
  await new Promise<void>((res) => mute.listen(0, "127.0.0.1", res));
  const r = make({ upstreams: { anthropic: `https://127.0.0.1:${(mute.address() as net.AddressInfo).port}/v1/messages?beta=true` }, connectMs: 200 });
  const { token, baseUrl } = await r.register("anthropic");
  give(r, { anthropic: { rev: 1, access: REAL, expires: FAR } });
  const res = await Promise.race([call(baseUrl, { token }), new Promise<null>((ok) => setTimeout(() => ok(null), 5000).unref())]);
  assert.equal(res?.status, 502);
  await r.close(); for (const s of sockets) s.destroy(); mute.close();
});

test("B9: a failed first listen does not block later starts", async () => {
  const r = make();
  const listen = http.Server.prototype.listen;
  http.Server.prototype.listen = function (this: http.Server) {
    http.Server.prototype.listen = listen;
    process.nextTick(() => this.emit("error", Object.assign(new Error("listen failed"), { code: "EMFILE" })));
    return this;
  } as typeof listen;
  await assert.rejects(r.register("anthropic"));
  const reg = await r.register("anthropic");
  assert.match(reg.baseUrl, /^http:\/\/127\.0\.0\.1:\d+$/);
  await r.close();
});

test("B9: a body over the limit with a Content-Length gets the fixed 413 and nothing goes upstream", async () => {
  const r = make({ maxBody: 1000 });
  const { token, baseUrl } = await r.register("anthropic");
  give(r, { anthropic: { rev: 1, access: REAL, expires: FAR } });
  seen.length = 0;
  const res = await call(baseUrl, { token, body: "x".repeat(2000) });
  assert.equal(res.status, 413);
  assert.match(res.body, /upstream 413/);
  assert.equal(seen.length, 0);
  await r.close();
});

test("B9: a client still writing a body over the limit reads the 413, not a reset", async () => {
  const r = make({ maxBody: 1024 * 1024 });
  const { token, baseUrl } = await r.register("anthropic");
  give(r, { anthropic: { rev: 1, access: REAL, expires: FAR } });
  const res = await call(baseUrl, { token, body: Buffer.alloc(2 * 1024 * 1024) }); // 2 MiB: many writes, still within what is read away
  assert.equal(res.status, 413);
  assert.match(res.body, /upstream 413/);
  await r.close();
});
