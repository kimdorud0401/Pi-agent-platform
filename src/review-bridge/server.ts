import { createHmac, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import Fastify, { LogController, type FastifyInstance } from "fastify";
import type { Gw, GwResult } from "../shared/gateway-client.ts";
import { paths } from "../shared/paths.ts";
import { parseReviewRepos, type ReviewRepo } from "../shared/review-repos.ts";
import { seenStore } from "../shared/seen-store.ts";
import type { BridgeEnv } from "./config.ts";
import type { Github, Pull } from "./github.ts";
import { failureBody, parseAnswer, promptFor, summaryBody, type Finding } from "./review-text.ts";

export type ReviewBridgeConfig = BridgeEnv & { github: Github; gw: Gw; logger?: boolean; retryMs?: number /* test seam, default 30_000 */ };

type Run = { seq: number; head: string; aborted: boolean; session?: { profile: string; id: string } };
type Result = "posted" | "discarded" | "failed" | "ignored";

const DAY = 24 * 3600 * 1000;
const ACTIONS = ["opened", "reopened", "ready_for_review", "synchronize"];
// Only fixed words reach the log: the GitHub client throws a status, "network", "timeout" or "no login".
const why = (e: any) => (/^(\d{3}|network|timeout|no login)$/.test(String(e?.message)) ? `github ${e.message}` : "error");
const sameSecret = (got: unknown, want: string) => {
  const a = Buffer.from(typeof got === "string" ? got : ""), b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
};
const isNumber = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) > 0;

export function buildReviewBridge(cfg: ReviewBridgeConfig): { app: FastifyInstance; idle(): Promise<void> } {
  // REVIEW_REPOS_FILE: a bad file at startup stops the service. The registry (no REVIEW_REPOS_FILE): a missing file is an empty list,
  // a bad one starts empty and is logged, since the admin screen can fix it without a restart.
  const own = cfg.reposFile, file = own ?? paths(cfg.nfsRoot, "").reviewReposFile, label = own ? "REVIEW_REPOS_FILE" : "review-repos.json";
  let repos: ReviewRepo[] = [], startErr: string | undefined;
  if (own) repos = parseReviewRepos(readFileSync(own, "utf8"));
  else try { repos = parseReviewRepos(readFileSync(file, "utf8"), label); } catch (e: any) {
    if (e?.code !== "ENOENT") startErr = String(e?.message).startsWith(`${label}:`) ? e.message : `${label}: cannot read`; // a file system message holds the path
  }
  const app = Fastify({ bodyLimit: 5 * 1024 * 1024, logger: cfg.logger ?? false, logController: new LogController({ disableRequestLogging: true }) });
  app.removeAllContentTypeParsers();
  app.addContentTypeParser("*", { parseAs: "buffer" }, (_req, body, done) => done(null, body));
  const seen = seenStore(join(cfg.nfsRoot, "agent", "review", "seen"));
  const retryMs = cfg.retryMs ?? 30_000;

  async function findRepo(github: string): Promise<ReviewRepo | undefined> {
    try { repos = parseReviewRepos(await readFile(file, "utf8").catch((e) => { if (!own && e?.code === "ENOENT") return "[]"; throw e; }), label); } catch { app.log.error({ err: "repos file invalid" }, "using the last valid repository list"); }
    return repos.find((r) => r.github.toLowerCase() === github.toLowerCase());
  }

  // shortcut: reviews live in memory, a restart loses running and queued ones; keep an in-progress list in the state folder if that matters.
  // shortcut: order and supersede hold within one process only; several instances need a lock per pull request.
  const runs = new Map<string, Run>(); // latest accepted review per PR, running or queued
  const chains = new Map<string, Promise<void>>();
  const pending = new Set<Promise<void>>();
  const idle = async () => { while (pending.size) await Promise.all([...pending]); };

  let active = 0;
  const waiters: (() => void)[] = [];
  const acquire = () => (active < cfg.maxParallel ? (active++, Promise.resolve()) : new Promise<void>((r) => waiters.push(r)));
  const release = () => { const next = waiters.shift(); if (next) next(); else active--; }; // a waiter takes the slot over

  const line = (repo: ReviewRepo, number: number, head: string, t0: number, result: Result, o: { session?: string; findings?: number; reason?: string } = {}) =>
    app.log.info({ github: repo.github, number, head: head.slice(0, 7), profile: repo.profile, session: o.session, ms: Date.now() - t0, result, findings: o.findings ?? 0, ...(o.reason ? { reason: o.reason } : {}) }, "review");

  let accepted = 0; // arrival order: a late first read must not let an older request replace a newer one
  function accept(repo: ReviewRepo, number: number) {
    const p: Promise<void> = start(repo, number, ++accepted).catch((e) => app.log.error({ github: repo.github, number, err: why(e) }, "review failed")).finally(() => pending.delete(p));
    pending.add(p);
  }

  async function start(repo: ReviewRepo, number: number, seq: number) {
    const t0 = Date.now();
    let pull: Pull | null;
    try { pull = await cfg.github.pull(repo.github, number); } catch (e) { return line(repo, number, "", t0, "failed", { reason: why(e) }); }
    if (!pull) return line(repo, number, "", t0, "ignored", { reason: "not found" });
    const skip = !pull.open ? "closed" : pull.draft ? "draft" : pull.fork ? "fork" : undefined;
    if (skip) return line(repo, number, pull.head, t0, "ignored", { reason: skip });
    // Decided with no await in between, so two events cannot both think they are the latest.
    const key = `${repo.github.toLowerCase()}#${number}`, cur = runs.get(key);
    if (cur && cur.seq > seq) return line(repo, number, pull.head, t0, "ignored", { reason: "out of order" });
    if (cur && cur.head === pull.head) return line(repo, number, pull.head, t0, "ignored", { reason: "duplicate" });
    if (cur) {
      cur.aborted = true;
      if (cur.session) void cfg.gw("POST", `/v1/sessions/${cur.session.profile}/${cur.session.id}/abort`);
    }
    const run: Run = { seq, head: pull.head, aborted: false };
    runs.set(key, run);
    const p = (chains.get(key) ?? Promise.resolve()).then(() => review(repo, number, pull, run)).catch((e) => app.log.error({ github: repo.github, number, err: why(e) }, "review failed"));
    chains.set(key, p);
    await p;
    if (chains.get(key) === p) chains.delete(key);
    if (runs.get(key) === run) runs.delete(key);
  }

  // 503 means the servers are full or going down: wait and try again, five times at most.
  async function call(run: Run, method: string, path: string, body?: unknown, timeoutMs?: number): Promise<GwResult> {
    for (let i = 0; ; i++) {
      const r = await cfg.gw(method, path, body, timeoutMs);
      if (r.status !== 503 || i === 5 || run.aborted) return r;
      await new Promise((res) => setTimeout(res, retryMs));
    }
  }

  async function review(repo: ReviewRepo, number: number, pull: Pull, run: Run) {
    const t0 = Date.now();
    if (run.aborted) return line(repo, number, pull.head, t0, "discarded", { reason: "superseded" });
    await acquire();
    let session: string | undefined;
    const end = async (result: "discarded" | "failed", reason: string) => {
      if (result === "discarded" && run.session) await cfg.gw("DELETE", `/v1/sessions/${run.session.profile}/${run.session.id}`);
      if (result === "failed") await cfg.github.upsertSummary(repo.github, number, failureBody(pull.head)).catch((e) => app.log.error({ github: repo.github, number, err: why(e) }, "failure comment failed"));
      line(repo, number, pull.head, t0, result, { session, reason });
    };
    try {
      if (run.aborted) return await end("discarded", "superseded");
      const s = await call(run, "POST", "/v1/sessions", { profile: repo.profile, name: `${repo.github}#${number}`.slice(0, 200) });
      if (s.status < 200 || s.status >= 300 || typeof s.body?.id !== "string") return await end(run.aborted ? "discarded" : "failed", `gateway ${s.status}`);
      session = s.body.id;
      run.session = { profile: repo.profile, id: s.body.id };
      if (run.aborted) return await end("discarded", "superseded");
      const base = `/v1/sessions/${repo.profile}/${session}`;
      const m = await call(run, "POST", `${base}/messages`, { message: promptFor({ repo: repo.repo, number, base: pull.base, head: pull.head }), timeoutSec: cfg.timeoutSec }, cfg.timeoutSec * 1000 + 30_000);
      if (run.aborted) return await end("discarded", "superseded");
      // The answer is stale if the branch moved or the PR closed meanwhile; that move sends its own event.
      const now = await cfg.github.pull(repo.github, number);
      if (run.aborted) return await end("discarded", "superseded");
      if (!now || !now.open || now.head !== pull.head) return await end("discarded", !now || !now.open ? "closed" : "head changed");
      if (m.status !== 200 || typeof m.body?.text !== "string" || !m.body.text) return await end("failed", `gateway ${m.status}`);
      const parsed = parseAnswer(m.body.text);
      if (parsed.error !== undefined) return await end("failed", "tool error"); // the model's error text stays out of the log and the comment
      let rest: Finding[] = parsed.findings, inlineCount = 0;
      if (repo.comments === "inline" && parsed.findings.length) {
        const lines = await cfg.github.files(repo.github, number);
        if (run.aborted) return await end("discarded", "superseded");
        const onLine = parsed.findings.filter((f) => lines.get(f.path)?.has(f.line));
        if (onLine.length && (await cfg.github.postInline(repo.github, number, pull.head, onLine))) {
          rest = parsed.findings.filter((f) => !onLine.includes(f));
          inlineCount = onLine.length;
        }
      }
      if (run.aborted) return await end("discarded", "superseded");
      await cfg.github.upsertSummary(repo.github, number, summaryBody({ head: pull.head, summary: parsed.summary, findings: rest, inlineCount }));
      await cfg.gw("DELETE", base);
      line(repo, number, pull.head, t0, "posted", { session, findings: parsed.findings.length });
    } catch (e) {
      await end(run.aborted ? "discarded" : "failed", why(e)); // a superseded run never writes a failure comment
    } finally {
      release();
    }
  }

  app.get("/health", async () => ({ ok: true }));

  if (cfg.webhookSecret) {
    const secret = cfg.webhookSecret;
    app.post("/github/webhook", async (req, reply) => {
      const raw = (req.body as Buffer | undefined) ?? Buffer.alloc(0);
      if (!sameSecret(req.headers["x-hub-signature-256"], "sha256=" + createHmac("sha256", secret).update(raw).digest("hex"))) return reply.code(401).send({ error: "unauthorized" });
      if (req.headers["x-github-event"] !== "pull_request") return reply.code(200).send(""); // ping included
      let body: any;
      try { body = JSON.parse(raw.toString("utf8")); } catch {
        app.log.error({ err: "webhook body not JSON" }, "set the webhook content type to application/json");
        return reply.code(200).send("");
      }
      const github = body?.repository?.full_name, number = body?.pull_request?.number, delivery = req.headers["x-github-delivery"];
      if (!ACTIONS.includes(body?.action) || typeof github !== "string" || !isNumber(number) || typeof delivery !== "string" || !delivery) return reply.code(200).send("");
      const repo = await findRepo(github);
      if (!repo) return reply.code(200).send("");
      try {
        if (!(await seen.claim(delivery))) return reply.code(200).send("");
      } catch {
        app.log.error({ err: "seen store failed" }, "seen store failed");
        return reply.code(503).send({ error: "state store unavailable" });
      }
      accept(repo, number);
      return reply.code(202).send({ accepted: true });
    });
  }

  if (cfg.triggerKey) {
    const want = `Bearer ${cfg.triggerKey}`;
    app.post("/review", async (req, reply) => {
      if (!sameSecret(req.headers.authorization, want)) return reply.code(401).send({ error: "unauthorized" });
      let body: any;
      try { body = JSON.parse(((req.body as Buffer | undefined) ?? Buffer.alloc(0)).toString("utf8")); } catch { /* bad request below */ }
      if (typeof body?.github !== "string" || !isNumber(body?.number)) return reply.code(400).send({ error: "bad request" });
      const repo = await findRepo(body.github);
      if (!repo) return reply.code(404).send({ error: "repository not configured" });
      accept(repo, body.number);
      return reply.code(202).send({ accepted: true });
    });
  }

  let timer: NodeJS.Timeout | undefined;
  const sweep = () => seen.sweep().catch(() => app.log.error({ err: "seen sweep failed" }, "seen sweep failed"));
  app.addHook("onReady", async () => {
    if (!own) { // without REVIEW_REPOS_FILE the service now starts instead of failing: say which list it reads
      if (startErr) app.log.error({ err: startErr }, "starting with an empty repository list");
      app.log.info(`review repositories: registry (${repos.length} items)`);
    }
    await sweep();
    timer = setInterval(sweep, DAY).unref();
  });
  app.addHook("onClose", async () => { clearInterval(timer); await idle(); });
  return { app, idle };
}
