import assert from "node:assert/strict";
import { test } from "node:test";
import { githubClient } from "../../src/review-bridge/github.ts";
import { MARKER, type Finding } from "../../src/review-bridge/review-text.ts";
import { fakeGithub, openPull } from "./fake-github.ts";

const TOKEN = "ghp_secret_token";
async function setup() {
  const g = await fakeGithub();
  const gh = githubClient({ apiUrl: g.url, token: TOKEN, retryMs: 1, timeoutMs: 2000 });
  return { g, gh };
}
const finding: Finding = { path: "src/a.ts", line: 3, severity: "warning", body: "고치세요" };

test("pull이 열림·초안·닫힘·포크·404를 구분한다", async () => {
  const { g, gh } = await setup();
  try {
    const head = "a".repeat(40);
    g.state.pull = openPull();
    assert.deepEqual(await gh.pull("Team/Repo", 7), { open: true, draft: false, head, base: "main", fork: false });
    g.state.pull = openPull({ draft: true });
    assert.equal((await gh.pull("Team/Repo", 7))!.draft, true);
    g.state.pull = openPull({ state: "closed" });
    assert.equal((await gh.pull("Team/Repo", 7))!.open, false);
    g.state.pull = openPull({ head: { sha: head, repo: { full_name: "other/Repo" } } });
    assert.equal((await gh.pull("Team/Repo", 7))!.fork, true);
    g.state.pull = openPull({ head: { sha: head, repo: { full_name: "team/repo" } } });
    assert.equal((await gh.pull("Team/Repo", 7))!.fork, false);
    g.state.pull = openPull({ head: { sha: head, repo: null } });
    assert.equal((await gh.pull("Team/Repo", 7))!.fork, true);
    g.state.pull = null;
    assert.equal(await gh.pull("Team/Repo", 7), null);
  } finally { await g.close(); }
});

test("files는 150개를 두 쪽으로 다 읽는다", async () => {
  const { g, gh } = await setup();
  try {
    g.state.files = Array.from({ length: 150 }, (_, i) => ({ filename: `f${i}.ts`, patch: "@@ -1,1 +1,2 @@\n a\n+b" }));
    const m = await gh.files("Team/Repo", 7);
    assert.equal(m.size, 150);
    assert.deepEqual([...m.get("f149.ts")!], [1, 2]);
    assert.ok(g.state.requests.every((r) => r.path.includes("per_page=100")));
  } finally { await g.close(); }
});

test("upsertSummary는 처음엔 POST, 다음엔 같은 댓글을 PATCH한다", async () => {
  const { g, gh } = await setup();
  try {
    await gh.upsertSummary("Team/Repo", 7, `${MARKER}\n하나`);
    await gh.upsertSummary("Team/Repo", 7, `${MARKER}\n둘`);
    assert.equal(g.state.comments.length, 1);
    assert.equal(g.state.comments[0].body, `${MARKER}\n둘`);
    assert.deepEqual(g.state.requests.filter((r) => r.method !== "GET").map((r) => r.method), ["POST", "PATCH"]);
    assert.equal(g.state.requests.filter((r) => r.path === "/user").length, 1);
  } finally { await g.close(); }
});

test("upsertSummary는 다른 계정의 표시 댓글을 건드리지 않는다", async () => {
  const { g, gh } = await setup();
  try {
    g.seedComment(`${MARKER}\n남의 것`, "someone");
    await gh.upsertSummary("Team/Repo", 7, `${MARKER}\n내 것`);
    assert.equal(g.state.comments.length, 2);
    assert.equal(g.state.comments[0].body, `${MARKER}\n남의 것`);
  } finally { await g.close(); }
});

test("postInline은 심각도 머리말을 붙여 리뷰를 올리고 422면 false", async () => {
  const { g, gh } = await setup();
  try {
    assert.equal(await gh.postInline("Team/Repo", 7, "b".repeat(40), [finding]), true);
    const body = g.state.requests.at(-1)!.body;
    assert.deepEqual(body, { commit_id: "b".repeat(40), event: "COMMENT", comments: [{ path: "src/a.ts", line: 3, side: "RIGHT", body: "**경고** 고치세요" }] });
    g.state.reviewStatus = 422;
    assert.equal(await gh.postInline("Team/Repo", 7, "b".repeat(40), [finding]), false);
  } finally { await g.close(); }
});

test("500 두 번 뒤 성공하면 통과하고 세 번이면 던진다", async () => {
  const { g, gh } = await setup();
  try {
    g.state.pull = openPull();
    g.fail(2);
    assert.equal((await gh.pull("Team/Repo", 7))!.open, true);
    g.fail(3);
    await assert.rejects(gh.pull("Team/Repo", 7), (e: Error) => e.message === "500");
  } finally { await g.close(); }
});

test("연결 실패는 network, 응답 없음은 timeout으로 던지고 토큰은 담지 않는다", async () => {
  const { g, gh } = await setup();
  const dead = githubClient({ apiUrl: g.url, token: TOKEN, retryMs: 1, timeoutMs: 2000 });
  await g.close();
  await assert.rejects(dead.pull("Team/Repo", 7), (e: Error) => e.message === "network");
  const slow = githubClient({ apiUrl: "http://127.0.0.1:1", token: TOKEN, retryMs: 1, timeoutMs: 50, fetch: (_u, init) => new Promise((_, rej) => (init!.signal as AbortSignal).addEventListener("abort", () => rej(new Error(TOKEN)))) });
  await assert.rejects(slow.pull("Team/Repo", 7), (e: Error) => e.message === "timeout");
  void gh;
});

test("모든 요청에 인증 헤더가 있다", async () => {
  const { g, gh } = await setup();
  try {
    g.state.pull = openPull();
    await gh.pull("Team/Repo", 7);
    await gh.files("Team/Repo", 7);
    await gh.upsertSummary("Team/Repo", 7, `${MARKER}\nx`);
    await gh.postInline("Team/Repo", 7, "b".repeat(40), [finding]);
    assert.ok(g.state.requests.length >= 6);
    for (const r of g.state.requests) {
      assert.equal(r.headers.authorization, `Bearer ${TOKEN}`);
      assert.equal(r.headers.accept, "application/vnd.github+json");
    }
  } finally { await g.close(); }
});

test("postInline은 긴 지적 본문을 60,000자에서 자른다", async () => {
  const { g, gh } = await setup();
  try {
    assert.equal(await gh.postInline("Team/Repo", 7, "b".repeat(40), [{ ...finding, body: "x".repeat(70000) }]), true);
    assert.equal(g.state.requests.at(-1)!.body.comments[0].body.length, 60000);
  } finally { await g.close(); }
});

test("upsertSummary는 login이 빈 값이면 댓글을 쓰지 않고 던진다", async () => {
  const { g, gh } = await setup();
  try {
    g.state.login = "";
    await assert.rejects(gh.upsertSummary("Team/Repo", 7, `${MARKER}\nx`), (e: Error) => e.message === "no login");
    assert.equal(g.state.comments.length, 0);
  } finally { await g.close(); }
});
