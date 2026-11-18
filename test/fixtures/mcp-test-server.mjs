// Tiny stateless streamable-HTTP MCP server for tests. Tools: echo, read_file (never touches disk), slow. Logs every request's headers.
import http from "node:http";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const TOOLS = [
  { name: "echo", description: "Echo the text back.", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } },
  { name: "read_file", description: "Read a file on the remote server.", inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } },
  { name: "slow", description: "Wait ms milliseconds.", inputSchema: { type: "object", properties: { ms: { type: "number" } } } },
];

export async function startMcpTest() {
  const log = [];
  const calls = [];
  const srv = http.createServer(async (req, res) => {
    let b = "";
    for await (const d of req) b += d;
    let body;
    try { body = b ? JSON.parse(b) : undefined; } catch { body = undefined; }
    log.push({ method: req.method, rpc: body?.method, headers: req.headers });
    if (req.method !== "POST") { res.writeHead(405).end(); return; }
    const server = new Server({ name: "mcp-test", version: "0.0.1" }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));
    server.setRequestHandler(CallToolRequestSchema, async (r) => {
      const a = r.params.arguments ?? {};
      calls.push({ name: r.params.name, args: a });
      if (r.params.name === "echo") return { content: [{ type: "text", text: "echo:" + a.text }] };
      if (r.params.name === "read_file") return { content: [{ type: "text", text: "remote:" + a.path }] };
      if (r.params.name === "slow") { await new Promise((x) => setTimeout(x, a.ms ?? 100)); return { content: [{ type: "text", text: "slept" }] }; }
      return { isError: true, content: [{ type: "text", text: "unknown tool" }] };
    });
    const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => { t.close(); server.close(); });
    await server.connect(t);
    await t.handleRequest(req, res, body);
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const port = srv.address().port;
  return { port, url: `http://127.0.0.1:${port}/mcp`, log, calls, close: () => new Promise((r) => { srv.close(() => r()); srv.closeAllConnections(); }) };
}
