// Import first (or `node --import`): nothing leaves 127.0.0.1, and with FAKE_PROVIDER_URL the four provider hosts are served by the fake provider.
// Test-only. Child Node processes get the same guard through NODE_OPTIONS.
import net from "node:net";
import http from "node:http";
import https from "node:https";
import cp from "node:child_process";
import module from "node:module";
import { appendFileSync } from "node:fs";

const LOOP = new Set(["127.0.0.1", "::1", "localhost"]);
const HOSTS = new Set(["api.anthropic.com", "chatgpt.com", "platform.claude.com", "auth.openai.com"]);
const FAKE = process.env.FAKE_PROVIDER_URL;
if (FAKE !== undefined && !/^http:\/\/127\.0\.0\.1:\d+$/.test(FAKE)) throw new Error("FAKE_PROVIDER_URL must be http://127.0.0.1:<port>");
// A real run proves the guard is in each process before any login: one line per process that loaded it.
if (process.env.GUARD_LOADED_LOG) appendFileSync(process.env.GUARD_LOADED_LOG, `LOADED pid=${process.pid} script=${process.argv[1] ?? ""} fake=${FAKE ?? "-"}\n`);

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const a = Array.isArray(args[0]) ? args[0] : args; // internal callers pass a normalized array
  const o = typeof a[0] === "object" && a[0] !== null ? a[0] : { port: a[0], host: typeof a[1] === "string" ? a[1] : "localhost" };
  if (o.path || LOOP.has(o.host ?? "localhost")) return connect.apply(this, args);
  if (process.env.GUARD_LOG) appendFileSync(process.env.GUARD_LOG, `BLOCKED ${o.host}:${o.port} pid=${process.pid}\n`);
  process.nextTick(() => this.destroy(Object.assign(new Error(`guard: blocked connect to ${o.host}:${o.port}`), { code: "EGUARD" })));
  return this;
};

if (FAKE) {
  const fake = new URL(FAKE);
  const route = (u) => (HOSTS.has(u.hostname) ? new URL(`/${u.hostname}${u.pathname}${u.search}`, FAKE) : null);

  const realFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const u = route(new URL(input instanceof Request ? input.url : String(input)));
    if (!u) return realFetch(input, init);
    return realFetch(input instanceof Request ? new Request(u, input) : u, init);
  };

  const request = https.request;
  https.request = function (...args) {
    const orig = args.slice();
    let url, opts = {}, cb;
    if (typeof args[0] === "string" || args[0] instanceof URL) url = new URL(args.shift());
    if (args[0] && typeof args[0] === "object") opts = args.shift();
    if (typeof args[0] === "function") cb = args.shift();
    const host = url?.hostname ?? opts.hostname ?? String(opts.host ?? "").replace(/:\d+$/, "");
    if (!HOSTS.has(host)) return request.apply(this, orig);
    const path = url ? url.pathname + url.search : (opts.path ?? "/");
    const { agent, host: _h, hostname: _n, port: _p, protocol: _pr, path: _path, ...rest } = opts; // the https agent would speak TLS to a plain port
    return http.request({ ...rest, hostname: fake.hostname, port: fake.port, path: `/${host}${path}` }, cb);
  };
  https.get = (...a) => { const r = https.request(...a); r.end(); return r; };
}

// Children keep the guard. `piEnv` hands pi a picked set of variables, so NODE_OPTIONS has to be added here.
const spawn = cp.spawn;
cp.spawn = function (file, args, options) {
  if (!Array.isArray(args)) { options = args; args = []; }
  const env = { ...(options?.env ?? process.env) };
  const flag = `--import=${import.meta.url}`;
  if (!(env.NODE_OPTIONS ?? "").includes(flag)) env.NODE_OPTIONS = `${env.NODE_OPTIONS ?? ""} ${flag}`.trim();
  if (process.env.GUARD_LOG) env.GUARD_LOG = process.env.GUARD_LOG;
  if (process.env.GUARD_LOADED_LOG) env.GUARD_LOADED_LOG = process.env.GUARD_LOADED_LOG;
  if (FAKE) env.FAKE_PROVIDER_URL = FAKE;
  return spawn.call(this, file, args, { ...options, env });
};
module.syncBuiltinESMExports();
