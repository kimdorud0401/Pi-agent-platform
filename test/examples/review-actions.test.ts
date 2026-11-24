import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gatewayClient } from "../../src/shared/gateway-client.ts";
import { githubClient } from "../../src/review-bridge/github.ts";
import { buildReviewBridge } from "../../src/review-bridge/server.ts";
import { fakeGithub, openPull } from "../review-bridge/fake-github.ts";

const yml = readFileSync("examples/review-actions/review.yml", "utf8");
const curl = yml.split(/\r?\n/).find((l) => l.includes("curl"))!;

test("review.yml: 네 가지 pull_request 이벤트 종류를 쓴다", () => {
  const m = yml.match(/types:\s*\[([^\]]*)\]/);
  assert.ok(m);
  assert.deepEqual(m[1].split(",").map((s) => s.trim()).sort(), ["opened", "ready_for_review", "reopened", "synchronize"]);
});

test("review.yml의 curl 요청 꼴로 관문 연결 서비스를 부르면 202", async () => {
  const path = curl.match(/"\$REVIEW_BRIDGE_URL(\/\w+)"/)![1];
  const keys = [...curl.matchAll(/\\"(\w+)\\":/g)].map((m) => m[1]);
  assert.equal(path, "/review");
  assert.deepEqual(keys, ["github", "number"]);
  assert.match(curl, /Authorization: Bearer \$REVIEW_TRIGGER_KEY/);

  const g = await fakeGithub();
  g.state.pull = openPull();
  const dir = mkdtempSync(join(tmpdir(), "review-actions-"));
  const reposFile = join(dir, "repos.json");
  writeFileSync(reposFile, JSON.stringify([{ github: "Team/Repo", repo: "repo1", profile: "rev", comments: "summary" }]));
  const trigger = "t".repeat(32);
  const gwUrl = "http://127.0.0.1:1"; // 닿지 않아도 된다: 202는 검토 전에 돌려준다
  const b = buildReviewBridge({
    gatewayUrl: gwUrl, reviewKey: "k", nfsRoot: dir, reposFile, githubApiUrl: g.url, githubToken: "tok",
    webhookSecret: "w".repeat(32), triggerKey: trigger, port: 0, timeoutSec: 2, maxParallel: 1, retryMs: 1,
    github: githubClient({ apiUrl: g.url, token: "tok", retryMs: 1, timeoutMs: 2000 }), gw: gatewayClient({ url: gwUrl, key: "k" }),
  });
  (b.app.log as any).info = () => {};
  (b.app.log as any).error = () => {};
  try {
    const body = { [keys[0]]: "Team/Repo", [keys[1]]: 12 };
    const r = await b.app.inject({ method: "POST", url: path, payload: JSON.stringify(body), headers: { "content-type": "application/json", authorization: `Bearer ${trigger}` } });
    assert.equal(r.statusCode, 202);
    await b.idle();
  } finally {
    await b.app.close();
    await g.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("reviewer.md: 도구에 bash가 없다", () => {
  const tools = readFileSync("extensions/subagent/agents/reviewer.md", "utf8").match(/^tools:(.*)$/m)![1].split(",").map((s) => s.trim());
  assert.deepEqual(tools, ["read", "grep", "find", "ls"]);
});
