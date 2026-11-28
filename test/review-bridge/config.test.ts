import assert from "node:assert/strict";
import { test } from "node:test";
import { parseReviewRepos, readEnv } from "../../src/review-bridge/config.ts";

const item = { github: "Team/Repo", repo: "equip-control", profile: "code-review", comments: "inline" };
const rejects = (text: string, re: RegExp) => assert.throws(() => parseReviewRepos(text), re);

test("정상 항목을 읽는다", () => {
  assert.deepEqual(parseReviewRepos(JSON.stringify([item])), [item]);
});

test("comments가 없으면 summary", () => {
  const { comments, ...rest } = item;
  assert.equal(parseReviewRepos(JSON.stringify([rest]))[0].comments, "summary");
});

test("틀린 comments는 거부한다", () => {
  rejects(JSON.stringify([{ ...item, comments: "all" }]), /^Error: REVIEW_REPOS_FILE: item 0: comments must be "summary" or "inline"$/);
});

test("github 중복은 대소문자를 가리지 않고 거부한다", () => {
  rejects(JSON.stringify([item, { ...item, github: "team/repo" }]), /REVIEW_REPOS_FILE: duplicate github "team\/repo"/);
});

test("모양이 틀린 목록을 거부한다", () => {
  rejects("{", /REVIEW_REPOS_FILE: not valid JSON/);
  rejects("{}", /REVIEW_REPOS_FILE: must be an array/);
  rejects("[1]", /REVIEW_REPOS_FILE: item 0 must be an object/);
  rejects(JSON.stringify([{ ...item, github: "no-slash" }]), /item 0: github must be/);
  rejects(JSON.stringify([{ ...item, repo: "../x" }]), /item 0: invalid repo name/);
  rejects(JSON.stringify([{ ...item, profile: 3 }]), /item 0: profile must be a string/);
});

const S = "s".repeat(32);
const base = { GATEWAY_URL: "http://gw:1", REVIEW_KEY: "k", NFS_ROOT: "/nfs", REVIEW_REPOS_FILE: "/r.json", GITHUB_API_URL: "https://ghe.example/api/v3/", GITHUB_TOKEN: "t", GITHUB_WEBHOOK_SECRET: S };
const bad = (env: Record<string, string | undefined>, re: RegExp) => assert.throws(() => readEnv(env), re);

test("정상 환경과 기본값 셋", () => {
  const e = readEnv(base);
  assert.equal(e.githubApiUrl, "https://ghe.example/api/v3");
  assert.deepEqual([e.port, e.timeoutSec, e.maxParallel], [8084, 600, 2]);
  assert.equal(e.webhookSecret, S);
  assert.equal(e.triggerKey, undefined);
});

test("필수 누락은 이름을 모아 알린다", () => {
  bad({ ...base, GATEWAY_URL: undefined, GITHUB_TOKEN: "" }, /^Error: missing required environment variables: GATEWAY_URL, GITHUB_TOKEN$/);
});

test("웹훅 비밀과 실행 키가 둘 다 없으면 거부한다", () => {
  bad({ ...base, GITHUB_WEBHOOK_SECRET: undefined }, /set GITHUB_WEBHOOK_SECRET or REVIEW_TRIGGER_KEY/);
});

test("짧은 비밀은 거부하고 값을 싣지 않는다", () => {
  bad({ ...base, GITHUB_WEBHOOK_SECRET: "short" }, /^Error: GITHUB_WEBHOOK_SECRET must be at least 32 bytes$/);
  bad({ ...base, REVIEW_TRIGGER_KEY: "short" }, /REVIEW_TRIGGER_KEY must be at least 32 bytes/);
  assert.equal(readEnv({ ...base, GITHUB_WEBHOOK_SECRET: undefined, REVIEW_TRIGGER_KEY: S }).triggerKey, S);
});

test("GITHUB_API_URL은 https나 로컬 http만", () => {
  bad({ ...base, GITHUB_API_URL: "http://example" }, /^Error: invalid GITHUB_API_URL$/);
  // A host that only starts with a local name is not local: the token would go to it over plain http.
  for (const api of ["http://localhost.evil.example", "http://127.0.0.1.evil.example/api"]) bad({ ...base, GITHUB_API_URL: api }, /^Error: invalid GITHUB_API_URL$/);
  assert.equal(readEnv({ ...base, GITHUB_API_URL: "http://127.0.0.1:9000" }).githubApiUrl, "http://127.0.0.1:9000");
  assert.equal(readEnv({ ...base, GITHUB_API_URL: "http://localhost:9000" }).githubApiUrl, "http://localhost:9000");
});

test("틀린 숫자는 거부한다", () => {
  bad({ ...base, PORT: "0" }, /^Error: invalid PORT: 0$/);
  bad({ ...base, REVIEW_TIMEOUT_SEC: "3601" }, /invalid REVIEW_TIMEOUT_SEC: 3601/);
  bad({ ...base, MAX_PARALLEL_REVIEWS: "x" }, /invalid MAX_PARALLEL_REVIEWS: x/);
  assert.equal(readEnv({ ...base, PORT: "9000" }).port, 9000);
});
