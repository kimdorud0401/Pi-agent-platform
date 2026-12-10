import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { gatewayClient } from "../../src/shared/gateway-client.ts";
import { paths } from "../../src/shared/paths.ts";
import { githubClient } from "../../src/review-bridge/github.ts";
import { buildReviewBridge, type ReviewBridgeConfig } from "../../src/review-bridge/server.ts";
import { MARKER } from "../../src/review-bridge/review-text.ts";
import { fakeGithub, openPull } from "./fake-github.ts";

const SECRET = "w".repeat(32), TRIGGER = "t".repeat(32), KEY = "gw-review-key", TOKEN = "ghp_review_token";
const HEAD = "a".repeat(40), HEAD2 = "b".repeat(40);
const closers: (() => Promise<unknown>)[] = [];
after(async () => { for (const c of closers) await c().catch(() => {}); });

type Reply = [number, any];
const answer = (o: unknown) => "검토했습니다.\n```json\n" + JSON.stringify(o) + "\n```";
const ANSWER = answer({ summary: "전반적으로 좋습니다", findings: [] });
const hold = () => { let release!: (r: Reply) => void; const p = new Promise<Reply>((r) => (release = r)); return { p, release }; };

async function fakeGateway() {
  const got: { method: string; path: string; body: any }[] = [];
  const st = { sessions: [] as number[], reply: (_n: number, _body: any): Reply | Promise<Reply> => [200, { text: ANSWER }] };
  let ids = 0, messages = 0;
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", async () => {
      const raw = Buffer.concat(chunks).toString(), body = raw ? JSON.parse(raw) : undefined, p = req.url!;
      got.push({ method: req.method!, path: p, body });
      const send = (s: number, b?: unknown) => { res.writeHead(s, { "content-type": "application/json" }); res.end(b === undefined ? "" : JSON.stringify(b)); };
      if (req.method === "POST" && p === "/v1/sessions") {
        const s = st.sessions.shift() ?? 201;
        return send(s, s === 201 ? { id: `s${++ids}`, profile: body.profile } : { error: "server busy" });
      }
      if (req.method === "POST" && p.endsWith("/messages")) { const [s, b] = await st.reply(++messages, body); return send(s, b); }
      if (req.method === "POST" && p.endsWith("/abort")) return send(200, { ok: true });
      if (req.method === "DELETE") return send(204);
      send(404, { error: "not found" });
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const of = (m: string, re: RegExp) => got.filter((x) => x.method === m && re.test(x.path));
  return { url, got, st, sessions: () => of("POST", /^\/v1\/sessions$/), messages: () => of("POST", /\/messages$/), aborts: () => of("POST", /\/abort$/), deletes: () => of("DELETE", /./) };
}

const REPOS = [{ github: "Team/Repo", repo: "repo1", profile: "rev", comments: "summary" }, { github: "team/inline", repo: "repo2", profile: "rev", comments: "inline" }];
async function setup(over: Partial<ReviewBridgeConfig> = {}) {
  const g = await fakeGithub(), gw = await fakeGateway();
  closers.push(g.close);
  g.state.pull = openPull();
  const dir = mkdtempSync(join(tmpdir(), "review-bridge-"));
  closers.push(async () => rmSync(dir, { recursive: true, force: true }));
  const reposFile = join(dir, "repos.json");
  writeFileSync(reposFile, JSON.stringify(REPOS));
  const github = githubClient({ apiUrl: g.url, token: TOKEN, retryMs: 1, timeoutMs: 2000 });
  const b = buildReviewBridge({
    gatewayUrl: gw.url, reviewKey: KEY, nfsRoot: dir, reposFile, githubApiUrl: g.url, githubToken: TOKEN,
    webhookSecret: SECRET, triggerKey: TRIGGER, port: 0, timeoutSec: 5, maxParallel: 2, retryMs: 1,
    github, gw: gatewayClient({ url: gw.url, key: KEY }), ...over,
  });
  const lines: any[] = [];
  (b.app.log as any).info = (o: any) => lines.push(o);
  (b.app.log as any).error = (o: any) => lines.push(o);
  closers.push(() => b.app.close());
  const results = () => lines.filter((l) => l?.result).map((l) => l.result);
  return { ...b, g, gw, github, dir, reposFile, lines, results };
}

const pr = (number = 7, action = "opened", full = "Team/Repo") => ({ action, number, repository: { full_name: full }, pull_request: { number } });
const hook = (b: { app: any }, payload: unknown, o: { event?: string; delivery?: string; secret?: string } = {}) => {
  const raw = JSON.stringify(payload);
  return b.app.inject({
    method: "POST", url: "/github/webhook", payload: raw,
    headers: {
      "content-type": "application/json", "x-github-event": o.event ?? "pull_request", "x-github-delivery": o.delivery ?? randomUUID(),
      "x-hub-signature-256": "sha256=" + createHmac("sha256", o.secret ?? SECRET).update(raw).digest("hex"),
    },
  });
};
const trigger = (b: { app: any }, body: unknown, key: string | null = TRIGGER) => b.app.inject({
  method: "POST", url: "/review", payload: JSON.stringify(body),
  headers: { "content-type": "application/json", ...(key === null ? {} : { authorization: `Bearer ${key}` }) },
});
const waitFor = async (cond: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error("timed out"); await new Promise((r) => setImmediate(r)); }
};
const writes = (g: Awaited<ReturnType<typeof fakeGithub>>) => g.state.requests.filter((r) => r.method !== "GET");

test("웹훅: 서명이 틀리면 401이고 관문 호출 없음", async () => {
  const b = await setup();
  const r = await hook(b, pr(), { secret: "x".repeat(32) });
  assert.equal(r.statusCode, 401);
  assert.deepEqual(r.json(), { error: "unauthorized" });
  const none = await b.app.inject({ method: "POST", url: "/github/webhook", payload: "{}", headers: { "content-type": "application/json", "x-github-event": "pull_request" } });
  assert.equal(none.statusCode, 401);
  await b.idle();
  assert.equal(b.gw.got.length, 0);
});

test("웹훅: ping·다른 이벤트·다른 action·목록에 없는 저장소는 200으로 무시", async () => {
  const b = await setup();
  for (const r of [await hook(b, { zen: "x" }, { event: "ping" }), await hook(b, pr(), { event: "issues" }), await hook(b, pr(7, "closed")), await hook(b, pr(7, "opened", "other/repo"))]) {
    assert.equal(r.statusCode, 200);
    assert.equal(r.body, "");
  }
  await b.idle();
  assert.equal(b.gw.got.length, 0);
  assert.equal(b.g.state.requests.length, 0);
});

test("웹훅: 같은 X-GitHub-Delivery는 리뷰 한 번", async () => {
  const b = await setup();
  assert.equal((await hook(b, pr(), { delivery: "d-1" })).statusCode, 202);
  await b.idle();
  const again = await hook(b, pr(), { delivery: "d-1" });
  assert.equal(again.statusCode, 200);
  await b.idle();
  assert.equal(b.gw.sessions().length, 1);
});

test("웹훅: 상태 폴더에 못 쓰면 503", async () => {
  const f = join(tmpdir(), `review-afile-${randomUUID()}`);
  writeFileSync(f, "x");
  closers.push(async () => rmSync(f, { force: true }));
  const b = await setup({ nfsRoot: f });
  const r = await hook(b, pr());
  assert.equal(r.statusCode, 503);
  assert.deepEqual(r.json(), { error: "state store unavailable" });
});

test("정상(summary): 202 뒤 세션 하나, code_pr과 head, 표시 댓글 POST 하나, 세션 DELETE 하나", async () => {
  const b = await setup();
  const r = await hook(b, pr());
  assert.equal(r.statusCode, 202);
  assert.deepEqual(r.json(), { accepted: true });
  await b.idle();
  assert.deepEqual(b.gw.sessions().map((x) => x.body), [{ profile: "rev", name: "Team/Repo#7" }]);
  const m = b.gw.messages();
  assert.equal(m.length, 1);
  assert.equal(m[0]!.path, "/v1/sessions/rev/s1/messages");
  assert.ok(m[0]!.body.message.includes("code_pr") && m[0]!.body.message.includes(HEAD) && m[0]!.body.message.includes('repo="repo1"'));
  assert.equal(m[0]!.body.timeoutSec, 5);
  const w = writes(b.g);
  assert.deepEqual(w.map((x) => [x.method, x.path]), [["POST", "/repos/Team/Repo/issues/7/comments"]]);
  assert.ok(w[0]!.body.body.startsWith(MARKER) && w[0]!.body.body.includes("전반적으로 좋습니다"));
  assert.deepEqual(b.gw.deletes().map((x) => x.path), ["/v1/sessions/rev/s1"]);
  assert.deepEqual(b.results(), ["posted"]);
});

test("같은 PR 다시(새 head): 댓글은 PATCH로 고쳐지고 하나", async () => {
  const b = await setup();
  await hook(b, pr());
  await b.idle();
  b.g.state.pull = openPull({ head: { sha: HEAD2, repo: { full_name: "Team/Repo" } } });
  await hook(b, pr(7, "synchronize"));
  await b.idle();
  assert.equal(b.g.state.comments.length, 1);
  assert.ok(b.g.state.comments[0]!.body.includes("`bbbbbbb`"));
  assert.deepEqual(writes(b.g).map((x) => x.method), ["POST", "PATCH"]);
});

test("초안·닫힌·포크·없는 PR: 관문 호출 없음, 결과 ignored", async () => {
  const b = await setup();
  const pulls = [openPull({ draft: true }), openPull({ state: "closed" }), openPull({ head: { sha: HEAD, repo: { full_name: "fork/Repo" } } }), null];
  for (const p of pulls) {
    b.g.state.pull = p;
    assert.equal((await hook(b, pr())).statusCode, 202);
    await b.idle();
  }
  assert.equal(b.gw.got.length, 0);
  assert.deepEqual(b.results(), ["ignored", "ignored", "ignored", "ignored"]);
  assert.deepEqual(writes(b.g), []);
});

test("inline: 변경 줄의 지적은 줄별 댓글, 나머지는 요약. 422면 요약에 모두", async () => {
  const b = await setup();
  b.g.state.files = [{ filename: "src/a.ts", patch: "@@ -1,1 +1,3 @@\n a\n+b\n+c" }];
  const findings = [{ path: "src/a.ts", line: 2, severity: "warning", body: "줄 안" }, { path: "src/a.ts", line: 99, severity: "suggestion", body: "줄 밖" }];
  b.gw.st.reply = () => [200, { text: answer({ summary: "요약", findings }) }];
  await hook(b, pr(8, "opened", "team/inline"));
  await b.idle();
  const review = writes(b.g).find((x) => x.path === "/repos/team/inline/pulls/8/reviews")!;
  assert.equal(review.body.commit_id, HEAD);
  assert.deepEqual(review.body.comments.map((c: any) => c.line), [2]);
  let summary = b.g.state.comments[0]!.body;
  assert.ok(summary.includes("줄 밖") && !summary.includes("줄 안") && summary.includes("줄별 댓글 1개"));
  b.g.state.reviewStatus = 422;
  b.g.state.pull = openPull({ head: { sha: HEAD2, repo: { full_name: "Team/Repo" } } });
  await hook(b, pr(8, "synchronize", "team/inline"));
  await b.idle();
  summary = b.g.state.comments[0]!.body;
  assert.ok(summary.includes("줄 밖") && summary.includes("줄 안") && !summary.includes("줄별 댓글"));
  assert.deepEqual(b.results(), ["posted", "posted"]);
});

test("inline: 변경 줄에 맞는 지적이 없으면 리뷰를 올리지 않는다", async () => {
  const b = await setup();
  b.gw.st.reply = () => [200, { text: answer({ summary: "요약", findings: [{ path: "x.ts", line: 1, severity: "critical", body: "밖" }] }) }];
  await hook(b, pr(8, "opened", "team/inline"));
  await b.idle();
  assert.deepEqual(writes(b.g).map((x) => x.method), ["POST"]);
  assert.ok(b.g.state.comments[0]!.body.includes("밖"));
});

test("JSON이 아닌 답은 답 글 전체가 요약 댓글", async () => {
  const b = await setup();
  b.gw.st.reply = () => [200, { text: "그냥 글로 쓴 리뷰" }];
  await hook(b, pr());
  await b.idle();
  assert.ok(b.g.state.comments[0]!.body.includes("그냥 글로 쓴 리뷰"));
});

test("새 커밋으로 돌던 리뷰 버리기: abort 한 번, 첫 리뷰는 댓글 없이 세션 삭제, 둘째 댓글만", async () => {
  const b = await setup();
  const first = hold();
  b.gw.st.reply = (n) => (n === 1 ? first.p : [200, { text: answer({ summary: "둘째 리뷰", findings: [] }) }]);
  await hook(b, pr());
  await waitFor(() => b.gw.messages().length === 1);
  b.g.state.pull = openPull({ head: { sha: HEAD2, repo: { full_name: "Team/Repo" } } });
  assert.equal((await hook(b, pr(7, "synchronize"))).statusCode, 202);
  await waitFor(() => b.gw.aborts().length === 1);
  assert.equal(b.gw.aborts()[0]!.path, "/v1/sessions/rev/s1/abort");
  assert.equal(b.gw.sessions().length, 1); // the second review waits for the first
  first.release([500, { error: "run aborted" }]);
  await b.idle();
  assert.equal(b.gw.aborts().length, 1);
  assert.deepEqual(b.gw.deletes().map((x) => x.path), ["/v1/sessions/rev/s1", "/v1/sessions/rev/s2"]);
  assert.equal(b.g.state.comments.length, 1);
  assert.ok(b.g.state.comments[0]!.body.includes("둘째 리뷰") && b.g.state.comments[0]!.body.includes("`bbbbbbb`"));
  assert.deepEqual(b.results(), ["discarded", "posted"]);
  assert.equal(b.lines.find((l) => l?.result === "discarded").reason, "superseded"); // the aborted flag, not the re-read
});

test("새 커밋이 두 번 오면 줄 선 리뷰는 세션 없이 버린다", async () => {
  const b = await setup();
  let pulls = 0;
  const pull = b.github.pull;
  b.github.pull = async (...a) => { try { return await pull(...a); } finally { pulls++; } };
  const first = hold();
  b.gw.st.reply = (n) => (n === 1 ? first.p : [200, { text: ANSWER }]);
  await hook(b, pr());
  await waitFor(() => b.gw.messages().length === 1);
  b.g.state.pull = openPull({ head: { sha: HEAD2, repo: { full_name: "Team/Repo" } } });
  await hook(b, pr(7, "synchronize"));
  await waitFor(() => pulls === 2);
  const HEAD3 = "c".repeat(40);
  b.g.state.pull = openPull({ head: { sha: HEAD3, repo: { full_name: "Team/Repo" } } });
  await hook(b, pr(7, "synchronize"));
  await waitFor(() => pulls === 3);
  first.release([500, { error: "run aborted" }]);
  await b.idle();
  assert.equal(b.gw.sessions().length, 2);
  assert.equal(b.gw.aborts().length, 1);
  assert.deepEqual(b.results(), ["discarded", "discarded", "posted"]);
  assert.equal(b.g.state.comments.length, 1);
  assert.ok(b.g.state.comments[0]!.body.includes("`ccccccc`"));
});

test("대체된 리뷰는 GitHub 오류로 끝나도 실패 댓글을 쓰지 않는다", async () => {
  const b = await setup();
  const pull = b.github.pull, reread = hold();
  let calls = 0;
  b.github.pull = async (...a) => (++calls === 2 ? reread.p.then(() => { throw new Error("500"); }) : pull(...a));
  await hook(b, pr());
  await waitFor(() => calls === 2); // the first review is re-reading the PR
  b.g.state.pull = openPull({ head: { sha: HEAD2, repo: { full_name: "Team/Repo" } } });
  await hook(b, pr(7, "synchronize"));
  await waitFor(() => b.gw.aborts().length === 1);
  reread.release([0, null]);
  await b.idle();
  assert.deepEqual(b.results(), ["discarded", "posted"]);
  assert.equal(b.g.state.comments.length, 1);
  assert.ok(!b.g.state.comments[0]!.body.includes("끝내지 못했습니다"));
});

test("같은 head의 요청이 또 오면 버린다", async () => {
  const b = await setup();
  const first = hold();
  b.gw.st.reply = () => first.p;
  await hook(b, pr());
  await waitFor(() => b.gw.messages().length === 1);
  assert.equal((await trigger(b, { github: "Team/Repo", number: 7 })).statusCode, 202);
  await waitFor(() => b.results().length === 1);
  assert.deepEqual(b.results(), ["ignored"]);
  first.release([200, { text: ANSWER }]);
  await b.idle();
  assert.equal(b.gw.sessions().length, 1);
  assert.equal(b.gw.aborts().length, 0);
  assert.deepEqual(b.results(), ["ignored", "posted"]);
});

test("답이 온 사이 head가 바뀌면 댓글 없이 세션 삭제", async () => {
  const b = await setup();
  const first = hold();
  b.gw.st.reply = () => first.p;
  await hook(b, pr());
  await waitFor(() => b.gw.messages().length === 1);
  b.g.state.pull = openPull({ head: { sha: HEAD2, repo: { full_name: "Team/Repo" } } });
  first.release([200, { text: ANSWER }]);
  await b.idle();
  assert.deepEqual(writes(b.g), []);
  assert.equal(b.gw.deletes().length, 1);
  assert.deepEqual(b.results(), ["discarded"]);
});

test("실패: 메시지가 500이면 실패 댓글, 세션은 남긴다", async () => {
  const b = await setup();
  b.gw.st.reply = () => [500, { error: "internal http://10.0.0.1:9 detail" }];
  await hook(b, pr());
  await b.idle();
  assert.equal(b.g.state.comments.length, 1);
  assert.ok(b.g.state.comments[0]!.body.includes("자동 리뷰를 끝내지 못했습니다") && !b.g.state.comments[0]!.body.includes("10.0.0.1"));
  assert.equal(b.gw.deletes().length, 0);
  assert.deepEqual(b.results(), ["failed"]);
  assert.ok(!JSON.stringify(b.lines).includes("10.0.0.1"));
});

test("도구 오류 답은 실패 댓글로 끝나고 세션은 남긴다", async () => {
  const b = await setup();
  b.gw.st.reply = () => [200, { text: "```json\n" + JSON.stringify({ error: "unknown repository secret-detail" }) + "\n```" }];
  await hook(b, pr());
  await b.idle();
  assert.equal(b.g.state.comments.length, 1);
  assert.ok(b.g.state.comments[0]!.body.includes("자동 리뷰를 끝내지 못했습니다") && !b.g.state.comments[0]!.body.includes("secret-detail"));
  assert.equal(b.gw.deletes().length, 0);
  assert.deepEqual(b.results(), ["failed"]);
  assert.equal(b.lines.find((l) => l?.result === "failed").reason, "tool error");
  assert.ok(!JSON.stringify(b.lines).includes("secret-detail"));
});

test("실패 댓글을 못 써도 서비스는 계속", async () => {
  const b = await setup();
  b.gw.st.reply = () => [500, {}];
  b.g.state.login = "";
  await hook(b, pr());
  await b.idle();
  assert.deepEqual(b.results(), ["failed"]);
  b.g.state.login = "bot";
  b.gw.st.reply = () => [200, { text: ANSWER }];
  b.g.state.pull = openPull({ head: { sha: HEAD2, repo: { full_name: "Team/Repo" } } });
  await hook(b, pr(7, "synchronize"));
  await b.idle();
  assert.deepEqual(b.results(), ["failed", "posted"]);
});

test("503 두 번 뒤 성공하면 정상", async () => {
  const b = await setup();
  b.gw.st.sessions = [503, 503];
  b.gw.st.reply = (n) => (n <= 2 ? [503, { error: "busy" }] : [200, { text: ANSWER }]);
  await hook(b, pr());
  await b.idle();
  assert.equal(b.gw.sessions().length, 3);
  assert.equal(b.gw.messages().length, 3);
  assert.deepEqual(b.results(), ["posted"]);
});

test("503이 계속되면 처음 한 번과 다섯 번 더 하고 실패", async () => {
  const b = await setup();
  b.gw.st.sessions = Array(10).fill(503);
  await hook(b, pr());
  await b.idle();
  assert.equal(b.gw.sessions().length, 6);
  assert.deepEqual(b.results(), ["failed"]);
});

test("MAX_PARALLEL_REVIEWS=1: 둘째 PR의 세션은 첫째가 끝난 뒤", async () => {
  const b = await setup({ maxParallel: 1 });
  const first = hold();
  b.gw.st.reply = (n) => (n === 1 ? first.p : [200, { text: ANSWER }]);
  await hook(b, pr(1));
  await waitFor(() => b.gw.messages().length === 1);
  await hook(b, pr(2));
  for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r));
  assert.equal(b.gw.sessions().length, 1);
  first.release([200, { text: ANSWER }]);
  await b.idle();
  assert.equal(b.gw.sessions().length, 2);
  assert.ok(b.gw.got.indexOf(b.gw.deletes()[0]!) < b.gw.got.indexOf(b.gw.sessions()[1]!));
});

test("/review: 인증·본문·목록 검사 뒤 202와 리뷰 한 번", async () => {
  const b = await setup();
  assert.equal((await trigger(b, { github: "Team/Repo", number: 7 }, null)).statusCode, 401);
  const wrong = await trigger(b, { github: "Team/Repo", number: 7 }, "x".repeat(32));
  assert.equal(wrong.statusCode, 401);
  assert.deepEqual(wrong.json(), { error: "unauthorized" });
  for (const body of [{ github: "x" }, { github: "Team/Repo", number: 0 }, { github: "Team/Repo", number: 1.5 }, { github: "Team/Repo", number: "7" }, [1]]) {
    const r = await trigger(b, body);
    assert.equal(r.statusCode, 400);
    assert.deepEqual(r.json(), { error: "bad request" });
  }
  const nf = await trigger(b, { github: "other/repo", number: 7 });
  assert.equal(nf.statusCode, 404);
  assert.deepEqual(nf.json(), { error: "repository not configured" });
  await b.idle();
  assert.equal(b.gw.got.length, 0);
  const ok = await trigger(b, { github: "team/repo", number: 7 });
  assert.equal(ok.statusCode, 202);
  assert.deepEqual(ok.json(), { accepted: true });
  await b.idle();
  assert.equal(b.gw.sessions().length, 1);
  assert.equal(b.gw.sessions()[0]!.body.name, "Team/Repo#7"); // the list's spelling, not the caller's
});

test("열지 않은 입구는 404", async () => {
  const a = await setup({ triggerKey: undefined });
  assert.equal((await trigger(a, { github: "Team/Repo", number: 7 })).statusCode, 404);
  const w = await setup({ webhookSecret: undefined });
  assert.equal((await hook(w, pr())).statusCode, 404);
});

test("목록 파일이 실행 중에 틀려지면 마지막 올바른 목록을 쓴다", async () => {
  const b = await setup();
  writeFileSync(b.reposFile, "{ broken");
  assert.equal((await trigger(b, { github: "Team/Repo", number: 7 })).statusCode, 202);
  await b.idle();
  assert.deepEqual(b.results(), ["posted"]);
  assert.ok(b.lines.some((l) => l?.err === "repos file invalid"));
});

test("REVIEW_REPOS_FILE이 실행 중에 지워져도 마지막 올바른 목록을 쓴다(등록부처럼 빈 목록이 되지 않는다)", async () => {
  const b = await setup();
  rmSync(b.reposFile);
  assert.equal((await trigger(b, { github: "Team/Repo", number: 7 })).statusCode, 202);
  await b.idle();
  assert.deepEqual(b.results(), ["posted"]);
  assert.ok(b.lines.some((l) => l?.err === "repos file invalid"));
});

test("등록부가 실행 중에 1 MiB를 넘으면 마지막 올바른 목록을 쓴다", async () => {
  const b = await setup({ reposFile: undefined });
  const reg = paths(b.dir, "").reviewReposFile;
  mkdirSync(dirname(reg), { recursive: true });
  writeFileSync(reg, JSON.stringify(REPOS));
  assert.equal((await trigger(b, { github: "Team/Repo", number: 7 })).statusCode, 202);
  writeFileSync(reg, JSON.stringify([...REPOS, { pad: "x".repeat(1 << 20) }]));
  assert.equal((await trigger(b, { github: "team/inline", number: 8 })).statusCode, 202);
  await b.idle();
  assert.ok(b.lines.some((l) => l?.err === "repos file invalid"));
});

test("시작할 때 목록 파일이 틀리면 만들지 않는다", async () => {
  const dir = mkdtempSync(join(tmpdir(), "review-bridge-"));
  closers.push(async () => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "r.json"), "[1]");
  assert.throws(() => buildReviewBridge({ reposFile: join(dir, "r.json"), nfsRoot: dir } as any), /REVIEW_REPOS_FILE/);
});

test("REVIEW_REPOS_FILE이 없으면 등록부를 읽는다: 파일이 없으면 빈 목록, 요청마다 다시 읽고, 지워지면 다시 빈 목록", async () => {
  const b = await setup({ reposFile: undefined });
  assert.equal((await trigger(b, { github: "Team/Repo", number: 7 })).statusCode, 404);
  assert.ok(b.lines.includes("review repositories: registry (0 items)"));
  const reg = paths(b.dir, "").reviewReposFile;
  mkdirSync(dirname(reg), { recursive: true });
  writeFileSync(reg, JSON.stringify(REPOS));
  assert.equal((await trigger(b, { github: "team/repo", number: 7 })).statusCode, 202);
  await b.idle();
  assert.deepEqual(b.results(), ["posted"]);
  writeFileSync(reg, "{ broken"); // the last valid list stays
  assert.equal((await trigger(b, { github: "team/inline", number: 8 })).statusCode, 202);
  await b.idle();
  assert.ok(b.lines.some((l) => l?.err === "repos file invalid"));
  rmSync(reg);
  assert.equal((await trigger(b, { github: "Team/Repo", number: 9 })).statusCode, 404);
});

test("등록부가 시작할 때 틀리면 기록을 남기고 빈 목록으로 시작한다(경로는 싣지 않는다)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "review-bridge-"));
  closers.push(async () => rmSync(dir, { recursive: true, force: true }));
  const reg = paths(dir, "").reviewReposFile;
  mkdirSync(dirname(reg), { recursive: true });
  writeFileSync(reg, JSON.stringify([...REPOS, 1]));
  const b = await setup({ reposFile: undefined, nfsRoot: dir });
  assert.equal((await trigger(b, { github: "Team/Repo", number: 7 })).statusCode, 404);
  assert.ok(b.lines.some((l) => l?.err === "review-repos.json: item 2 must be an object"));
  assert.ok(b.lines.includes("review repositories: registry (0 items)"));
  assert.ok(!JSON.stringify(b.lines).includes(dir.replaceAll("\\", "\\\\")));
  // REVIEW_REPOS_FILE set: no registry line, as before
  const f = await setup();
  await f.app.ready();
  assert.ok(!f.lines.some((l) => typeof l === "string" && l.startsWith("review repositories")));
});

test("로그에 토큰·관문 주소·답 글이 없다", async () => {
  const b = await setup();
  b.gw.st.reply = () => [200, { text: answer({ summary: "SECRET-ANSWER-123", findings: [] }) }];
  await hook(b, pr());
  await b.idle();
  const line = b.lines.find((l) => l?.result === "posted");
  assert.deepEqual(Object.keys(line).sort(), ["findings", "github", "head", "ms", "number", "profile", "result", "session"]);
  assert.equal(line.head, "aaaaaaa");
  const all = JSON.stringify(b.lines);
  for (const s of ["SECRET-ANSWER-123", TOKEN, KEY, SECRET, b.gw.url, b.g.url]) assert.ok(!all.includes(s), s);
});

test("idle()은 줄 선 리뷰까지 기다린다", async () => {
  const b = await setup({ maxParallel: 1 });
  const first = hold();
  b.gw.st.reply = (n) => (n === 1 ? first.p : [200, { text: ANSWER }]);
  await hook(b, pr(1));
  await hook(b, pr(2));
  let done = false;
  const idle = b.idle().then(() => { done = true; });
  await waitFor(() => b.gw.messages().length === 1);
  assert.equal(done, false);
  first.release([200, { text: ANSWER }]);
  await idle;
  assert.deepEqual(b.results(), ["posted", "posted"]);
});

test("inline: files를 읽는 사이 대체된 리뷰는 더 쓰지 않는다", async () => {
  const b = await setup();
  b.g.state.files = [{ filename: "src/a.ts", patch: "@@ -1,1 +1,3 @@\n a\n+b\n+c" }];
  b.gw.st.reply = () => [200, { text: answer({ summary: "요약", findings: [{ path: "src/a.ts", line: 2, severity: "warning", body: "줄 안" }] }) }];
  const files = b.github.files, held = hold();
  let calls = 0;
  b.github.files = async (...a) => { if (++calls === 1) await held.p; return files(...a); };
  await hook(b, pr(8, "opened", "team/inline"));
  await waitFor(() => calls === 1);
  b.g.state.pull = openPull({ head: { sha: HEAD2, repo: { full_name: "Team/Repo" } } });
  await hook(b, pr(8, "synchronize", "team/inline"));
  await waitFor(() => b.gw.aborts().length === 1);
  held.release([0, null]);
  await b.idle();
  assert.deepEqual(writes(b.g).filter((x) => x.path.endsWith("/reviews")).map((x) => x.body.commit_id), [HEAD2]);
  assert.equal(b.g.state.comments.length, 1);
  assert.ok(b.g.state.comments[0]!.body.includes("`bbbbbbb`"));
  assert.deepEqual(b.results(), ["discarded", "posted"]);
  assert.equal(b.gw.deletes().length, 2);
});

test("먼저 온 요청의 PR 읽기가 늦게 옛 head로 돌아오면 나중 요청을 막지 않는다", async () => {
  const b = await setup();
  const pull = b.github.pull, late = hold();
  let calls = 0;
  b.github.pull = async (...a) => {
    if (++calls === 1) { await late.p; return { open: true, draft: false, head: HEAD, base: "main", fork: false }; }
    return pull(...a);
  };
  await hook(b, pr());
  await waitFor(() => calls === 1);
  b.g.state.pull = openPull({ head: { sha: HEAD2, repo: { full_name: "Team/Repo" } } });
  await hook(b, pr(7, "synchronize"));
  await waitFor(() => b.gw.sessions().length === 1);
  late.release([0, null]);
  await b.idle();
  assert.equal(b.gw.aborts().length, 0);
  assert.equal(b.gw.sessions().length, 1);
  assert.deepEqual(b.results().sort(), ["ignored", "posted"]);
  assert.equal(b.lines.find((l) => l?.result === "ignored").reason, "out of order");
  assert.ok(b.g.state.comments[0]!.body.includes("`bbbbbbb`"));
});

test("웹훅 본문이 JSON이 아니면 200이고 정해 둔 낱말로 기록", async () => {
  const b = await setup();
  const raw = "payload=%7B%7D";
  const r = await b.app.inject({
    method: "POST", url: "/github/webhook", payload: raw,
    headers: { "content-type": "application/x-www-form-urlencoded", "x-github-event": "pull_request", "x-github-delivery": "f-1", "x-hub-signature-256": "sha256=" + createHmac("sha256", SECRET).update(raw).digest("hex") },
  });
  assert.equal(r.statusCode, 200);
  assert.ok(b.lines.some((l) => l?.err === "webhook body not JSON"));
  assert.equal(b.gw.got.length, 0);
});
