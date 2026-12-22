import { randomUUID } from "node:crypto";
import { appendFile, lstat, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readPromptFiles } from "../agent-server/system-prompt.ts";
import { readJson, withLock, writeJson } from "../shared/json-file.ts";
import { readLease } from "../shared/lease.ts";
import { LeaseHolder, type LeaseHandle } from "../shared/lease-holder.ts";
import type { paths } from "../shared/paths.ts";
import { listProfiles, loadProfile, runtimeAtLeast15 } from "../shared/profile.ts";
import { PLATFORM_PROMPTS } from "../shared/prompt-versions.ts";
import type { Caller } from "../shared/types.ts";
import type { AuditEntry } from "./audit.ts";
import type { OpCtx, Ops } from "./ops.ts";
import type { TestItem, TestSet } from "./profile-tests.ts";
import { errOf, stamp, why } from "./schedules.ts";

// 시험 실행 (GLOSSARY): one set run once on one or two profiles. <dir>/<set id>.runs/<run id>.json is the head (the items as they were,
// the settings, the state), <run id>.jsonl the answers, one line each as they come, so a crash keeps what was there.
export type Miss = { rule: "must" | "mustNot" | "files"; text: string };
// n: which repeat (0-based). ok: absent for an item without rules (a person marks it) and for a failed answer (error: not the prompt's fault).
export type Answer = { item: string; profile: number; n: number; at: string; ms: number; text?: string; files?: string[]; ok?: boolean; miss?: Miss[]; error?: string; session?: string };
export type Sum = { ok: number; wrong: number; unmarked: number; failed: number };
export type RunProfile = { name: string; model: string; system?: string; platform: number; changed?: true }; // changed: its model or prompt changed while the run went on
export type RunHead = {
  id: string; set: string; name: string; by: string; at: string; repeats: number; profiles: RunProfile[]; items: TestItem[]; planned: number;
  state: "running" | "done" | "stopped" | "interrupted"; reason?: string; endedAt?: string; sums?: Sum[]; marks?: Record<string, Mark>;
};

// What a person said of an item without rules: ok per answer ("<profile>:<n>"), the whole item at once.
type Mark = { by: string; at: string; ok: Record<string, boolean> };

export const MAX_ANSWERS = 600, KEEP_TEST_RUNS = 20;
// KEEP_FAILED: a kept session's Pi holds an agent server slot until its idle timeout, so many of them would leave none for the users.
const PARALLEL = 2, MAX_FAILS = 5, KEEP_FAILED = 3, MAX_TEXT = 200_000;
const READ_ONLY = new Set(["read", "grep", "find", "ls"]);

const fail = (statusCode: number, m: string) => Object.assign(new Error(m), { statusCode });
const flat = (s: string) => s.normalize("NFC").toLowerCase().replace(/\s+/g, "");
const slash = (s: string) => s.normalize("NFC").toLowerCase().replaceAll("\\", "/");

// The rules an answer misses; null for an item without rules.
export function grade(item: Pick<TestItem, "must" | "mustNot" | "files">, text: string, files: string[]): Miss[] | null {
  if (!item.must.length && !item.mustNot.length && !item.files.length) return null;
  const t = flat(text), read = files.map(slash);
  return [
    ...item.must.filter((m) => !m.some((x) => t.includes(flat(x)))).map((m) => ({ rule: "must" as const, text: m.join(" | ") })),
    ...item.mustNot.filter((x) => t.includes(flat(x))).map((x) => ({ rule: "mustNot" as const, text: x })),
    ...item.files.filter((x) => !read.some((f) => f.includes(slash(x)))).map((x) => ({ rule: "files" as const, text: x })),
  ];
}

// The files a session's read tool opened, from its history: the stream's tool events carry no call id, so parallel reads could not be told apart.
export function filesRead(history: unknown[]): string[] {
  const calls = new Map<string, string>(), out = new Set<string>();
  for (const m of history as any[]) {
    if (m?.role === "assistant" && Array.isArray(m.content)) {
      for (const c of m.content) if (c?.type === "toolCall" && c.name === "read" && typeof c.id === "string" && typeof c.arguments?.path === "string") calls.set(c.id, c.arguments.path);
    } else if (m?.role === "toolResult" && m.isError !== true && calls.has(m.toolCallId)) out.add(calls.get(m.toolCallId)!);
  }
  return [...out].slice(0, 500);
}

export const sumOf = (answers: Answer[], profiles: number): Sum[] => Array.from({ length: profiles }, (_, p) => {
  const s: Sum = { ok: 0, wrong: 0, unmarked: 0, failed: 0 };
  for (const a of answers) if (a.profile === p) s[a.error !== undefined ? "failed" : a.ok === undefined ? "unmarked" : a.ok ? "ok" : "wrong"]++;
  return s;
});

type Paths = ReturnType<typeof paths>;
// A run goes many times with nobody watching, so only a profile that cannot change anything may be used. Throws (422) with the reason.
// mcp: it can call MCP tools, and whether those only read is not known here.
export async function testable(p: Paths, name: string): Promise<{ profile: RunProfile; mcp: boolean }> {
  const no = (m: string) => fail(422, `profile "${name}" cannot be tested: ${m}`);
  const pr = await loadProfile(p, name);
  if (pr.free) throw no("it is a free profile");
  const tools = pr.tools.filter((t) => !READ_ONLY.has(t));
  if (tools.length) throw no(`it has tools other than read, grep, find and ls (${tools.join(", ")})`);
  if (pr.scripts.length) throw no("it has script bundles");
  if (pr.codePullRequests) throw no("it can make pull requests");
  // An extension runs its code whatever the tool list says.
  if (pr.extensions.length) throw no("it has extensions");
  if (pr.piExtensions || !runtimeAtLeast15(pr.runtimeVersion)) {
    const dir = join(pr.agentDir, "extensions");
    const there = await lstat(dir).then(async (s) => !s.isDirectory() || (await readdir(dir)).length > 0, (e) => { if (e?.code === "ENOENT") return false; throw e; });
    const set = await readJson<any>(join(pr.agentDir, "settings.json")).catch((e) => { if (e instanceof SyntaxError) throw no("its settings.json is broken"); throw e; });
    if (there || set?.extensions?.length || set?.packages?.length) throw no("it has extensions in its own folder");
  }
  const { hash } = await readPromptFiles(pr.agentDir);
  return { profile: { name, model: pr.model, ...(hash ? { system: hash } : {}), platform: PLATFORM_PROMPTS }, mcp: pr.piMcp && pr.mcpTools.length > 0 };
}

export type TestRunnerDeps = {
  dir: string; p: Paths; ops: Pick<Ops, "createSession" | "sendMessage" | "abort" | "history" | "remove">; users: { resolve(subject: string): Promise<Caller | null> };
  instance: string; log(m: string): void; audit(e: Omit<AuditEntry, "at">): void;
  leaseMs?: number; pollMs?: number; // test seams
};
type Current = { set: string; run: string; lost: boolean; kept: number; end?: { state: "stopped" | "interrupted"; reason?: string }; sessions: Map<string, { ctx: OpCtx; profile: string }>; done: Promise<void> };

export function createTestRunner(d: TestRunnerDeps) {
  const ttl = d.leaseMs ?? 30_000, lease = join(d.dir, "run.lease.json");
  const holder = new LeaseHolder({ owner: `${d.instance}-${randomUUID()}`, ttlMs: ttl, renewMs: ttl / 3, unref: true });
  let cur: Current | null = null, starting = false, halted = false, renewing = false;
  const dirOf = (set: string) => join(d.dir, `${set}.runs`);
  const file = (set: string, run: string, ext: string) => join(dirOf(set), `${run}.${ext}`);

  const head = async (set: string, run: string): Promise<RunHead | null> => {
    const h = await readJson<RunHead>(file(set, run, "json"));
    return h && h.id === run && Array.isArray(h.items) && Array.isArray(h.profiles) ? h : null;
  };
  // A line cut off by a crash is left out.
  const answers = async (set: string, run: string): Promise<Answer[]> => {
    const t = await readFile(file(set, run, "jsonl"), "utf8").catch((e) => { if (e?.code === "ENOENT") return ""; throw e; });
    return t.split("\n").flatMap((l) => { try { return l ? [JSON.parse(l) as Answer] : []; } catch { return []; } });
  };
  const marked = (h: RunHead, all: Answer[]) => all.map((a) => { const ok = h.marks?.[a.item]?.ok[`${a.profile}:${a.n}`]; return ok === undefined || a.error !== undefined ? a : { ...a, ok }; });
  // Only one run goes on in the platform and it holds the lease until its head says how it ended: a running head without a live lease was cut off.
  const settled = async (h: RunHead): Promise<RunHead> => {
    if (h.state !== "running" || (cur && cur.run === h.id) || (await readLease(lease))) return h;
    const again = await head(h.set, h.id); // it may have ended between the two reads
    if (!again || again.state !== "running") return again ?? h;
    return interrupted(again);
  };
  const interrupted = async (h: RunHead) => {
    const x: RunHead = { ...h, state: "interrupted", endedAt: new Date().toISOString(), sums: sumOf(await answers(h.set, h.id), h.profiles.length) };
    await writeJson(file(h.set, h.id, "json"), x);
    return x;
  };
  const heads = async (set: string): Promise<RunHead[]> => {
    const names = await readdir(dirOf(set)).catch((e) => { if (e?.code === "ENOENT") return [] as string[]; throw e; });
    const all = await Promise.all(names.filter((n) => n.endsWith(".json")).map((n) => head(set, n.slice(0, -5)).catch(() => null)));
    return all.filter((h): h is RunHead => h !== null).sort((a, b) => (a.at < b.at ? 1 : -1));
  };

  const cut = (c: Current) => { for (const [id, s] of c.sessions) void d.ops.abort(s.ctx, { profile: s.profile, id }).catch(() => {}); };
  const end = (c: Current, state: "stopped" | "interrupted", reason?: string) => {
    if (c.end) return;
    c.end = { state, ...(reason ? { reason } : {}) };
    cut(c);
  };

  async function one(c: Current, h: RunHead, item: TestItem, pi: number, n: number): Promise<Answer | null> {
    const caller = await d.users.resolve(h.by);
    if (!caller?.admin) { end(c, "stopped", "the admin who started it is no longer an admin"); return null; }
    const t = await testable(d.p, h.profiles[pi]!.name).catch((e) => { end(c, "stopped", why(e)); return null; });
    if (!t || c.end) return null;
    const was = h.profiles[pi]!;
    if (!was.changed && (t.profile.model !== was.model || t.profile.system !== was.system)) { was.changed = true; await writeJson(file(h.set, h.id, "json"), h); }
    const ctx: OpCtx = { caller, audit: () => {} }, t0 = Date.now(), a: Answer = { item: item.id, profile: pi, n, at: "", ms: 0 };
    let id: string | undefined;
    const drop = async () => { if (id) await d.ops.remove(ctx, { profile: was.name, id }).catch((e) => d.log(`test run ${h.id}: session ${id} not removed (${why(e)})`)); };
    try {
      const made = await d.ops.createSession(ctx, { profile: was.name, name: `시험 ${h.name} ${stamp(t0)}`.slice(0, 200), ...(item.lot ? { lot: item.lot } : {}) });
      const got = (made.body as { id?: unknown } | undefined)?.id;
      if (made.status >= 300 || typeof got !== "string") throw fail(made.status >= 300 ? made.status : 502, errOf(made.body) ?? "session not created");
      id = got;
      c.sessions.set(id, { ctx, profile: was.name });
      if (c.end) { await drop(); return null; }
      const t1 = Date.now(), r = await d.ops.sendMessage(ctx, { profile: was.name, id, message: item.question });
      a.ms = Date.now() - t1;
      if (c.end) { await drop(); return null; } // cut off by the stop: neither right nor wrong
      if (r.status === 429) { end(c, "stopped", errOf(r.body) ?? "daily usage limit reached"); await drop(); return null; }
      if (r.status !== 200) throw fail(r.status, errOf(r.body) ?? `agent answered ${r.status}`);
      const text = String((r.body as { text?: unknown }).text ?? "");
      const hist = await d.ops.history(ctx, { profile: was.name, id });
      if (hist.status !== 200) throw fail(hist.status, errOf(hist.body) ?? "session history not read");
      const files = filesRead((hist.body as { messages?: unknown[] }).messages ?? []), miss = grade(item, text, files);
      Object.assign(a, { text: text.slice(0, MAX_TEXT), files, ...(miss ? { ok: !miss.length, ...(miss.length ? { miss } : {}) } : {}) });
      await drop();
    } catch (e) {
      if (c.end) { await drop(); return null; }
      a.error = why(e);
      if (id && c.kept < KEEP_FAILED) { c.kept++; a.session = id; } else await drop(); // the first ones are kept, so the cause can be looked at
    } finally { if (id) c.sessions.delete(id); }
    a.at = new Date().toISOString();
    return a;
  }

  async function execute(c: Current, h: RunHead, l: LeaseHandle) {
    // One item on both profiles before the next, so both see the data of the same time.
    const jobs = Array.from({ length: h.repeats }, (_, n) => h.items.flatMap((item) => h.profiles.map((_p, pi) => ({ item, pi, n })))).flat();
    let next = 0, fails = 0, chain: Promise<unknown> = Promise.resolve();
    const poll = setInterval(() => {
      if (c.end) return cut(c); // again: an abort that came before its prompt started is lost
      void stat(file(h.set, h.id, "stop")).then(() => end(c, "stopped"), () => {});
    }, d.pollMs ?? 2000);
    poll.unref();
    const worker = async () => {
      while (!c.end && next < jobs.length) {
        const { item, pi, n } = jobs[next++]!, a = await one(c, h, item, pi, n);
        if (!a) continue;
        if (c.lost) return; // another gateway may have written how this run ended
        await (chain = chain.then(() => appendFile(file(h.set, h.id, "jsonl"), `${JSON.stringify(a)}\n`)));
        fails = a.error === undefined ? 0 : fails + 1;
        if (fails >= MAX_FAILS) end(c, "stopped", `${MAX_FAILS} answers in a row failed: ${a.error}`);
      }
    };
    try {
      await Promise.all(Array.from({ length: PARALLEL }, worker));
    } catch (e) { end(c, "interrupted", why(e)); d.log(`test run ${h.id}: ${why(e)}`); }
    clearInterval(poll);
    try {
      if (c.lost || !(await l.fresh())) { d.log(`test run ${h.id}: lease lost, the end is not recorded`); return; }
      const x: RunHead = { ...h, state: c.end?.state ?? "done", ...(c.end?.reason ? { reason: c.end.reason } : {}), endedAt: new Date().toISOString(), sums: sumOf(await answers(h.set, h.id), h.profiles.length) };
      await writeJson(file(h.set, h.id, "json"), x);
      await rm(file(h.set, h.id, "stop"), { force: true });
      d.audit({ event: "test_run", subject: h.by, method: "POST", route: "profile-test", status: x.state === "done" || (x.state === "stopped" && !x.reason) ? 200 : 500, target: h.set });
    } catch (e) { d.log(`test run ${h.id}: end not recorded (${why(e)})`); }
  }

  const brief = async (h: RunHead) => { const { items, marks, ...rest } = h; return { ...rest, items: items.length, done: h.sums ? h.sums.reduce((n, s) => n + s.ok + s.wrong + s.unmarked + s.failed, 0) : (await answers(h.set, h.id)).length }; };
  return {
    async profiles(): Promise<{ name: string; error?: string; mcp?: true }[]> {
      return Promise.all((await listProfiles(d.p)).map(async (name) => {
        try { const { mcp } = await testable(d.p, name); return { name, ...(mcp ? { mcp: true as const } : {}) }; } catch (e) { return { name, error: why(e) }; }
      }));
    },
    list: async (set: string) => ({ runs: await Promise.all((await heads(set)).map(async (h) => brief(await settled(h)))) }),
    async read(set: string, run: string) {
      const h = await head(set, run);
      if (!h) return null;
      const { marks, ...s } = await settled(h);
      return { ...s, answers: marked({ ...s, marks }, await answers(set, run)), marks: Object.fromEntries(Object.entries(marks ?? {}).map(([item, { by, at }]) => [item, { by, at }])) };
    },
    // A person's marks for one item without rules. All its answers at once: a half marked item would show whose answers are left. Marking again replaces them.
    // Only an ended run: nobody else writes its head then. false: no such run.
    mark: (set: string, run: string, b: { item: string; marks: { profile: number; n: number; ok: boolean }[] }, by: string): Promise<boolean> => withLock(file(set, run, "json"), async () => {
      const was = await head(set, run), h = was && (await settled(was));
      if (!h) return false;
      if (h.state === "running") throw fail(409, "test run is running");
      const item = h.items.find((i) => i.id === b.item);
      if (!item) throw fail(404, "test item not found");
      if (item.must.length || item.mustNot.length || item.files.length) throw fail(422, "test item is marked by its rules");
      const all = await answers(set, run), want = all.filter((a) => a.item === item.id && a.error === undefined).map((a) => `${a.profile}:${a.n}`);
      const ok = Object.fromEntries(b.marks.map((m) => [`${m.profile}:${m.n}`, m.ok]));
      if (!want.length || b.marks.length !== want.length || !want.every((k) => k in ok)) throw fail(422, "mark every answer of the item once");
      const x: RunHead = { ...h, marks: { ...h.marks, [item.id]: { by, at: new Date().toISOString(), ok } } };
      await writeJson(file(set, run, "json"), { ...x, sums: sumOf(marked(x, all), x.profiles.length) });
      return true;
    }),
    isRunning: async (set: string) => (await Promise.all((await heads(set)).map(settled))).some((h) => h.state === "running"),
    forget: (set: string) => rm(dirOf(set), { recursive: true, force: true }),
    async start(set: TestSet, b: { profiles: string[]; repeats: number; mcpOk?: boolean }, by: string) {
      if (halted) throw fail(503, "gateway is stopping");
      if (!set.items.length) throw fail(422, "test set has no items");
      const planned = set.items.length * b.profiles.length * b.repeats;
      if (planned > MAX_ANSWERS) throw fail(422, `at most ${MAX_ANSWERS} answers in a run`);
      if (!(await d.users.resolve(by))?.admin) throw fail(422, "test runs need an admin with a user account"); // rights are read again before every answer
      const found = await Promise.all(b.profiles.map((n) => testable(d.p, n)));
      const mcp = found.filter((x) => x.mcp).map((x) => x.profile.name);
      if (mcp.length && !b.mcpOk) throw fail(422, `MCP tools may change things, confirm with mcpOk: ${mcp.join(", ")}`);
      const running = () => fail(409, "another test run is going on");
      if (cur || starting || halted) throw running();
      starting = true;
      let l: LeaseHandle | null = null;
      try {
        await mkdir(dirOf(set.id), { recursive: true });
        if (!renewing) { holder.start(); renewing = true; }
        let c: Current | null = null;
        l = await holder.acquire(lease, d.instance, () => { if (c) { c.lost = true; end(c, "interrupted"); } });
        if (!l) throw running();
        const old = await heads(set.id);
        for (const h of old) if (h.state === "running") await interrupted(h); // the lease is ours, so nobody runs it
        for (const h of old.slice(KEEP_TEST_RUNS - 1)) for (const ext of ["jsonl", "stop", "json"]) await rm(file(set.id, h.id, ext), { force: true });
        const h: RunHead = { id: randomUUID(), set: set.id, name: set.name, by, at: new Date().toISOString(), repeats: b.repeats, profiles: found.map((x) => x.profile), items: set.items, planned, state: "running" };
        await writeFile(file(set.id, h.id, "jsonl"), "");
        await writeJson(file(set.id, h.id, "json"), h);
        const mine: Current = { set: set.id, run: h.id, lost: false, kept: 0, sessions: new Map(), done: Promise.resolve() }, held = l;
        c = cur = mine;
        if (halted) end(mine, "interrupted");
        const out = await brief(h);
        mine.done = execute(mine, h, held).finally(async () => { await held.release().catch(() => {}); if (cur === mine) cur = null; });
        return out;
      } catch (e) { if (!cur) await l?.release().catch(() => {}); throw e; } finally { starting = false; }
    },
    // On any gateway: the one that runs it looks for the stop file. false: it is not running.
    async stop(set: string, run: string): Promise<boolean> {
      const h = await head(set, run);
      if (!h || (await settled(h)).state !== "running") return false;
      if (cur?.run === run) end(cur, "stopped"); else await writeFile(file(set, run, "stop"), "");
      return true;
    },
    halt() { halted = true; if (cur) end(cur, "interrupted"); },
    async close() { this.halt(); await cur?.done; holder.stop(); },
  };
}
export type TestRunner = ReturnType<typeof createTestRunner>;
