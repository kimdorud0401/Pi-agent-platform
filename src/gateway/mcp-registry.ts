// D-5: registry of MCP servers that agents use: remote (streamable HTTP) and command (stdio, docs/adr/0002). Not the gateway's own /mcp endpoint (mcp.ts).
import { mkdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { readJson, withLock, writeJson } from "../shared/json-file.ts";
import type { paths } from "../shared/paths.ts";
import { listProfiles, runtimeAtLeast15, validateProfile } from "../shared/profile.ts";
import type { AdminHelpers } from "./admin.ts";
import { agentFile, fail } from "./admin.ts";
import { fromPiLiteral, piLiteral, REVIEW_REASON } from "./pi-literal.ts";
import { sameOrigin, scrubber } from "./probe.ts";
import { fanOut, profileLock, profilesUsing } from "./profile-refs.ts";

type Paths = ReturnType<typeof paths>;
type Common = { description?: string; exposure: "direct" | "codemode"; hiddenTools?: string[]; timeoutSec?: number; updatedAt: string };
type RemoteMcp = Common & { url: string; tokenHeader: string; token?: string };
// args and env are stored as typed; env values never leave the server and get piLiteral when written to mcp.json.
type CommandMcp = Common & { command: string; args?: string[]; env?: Record<string, string> };
export type McpServer = RemoteMcp | CommandMcp;
// The kind is which field the entry has; it never changes after registration.
export const isCommand = (s: McpServer): s is CommandMcp => "command" in s;
const strs = (v: unknown) => v === undefined || (Array.isArray(v) && v.every((x) => typeof x === "string"));

const own = <T>(o: Record<string, T> | undefined, k: string): T | undefined => (o && Object.hasOwn(o, k) ? o[k] : undefined);
const isObj = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);
const fileOf = (p: Paths) => join(p.authDir, "mcp-servers.json");
// Pi treats server names that differ only in - and _ as the same server.
const norm = (n: string) => n.replace(/-/g, "_");

export async function loadMcpServers(p: Paths): Promise<Record<string, McpServer>> {
  const d = await readJson<any>(fileOf(p));
  if (d === null) return {};
  if (!isObj(d) || !isObj(d.servers)) throw fail(500, "mcp-servers.json has no servers object; fix it on NFS");
  for (const [n, s] of Object.entries<any>(d.servers))
    if (!isObj(s) || (s.exposure !== "direct" && s.exposure !== "codemode") || !(s.command === undefined
      ? typeof s.url === "string" && typeof s.tokenHeader === "string"
      : typeof s.command === "string" && s.url === undefined && strs(s.args) && (s.env === undefined || (isObj(s.env) && strs(Object.values(s.env))))))
      throw fail(500, `mcp-servers.json: server "${n}" must be an object with exposure direct|codemode and either url and tokenHeader, or command (args, env); fix it on NFS`);
  return d.servers;
}
// Callers hold withLock(fileOf(p)) from the load to this save.
async function saveMcpServers(p: Paths, servers: Record<string, McpServer>): Promise<void> {
  await mkdir(p.authDir, { recursive: true });
  await writeJson(fileOf(p), { servers });
}

// --tools entries that let the model reach MCP tools (E7-2): once one mcp__ entry is present Pi filters every MCP tool, so each server needs its own.
export function computeMcpTools(selected: { name: string; exposure: string }[], local: { name: string; exposure: string }[] = []): string[] {
  const all = [...selected, ...local];
  const out = new Set(all.map((s) => `mcp__${s.name.replace(/[^A-Za-z0-9_]/g, "_")}__*`));
  // Pi's default exposure (hand-made entries without one) is codemode; deferred servers are reached through tool_search.
  if (all.some((s) => s.exposure === "codemode" || s.exposure === "codemode-deferred")) out.add("codemode");
  if (all.some((s) => s.exposure === "deferred")) out.add("tool_search");
  return [...out].sort();
}

// Every managed entry marks its calls as an agent's (ops.ts AGENT_CALL_HEADER): a gateway of this system then refuses instead of queueing
// a message to a busy session, which is what a self or circular call would deadlock on. Other MCP servers ignore the header.
// Pi resolves $NAME and a leading ! in env and headers values only (its mcp.md), so env values are escaped and command and args are not.
const entryOf = (s: McpServer) => ({
  ...(isCommand(s)
    ? { command: s.command, ...(s.args?.length ? { args: s.args } : {}), ...(s.env ? { env: Object.fromEntries(Object.entries(s.env).map(([k, v]) => [k, piLiteral(v)])) } : {}) }
    : { url: s.url, headers: { "X-Agent-Call": "1", ...(s.token ? { [s.tokenHeader]: s.token } : {}) } }),
  ...(s.description ? { description: s.description } : {}), exposure: s.exposure,
  ...(s.hiddenTools?.length ? { toolExposure: Object.fromEntries(s.hiddenTools.map((t) => [t, "hidden"])) } : {}), ...(s.timeoutSec ? { timeout: s.timeoutSec } : {}),
});
// Whether an mcp.json entry is the one an earlier save wrote for this registry server. A command alone ("node") says nothing: the args must match too.
const ours = (e: any, s: McpServer) => (isCommand(s) ? e?.url === undefined && e?.command === s.command && JSON.stringify(e?.args ?? []) === JSON.stringify(s.args ?? []) : e?.url === s.url);

// Marks a hand-written entry that the gateway switched off (E7-8: Pi accepts the extra key, and enabled:false keeps a stdio server from starting).
const OFF = "x-agent-gateway";

// Works out the new agent/mcp.json without writing it: hand-made entries (names not in prev) are kept, switched off when localOn is false and left as they are when it is undefined; data null = delete the file.
export async function planProfileMcp(dir: string, servers: Record<string, McpServer>, next: string[], prev: string[], localOn?: boolean) {
  const file = await agentFile(dir, "mcp.json");
  let data: any;
  try { data = (await readJson<any>(file)) ?? {}; } catch (e) { if (e instanceof SyntaxError) throw fail(422, "mcp.json is not valid JSON; fix it on NFS first"); throw e; }
  if (!isObj(data)) throw fail(422, "mcp.json must be an object; fix it on NFS first");
  const entries: Record<string, any> = isObj(data.mcpServers) ? { ...data.mcpServers } : {};
  for (const n of prev) delete entries[n];
  for (const name of next) {
    const s = own(servers, name);
    if (!s) throw fail(400, `unknown MCP server "${name}"`);
    const clash = Object.keys(entries).find((k) => norm(k) === norm(name));
    // Same url (or command) as the registry entry: left by an interrupted earlier save, so it is ours to replace.
    if (clash !== undefined && !(clash === name && ours(entries[clash], s))) throw fail(409, `mcp.json already has a server named "${clash}" that the registry does not manage; rename or remove that entry in the profile's agent/mcp.json on NFS (if it is left from an interrupted save, deleting it is safe), then save again`);
    entries[name] = entryOf(s);
  }
  const managed = new Set(next);
  const local: { name: string; exposure: string }[] = [];
  for (const name of Object.keys(entries)) {
    if (managed.has(name)) continue;
    const e = entries[name];
    if (isObj(e) && localOn !== undefined) {
      if (!localOn && e.enabled !== false) entries[name] = { ...e, enabled: false, [OFF]: "disabled" };
      else if (localOn && e[OFF] !== undefined) { const { [OFF]: _o, enabled: _e, ...rest } = e; entries[name] = rest; }
    }
    const cur = entries[name];
    if (localOn && !(isObj(cur) && cur.enabled === false)) local.push({ name, exposure: isObj(cur) && typeof cur.exposure === "string" ? cur.exposure : "codemode" });
  }
  const { mcpServers: _m, ...top } = data;
  const empty = Object.keys(entries).length === 0 && Object.keys(top).length === 0;
  return { file, data: empty ? null : { ...top, mcpServers: entries }, local, hasLocal: Object.keys(entries).some((n) => !managed.has(n)) };
}

export async function writeProfileMcp(dir: string, plan: { file: string; data: object | null }): Promise<void> {
  if (plan.data === null) { await unlink(plan.file).catch((e) => { if (e?.code !== "ENOENT") throw e; }); return; }
  await mkdir(join(dir, "agent"), { recursive: true });
  await writeJson(plan.file, plan.data);
}

// Names of hand-made mcp.json entries (values never leave the server); null when mcp.json is a symlink, broken or not an object (Pi may still read it).
export async function localMcp(dir: string, managed: string[]): Promise<string[] | null> {
  let d: any;
  try { d = await readJson<any>(await agentFile(dir, "mcp.json")); } catch { return null; }
  if (d === null) return [];
  if (!isObj(d)) return null;
  return isObj(d.mcpServers) ? Object.keys(d.mcpServers).filter((n) => !managed.includes(n)).sort() : [];
}

const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

// The profile.json that goes with a selection. piMcp is derived: on iff a registry server is selected or hand-written servers are switched on (piMcpLocal).
function nextProfile(pj: any, servers: Record<string, McpServer>, next: string[], localOn: boolean, local: { name: string; exposure: string }[]) {
  const { mcpServers: _s, mcpTools: _t, piMcp: _p, piMcpLocal: _l, ...rest } = pj;
  // Below 1.5 the flags mean nothing to Pi (piArgs ignores them) and the selection is gated empty: leave the stored values alone.
  if (!runtimeAtLeast15(pj.runtimeVersion)) return { ...rest, ...(pj.piMcp !== undefined ? { piMcp: pj.piMcp } : {}), ...(pj.piMcpLocal !== undefined ? { piMcpLocal: pj.piMcpLocal } : {}) };
  // Limits of profile.json mcpTools (a hand-written name must fit mcp__<64 chars>__*, 64 entries at most): a clear 422 instead of validateProfile's generic one.
  const long = local.find((l) => l.name.replace(/[^A-Za-z0-9_]/g, "_").length > 64);
  if (long) throw fail(422, `mcp.json server name "${long.name.slice(0, 80)}" is longer than 64 characters; shorten it on NFS or switch hand-written servers off`);
  const tools = computeMcpTools(next.map((n) => ({ name: n, exposure: servers[n].exposure })), local);
  if (tools.length > 64) throw fail(422, "too many MCP servers for one profile (at most 64 --tools entries); remove hand-written servers from mcp.json or switch them off");
  return { ...rest, ...(next.length ? { mcpServers: next } : {}), ...(tools.length ? { mcpTools: tools } : {}), piMcp: next.length > 0 || localOn, ...(localOn ? { piMcpLocal: true } : {}) };
}

// Writes mcp.json then profile.json for one profile (selection screen and registry fan-out). localOn undefined keeps the stored piMcpLocal.
async function applyProfile(dir: string, profile: string, servers: Record<string, McpServer>, next: string[], prev: string[], pj: any, localReq?: boolean): Promise<void> {
  const want = localReq ?? pj?.piMcpLocal === true;
  const plan = await planProfileMcp(dir, servers, next, prev, runtimeAtLeast15(pj?.runtimeVersion) ? want : undefined);
  // Nothing hand-written left: the switch goes off with it.
  const localOn = want && plan.hasLocal;
  const out = nextProfile(pj, servers, next, localOn, plan.local);
  validateProfile(profile, out, dir);
  await writeProfileMcp(dir, plan);
  await writeJson(join(dir, "profile.json"), out);
}

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const fields = {
  url: { type: "string", minLength: 1, maxLength: 500, pattern: "^https?://" },
  tokenHeader: { type: "string", pattern: "^[A-Za-z0-9-]{1,64}$" },
  // null removes the stored token; explicit null type stops ajv from coercing null to "".
  token: { type: ["string", "null"], maxLength: 2000, pattern: "^[\\x20-\\x7e]*$" },
  description: { type: "string", maxLength: 300, pattern: "^[^\\x00-\\x1f\\x7f]*$" },
  exposure: { enum: ["direct", "codemode"] },
  hiddenTools: { type: "array", maxItems: 100, uniqueItems: true, items: { type: "string", pattern: "^[A-Za-z0-9_.*-]{1,100}$" } },
  timeoutSec: { type: ["integer", "null"], minimum: 1, maximum: 600 },
  command: { type: "string", minLength: 1, maxLength: 500, pattern: "^[^\\x00-\\x1f\\x7f]+$" },
  args: { type: "array", maxItems: 50, items: { type: "string", maxLength: 2000, pattern: "^[^\\x00-\\x1f\\x7f]*$" } },
  // The whole set of names: "" keeps the stored value, a name left out is removed.
  env: { type: "object", maxProperties: 50, propertyNames: { pattern: "^[A-Za-z_][A-Za-z0-9_]{0,63}$" }, additionalProperties: { type: "string", maxLength: 4000, pattern: "^[^\\x00-\\x1f\\x7f]*$" } },
  // The caller's own password, asked again for a command server.
  password: { type: "string", minLength: 1, maxLength: 200 },
} as const;
type Body = { url?: string; tokenHeader?: string; token?: string | null; description?: string; exposure?: "direct" | "codemode"; hiddenTools?: string[]; timeoutSec?: number | null; command?: string; args?: string[]; env?: Record<string, string>; password?: string };
const COMMAND_OFF = "command MCP servers are switched off on this gateway (MCP_COMMAND_SERVERS=true turns them on)";
// What the audit log keeps of a command server: the command and its args, never env values.
const commandLine = (s: McpServer): Record<string, string> => (isCommand(s) ? { command: [s.command, ...(s.args ?? [])].join(" ").slice(0, 500) } : {});

const checkName = (n: string) => { if (!NAME_RE.test(n)) throw fail(400, "server name: lowercase letters, digits and - (max 32), starting with a letter or digit"); };
const checkUrl = (u: string) => { let x: URL; try { x = new URL(u); } catch { throw fail(400, "url is not a valid URL"); } if (x.protocol !== "http:" && x.protocol !== "https:") throw fail(400, "url must be http or https"); if (x.username || x.password) throw fail(400, "url must not contain a user name or password; use the token field"); };
// The full header value as typed: an Authorization token without a space gets "Bearer " in front.
const headerValue = (header: string, token: string) => (header.toLowerCase() === "authorization" && !token.includes(" ") ? `Bearer ${token}` : token);

function apply(old: McpServer | undefined, b: Body): McpServer {
  const cmd = old ? isCommand(old) : b.command !== undefined;
  if (cmd ? b.url !== undefined || b.token !== undefined || b.tokenHeader !== undefined : b.command !== undefined || b.args !== undefined || b.env !== undefined)
    throw fail(400, old ? "a server's kind (remote or command) cannot be changed; delete it and register it again" : "give either url (remote) or command, not both");
  const timeoutSec = b.timeoutSec === null ? undefined : b.timeoutSec ?? old?.timeoutSec;
  const description = b.description ?? old?.description;
  const hiddenTools = b.hiddenTools ?? old?.hiddenTools;
  const common = { ...(description ? { description } : {}), exposure: b.exposure ?? old?.exposure ?? "direct", ...(hiddenTools?.length ? { hiddenTools } : {}), ...(timeoutSec ? { timeoutSec } : {}), updatedAt: new Date().toISOString() };
  if (cmd) {
    const o = old as CommandMcp | undefined;
    const args = b.args ?? o?.args;
    const env = b.env ? Object.entries(b.env).map(([k, v]) => { const val = v || own(o?.env, k); if (!val) throw fail(400, `env ${k} needs a value`); return [k, val]; }) : Object.entries(o?.env ?? {});
    return { command: b.command ?? o!.command, ...(args?.length ? { args } : {}), ...(env.length ? { env: Object.fromEntries(env) } : {}), ...common };
  }
  return { ...applyRemote(old as RemoteMcp | undefined, b), ...common };
}

function applyRemote(old: RemoteMcp | undefined, b: Body) {
  const url = b.url ?? old!.url;
  checkUrl(url);
  const tokenHeader = b.tokenHeader ?? old?.tokenHeader ?? "Authorization";
  // The stored value was built for the old header (Bearer prefix or not): a header change needs the token again.
  if (old?.token && b.tokenHeader !== undefined && b.tokenHeader.toLowerCase() !== old.tokenHeader.toLowerCase() && b.token === undefined) throw fail(400, "tokenHeader changed: enter the token again (or send token: null to remove it)");
  // Bearer first, then piLiteral over the whole value (E7-0: $$ and $! are Pi's escapes in mcp.json headers too).
  const token = b.token === null ? undefined : b.token ? piLiteral(headerValue(tokenHeader, b.token)) : old?.token;
  return { url, tokenHeader, ...(token ? { token } : {}) };
}

// Command servers of this registry among a profile's selection (admin.ts refuses container isolation while there are any).
export async function commandServersIn(p: Paths, selected: unknown): Promise<string[]> {
  const sel = names(selected);
  if (!sel.length) return [];
  const servers = await loadMcpServers(p);
  return sel.filter((n) => { const s = own(servers, n); return !!s && isCommand(s); });
}

const TOOLS_TIMEOUT_MS = 10_000;

export function registerMcpRegistry(v1: FastifyInstance, p: Paths, h: AdminHelpers): void {
  const { opts, dirOf, gate } = h;
  // A command server runs on the agent server host in every session of its profiles: off unless the gateway is started with it, and the caller's password again.
  const guardCommand = async (req: FastifyRequest, password: string | undefined) => {
    if (!h.commandMcp) throw fail(403, COMMAND_OFF);
    await h.reauth(req, password);
  };
  const usedBy = async (name: string) => (await profilesUsing(p, "mcpServers")).uses.filter((u) => u.values.includes(name)).map((u) => u.profile);

  v1.get("/admin/mcp-servers", opts(), async () => {
    const servers = await loadMcpServers(p);
    const { uses } = await profilesUsing(p, "mcpServers");
    return Object.keys(servers).sort().map((name) => {
      const s = servers[name];
      return {
        name, ...(isCommand(s) ? { kind: "command", command: s.command, args: s.args ?? [], envNames: Object.keys(s.env ?? {}) } : { kind: "remote", url: s.url, tokenHeader: s.tokenHeader, hasToken: !!s.token }),
        description: s.description ?? "", exposure: s.exposure, hiddenTools: s.hiddenTools ?? [], ...(s.timeoutSec ? { timeoutSec: s.timeoutSec } : {}), updatedAt: s.updatedAt, usedBy: uses.filter((u) => u.values.includes(name)).map((u) => u.profile),
      };
    });
  });

  // What the MCP screen needs besides the list: whether command servers can be registered, and each profile's selection so a server can be assigned from there.
  v1.get("/admin/mcp-servers/options", opts(), async () => ({
    command: h.commandMcp,
    profiles: await Promise.all((await listProfiles(p)).map(async (name) => {
      const pj = await readJson<any>(join(p.profileDir(name), "profile.json")).catch(() => null);
      return { name, pi15: runtimeAtLeast15(pj?.runtimeVersion), container: pj?.isolation === "container", servers: names(pj?.mcpServers) };
    })),
  }));

  v1.post<{ Body: Body & { name: string } }>("/admin/mcp-servers", opts({
    body: { type: "object", additionalProperties: false, required: ["name"], properties: { name: { type: "string", minLength: 1, maxLength: 32 }, ...fields } },
  }), async (req, reply) => {
    const { name, password, ...b } = req.body;
    checkName(name);
    if (b.url === undefined && b.command === undefined) throw fail(400, "url (remote) or command required");
    const next = apply(undefined, b);
    req.audit = { target: name, ...commandLine(next) };
    if (isCommand(next)) await guardCommand(req, password);
    await withLock(fileOf(p), async () => {
      const servers = await loadMcpServers(p);
      if (Object.hasOwn(servers, name)) throw fail(409, `server "${name}" already exists`);
      await saveMcpServers(p, { ...servers, [name]: next });
    });
    return reply.code(201).send({ name });
  });

  v1.put<{ Params: { name: string }; Body: Body }>("/admin/mcp-servers/:name", opts({
    body: { type: "object", additionalProperties: false, properties: fields },
  }), async (req) => {
    const { name } = req.params;
    checkName(name);
    req.audit = { target: name };
    const { password, ...b } = req.body;
    // Registry first, then the profiles in name order (each under its own lock).
    return withLock(fileOf(p), async () => {
      const servers = await loadMcpServers(p);
      const old = own(servers, name);
      if (!old) throw fail(404, `server "${name}" not found`);
      const next = apply(old, b);
      req.audit = { target: name, ...commandLine(next) };
      if (isCommand(next)) await guardCommand(req, password);
      const all = { ...servers, [name]: next };
      await saveMcpServers(p, all);
      // An empty body still re-runs the fan-out: "다시 저장하면 재시도합니다".
      return { ok: true, ...await fanOut((await usedBy(name)).sort(), (profile) => {
        const dir = p.profileDir(profile);
        return profileLock(dir, async () => {
          const pj = await readJson<any>(join(dir, "profile.json"));
          const sel = names(pj?.mcpServers);
          await applyProfile(dir, profile, all, sel, sel, pj);
        });
      }) };
    });
  });

  v1.delete<{ Params: { name: string } }>("/admin/mcp-servers/:name", opts(), async (req, reply) => {
    const { name } = req.params;
    checkName(name);
    req.audit = { target: name };
    const used = await withLock(fileOf(p), async () => {
      const servers = await loadMcpServers(p);
      if (!own(servers, name)) throw fail(404, `server "${name}" not found`);
      const used = await usedBy(name);
      if (used.length) return used;
      const { [name]: _gone, ...rest } = servers;
      await saveMcpServers(p, rest);
      return null;
    });
    if (used) return reply.code(409).send({ error: "server in use", usedBy: used });
    return reply.code(204).send();
  });

  // Lists a server's tools (for the hidden-tools checklist). The stored token goes only to the stored server's origin and never comes back.
  v1.post<{ Body: { name?: string; url?: string; token?: string; tokenHeader?: string } }>("/admin/mcp-servers/tools", opts({
    body: { type: "object", additionalProperties: false, properties: { name: { type: "string", minLength: 1, maxLength: 32 }, url: fields.url, token: { type: "string", maxLength: 2000, pattern: "^[\\x20-\\x7e]*$" }, tokenHeader: fields.tokenHeader } },
  }), async (req) => {
    const b = req.body;
    let stored: RemoteMcp | undefined;
    if (b.name !== undefined) {
      checkName(b.name);
      req.audit = { target: b.name };
      const found = own(await loadMcpServers(p), b.name);
      if (!found) throw fail(404, `server "${b.name}" not found`);
      // The gateway may not be the host that runs it, so a command server is never started from here.
      if (isCommand(found)) throw fail(400, "a command server's tools cannot be listed from the gateway");
      stored = found;
    }
    const url = b.url ?? stored?.url;
    if (!url) throw fail(400, "url or name required");
    checkUrl(url);
    const header = b.tokenHeader ?? stored?.tokenHeader ?? "Authorization";
    const secrets: string[] = [];
    let value = b.token ? headerValue(header, b.token) : "";
    if (!b.token && stored?.token && (b.url === undefined || sameOrigin(b.url, stored.url))) {
      const d = fromPiLiteral(stored.token);
      if (!d.ok) return { ok: false, ms: 0, error: REVIEW_REASON };
      secrets.push(stored.token);
      value = d.value;
    }
    if (b.token) secrets.push(b.token);
    // The bare token too: a server may echo it back without the scheme.
    secrets.push(value, value.replace(/^Bearer /, ""));
    const scrub = scrubber(secrets);
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), TOOLS_TIMEOUT_MS);
    // Every request of the transport (POST, GET, DELETE) refuses redirects and stops at the overall timeout.
    const guarded = (u: string | URL, init?: RequestInit) => fetch(u, { ...init, redirect: "error", signal: init?.signal ? AbortSignal.any([init.signal, ac.signal]) : ac.signal });
    const transport = new StreamableHTTPClientTransport(new URL(url), { fetch: guarded, requestInit: { headers: value ? { [header]: value } : {} } });
    const client = new Client({ name: "agent-gateway", version: "0.1.0" });
    const t0 = Date.now();
    const timeout = new Promise<never>((_, rej) => ac.signal.addEventListener("abort", () => rej(new Error("timeout"))));
    try {
      const tools = await Promise.race([(async () => { await client.connect(transport); return (await client.listTools()).tools; })(), timeout]);
      return { ok: true, ms: Date.now() - t0, tools: tools.slice(0, 500).map((t) => ({ name: t.name, description: (t.description ?? "").slice(0, 300) })) };
    } catch (e: any) {
      return { ok: false, ms: Date.now() - t0, error: scrub(ac.signal.aborted ? "timeout" : String(e?.cause?.message ?? e?.message ?? e)).slice(0, 300) };
    } finally {
      clearTimeout(timer);
      ac.abort();
      await client.close().catch(() => {});
    }
  });

  // Chooses registry MCP servers (and whether hand-written ones run: local) for a profile: agent/mcp.json first, then profile.json (mcpServers, mcpTools, piMcp, piMcpLocal).
  v1.put<{ Params: { name: string }; Body: { servers: string[]; local?: boolean } }>("/admin/profiles/:name/mcp", opts({
    body: { type: "object", additionalProperties: false, required: ["servers"], properties: { servers: { type: "array", maxItems: 20, uniqueItems: true, items: { type: "string", minLength: 1, maxLength: 32 } }, local: { type: "boolean" } } },
  }), async (req) => {
    const dir = await dirOf(req.params.name);
    req.audit = { target: req.params.name };
    const next = req.body.servers;
    // Registry lock first, then the profile's: the order of the registry fan-out, so a delete or edit cannot slip between the read and the write.
    await withLock(fileOf(p), () => profileLock(dir, async () => {
      const pj = await readJson<any>(join(dir, "profile.json")).catch((e) => { if (!(e instanceof SyntaxError)) throw e; return null; });
      if (!isObj(pj)) throw fail(422, "profile.json is not valid; fix it first");
      if (next.length || req.body.local === true) gate(pj);
      const servers = await loadMcpServers(p);
      for (const n of next) if (!NAME_RE.test(n) || !own(servers, n)) throw fail(400, `unknown MCP server "${n}"`);
      const prev = names(pj.mcpServers), cmds = next.filter((n) => isCommand(servers[n]));
      // Not verified to start inside a session container (docs/adr/0002).
      if (cmds.length && pj.isolation === "container") throw fail(422, `command MCP servers (${cmds.join(", ")}) cannot be assigned to a container profile`);
      // Switched off: what is assigned stays and can be taken out, nothing new goes in.
      if (!h.commandMcp && cmds.some((n) => !prev.includes(n))) throw fail(403, COMMAND_OFF);
      await applyProfile(dir, req.params.name, servers, next, prev, pj, req.body.local);
    }));
    return { ok: true };
  });
}
