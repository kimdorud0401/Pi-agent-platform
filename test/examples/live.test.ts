// 예제 클라이언트 셋을 진짜 관문(가짜 Pi만 씀)에 붙여 모든 함수를 부른다. 관문 응답이 바뀌면 여기서 깨진다.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import net, { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { buildAgentServer } from "../../src/agent-server/http.ts";
import { piAdapter } from "../../src/agent-server/pi-adapter.ts";
import { SessionManager } from "../../src/agent-server/session-manager.ts";
import { buildGateway } from "../../src/gateway/http.ts";
import { KeyStore } from "../../src/gateway/keys.ts";
import { UserStore } from "../../src/gateway/users.ts";
import { paths } from "../../src/shared/paths.ts";
import { ApiError, agentClient, type AgentEvent, type AttachEvent } from "../../examples/agent-api/client.ts";
import { ToolError, connectAgentMcp } from "../../examples/mcp-client/client.ts";
// @ts-expect-error plain JS examples without type declarations
import { ApiError as WebApiError, agentWeb } from "../../examples/web-client/agent-web.js";
// @ts-expect-error
import { createServer as createWebServer } from "../../examples/web-client/server.mjs";

const TOKEN = "live-test-token", PROFILE = "live", LOT = "L7";
const root = mkdtempSync(path.join(tmpdir(), "examples-live-"));
const nfsRoot = path.join(root, "nfs"), logRoot = path.join(root, "logs");
const p = paths(nfsRoot, logRoot);
mkdirSync(path.join(p.profileDir(PROFILE), "agent"), { recursive: true });
writeFileSync(path.join(p.profileDir(PROFILE), "profile.json"), JSON.stringify({ agent: "pi", runtimeVersion: "1", model: "internal/fake" }));
const keys = new KeyStore(path.join(p.authDir, "keys.json"));
const key = (await keys.issue({ subject: "live", profiles: [PROFILE], admin: true })).key;
// A wiki-less category "docs" under LIBRARY_ROOTS, so the gateway's source view is on.
const srcRoot = path.join(root, "src");
mkdirSync(path.join(srcRoot, "docs", "manual", "ch1"), { recursive: true });
writeFileSync(path.join(srcRoot, "docs", "manual", "ch1", "안내.txt"), "첫 줄\n둘째 줄\n");
mkdirSync(path.dirname(p.libraryFile), { recursive: true });
writeFileSync(p.libraryFile, JSON.stringify([{ name: "docs", source: path.join(srcRoot, "docs"), description: "문서" }]));

// The manager announces its own address, so the port is picked before it is built.
const agentPort = await new Promise<number>((res) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const x = (s.address() as AddressInfo).port; s.close(() => res(x)); }); });
const mgr = new SessionManager({
  nfsRoot, logRoot, serverId: "live", addr: `127.0.0.1:${agentPort}`, maxActive: 20, extraPathRoots: [], localRunDir: path.join(root, "run"),
  adapters: { pi: piAdapter }, cliPathFor: () => path.resolve(import.meta.dirname, "../fixtures/fake-pi.mjs"),
});
const agent = buildAgentServer(mgr, TOKEN, { maxActive: 20 });
await mgr.start();
await agent.listen({ port: agentPort, host: "127.0.0.1" });
const gw = buildGateway({
  nfsRoot, logRoot, internalToken: TOKEN, keys, users: new UserStore(path.join(p.authDir, "users.json"), [PROFILE]), libraryRoots: [srcRoot],
  login: { secret: randomBytes(32).toString("hex"), publicUrl: "http://127.0.0.1", ttlMs: 3_600_000, secure: false, keyLogin: true },
});
await gw.listen({ port: 0, host: "127.0.0.1" });
const url = `http://127.0.0.1:${(gw.server.address() as AddressInfo).port}`;
const web = createWebServer({ agentUrl: url, key });
await new Promise<void>((r) => web.listen(0, "127.0.0.1", r));
const proxy = `http://127.0.0.1:${(web.address() as AddressInfo).port}`;

after(async () => {
  web.closeAllConnections?.();
  await new Promise((r) => web.close(r));
  await gw.close();
  await Promise.all([agent.close(), mgr.stop()]);
  rmSync(root, { recursive: true, force: true });
});

const isStr = (v: unknown) => assert.equal(typeof v, "string");
// Starts a turn that streams "part" and a failed tool call and then waits; attach() gets it and the live history has its question.
// The turn is stopped once both were seen. attach and messages are the example's functions, send starts the turn.
async function attachToTurn(c: { send: (s: any, m: string) => Promise<unknown>; attach: (s: any, on: (e: AttachEvent) => void) => Promise<boolean>; messages: (s: any, o?: { live?: boolean }) => Promise<unknown[]> }, s: { profile: string; id: string }) {
  assert.equal(await c.attach(s, () => assert.fail("no turn yet")), false);
  const turn = c.send(s, "__partial__").catch((e) => e);
  for (let i = 0; !mgr.running(s.profile, s.id); i++) { if (i > 500) throw new Error("turn never started"); await new Promise((r) => setTimeout(r, 10)); }
  const got: AttachEvent[] = [];
  let sawTool!: () => void;
  const tool = new Promise<void>((r) => (sawTool = r));
  const attached = c.attach(s, (e) => { got.push(e); if (e.type === "tool_end") sawTool(); });
  await tool;
  assert.ok((await c.messages(s, { live: true })).some((m: any) => m.role === "user" && m.content === "__partial__"));
  await mgr.abort(s.profile, s.id);
  assert.equal(await attached, true);
  assert.deepEqual(got, [{ type: "text", delta: "part" }, { type: "tool_start", name: "bash", args: { command: "ls" } }, { type: "tool_end", name: "bash", ok: false, error: "boom" }, { type: "end" }]);
  assert.equal((await turn as any).status, 502); // run aborted
  assert.ok((await c.messages(s)).length >= 1);
}
const sessionShape = (s: any, extra: Record<string, unknown> = {}) => {
  for (const f of ["id", "profile", "owner", "createdAt", "lastUsedAt"]) isStr(s[f]);
  assert.equal(s.profile, PROFILE);
  for (const f of ["model", "workspace", "parent", "task"]) assert.equal(s[f], undefined, `${f} only when set`); // optional Session fields of the examples
  assert.equal(s.extraPaths, undefined, "the gateway never returns a session's paths");
  for (const [k, v] of Object.entries(extra)) assert.equal(s[k], v);
};
const profileShape = (list: any[]) => {
  const x = list.find((q) => q.name === PROFILE);
  assert.ok(x, "profile listed");
  assert.deepEqual({ agent: x.agent, model: x.model, models: x.models }, { agent: "pi", model: "internal/fake", models: ["internal/fake"] });
};
const replyShape = (r: any, text: string) => {
  assert.equal(r.text, text);
  assert.equal(typeof r.contextPct, "number");
  assert.equal(typeof r.usage.input, "number");
  assert.equal(typeof r.usage.output, "number");
};
const eventsOk = (evs: AgentEvent[], tools = false) => {
  assert.ok(evs.some((e) => e.type === "text" && typeof e.delta === "string"));
  assert.equal(evs.at(-1)?.type, "done");
  if (tools) {
    const s = evs.find((e) => e.type === "tool_start") as any, e = evs.find((e) => e.type === "tool_end") as any;
    isStr(s.name); isStr(e.name); assert.equal(typeof e.ok, "boolean");
  }
};
const catShape = (c: any) => { isStr(c.name); isStr(c.description); assert.ok(["lot", "library", "code"].includes(c.kind)); assert.equal(typeof c.wiki, "boolean"); };

test("agent-api: 프로파일·세션·메시지·삭제가 선언한 모양대로 온다", async () => {
  const api = agentClient({ url: url + "/", key });
  profileShape(await api.profiles());
  const s = await api.createSession(PROFILE, { name: "t", lot: LOT });
  sessionShape(s, { name: "t", lot: LOT });
  sessionShape((await api.sessions(PROFILE)).find((x) => x.id === s.id), { lot: LOT });

  replyShape(await api.send(s, "ping"), "echo: ping");
  const evs: AgentEvent[] = [];
  replyShape(await api.send(s, { message: "again", timeoutSec: 30 }, (e) => evs.push(e)), "echo: again");
  eventsOk(evs);
  const toolEvs: AgentEvent[] = [];
  await api.send(s, "__tool__", (e) => toolEvs.push(e));
  eventsOk(toolEvs, true);

  await assert.rejects(api.send(s, { message: "x", bogus: 1 } as any), (e: any) => e instanceof ApiError && e.status === 400);
  await assert.rejects(api.send({ profile: PROFILE, id: "nope" }, "x"), (e: any) => e instanceof ApiError && e.status === 404);
  await assert.rejects(agentClient({ url, key: "ak_wrong" }).profiles(), (e: any) => e instanceof ApiError && e.status === 401 && e.message === "unauthorized");

  const plain = await api.createSession(PROFILE); // not the lot session: once the lot has a wiki, its overview goes in front of the prompt
  await attachToTurn(api, plain);
  await api.deleteSession(plain);

  await api.deleteSession(s);
  await assert.rejects(api.send(s, "x"), (e: any) => e.status === 404);

  // A session made by another session's delegate tool carries parent and task (the delegate tool sets them inside the agent server).
  const child = await mgr.create({ profile: PROFILE, owner: "live", name: "c", parent: "the-parent", task: "조사" });
  const listed = (await api.sessions(PROFILE)).find((x) => x.id === child.id)!;
  assert.deepEqual([listed.parent, listed.task], ["the-parent", "조사"]);
  assert.ok((await connectAgentMcp({ url, key }).then(async (m) => { try { return await m.sessions(PROFILE); } finally { await m.close(); } })).some((x) => x.id === child.id && x.parent === "the-parent" && x.task === "조사"));
  // The delegated tasks of a session (none here), and a parent takes its children with it when deleted.
  const par = await api.createSession(PROFILE);
  assert.deepEqual(await api.tasks(par), []);
  const kid = await mgr.create({ profile: PROFILE, owner: "live", name: "k", parent: par.id, task: "t" });
  await api.deleteSession(par);
  assert.equal((await api.sessions(PROFILE)).some((x) => x.id === kid.id), false);
  await assert.rejects(api.tasks({ profile: PROFILE, id: "nope" }), (e: any) => e instanceof ApiError && e.status === 404);
  await api.deleteSession(child);
});

test("agent-api: 라이브러리와 lot 위키 목록·본문, 없는 카테고리는 404", async () => {
  const api = agentClient({ url, key });
  const cats = await api.library();
  cats.forEach(catShape);
  assert.deepEqual(cats.find((c) => c.name === "lot") && { kind: cats.find((c) => c.name === "lot")!.kind, wiki: cats.find((c) => c.name === "lot")!.wiki }, { kind: "lot", wiki: true });
  mkdirSync(path.join(p.lotsRoot, LOT, "wiki/sub"), { recursive: true });
  writeFileSync(path.join(p.lotsRoot, LOT, "wiki/overview.md"), "# L7 개요\n\n본문\n");
  writeFileSync(path.join(p.lotsRoot, LOT, "wiki/sub/page2.md"), "# 하위 페이지\n내용\n");
  writeFileSync(path.join(p.lotsRoot, LOT, "wiki/log.md"), "# log\n");

  const items = await api.libraryItems("lot");
  const it = items.find((i) => i.name === LOT)!;
  assert.equal(it.pages, 2, "log.md는 세지 않는다");
  assert.ok(it.wikiUpdatedAt === null || typeof it.wikiUpdatedAt === "string");
  const pages = await api.wikiPages("lot", LOT);
  assert.deepEqual(pages.map((x) => x.path).sort(), ["log.md", "overview.md", "sub/page2.md"]);
  for (const x of pages) { isStr(x.title); assert.equal(typeof x.bytes, "number"); isStr(x.updatedAt); }
  assert.equal(pages.find((x) => x.path === "overview.md")!.title, "L7 개요");
  const pg = await api.wikiPage("lot", LOT, "sub/page2.md");
  assert.deepEqual(pg, { path: "sub/page2.md", content: "# 하위 페이지\n내용\n" });
  assert.deepEqual(await api.searchWiki("하위 페이", { category: "lot", item: LOT }), { results: [{ category: "lot", item: LOT, path: "sub/page2.md", title: "하위 페이지", line: 1, text: "# 하위 페이지" }], truncated: false });
  assert.deepEqual(await api.searchWiki("하위 페이"), { results: [{ category: "lot", item: LOT, path: "sub/page2.md", title: "하위 페이지", line: 1, text: "# 하위 페이지" }], truncated: false });
  await assert.rejects(api.searchWiki("x"), (e: any) => e instanceof ApiError && e.status === 400);
  await assert.rejects(api.searchWiki("하위", { category: "nope" }), (e: any) => e instanceof ApiError && e.status === 404 && e.message === "category not found");
  assert.deepEqual(await api.libraryItems("docs"), [{ name: "manual", pages: null, wikiUpdatedAt: null }]);
  const src = await api.sourceFiles("docs", "manual");
  const doc = "첫 줄\n둘째 줄\n";
  assert.deepEqual([src.files.map((f) => [f.path, f.bytes]), src.truncated], [[["ch1/안내.txt", Buffer.byteLength(doc)]], false]);
  isStr(src.files[0].updatedAt);
  assert.deepEqual(await api.sourceFile("docs", "manual", "ch1/안내.txt"), { path: "ch1/안내.txt", bytes: Buffer.byteLength(doc), content: doc, truncated: false });
  await assert.rejects(api.sourceFile("docs", "manual", "none.txt"), (e: any) => e instanceof ApiError && e.status === 404 && e.message === "file not found");
  await assert.rejects(api.sourceFiles("lot", LOT), (e: any) => e instanceof ApiError && e.status === 404 && e.message === "category not found");

  await assert.rejects(api.libraryItems("nope"), (e: any) => e instanceof ApiError && e.status === 404);
  await assert.rejects(api.wikiPage("lot", LOT, "missing.md"), (e: any) => e.status === 404);
  await assert.rejects(api.createSession("other"), (e: any) => e instanceof ApiError && typeof e.status === "number" && e.status >= 400);
});

test("mcp-client: 도구 이름과 모든 함수가 진짜 관문에서 동작하고 도구 오류는 ToolError", async () => {
  const mcp = await connectAgentMcp({ url, key });
  try {
    const tools = await mcp.tools();
    assert.deepEqual(tools.map((t) => t.name).sort(), ["abort", "create_session", "get_history", "list_library", "list_library_items", "list_profiles", "list_sessions", "list_wiki_pages", "read_wiki_page", "search_wiki", "send_message"]);
    for (const t of tools) { isStr(t.description); assert.equal(t.inputSchema.type, "object"); }
    profileShape(await mcp.profiles());
    const s = await mcp.createSession(PROFILE, { name: "m", lot: LOT });
    sessionShape(s, { name: "m", lot: LOT });
    assert.ok((await mcp.sessions(PROFILE)).some((x) => x.id === s.id));
    assert.ok((await mcp.sessions(PROFILE, LOT)).some((x) => x.id === s.id));
    assert.equal((await mcp.sessions(PROFILE, "no-such-lot")).length, 0);
    const progress: string[] = [];
    // A lot session gets the wiki overview prepended once the wiki exists, so only the tail is stable.
    const answer = await mcp.send(s, "prog", (m) => progress.push(m));
    assert.match(answer, /^echo: [\s\S]*prog$/);
    assert.ok(progress.length > 0 && progress.every((m) => typeof m === "string"));
    const hist = await mcp.history(s);
    assert.ok(hist.length >= 2);
    await mcp.abort(s);
    mkdirSync(path.join(p.lotsRoot, LOT, "wiki/sub"), { recursive: true });
    writeFileSync(path.join(p.lotsRoot, LOT, "wiki/overview.md"), "# L7 개요\n\n본문\n");
    writeFileSync(path.join(p.lotsRoot, LOT, "wiki/sub/page2.md"), "# 하위 페이지\n내용\n");
    const cats = await mcp.library();
    cats.forEach(catShape);
    assert.equal(cats.find((c) => c.name === "lot")!.kind, "lot");
    assert.ok((await mcp.libraryItems("lot")).some((i) => i.name === LOT && i.pages! >= 2));
    const pages = await mcp.wikiPages("lot", LOT);
    assert.ok(pages.some((x) => x.path === "sub/page2.md"));
    for (const x of pages) { isStr(x.title); assert.equal(typeof x.bytes, "number"); isStr(x.updatedAt); }
    assert.deepEqual(await mcp.wikiPage("lot", LOT, "sub/page2.md"), { path: "sub/page2.md", content: "# 하위 페이지\n내용\n" });
    assert.deepEqual(await mcp.searchWiki("하위 페이", { category: "lot" }), { results: [{ category: "lot", item: LOT, path: "sub/page2.md", title: "하위 페이지", line: 1, text: "# 하위 페이지" }], truncated: false });
    await assert.rejects(mcp.searchWiki("하위", { category: "nope" }), (e) => e instanceof ToolError && /404: category not found/.test(e.message));
    await assert.rejects(mcp.libraryItems("nope"), (e) => e instanceof ToolError && /404/.test(e.message));
    await assert.rejects(mcp.wikiPage("lot", LOT, "missing.md"), (e) => e instanceof ToolError && /404: page not found/.test(e.message));
    await assert.rejects(mcp.history({ profile: PROFILE, id: "nope" }), (e) => e instanceof ToolError && /404/.test(e.message));
    await assert.rejects(mcp.createSession("other"), (e) => e instanceof ToolError);
  } finally { await mcp.close(); }
  await assert.rejects(connectAgentMcp({ url, key: "ak_wrong" }));
});

test("web-client: server.mjs가 화면을 내고 /v1을 넘기며, agent-web.js가 프록시를 통해 동작한다", async () => {
  const idx = await fetch(proxy + "/");
  assert.equal(idx.status, 200);
  assert.match(await idx.text(), /agent-web\.js/);
  const js = await fetch(proxy + "/agent-web.js");
  assert.equal(js.status, 200);
  assert.match(await js.text(), /export function agentWeb/);
  assert.equal((await fetch(proxy + "/nope")).status, 404);

  const refused = await fetch(proxy + "/v1/sessions", { method: "POST", headers: { origin: "http://evil.example", "content-type": "application/json" }, body: JSON.stringify({ profile: PROFILE }) });
  assert.equal(refused.status, 403);
  assert.equal(await refused.text(), "cross-site request");
  assert.equal((await fetch(proxy + "/v1/profiles", { headers: { origin: "http://evil.example" } })).status, 200, "읽기는 막지 않는다");

  const w = agentWeb({ base: proxy + "/" });
  const me = await w.me();
  assert.equal(me.subject, "live");
  assert.equal(typeof me.admin, "boolean");
  profileShape(await w.profiles());
  const s = await w.createSession(PROFILE, { name: "w" });
  sessionShape(s, { name: "w" });
  assert.ok((await w.sessions(PROFILE)).some((x: any) => x.id === s.id));
  const evs: AgentEvent[] = [];
  replyShape(await w.send(s, "web hi", (e: AgentEvent) => evs.push(e)), "echo: web hi");
  eventsOk(evs);
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(w.send(s, "x", undefined, ac.signal));
  await w.abort(s);
  const cats = await w.library();
  cats.forEach(catShape);
  assert.ok((await w.libraryItems("lot")).every((i: any) => typeof i.name === "string"));
  mkdirSync(path.join(p.lotsRoot, LOT, "wiki/sub"), { recursive: true });
  writeFileSync(path.join(p.lotsRoot, LOT, "wiki/sub/page2.md"), "# 하위 페이지\n내용\n");
  assert.deepEqual(await w.searchWiki("하위 페이", { category: "lot" }), { results: [{ category: "lot", item: LOT, path: "sub/page2.md", title: "하위 페이지", line: 1, text: "# 하위 페이지" }], truncated: false });
  await assert.rejects(w.searchWiki("x"), (e: any) => e instanceof WebApiError && e.status === 400);
  assert.deepEqual((await w.sourceFiles("docs", "manual")).files.map((f: any) => f.path), ["ch1/안내.txt"]);
  assert.equal((await w.sourceFile("docs", "manual", "ch1/안내.txt")).content, "첫 줄\n둘째 줄\n");
  await assert.rejects(w.sourceFile("docs", "manual", "a\\b"), (e: any) => e instanceof WebApiError && e.status === 400 && e.message === "invalid file path");
  await assert.rejects(w.libraryItems("nope"), (e: any) => e instanceof WebApiError && e.status === 404);
  assert.deepEqual(await w.tasks(s), []);
  await attachToTurn(w, s); // through server.mjs: the stream and ?live=1 pass as they are
  await w.deleteSession(s);
  await assert.rejects(w.send(s, "x"), (e: any) => e.status === 404);
});
