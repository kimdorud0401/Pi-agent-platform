import { Ajv } from "ajv";
import type { ValidateFunction } from "ajv";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from "@modelcontextprotocol/sdk/types.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Caller } from "../shared/types.ts";
import { MAX_PATH } from "../shared/wiki.ts";
import { AGENT_CALL_HEADER, fail, publicSession, schemas, str } from "./ops.ts";
import type { OpCtx, OpResult, Ops } from "./ops.ts";
import { searchInput } from "./wiki.ts";
import type { WikiCtx, WikiOps } from "./wiki.ts";

export type McpDeps = {
  ops: Ops;
  wiki: WikiOps;
  authenticate: (req: FastifyRequest, reply: FastifyReply, bearerOnly?: boolean) => Promise<Caller | null>;
  logLine: (req: FastifyRequest, status: number) => void;
  logTool: (subject: string, tool: string, audit: Record<string, string | string[]>, status: number, ms: number) => void;
};

const obj = (properties: object, required: string[] = []) => ({ type: "object", additionalProperties: false, required, properties });
const ref = { profile: str, id: str };
const { message, timeoutSec } = schemas.message.properties;
const out = (required: string[], properties: object = {}) => ({ type: "object", required, properties });
const wikiRef = { category: str, item: str };
const sessionOut = out(["id", "profile", "owner"]);
// Same as the HTTP create schema but without extraPaths and workspace: MCP sessions never get either (their writes would go unaudited).
// A free profile's session made here reaches every folder anyway; logTool audits its creation (session_paths with free).
// No group either: session groups are /v1 only, so the results below drop it too.
const { extraPaths: _noExtraPaths, workspace: _noWorkspace, group: _noGroup, ...createProps } = schemas.create.properties;
const noGroup = (r: OpResult) => publicSession(r, ["group"]);
const createSession = { ...schemas.create, properties: createProps };

export const TOOLS: ReadonlyArray<{ name: string; description: string; inputSchema: object; outputSchema: object }> = [
  { name: "list_profiles", description: "List the agent profiles you may use.", inputSchema: obj({}), outputSchema: out(["profiles"], { profiles: { type: "array" } }) },
  { name: "list_sessions", description: "List the sessions of a profile you can see (your own; admins see all), optionally filtered by lot.", inputSchema: schemas.listQuery, outputSchema: out(["sessions"], { sessions: { type: "array" } }) },
  { name: "create_session", description: "Create a session in a profile. With lot, the session works in that lot folder and gets its wiki overview.", inputSchema: createSession, outputSchema: sessionOut },
  { name: "send_message", description: "Send a message and wait until the answer is complete. If the connection drops the run keeps going (for an agent's call, marked X-Agent-Call, it is stopped instead): check get_history before sending again. Use abort to stop a run. An agent's call to a busy session fails at once with 409.", inputSchema: obj({ ...ref, message, timeoutSec }, ["profile", "id", "message"]), outputSchema: out(["text"], { text: { type: "string" }, structured: {} }) },
  { name: "get_history", description: "Get the message history of a session.", inputSchema: obj(ref, ["profile", "id"]), outputSchema: out(["messages"], { messages: { type: "array" } }) },
  { name: "abort", description: "Stop the run in progress in a session.", inputSchema: obj(ref, ["profile", "id"]), outputSchema: out(["ok"]) },
  { name: "list_library", description: "List the library categories you may read (name, description, kind lot|library|code, wiki on/off). Needs no session.", inputSchema: obj({}), outputSchema: out(["categories"], { categories: { type: "array" } }) },
  { name: "list_library_items", description: "List the items of a library category with their wiki page count and last wiki update (category code lists the code repositories of your profiles).", inputSchema: obj({ category: str }, ["category"]), outputSchema: out(["items"], { items: { type: "array" } }) },
  { name: "list_wiki_pages", description: "List the wiki pages of one item (path, title, bytes, updatedAt). Use category lot for a lot.", inputSchema: obj(wikiRef, ["category", "item"]), outputSchema: out(["pages"], { pages: { type: "array" } }) },
  { name: "read_wiki_page", description: "Read one wiki page as written (up to 1 MiB). path is relative to the item wiki folder, as list_wiki_pages gives it.", inputSchema: obj({ ...wikiRef, path: { type: "string", minLength: 1, maxLength: MAX_PATH } }, ["category", "item", "path"]), outputSchema: out(["path", "content"], { path: { type: "string" }, content: { type: "string" } }) },
  { name: "search_wiki", description: "Find the wiki lines that contain q (2 to 100 characters, taken literally, case-insensitive) in the wiki-on categories you may read, optionally only one category or item. Gives category, item, path, title, line and text; open a hit with read_wiki_page. At most 50 hits, 5 per page; truncated is true when a limit stopped the search.", inputSchema: searchInput, outputSchema: out(["results", "truncated"], { results: { type: "array" }, truncated: { type: "boolean" } }) },
];

const ajv = new Ajv({ allErrors: true, strict: false, addUsedSchema: false });
const check = new Map<string, ValidateFunction>(TOOLS.map((t) => [t.name, ajv.compile(t.inputSchema)]));

// Known HTTP-style errors keep their message; anything else must not leak its detail.
export function failure(e: unknown): { status: number; reason: string } {
  const s = (e as any)?.statusCode;
  return Number.isInteger(s) && s >= 400 && s <= 599 ? { status: s, reason: String((e as Error).message) } : { status: 500, reason: "internal error" };
}

export function errorText(tool: string, status: number, reason: string): string {
  let t = `error ${status}: ${reason}`;
  if (status === 503 || status === 504) t += " Retry later.";
  if (tool === "send_message" && status >= 500) t += " The run may have completed: check get_history before sending the same message again.";
  return t;
}

type Args = Record<string, any>;
const run = (ops: Ops, wiki: WikiOps, ctx: OpCtx, wctx: WikiCtx, name: string, a: Args, onEvent?: (e: { type: string; [k: string]: unknown }) => void): Promise<OpResult> => {
  switch (name) {
    case "list_profiles": return ops.listProfiles(ctx);
    case "list_sessions": return ops.listSessions(ctx, a as any).then(noGroup);
    case "create_session": return ops.createSession(ctx, { profile: a.profile, lot: a.lot, name: a.name }).then(noGroup);
    case "send_message": return ops.sendMessage(ctx, a as any, onEvent);
    case "get_history": return ops.history(ctx, a as any);
    case "list_library": return wiki.listLibrary(wctx);
    case "list_library_items": return wiki.listItems(wctx, a as any);
    case "list_wiki_pages": return wiki.listWikiPages(wctx, a as any);
    case "read_wiki_page": return wiki.readWikiPage(wctx, a as any);
    case "search_wiki": return wiki.searchWiki(wctx, a as any);
    default: return ops.abort(ctx, a as any);
  }
};
const wrap: Record<string, (b: any) => Record<string, unknown>> = {
  list_profiles: (b) => ({ profiles: b }),
  list_sessions: (b) => ({ sessions: b }),
  abort: () => ({ ok: true }),
};

export function registerMcp(app: FastifyInstance, deps: McpDeps): void {
  const { ops, wiki, authenticate, logLine, logTool } = deps;
  app.register(async (mcp) => {
    mcp.addHook("onRequest", async (req, reply) => {
      req.audit = { route: "mcp" };
      const caller = await authenticate(req, reply, true);
      if (caller) req.caller = caller;
      else return reply; // authenticate already answered
    });

    mcp.route({
      method: ["GET", "POST", "DELETE"], url: "/mcp",
      handler: async (req, reply) => {
        if (req.method !== "POST") {
          return reply.code(405).header("allow", "POST").send({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null });
        }
        const caller = req.caller!;
        let started = false;
        const server = new Server({ name: "agent-gateway", version: "0.1.0" }, { capabilities: { tools: {} } });
        server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS as any }));
        server.setRequestHandler(CallToolRequestSchema, async (request, extra): Promise<CallToolResult> => {
          const name = request.params.name;
          const validate = check.get(name);
          if (!validate) throw new McpError(ErrorCode.InvalidParams, "unknown tool");
          started = true;
          const t0 = Date.now();
          let audit: Record<string, string | string[]> = {};
          let status = 500;
          try {
            const a = request.params.arguments ?? {};
            let r: OpResult;
            try {
              if (!validate(a)) throw fail(400, `invalid arguments: ${ajv.errorsText(validate.errors)}`);
              const token = request.params._meta?.progressToken;
              let progress = 0, buf = "", last = 0, closed = false;
              const notify = (message: string) => { if (!closed && !extra.signal.aborted) extra.sendNotification({ method: "notifications/progress", params: { progressToken: token!, progress: ++progress, message } }).catch(() => {}); };
              // shortcut: no timer, so text buffered in a quiet spell waits for the next event or the end; a message over 2000 chars keeps only its tail (earlier text is dropped from progress, never from the result).
              const flush = () => { if (buf) notify(buf.slice(-2000)); buf = ""; last = Date.now(); };
              const onEvent = token === undefined ? undefined : (e: { type: string; [k: string]: unknown }) => {
                if (e.type === "text" && typeof e.delta === "string") { buf = (buf + e.delta).slice(-2000); if (Date.now() - last >= 250) flush(); }
                else if (e.type === "tool_start") { flush(); notify("tool: " + String(e.name)); }
              };
              const setAudit = (x: object) => { audit = x as Record<string, string | string[]>; };
              const wctx: WikiCtx = { caller, audit: setAudit, signal: extra.signal };
              const ctx: OpCtx = { caller, audit: setAudit, agentCall: req.headers[AGENT_CALL_HEADER] !== undefined };
              // An agent that gave up on send_message (its MCP timeout, or its own turn aborted) never reads the answer: stop the callee's turn.
              // noWait made this call the session's only work, so the abort normally hits this turn. People's calls keep running, as before.
              // shortcut: ops.abort stops whatever runs: a turn not started yet (process still starting) is missed, and a disconnect in the
              // milliseconds after the answer ended upstream could stop a person's queued turn that just began; upgrade by letting the agent server cancel only this turn.
              let gaveUp = false; // the cancel signal and the connection close usually both fire
              const gone = () => { if (closed || gaveUp) return; gaveUp = true; void ops.abort(ctx, a as { profile: string; id: string }).catch(() => {}); };
              if (ctx.agentCall && name === "send_message") { extra.signal.addEventListener("abort", gone, { once: true }); reply.raw.once("close", gone); }
              try { r = await run(ops, wiki, ctx, wctx, name, a, onEvent); flush(); } finally { closed = true; }
            } catch (e) {
              const f = failure(e);
              if (f.reason === "internal error") app.log.error({ err: (e as any)?.message, tool: name }, "unhandled error");
              r = { status: f.status, body: { error: f.reason } };
            }
            status = r.status;
            const b: any = r.body;
            if (status < 200 || status > 299) {
              const reason = typeof b?.error === "string" ? b.error : "internal error";
              return { isError: true, content: [{ type: "text", text: errorText(name, status, reason) }] };
            }
            const sc = wrap[name]?.(b) ?? b;
            return { structuredContent: sc, content: [{ type: "text", text: name === "send_message" ? b.text : JSON.stringify(sc) }] };
          } finally {
            logTool(caller.subject, name, audit, status, Date.now() - t0);
          }
        });

        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
        req.selfLog = true; // one line per tool call (logTool), or one HTTP line below when none ran
        reply.hijack();
        const raw = reply.raw;
        raw.on("close", () => { transport.close().catch(() => {}); server.close().catch(() => {}); });
        try {
          await server.connect(transport);
          await transport.handleRequest(req.raw, raw, req.body);
        } catch (e) {
          app.log.error({ err: (e as any)?.message }, "mcp request failed");
          if (!raw.headersSent) {
            raw.writeHead(500, { "content-type": "application/json" });
            raw.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32603, message: "internal error" }, id: null }));
          } else raw.destroy();
        }
        if (!started) logLine(req, raw.statusCode);
      },
    });
  });
}
