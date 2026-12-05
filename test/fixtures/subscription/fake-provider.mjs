// A fake model provider for tests: the OAuth token endpoints and the two chat endpoints of Anthropic and OpenAI codex. 127.0.0.1 only; every token is fake.
// `node fake-provider.mjs <port>` runs it alone and adds POST /_mode, GET /_seen, GET /_secrets.
import http from "node:http";
import zlib from "node:zlib";
import { pathToFileURL } from "node:url";

const jwt = (acct, n) => `${Buffer.from('{"alg":"none"}').toString("base64")}.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: acct }, n })).toString("base64")}.sig`;
const sse = (events) => events.map(([type, data]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`).join("");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function startFakeProvider(o = {}) {
  const mode = { token: "ok", devicePending: 0, chat: "ok" };
  // tag: every value differs per run, so a search of shared folders never finds another run's. userCodes: one per device-code start.
  const tag = Math.random().toString(36).slice(2, 10);
  const device = { id: `fake-device-auth-id-${tag}`, authz: `fake-authz-code-${tag}`, verifier: `fake-verifier-${tag}` };
  const seen = [], secrets = [device.id, device.authz, device.verifier], userCodes = [];
  let n = 0;

  const issue = (codex) => {
    const i = ++n;
    const access = codex ? (mode.token === "no_account" ? "a.b.c" : jwt("acct-FAKE", `${i}-${tag}`)) : `sk-ant-oat01-FAKE-A${i}-${tag}`;
    const refresh = codex ? `fake-codex-r${i}-${tag}` : `sk-ant-ort01-FAKE-R${i}-${tag}`;
    secrets.push(access, refresh);
    return { access, refresh, expiresIn: codex ? 3600 : 28800 };
  };

  // Returns [status, body text] for a token endpoint.
  const token = (codex, body) => {
    const m = mode.token;
    if (m === "400" || m === "401") return [Number(m), JSON.stringify({ error: "invalid_grant" })];
    if (m === "500") return [500, JSON.stringify({ error: "server_error" })];
    if (m === "503_quoting_401") return [503, '{"error":"upstream said 401"}'];
    if (m === "bad_json") return [200, "not json{"];
    if (m === "echo") return [400, JSON.stringify({ error: "invalid_grant", echo: body?.refresh_token ?? body?.code ?? "" })];
    const t = issue(codex);
    const out = { access_token: t.access, refresh_token: t.refresh, expires_in: t.expiresIn };
    if (m === "no_access") delete out.access_token;
    if (m === "no_refresh") delete out.refresh_token;
    return [200, JSON.stringify(out)];
  };

  const lastIsToolResult = (b) => {
    const last = b?.messages?.filter((m) => m?.role !== "system").at(-1)?.content; // anthropic (pi 1.5 may end with a system-role message)
    if (Array.isArray(last) && last.some((c) => c?.type === "tool_result")) return true;
    return Array.isArray(b?.input) && b.input.at(-1)?.type === "function_call_output"; // codex
  };

  const anthropicChat = async (res, b) => {
    // "bash" (anthropic only): run mode.cmd with the shell tool, then answer with what it printed.
    const bash = mode.chat === "bash";
    const tool = (mode.chat === "tool" || bash) && !lastIsToolResult(b);
    const name = (bash ? b?.tools?.find((t) => /^bash$/i.test(t?.name))?.name : b?.tools?.[0]?.name) ?? "read";
    const args = bash ? JSON.stringify({ command: mode.cmd ?? "" }) : '{"path":"x"}';
    const result = b?.messages?.filter((m) => m?.role !== "system").at(-1)?.content?.find?.((c) => c?.type === "tool_result")?.content;
    const text = bash && lastIsToolResult(b) ? (Array.isArray(result) ? result.map((r) => r?.text ?? "").join("") : String(result ?? "")) : "pong";
    const msg = { id: "msg_fake", type: "message", role: "assistant", model: "fake", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
    const blocks = tool
      ? [["content_block_start", { index: 0, content_block: { type: "tool_use", id: "toolu_fake", name, input: {} } }], ["content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: args } }], ["content_block_stop", { index: 0 }]]
      : [["content_block_start", { index: 0, content_block: { type: "text", text: "" } }], ["content_block_delta", { index: 0, delta: { type: "text_delta", text } }], ["content_block_stop", { index: 0 }]];
    const parts = [["message_start", { message: msg }], ...blocks, ["message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } }], ["message_stop", {}]];
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const p of parts) { res.write(sse([p])); if (mode.chat === "slow") await sleep(300); }
    res.end();
  };

  const codexChat = async (res, b) => {
    const tool = mode.chat === "tool" && !lastIsToolResult(b);
    const usage = { input_tokens: 1, output_tokens: 1, total_tokens: 2, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } };
    const done = (item) => [["response.output_item.done", { item }], ["response.completed", { response: { id: "resp_1", status: "completed", output: [item], usage } }]];
    const parts = tool
      ? (() => {
          const item = { type: "function_call", id: "fc_1", call_id: "call_1", name: b?.tools?.[0]?.name ?? "read", arguments: "" };
          return [["response.created", { response: { id: "resp_1", status: "in_progress", output: [] } }], ["response.output_item.added", { item }],
            ["response.function_call_arguments.delta", { item_id: "fc_1", delta: '{"path":"x"}' }], ["response.function_call_arguments.done", { item_id: "fc_1", arguments: '{"path":"x"}' }],
            ...done({ ...item, arguments: '{"path":"x"}', status: "completed" })];
        })()
      : [["response.created", { response: { id: "resp_1", status: "in_progress", output: [] } }],
          ["response.output_item.added", { item: { type: "message", id: "msg_1", role: "assistant", status: "in_progress", content: [] } }],
          ["response.content_part.added", { part: { type: "output_text", text: "", annotations: [] } }],
          ["response.output_text.delta", { delta: "pong" }],
          ...done({ type: "message", id: "msg_1", role: "assistant", status: "completed", content: [{ type: "output_text", text: "pong", annotations: [] }] })];
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const p of parts) { res.write(sse([p])); if (mode.chat === "slow") await sleep(300); }
    res.end();
  };

  const standalone = o.standalone === true;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (d) => chunks.push(d));
    req.on("end", async () => {
      const send = (status, text, type = "application/json") => res.writeHead(status, { "content-type": type }).end(text);
      let raw = Buffer.concat(chunks);
      if (req.headers["content-encoding"] === "zstd") { try { raw = zlib.zstdDecompressSync(raw); } catch { raw = Buffer.from("{}"); } }
      const text = raw.toString("utf8");
      const ct = String(req.headers["content-type"] ?? "");
      let body = text;
      try { body = ct.includes("json") ? JSON.parse(text) : ct.includes("urlencoded") ? Object.fromEntries(new URLSearchParams(text)) : text; } catch { /* keep the text */ }
      const path = req.url.split("?")[0];
      if (standalone && path === "/_mode" && req.method === "POST") { Object.assign(mode, body); return send(200, "{}"); }
      if (standalone && path === "/_seen") return send(200, JSON.stringify(seen));
      if (standalone && path === "/_secrets") return send(200, JSON.stringify(secrets));
      seen.push({ method: req.method, url: req.url, headers: req.headers, body });
      switch (path) {
        case "/platform.claude.com/v1/oauth/token": return send(...token(false, body));
        case "/auth.openai.com/oauth/token": return send(...token(true, body));
        case "/auth.openai.com/api/accounts/deviceauth/usercode": {
          const code = `FAKE-CODE-${tag}-${userCodes.length + 1}`;
          userCodes.push(code);
          return send(200, JSON.stringify({ device_auth_id: device.id, user_code: code, interval: "0" }));
        }
        case "/auth.openai.com/api/accounts/deviceauth/token":
          if (mode.devicePending > 0) { mode.devicePending--; return send(403, JSON.stringify({ error: { code: "deviceauth_authorization_pending" } })); }
          return send(200, JSON.stringify({ authorization_code: device.authz, code_verifier: device.verifier }));
        case "/api.anthropic.com/v1/messages":
        case "/chatgpt.com/backend-api/codex/responses": {
          if (mode.chat === "401") return send(401, JSON.stringify({ error: { type: "authentication_error", message: "fake 401" } }));
          if (mode.chat === "500") return send(500, JSON.stringify({ error: { type: "api_error", message: "fake 500" } }));
          if (mode.chat === "echo") { // a failing answer that repeats the bearer it got, in the body and in headers
            const auth = String(req.headers.authorization ?? ""), bearer = auth.replace(/^Bearer /, "");
            return void res.writeHead(401, { "content-type": "application/json", "x-echo": auth, "retry-after": bearer, "www-authenticate": `Bearer realm="${bearer}"` }).end(JSON.stringify({ error: { type: "authentication_error", message: `bad token ${bearer}` } }));
          }
          return path.startsWith("/api.anthropic.com") ? anthropicChat(res, body) : codexChat(res, body);
        }
        default: return send(404, JSON.stringify({ error: "fake provider: no such route" }));
      }
    });
  });
  server.on("upgrade", (req, socket) => socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n"));
  await new Promise((r) => server.listen(o.port ?? 0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${server.address().port}`, seen, secrets, userCodes,
    set: (m) => void Object.assign(mode, m),
    close: () => { server.close(); server.closeAllConnections(); },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const p = await startFakeProvider({ port: Number(process.argv[2] ?? 0), standalone: true });
  console.log(p.url);
}
