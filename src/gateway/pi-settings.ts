import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { readJson, writeJson } from "../shared/json-file.ts";
import { assertName } from "../shared/names.ts";
import type { AdminHelpers } from "./admin.ts";
import { profileLock } from "./profile-refs.ts";

type AgentFile = AdminHelpers["agentFile"];
const isObj = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);
const fail = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

export async function readSettings(dir: string, agentFile: AgentFile): Promise<{ file: string; data: Record<string, any> }> {
  const file = await agentFile(dir, "settings.json");
  let data: unknown;
  try { data = (await readJson<unknown>(file)) ?? {}; } catch (e) { if (e instanceof SyntaxError) throw fail(422, "settings.json is not valid JSON; fix it on NFS"); throw e; }
  if (!isObj(data)) throw fail(422, "settings.json is not valid JSON; fix it on NFS");
  return { file, data };
}

// Callers hold profileLock(dir) (profile-refs.ts) from before this read to the write.
// The one writer of <dir>/agent/settings.json: null deletes a key, nested objects merge one level (an emptied one is removed), every other key is kept.
export async function mergeSettings(dir: string, patch: Record<string, unknown>, agentFile: AgentFile): Promise<void> {
  const { file, data } = await readSettings(dir, agentFile);
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    if (v === null) delete data[k];
    else if (isObj(v)) {
      const next: Record<string, any> = isObj(data[k]) ? { ...data[k] } : {};
      for (const [k2, v2] of Object.entries(v)) { if (v2 === undefined) continue; if (v2 === null) delete next[k2]; else next[k2] = v2; }
      if (Object.keys(next).length) data[k] = next; else delete data[k];
    } else data[k] = v;
  }
  await mkdir(join(dir, "agent"), { recursive: true });
  await writeJson(file, data);
}

const num = (min: number, max: number) => ({ type: ["integer", "null"], minimum: min, maximum: max });
// A proxy password never leaves the server: userinfo is shown as ***.
export const MASK = "***@";
function maskProxy(v: string): string {
  try { const u = new URL(v); return !u.username && !u.password ? v : `${u.protocol}//${MASK}${u.host}`; } catch { return v; } // path and query of a proxy address are not meaningful
}
const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

export function registerPiSettings(v1: FastifyInstance, h: AdminHelpers): void {
  const { opts, dirOf, agentFile, gate } = h;
  const pj = async (dir: string) => {
    const j = await readJson<any>(join(dir, "profile.json")).catch((e) => { if (!(e instanceof SyntaxError)) throw e; return null; });
    if (!isObj(j)) throw fail(422, "profile.json is not valid; fix it first");
    return j;
  };

  v1.get<{ Params: { name: string } }>("/admin/profiles/:name/settings", opts(), async (req) => {
    assertName("profile", req.params.name); req.audit = { target: req.params.name };
    const dir = await dirOf(req.params.name);
    const { data: d } = await readSettings(dir, agentFile);
    const n = (v: unknown) => (typeof v === "number" ? v : null);
    const other = new Set(["compaction", "retry", "httpIdleTimeoutMs", "defaultThinkingLevel", "httpProxy"]);
    return {
      reserveTokens: n(d.compaction?.reserveTokens), keepRecentTokens: n(d.compaction?.keepRecentTokens), maxRetries: n(d.retry?.maxRetries),
      httpIdleTimeoutMs: d.httpIdleTimeoutMs === "disabled" ? 0 : n(d.httpIdleTimeoutMs),
      defaultThinkingLevel: typeof d.defaultThinkingLevel === "string" ? d.defaultThinkingLevel : null,
      httpProxy: typeof d.httpProxy === "string" ? maskProxy(d.httpProxy) : null,
      httpProxyHasAuth: typeof d.httpProxy === "string" && maskProxy(d.httpProxy) !== d.httpProxy,
      compactionOverrides: isObj(d.compaction) && "modelOverrides" in d.compaction,
      otherKeys: Object.keys(d).filter((k) => !other.has(k)),
    };
  });

  type Body = { reserveTokens?: number | null; keepRecentTokens?: number | null; maxRetries?: number | null; httpIdleTimeoutMs?: number | null; defaultThinkingLevel?: string | null; httpProxy?: string | null };
  v1.put<{ Params: { name: string }; Body: Body }>("/admin/profiles/:name/settings", opts({
    body: {
      type: "object", additionalProperties: false, minProperties: 1,
      properties: {
        reserveTokens: num(0, 1_000_000), keepRecentTokens: num(0, 1_000_000), maxRetries: num(0, 20),
        httpIdleTimeoutMs: { type: ["integer", "null"], minimum: 0, maximum: 3_600_000 },
        defaultThinkingLevel: { type: ["string", "null"], enum: [...LEVELS, null] },
        httpProxy: { type: ["string", "null"], maxLength: 500 },
      },
    },
  }), async (req) => {
    assertName("profile", req.params.name); req.audit = { target: req.params.name };
    const dir = await dirOf(req.params.name);
    const b = req.body;
    if (typeof b.httpIdleTimeoutMs === "number" && b.httpIdleTimeoutMs !== 0 && b.httpIdleTimeoutMs < 10_000) throw fail(400, "httpIdleTimeoutMs must be 0 (disabled) or at least 10000");
    if (typeof b.httpProxy === "string" && b.httpProxy.includes(MASK)) throw fail(400, "httpProxy shows the masked form; type the whole address to change it");
    if (typeof b.httpProxy === "string") {
      let ok = /^https?:\/\//.test(b.httpProxy) && !/[\x00-\x1f\x7f]/.test(b.httpProxy);
      if (ok) try { new URL(b.httpProxy); } catch { ok = false; }
      if (!ok) throw fail(400, "httpProxy must be an http(s) address without control characters");
    }
    const has = (k: keyof Body) => b[k] !== undefined;
    const compaction = { ...(has("reserveTokens") && { reserveTokens: b.reserveTokens }), ...(has("keepRecentTokens") && { keepRecentTokens: b.keepRecentTokens }) };
    await profileLock(dir, async () => {
      gate(await pj(dir));
      await mergeSettings(dir, {
        ...(Object.keys(compaction).length > 0 && { compaction }),
        ...(has("maxRetries") && { retry: { maxRetries: b.maxRetries } }),
        ...(has("httpIdleTimeoutMs") && { httpIdleTimeoutMs: b.httpIdleTimeoutMs }),
        ...(has("defaultThinkingLevel") && { defaultThinkingLevel: b.defaultThinkingLevel }),
        ...(has("httpProxy") && { httpProxy: b.httpProxy }),
      }, agentFile);
    });
    return { ok: true };
  });
}
