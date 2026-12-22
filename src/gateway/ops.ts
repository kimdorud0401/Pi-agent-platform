import { lstat } from "node:fs/promises";
import http from "node:http";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { readJson } from "../shared/json-file.ts";
import { assertName, ATTACH_MARK, uploadName } from "../shared/names.ts";
import type { paths } from "../shared/paths.ts";
import { listModelRefs } from "../shared/models.ts";
import { listProfiles, loadProfile, PI15, runtimeAtLeast15 } from "../shared/profile.ts";
import type { Profile } from "../shared/profile.ts";
import type { Caller, SessionMeta } from "../shared/types.ts";
import { encodeHandoff, HANDOFF_HEADER, subProvidersOf, type Handoff, type SubProviderId } from "../shared/subscription.ts";
import { encodeSecrets, SECRETS_HEADER, SECRETS_REV_HEADER } from "../shared/profile-env.ts";
import { storedName } from "./profile-env.ts";
import type { GatewayConfig } from "./http.ts";
import { createLimiter } from "./limits.ts";
import { createAudit } from "./audit.ts";
import { type FeedbackBody, type FeedbackEntry, REASONS } from "./feedback.ts";
import type { GroupStore } from "./session-groups.ts";
import { liveServers, pickServer } from "./route.ts";

export const fail = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
export const str = { type: "string", minLength: 1, maxLength: 200 } as const;
export const schemas = {
  create: {
    type: "object", additionalProperties: false, required: ["profile"],
    properties: {
      profile: str, lot: str, name: str, group: str,
      workspace: { type: "string", minLength: 1, maxLength: 1024 },
      extraPaths: {
        type: "array", maxItems: 8,
        items: { type: "object", additionalProperties: false, required: ["path"], properties: { path: { type: "string", minLength: 1, maxLength: 1024 }, write: { type: "boolean" } } },
      },
    },
  },
  message: {
    type: "object", additionalProperties: false, required: ["message"],
    properties: {
      message: { type: "string", minLength: 1, maxLength: 1_000_000 }, stream: { type: "boolean" }, timeoutSec: { type: "integer", minimum: 1, maximum: 3600 },
      cards: { enum: [true, false] }, // no "type": Fastify's coercion acts on "type" only, so "true", 1 or null is 400 instead of a flag
      files: { type: "array", maxItems: 10, items: { type: "string", minLength: 1, maxLength: 255 } },
    },
  },
  // Same as the agent server's: 5 MiB as base64 is just under 7 MB.
  upload: {
    type: "object", additionalProperties: false, required: ["name", "content"],
    properties: { name: { type: "string", minLength: 1, maxLength: 255 }, content: { type: "string", maxLength: 7_000_000 } },
  },
  model: { type: "object", additionalProperties: false, required: ["model"], properties: { model: { type: "string", minLength: 3, maxLength: 264 } } },
  name: { type: "object", additionalProperties: false, required: ["name"], properties: { name: { type: "string", minLength: 1, maxLength: 100 } } },
  move: { type: "object", additionalProperties: false, required: ["group"], properties: { group: { ...str, type: ["string", "null"] } } },
  feedback: {
    type: "object", additionalProperties: false, required: ["rating"],
    properties: { rating: { enum: ["up", "down"] }, comment: { type: "string", maxLength: 200 }, question: { type: "string", maxLength: 200 }, answer: { type: "string", maxLength: 200 },
      reasons: { type: "array", maxItems: REASONS.length, uniqueItems: true, items: { enum: REASONS } }, answerAt: { type: "integer", minimum: 0, maximum: 8_640_000_000_000_000 } },
  },
  // The agent server checks the answer against the card; this is only the shape and the sizes.
  card: {
    type: "object", additionalProperties: false, required: ["id"],
    properties: {
      id: str, approve: { type: "boolean" }, reason: { type: "string", maxLength: 500 },
      answers: {
        type: "array", minItems: 1, maxItems: 4,
        items: { type: "object", additionalProperties: false, properties: { picked: { type: "array", maxItems: 5, items: { type: "integer", minimum: 0, maximum: 4 } }, text: { type: "string", maxLength: 1000 } } },
      },
    },
  },
  listQuery: { type: "object", additionalProperties: false, required: ["profile"], properties: { profile: str, lot: str } },
} as const;

export type Up = { status: number; type: string; body: AsyncIterable<Buffer | string>; headers?: http.IncomingHttpHeaders };
export type OpResult = { status: number; body?: unknown };
// agentCall: the request carries AGENT_CALL_HEADER (a Pi session calling through MCP); its messages and history reads never queue.
// screen: signed in with the cookie (a person at a screen), not a key.
export type OpCtx = { caller: Caller; audit: (a: { profile: string; id?: string; lot?: string; extraWrite?: string[]; free?: "1" }) => void; agentCall?: boolean; screen?: boolean };
export const AGENT_CALL_HEADER = "x-agent-call";
export type SessionRef = { profile: string; id: string };
export type MessageArgs = SessionRef & { message: string; timeoutSec?: number; files?: string[]; cards?: boolean };
export type Ops = {
  feedback(ctx: OpCtx, a: SessionRef & FeedbackBody): Promise<OpResult>;
  listProfiles(ctx: OpCtx): Promise<OpResult>;
  listSessions(ctx: OpCtx, a: { profile: string; lot?: string }): Promise<OpResult>;
  createSession(ctx: OpCtx, a: { profile: string; lot?: string; name?: string; workspace?: string; group?: string; extraPaths?: { path: string; write?: boolean }[] }): Promise<OpResult>;
  extraPaths(ctx: OpCtx, a: { profile: string }): Promise<OpResult>;
  history(ctx: OpCtx, a: SessionRef & { live?: boolean }): Promise<OpResult>;
  attach(ctx: OpCtx, a: SessionRef): Promise<Up>;
  image(ctx: OpCtx, a: SessionRef & { path: string }): Promise<Up>;
  status(ctx: OpCtx, a: SessionRef): Promise<OpResult>;
  tasks(ctx: OpCtx, a: SessionRef): Promise<OpResult>;
  abort(ctx: OpCtx, a: SessionRef): Promise<OpResult>;
  answerCard(ctx: OpCtx, a: SessionRef & { body: object }): Promise<OpResult>;
  remove(ctx: OpCtx, a: SessionRef): Promise<OpResult>;
  setModel(ctx: OpCtx, a: SessionRef & { model: string }): Promise<OpResult>;
  rename(ctx: OpCtx, a: SessionRef & { name: string }): Promise<OpResult>;
  moveSession(ctx: OpCtx, a: SessionRef & { group: string | null }): Promise<OpResult>;
  upload(ctx: OpCtx, a: SessionRef & { name: string; content: string }): Promise<OpResult>;
  openMessage(ctx: OpCtx, a: MessageArgs): Promise<Up>;
  sendMessage(ctx: OpCtx, a: MessageArgs, onEvent?: (e: { type: string; [k: string]: unknown }) => void): Promise<OpResult>;
};

// Errors that prove the request never reached an agent server; anything else after sending may have run.
const OWNER_DOWN = "session owner unavailable, retry later";
const NOT_DELIVERED = new Set(["ECONNREFUSED", "ENOTFOUND", "EHOSTUNREACH", "ENETUNREACH"]);
const readText = async (b: AsyncIterable<Buffer | string>) => {
  let s = "";
  for await (const c of b) s += c.toString();
  return s;
};

// One SSE block as the caller may see it: an error event never carries the internal ownerAddr.
export function publicBlock(block: string): string {
  if (!block.startsWith("data: ")) return block;
  try {
    const e = JSON.parse(block.slice(6));
    if (e?.type !== "error" || !("ownerAddr" in e)) return block;
    delete e.ownerAddr;
    return `data: ${JSON.stringify(e)}`;
  } catch {
    return block;
  }
}

// Upstream status as is; the parsed JSON body loses the internal ownerAddr, an empty body stays undefined.
// The one place a session's metadata leaves the gateway: the agent server's extraPaths stay inside (it keeps and uses them),
// and so does the create answer's free (read for the audit only). MCP results also hide the group: session groups are /v1 only.
export function publicSession(r: OpResult, hidden: readonly string[] = ["extraPaths", "free"]): OpResult {
  const strip = (m: unknown) => (m && typeof m === "object" ? Object.fromEntries(Object.entries(m).filter(([k]) => !hidden.includes(k))) : m);
  return r.status === 200 && r.body !== undefined ? { ...r, body: Array.isArray(r.body) ? r.body.map(strip) : strip(r.body) } : r;
}

export async function toResult(up: Up): Promise<OpResult> {
  const text = await readText(up.body);
  if (!text) return { status: up.status };
  let j: any;
  try { j = JSON.parse(text); } catch { throw fail(502, "agent server sent an invalid response"); }
  if (j && typeof j === "object" && "ownerAddr" in j) delete j.ownerAddr;
  return { status: up.status, body: j };
}

// A message or attach stream carries a ping every 15 s, so 60 s of silence means the agent server is gone (a host that lost power sends no reset).
// Other requests may rightly stay silent (history and model wait behind a running turn): they only get TCP keepalive.
const STREAM_IDLE_MS = 60_000, KEEPALIVE_MS = 15_000;
function rawRequest(addr: string, token: string, subject: string, method: string, urlPath: string, body?: string, idleMs?: number, extra?: Record<string, string>): Promise<http.IncomingMessage> {
  const i = addr.lastIndexOf(":");
  return new Promise((resolve, reject) => {
    let r: http.ClientRequest;
    try {
      // node:http, not fetch: no header/body timeouts on long runs and no URL normalization of the path.
      r = http.request({
        host: addr.slice(0, i), port: Number(addr.slice(i + 1)), method, path: urlPath,
        headers: {
          "x-internal-token": token, "x-caller-subject": encodeURIComponent(subject),
          ...(body !== undefined ? { "content-type": "application/json", "content-length": Buffer.byteLength(body) } : {}),
          ...extra,
        },
      }, resolve);
    } catch (e) {
      return reject(Object.assign(e as Error, { internal: true })); // a bug on our side, not a connection failure
    }
    let sent = false;
    r.setSocketKeepAlive(true, KEEPALIVE_MS);
    if (idleMs) r.setTimeout(idleMs, () => r.destroy(Object.assign(new Error("agent server went silent"), { code: "ETIMEDOUT" })));
    r.on("finish", () => { sent = true; });
    r.on("error", (e) => reject(Object.assign(e, { retryable: !sent || NOT_DELIVERED.has((e as any).code) })));
    r.end(body);
  });
}

export const profileOk = (c: Caller, profile: string) => {
  if (!c.admin && !c.profiles.includes(profile)) throw fail(403, "profile not allowed");
};
// Owner and admins only; one rule for reading, writing and deleting.
const canUse = (c: Caller, m: SessionMeta) => m.owner === c.subject || c.admin;
// What a chat may switch to: the default first, then every models.json model; below Pi 1.5 only the default. Listing and allow-list share this.
const chatModels = async (pr: Profile) =>
  runtimeAtLeast15(pr.runtimeVersion) ? [...new Set([pr.model, ...(await listModelRefs(pr.agentDir))])] : [pr.model];
const sUrl = (profile: string, id?: string, tail = "") => `/internal/sessions/${profile}${id ? `/${id}` : ""}${tail}`;
// Names are checked before any file path or internal URL is built.
const checkNames = (ctx: OpCtx, profile: string, id?: string, lot?: string) => {
  assertName("profile", profile);
  if (id !== undefined) assertName("session", id);
  if (lot !== undefined) assertName("lot", lot);
  ctx.audit({ profile, ...(id !== undefined ? { id } : {}), ...(lot !== undefined ? { lot } : {}) }); // only validated values are audited
};

// profileSecrets: a profile's secret environment variables and their revision (profile-env.ts SecretsStore.handoff).
export function createOps(cfg: GatewayConfig, p: ReturnType<typeof paths>, groups: GroupStore, log?: (m: string) => void, handoff?: (ids: SubProviderId[]) => Promise<Handoff>, profileSecrets?: (profile: string) => Promise<{ env?: Record<string, string>; rev: number } | undefined>): Ops {
  const limiter = createLimiter(p, log ? { log } : {});
  const pick = async (profile: string, id: string | null, exclude: string[]) =>
    (await cfg._pick?.(profile, id, exclude)) ?? pickServer(p, profile, id, exclude);

  // Sends to the owning server. A 409 with ownerAddr is followed once; any other 409 (e.g. a busy session) goes back as is. A connection failure or 503
  // excludes that server and tries another, 3 attempts in all.
  async function dispatch(profile: string, id: string | null, subject: string, method: string, urlPath: string, body?: unknown, idleMs?: number, extra?: Record<string, string>): Promise<Up> {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const exclude: string[] = [];
    let failures = 0, redirected = false;
    let addr = await pick(profile, id, exclude);
    for (;;) {
      if (!addr) throw fail(503, "no agent server available");
      let res: http.IncomingMessage | null = null;
      try {
        res = await rawRequest(addr, cfg.internalToken, subject, method, urlPath, payload, idleMs, extra);
      } catch (e: any) {
        if (e?.internal) throw e; // our own bug (e.g. bad header value): 500, never a "server down" 503
        if (!e?.retryable) throw fail(502, "agent server connection lost"); // may have been received and be running
      }
      if (res && res.statusCode === 503) { res.resume(); res = null; }
      if (!res) {
        if (redirected) throw fail(503, OWNER_DOWN); // never try a non-owner after a redirect: it would only answer 409 again
        exclude.push(addr);
        if (++failures > 2) throw fail(503, "no agent server available");
        addr = await pick(profile, id, exclude);
        continue;
      }
      const type = String(res.headers["content-type"] ?? "");
      if (res.statusCode === 409) {
        const text = await readText(res);
        let owner: unknown;
        try { owner = JSON.parse(text).ownerAddr; } catch {}
        // "Not mine" (ownerAddr, possibly empty) after the redirect: the lease is changing hands. A 409 without it is the owner's own answer.
        if (redirected && typeof owner === "string") throw fail(503, OWNER_DOWN);
        if (typeof owner === "string" && owner) {
          // The owner address comes from the lease file: follow it only if it is a registered live server.
          if (!(await liveServers(p)).some((s) => s.addr === owner)) throw fail(503, OWNER_DOWN);
          redirected = true; addr = owner; continue;
        }
        return { status: 409, type, body: Readable.from([text]) };
      }
      return { status: res.statusCode ?? 502, type, body: res, headers: res.headers };
    }
  }

  async function loadSession(ctx: OpCtx, profile: string, id: string, allow: (c: Caller, m: SessionMeta) => boolean) {
    checkNames(ctx, profile, id);
    const c = ctx.caller;
    profileOk(c, profile);
    const meta = await readJson<SessionMeta>(join(p.sessionDir(profile, id), "meta.json"));
    if (!meta) throw fail(404, "session not found");
    if (!allow(c, meta)) throw fail(403, "forbidden");
    return c;
  }

  const fb = createAudit<FeedbackEntry>(p.feedbackDir, cfg.instance ?? "gw");
  // The attached files' absolute paths for the prompt. Every name is cleaned again and must be a regular file in a real uploads folder.
  // The path is the gateway's NFS_ROOT: it must be the same path on the agent servers (runbook ch.4).
  const attachText = async (profile: string, id: string, files: string[]) => {
    const dir = resolve(p.sessionDir(profile, id), "uploads");
    const isDir = await lstat(dir).then((s) => s.isDirectory(), () => false);
    const out = new Set<string>();
    for (const f of files) {
      const n = uploadName(f), file = join(dir, n);
      if (!isDir || !(await lstat(file).then((s) => s.isFile(), () => false))) throw fail(400, `attached file not found: ${n}`);
      out.add(file);
    }
    return `${ATTACH_MARK}${[...out].join("\n")}`;
  };
  // The current access tokens for a profile with subscription models, on message sends only. A profile without any sends what it always sent.
  const subscriptionHeader = async (profile: string): Promise<Record<string, string> | undefined> => {
    if (!handoff) return undefined;
    const pj = await readJson<any>(join(p.profileDir(profile), "profile.json")).catch(() => null);
    const ids = subProvidersOf(Array.isArray(pj?.subscriptionRefs) ? pj.subscriptionRefs.filter((r: unknown) => typeof r === "string") : []);
    if (!ids.length) return undefined;
    const h = await handoff(ids);
    if (!Object.keys(h).length) return undefined;
    const v = encodeHandoff(h);
    if (v === null) { log?.("subscription hand-off skipped code=too_large"); return undefined; }
    return { [HANDOFF_HEADER]: v };
  };
  // The profile's secret environment variables, on the two requests that can start its Pi process (message, history), with their
  // revision (alone once they are all removed). A profile that never had any sends what it always sent; the agent server reads an
  // absent set as "none" and forgets an earlier one, unless the revision is older than the one it holds. Saves cap the size, so a set
  // that does not fit is a hand-edited file: the request fails rather than start a session without it.
  const secretsHeader = async (profile: string): Promise<Record<string, string> | undefined> => {
    // The folder's own spelling: another one (a case-insensitive volume) must not reach secrets left under that spelling.
    const h = profileSecrets ? await profileSecrets((await storedName(p.profilesRoot, profile)) ?? profile) : undefined;
    if (!h || (!h.env && !h.rev)) return undefined;
    const v = h.env ? encodeSecrets(h.env) : undefined;
    if (v === null) { log?.("profile secrets hand-off refused code=too_large"); throw fail(503, "profile secrets unavailable"); }
    return { ...(v ? { [SECRETS_HEADER]: v } : {}), ...(h.rev ? { [SECRETS_REV_HEADER]: String(h.rev) } : {}) };
  };
  const handoffHeaders = async (profile: string) => {
    const [sub, sec] = [await subscriptionHeader(profile), await secretsHeader(profile)];
    return sub || sec ? { ...sub, ...sec } : undefined;
  };
  const openMessage: Ops["openMessage"] = async (ctx, { profile, id, message, timeoutSec, files, cards }) => {
    let owner = false; // only the owner may answer a card (answerCard): an admin's turn in another user's session declares none
    const c = await loadSession(ctx, profile, id, (c, m) => ((owner = m.owner === c.subject), canUse(c, m)));
    // The one place HTTP, SSE, MCP and the messenger all pass: a JSON answer, so scope reaches every caller through toResult.
    const scope = await limiter.check(c.subject, profile);
    if (scope) return { status: 429, type: "application/json", body: Readable.from([JSON.stringify({ error: "daily usage limit reached", scope })]) };
    // Files go into the message text, never as a body field: an older agent server rejects unknown fields.
    if (files?.length) message += await attachText(profile, id, files);
    // noWait in the query, not the body: an agent server from before this flag ignores the query but rejects an unknown body field.
    // cards and screen likewise (an agent's call never shows cards, nor a turn the caller could not answer: the flag is dropped).
    const flags = ctx.agentCall ? ["noWait=1"] : [...(cards && owner ? ["cards=1"] : []), ...(ctx.screen ? ["screen=1"] : [])];
    return dispatch(profile, id, c.subject, "POST", sUrl(profile, id, `/messages${flags.length ? `?${flags.join("&")}` : ""}`), { message, ...(timeoutSec ? { timeoutSec } : {}) }, cfg._streamIdleMs ?? STREAM_IDLE_MS, await handoffHeaders(profile));
  };

  return {
    // Not offered through MCP: it is a person's judgment of an answer.
    async feedback(ctx, { profile, id, ...rest }) {
      if (rest.reasons?.length && rest.rating !== "down") throw fail(400, "reasons go with a down rating");
      const c = await loadSession(ctx, profile, id, canUse);
      try { await fb.write({ subject: c.subject, profile, id, ...rest }); } catch (e: any) { log?.(`feedback write failed (${e?.code ?? "unknown"})`); throw fail(503, "feedback store unavailable"); } // the code only: a file system message holds the path, and the entry is the person's words
      return { status: 204 };
    },

    async listProfiles(ctx) {
      const c = ctx.caller;
      const names = (await listProfiles(p)).filter((n) => c.admin || c.profiles.includes(n));
      const out = await Promise.all(names.map((n) => loadProfile(p, n).then(async (pr) => ({ name: pr.name, agent: pr.agent, model: pr.model, models: await chatModels(pr) }), () => null)));
      return { status: 200, body: out.filter((x) => x !== null) };
    },

    async listSessions(ctx, { profile, lot }) {
      checkNames(ctx, profile, undefined, lot);
      const c = ctx.caller;
      profileOk(c, profile);
      const r = await toResult(await dispatch(profile, null, c.subject, "GET", sUrl(profile)));
      if (r.status !== 200) return r;
      const all = r.body as SessionMeta[];
      return publicSession({ status: 200, body: all.filter((m) => (lot === undefined || m.lot === lot) && canUse(c, m)) });
    },

    async createSession(ctx, { profile, lot, name, workspace, group, extraPaths }) {
      checkNames(ctx, profile, undefined, lot);
      const c = ctx.caller;
      profileOk(c, profile);
      // The caller's own group only. Its workspace fills an absent one; the agent server checks it (and a lot with it) as any workspace.
      if (group !== undefined) {
        const g = await groups.find(profile, c.subject, group);
        if (!g) throw fail(404, "session group not found");
        workspace ??= g.workspace;
      }
      // group is sent only when given: an agent server from before session groups rejects the unknown field.
      const r = await toResult(await dispatch(profile, null, c.subject, "POST", sUrl(profile), { ...(lot ? { lot } : {}), ...(name ? { name } : {}), ...(workspace ? { workspace } : {}), ...(group ? { group } : {}), ...(extraPaths?.length ? { extraPaths } : {}) }));
      // ctx.audit replaces the entry, so the name and lot checked above are passed again.
      const made = r.status >= 200 && r.status < 300 ? (r.body as { id?: unknown; workspace?: unknown; extraPaths?: unknown; free?: unknown } | undefined) : undefined;
      const sent = made?.extraPaths;
      // The workspace is audited from the response: that is the path the agent server actually set.
      const extraWrite = [...new Set([
        ...(typeof made?.workspace === "string" ? [made.workspace] : []),
        ...(Array.isArray(sent) ? (sent as { path: string; write?: boolean }[]).filter((x) => x.write === true).map((x) => x.path) : []),
      ])];
      // A free profile's session is audited without any path too (it can write anywhere); the agent server's answer says so.
      const free = made?.free === true;
      if (extraWrite.length || free) ctx.audit({ profile, ...(lot !== undefined ? { lot } : {}), ...(typeof made?.id === "string" ? { id: made.id } : {}), ...(extraWrite.length ? { extraWrite } : {}), ...(free ? { free: "1" as const } : {}) });
      return publicSession(r); // after the audit above, which reads the paths from the answer
    },

    async extraPaths(ctx, { profile }) {
      checkNames(ctx, profile);
      const c = ctx.caller;
      profileOk(c, profile);
      return toResult(await dispatch(profile, null, c.subject, "GET", `/internal/extra-paths/${profile}`));
    },

    // live: while a turn runs, the agent server asks the agent at once instead of waiting for the turn (an agent's call never sends it).
    async history(ctx, { profile, id, live }) {
      const c = await loadSession(ctx, profile, id, canUse);
      return toResult(await dispatch(profile, id, c.subject, "GET", sUrl(profile, id, ctx.agentCall ? "/messages?noWait=1" : live ? "/messages?live=1" : "/messages"), undefined, undefined, await secretsHeader(profile)));
    },

    // The running turn's events from the lease owner (its /stream; 204 without a turn, also from a server that does not own it).
    // Read-only like status: the same check as history, no usage limit, no audit line.
    async attach(ctx, { profile, id }) {
      const c = await loadSession(ctx, profile, id, canUse);
      return dispatch(profile, id, c.subject, "GET", sUrl(profile, id, "/stream"), undefined, cfg._streamIdleMs ?? STREAM_IDLE_MS);
    },

    // One image file of the session, as the agent server answers it: same check as history, no usage limit, no audit line, no Pi.
    async image(ctx, { profile, id, path }) {
      const c = await loadSession(ctx, profile, id, canUse);
      return dispatch(profile, id, c.subject, "GET", sUrl(profile, id, `/image?path=${encodeURIComponent(path)}`));
    },

    // Asks the lease owner whether a turn runs; takes no lease and starts no process. An agent server without the field: false.
    // A waiting card (the agent server's open event) comes along while the turn runs.
    async status(ctx, { profile, id }) {
      const c = await loadSession(ctx, profile, id, canUse);
      const r = await toResult(await dispatch(profile, id, c.subject, "GET", sUrl(profile, id)));
      if (r.status !== 200) return r;
      const b = r.body as { running?: unknown; card?: unknown } | undefined;
      const running = b?.running === true;
      return { status: 200, body: { running, ...(running && b?.card && typeof b.card === "object" ? { card: b.card } : {}) } };
    },

    // The tasks a session delegated (its delegate tool); the lease owner answers from memory while they run.
    async tasks(ctx, { profile, id }) {
      const c = await loadSession(ctx, profile, id, canUse);
      return toResult(await dispatch(profile, id, c.subject, "GET", sUrl(profile, id, "/tasks")));
    },

    async abort(ctx, { profile, id }) {
      const c = await loadSession(ctx, profile, id, canUse);
      return toResult(await dispatch(profile, id, c.subject, "POST", sUrl(profile, id, "/abort")));
    },

    // The owner only, admins included (same rule as moveSession). The lease owner answers from memory: no usage limit, no audit line.
    async answerCard(ctx, { profile, id, body }) {
      const c = await loadSession(ctx, profile, id, (c, m) => m.owner === c.subject);
      return toResult(await dispatch(profile, id, c.subject, "POST", sUrl(profile, id, "/card"), body));
    },

    async remove(ctx, { profile, id }) {
      const c = await loadSession(ctx, profile, id, canUse);
      return toResult(await dispatch(profile, id, c.subject, "DELETE", sUrl(profile, id)));
    },

    async setModel(ctx, { profile, id, model }) {
      const c = await loadSession(ctx, profile, id, canUse);
      const pr = await loadProfile(p, profile);
      if (!runtimeAtLeast15(pr.runtimeVersion)) throw fail(422, PI15);
      if (!(await chatModels(pr)).includes(model)) throw fail(400, "model not allowed for this profile");
      return publicSession(await toResult(await dispatch(profile, id, c.subject, "PUT", sUrl(profile, id, "/model"), { model })));
    },

    async rename(ctx, { profile, id, name }) {
      const c = await loadSession(ctx, profile, id, canUse);
      return publicSession(await toResult(await dispatch(profile, id, c.subject, "PUT", sUrl(profile, id, "/name"), { name })));
    },

    // The owner only, admins included (a group is one user's own), and only into the caller's own group of that profile; null: no group.
    async moveSession(ctx, { profile, id, group }) {
      const c = await loadSession(ctx, profile, id, (c, m) => m.owner === c.subject);
      if (group !== null && !(await groups.find(profile, c.subject, group))) throw fail(404, "session group not found");
      return publicSession(await toResult(await dispatch(profile, id, c.subject, "PUT", sUrl(profile, id, "/group"), { group })));
    },

    async upload(ctx, { profile, id, name, content }) {
      const c = await loadSession(ctx, profile, id, canUse);
      return toResult(await dispatch(profile, id, c.subject, "POST", sUrl(profile, id, "/files"), { name, content }));
    },

    openMessage,

    async sendMessage(ctx, a, onEvent) {
      const up = await openMessage(ctx, a);
      // A JSON answer instead of SSE means the agent server failed before streaming started.
      if (up.status !== 200 || !up.type.startsWith("text/event-stream")) return toResult(up);
      const events: { type: string; [k: string]: any }[] = [];
      let own: unknown; // an error from our own block handling (bad event, throwing onEvent) is not a lost connection
      const block = (b: string) => {
        if (!b.startsWith("data: ")) return;
        try {
          let e: any;
          try { e = JSON.parse(b.slice(6)); } catch { throw fail(502, "agent server sent an invalid response"); }
          if (e && typeof e === "object") delete e.ownerAddr;
          events.push(e);
          onEvent?.(e);
        } catch (x) { own = x; throw x; }
      };
      const dec = new StringDecoder("utf8");
      let buf = "";
      try {
        for await (const chunk of up.body) {
          buf += typeof chunk === "string" ? chunk : dec.write(chunk);
          let i: number;
          while ((i = buf.indexOf("\n\n")) >= 0) { block(buf.slice(0, i)); buf = buf.slice(i + 2); }
        }
        buf += dec.end();
      } catch (e: any) {
        if (own) throw own;
        throw fail(502, "agent server connection lost");
      }
      block(buf);
      const err = events.find((e) => e.type === "error" && e.status !== undefined);
      if (err) {
        const { type: _t, message: m, status, ownerAddr: _o, ...extra } = err;
        return { status: Number.isInteger(status) ? status : 502, body: { error: m, ...extra } };
      }
      const done = events.findLast((e) => e.type === "done");
      if (!done) throw fail(502, "agent server closed the stream without a result");
      return { status: 200, body: { text: done.text, ...(done.structured !== undefined ? { structured: done.structured } : {}) } };
    },
  };
}
