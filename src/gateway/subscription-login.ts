// Login attempts for subscription providers. Kept in this gateway's memory only: another gateway, or this one after a restart,
// does not know them. Nothing pi throws is ever logged, returned or stored; an outcome is one of four codes, judged from real HTTP statuses.
import { randomUUID } from "node:crypto";
import { subProvider, type SubProviderId } from "../shared/subscription.ts";
import type { AuditEntry } from "./audit.ts";
import { callPi, rejected, validCred, type PiCall, type PiOAuth, type PiResult, type PiCred } from "./subscription-pi.ts";
import type { SubStore } from "./subscription-store.ts";

export type SubErrorCode = "rejected" | "bad_code" | "timeout" | "failed";
export const SUB_ERROR_TEXT: Record<SubErrorCode, string> = {
  rejected: "로그인이 거절됐습니다. 다시 로그인하세요.",
  bad_code: "코드가 맞지 않습니다. 로그인을 다시 시작하세요.",
  timeout: "시간이 지났습니다. 로그인을 다시 시작하세요.",
  failed: "로그인하지 못했습니다. 잠시 뒤 다시 하세요.",
};
export const LOGIN_TTL_MS = 15 * 60_000, START_MS = 30_000;
export const UNSUPPORTED = "설치된 pi가 구독 로그인을 지원하지 않습니다.";
export const ALREADY_DONE = "이미 끝난 로그인입니다.";
export type LoginStart = { attempt: string; flow: "copy_code" | "device_code"; url: string; userCode?: string; expiresAt: string };
export type AttemptStatus = { status: "pending" | "done" | "failed" | "gone"; error?: SubErrorCode };
export type SubLogin = {
  start(id: SubProviderId, subject: string): Promise<LoginStart>;
  submitCode(id: SubProviderId, attempt: string, code: string): Promise<void>;
  cancel(id: SubProviderId, attempt: string): void;
  logout(id: SubProviderId): Promise<void>;
  status(id: SubProviderId, attempt: string): AttemptStatus;
  stop(): void;
};

export const subError = (c: SubErrorCode) => Object.assign(new Error(SUB_ERROR_TEXT[c]), { statusCode: 400, subCode: c });
const notFound = () => Object.assign(new Error("login attempt not found"), { statusCode: 409 });
const ROUTE = "/v1/admin/subscriptions/:provider/login";

type Attempt = {
  id: string; provider: SubProviderId; subject: string; flow: "copy_code" | "device_code"; startedAt: number; gen0: number;
  ac: AbortController; timer: NodeJS.Timeout;
  codeGiven: boolean; giveCode: (c: string) => void; noCode: () => void;
  calls: PiCall[]; callsAtCode: number; // every fetch pi made, and how many had been made when the code was given
  final: boolean; // set under the file lock just before the write: from then on, a timeout or cancel no longer changes the outcome
  outcome: AttemptStatus | null; settled: (s: AttemptStatus) => void; ended: Promise<AttemptStatus>;
};

export function createSubLogin(d: { store: SubStore; oauth(id: SubProviderId): Promise<PiOAuth | null>; audit(e: Omit<AuditEntry, "at">): void; log(m: string): void; now?: () => number; ttlMs?: number; startMs?: number }): SubLogin {
  const now = d.now ?? Date.now, ttl = d.ttlMs ?? LOGIN_TTL_MS;
  const current = new Map<SubProviderId, Attempt>();
  let saving = 0; // how many attempts have gone final: a gen read that overlapped one may miss its write
  const finished = new Map<string, { provider: SubProviderId; s: AttemptStatus; at: number }>(); // remembered for ttl after the end

  // Ends an attempt once. "gone" (cancelled, replaced, stopped) leaves no record and no audit line; the route's own line covers it.
  const settle = (a: Attempt, s: AttemptStatus) => {
    if (a.outcome) return;
    a.outcome = s;
    clearTimeout(a.timer);
    if (current.get(a.provider) === a) current.delete(a.provider);
    a.noCode();
    if (s.status !== "gone") {
      finished.set(a.id, { provider: a.provider, s, at: now() });
      const base = { subject: a.subject, method: "POST", route: ROUTE, target: a.provider };
      if (s.status === "done") d.audit({ event: "subscription_login", ...base, status: 200 });
      else {
        d.audit({ event: "subscription_login_failed", ...base, status: 400, code: s.error });
        d.log(`subscription login failed provider=${a.provider} code=${s.error} attempt=${a.id}`);
      }
    }
    a.settled(s);
  };
  const drop = (a: Attempt) => { if (!a.final) { settle(a, { status: "gone" }); a.ac.abort(); } };
  const timeOut = (a: Attempt) => { if (!a.final) { settle(a, { status: "failed", error: "timeout" }); a.ac.abort(); } };
  // The real timer is unref'd; a test moves now() instead, so every entry point also checks the deadline.
  const expireDue = () => {
    for (const a of current.values()) if (now() - a.startedAt >= ttl) timeOut(a);
    for (const [k, f] of finished) if (now() - f.at >= ttl) finished.delete(k);
  };

  const judge = (a: Attempt, r: PiResult<PiCred>): SubErrorCode | null => {
    if (!r.ok) {
      if (rejected(r.calls)) return "rejected";
      // pi threw on the pasted code before it tried the token endpoint (a request that failed on the network still counts as tried).
      if (a.flow === "copy_code" && a.codeGiven && r.calls.length === a.callsAtCode) return "bad_code";
      return "failed";
    }
    return validCred(a.provider, r.value, now()) ? null : "failed";
  };

  const finish = async (a: Attempt, r: PiResult<PiCred>) => {
    if (a.outcome) return;
    if (now() - a.startedAt >= ttl) return timeOut(a);
    const code = judge(a, r);
    if (code) return settle(a, { status: "failed", error: code });
    const c = (r as { value: PiCred }).value;
    try {
      const wrote = await d.store.update(a.provider, async (cur) => {
        if ((cur?.gen ?? 0) !== a.gen0 || current.get(a.provider) !== a || a.outcome) return { result: false };
        a.final = true;
        saving++;
        return { result: true, write: { gen: a.gen0 + 1, access: c.access, refresh: c.refresh, expires: c.expires, ...(c.accountId ? { accountId: c.accountId } : {}), loggedInAt: new Date(now()).toISOString() } };
      });
      settle(a, wrote ? { status: "done" } : { status: "gone" });
    } catch { // a corrupt file or a busy lock; the error carries no secret but is still not shown
      a.final = false;
      settle(a, { status: "failed", error: "failed" });
    }
  };

  return {
    async start(id, subject) {
      expireDue();
      const oauth = await d.oauth(id);
      if (!oauth) throw Object.assign(new Error(UNSUPPORTED), { statusCode: 422 });
      // A login being saved right now would raise gen after this read: wait for it, and read again if one went final meanwhile.
      let gen0: number;
      for (;;) {
        const busy = current.get(id);
        if (busy?.final) { await busy.ended; continue; }
        const seen = saving;
        gen0 = (await d.store.read())?.[id]?.gen ?? 0;
        if (seen === saving && !current.get(id)?.final) break;
      }
      // No await from here to current.set: two overlapping starts must not both miss each other.
      const prev = current.get(id);
      if (prev) drop(prev);
      const flow = subProvider(id)!.flow;
      let settled!: (s: AttemptStatus) => void, giveCode!: (c: string) => void, noCode!: () => void;
      const ended = new Promise<AttemptStatus>((r) => (settled = r));
      const code = new Promise<string>((res, rej) => { giveCode = res; noCode = () => rej(new Error("no code")); });
      code.catch(() => {});
      const a: Attempt = {
        id: randomUUID(), provider: id, subject, flow, startedAt: now(), gen0, ac: new AbortController(),
        timer: setTimeout(() => timeOut(a), ttl).unref(), codeGiven: false, giveCode: (c) => { a.codeGiven = true; a.callsAtCode = a.calls.length; giveCode(c); }, noCode,
        calls: [], callsAtCode: 0,
        final: false, outcome: null, settled, ended,
      };
      current.set(id, a);
      let shown!: (s: LoginStart) => void;
      const first = new Promise<LoginStart>((r) => (shown = r));
      const interaction = {
        signal: a.ac.signal,
        prompt: async (q: { type: string }) => {
          if (q.type === "select") return flow;
          if (q.type === "manual_code" && flow === "copy_code") return code;
          throw new Error("unexpected prompt");
        },
        notify: (n: { type: string; url?: string; userCode?: string; verificationUri?: string }) => {
          const url = n.type === "auth_url" ? n.url : n.type === "device_code" ? n.verificationUri : undefined;
          if (typeof url !== "string") return;
          shown({ attempt: a.id, flow, url, ...(typeof n.userCode === "string" ? { userCode: n.userCode } : {}), expiresAt: new Date(a.startedAt + ttl).toISOString() });
        },
      };
      void callPi(() => oauth.login(interaction), a.calls).then((r) => finish(a, r)).catch(() => settle(a, { status: "failed", error: "failed" }));
      // The URL or user code must come within its own limit (OpenAI's comes after a request), not only within the 15-minute one.
      let t!: NodeJS.Timeout;
      const late = new Promise<null>((res) => { t = setTimeout(() => res(null), d.startMs ?? START_MS).unref(); });
      const r = await Promise.race([first, ended, late]);
      clearTimeout(t);
      if (r === null) {
        if (!a.final) { settle(a, { status: "failed", error: "failed" }); a.ac.abort(); }
        throw subError("failed");
      }
      if ("attempt" in r) return r;
      throw r.status === "failed" ? subError(r.error!) : r.status === "done" ? subError("failed") : notFound();
    },

    async submitCode(id, attempt, code) {
      expireDue();
      const a = current.get(id);
      if (!a || a.id !== attempt || a.flow !== "copy_code" || a.codeGiven) throw notFound();
      a.giveCode(code);
      const s = await a.ended;
      if (s.status === "failed") throw subError(s.error!);
      if (s.status !== "done") throw notFound();
    },

    cancel(id, attempt) {
      expireDue();
      const a = current.get(id);
      // Being saved now, or saved already: the cancel came too late, and the screen must not say it worked.
      const f = finished.get(attempt);
      if (a?.id === attempt && a.final || f?.provider === id && f.s.status === "done") throw Object.assign(new Error(ALREADY_DONE), { statusCode: 409 });
      if (!a || a.id !== attempt) throw notFound();
      drop(a);
    },

    async logout(id) {
      const a = current.get(id);
      if (a) drop(a);
      // Always a record, also with none before: a login started elsewhere at gen 0 must not finish after this logout.
      await d.store.update(id, async (cur) => ({ write: { gen: (cur?.gen ?? 0) + 1 }, result: undefined }));
    },

    status(id, attempt) {
      expireDue();
      if (current.get(id)?.id === attempt) return { status: "pending" };
      const f = finished.get(attempt);
      return f && f.provider === id ? f.s : { status: "gone" };
    },

    stop() { for (const a of [...current.values()]) drop(a); },
  };
}
