import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { addProfile, mkEnv } from "./env.ts";

const I = (github: string, repo = "app", profile = "rev", comments = "summary") => ({ github, repo, profile, comments });
const R = (name: string) => ({ name, url: `https://git.example.com/${name}.git`, branch: "main" });

test("review-repos: 파일이 없으면 빈 목록, PUT은 파일을 쓰고 GET과 같은 답, 관리자만", async () => {
  const e = await mkEnv();
  addProfile(e, "rev", { codeRepos: ["app"], codePullRequests: true });
  assert.equal((await e.call("PUT", "/v1/admin/code-repos", e.k.admin, { repos: [R("app")] })).status, 200);
  const g = await e.call("GET", "/v1/admin/review-repos", e.k.admin);
  assert.equal(g.status, 200);
  assert.deepEqual(g.json, { file: e.p.reviewReposFile, items: [], error: null, warnings: [] });
  const items = [I("Team/App"), { github: "team/other", repo: "app", profile: "rev" }];
  const put = await e.call("PUT", "/v1/admin/review-repos", e.k.admin, { items });
  assert.equal(put.status, 200);
  const want = [I("Team/App"), I("team/other")]; // comments defaults to summary
  assert.deepEqual(put.json, { ...g.json, items: want });
  assert.deepEqual(JSON.parse(readFileSync(e.p.reviewReposFile, "utf8")), want);
  assert.deepEqual((await e.call("GET", "/v1/admin/review-repos", e.k.admin)).json.items, want);
  assert.equal((await e.call("GET", "/v1/admin/review-repos", e.k.alice)).status, 403);
  assert.equal((await e.call("PUT", "/v1/admin/review-repos", e.k.alice, { items })).status, 403);
});

test("review-repos: 경고 네 가지를 순서대로 하나씩, 경고가 있어도 저장한다", async () => {
  const e = await mkEnv();
  addProfile(e, "rev", { codeRepos: ["app", "gone"], codePullRequests: true });
  addProfile(e, "nopr", { codeRepos: ["app"] });
  addProfile(e, "broken", { agent: "x" }); // fails to load: its checks are skipped, it is not "not found"
  assert.equal((await e.call("PUT", "/v1/admin/code-repos", e.k.admin, { repos: [R("app")] })).status, 200);
  const items = [I("t/ok"), I("t/missing", "app", "nobody"), I("t/repo", "lib"), I("t/pr", "app", "nopr"), I("t/unreg", "gone"), I("t/broken", "app", "broken"), I("t/both", "lib", "nopr")];
  const put = await e.call("PUT", "/v1/admin/review-repos", e.k.admin, { items });
  assert.equal(put.status, 200);
  assert.equal(JSON.parse(readFileSync(e.p.reviewReposFile, "utf8")).length, 7);
  assert.deepEqual(put.json.warnings, [
    { github: "t/missing", why: "profile not found" },
    { github: "t/repo", why: "profile does not read this repository" },
    { github: "t/pr", why: "profile does not read pull requests" },
    { github: "t/unreg", why: "repository is not registered" },
    { github: "t/both", why: "profile does not read this repository" },
  ]);
});

test("review-repos: 관문에 CODE_REPOS_FILE이 있으면 등록 여부는 보지 않고, 코드 저장소 등록부가 깨져 있어도 그 검사만 건너뛴다", async () => {
  const e = await mkEnv();
  const own = path.join(e.root, "repos.json");
  writeFileSync(own, "[]");
  const f = await mkEnv({ gw: { codeReposFile: own } });
  addProfile(f, "rev", { codeRepos: ["app"], codePullRequests: true });
  assert.deepEqual((await f.call("PUT", "/v1/admin/review-repos", f.k.admin, { items: [I("t/a")] })).json.warnings, []);
  addProfile(e, "rev", { codeRepos: ["app"], codePullRequests: true });
  mkdirSync(path.dirname(e.p.codeReposFile), { recursive: true });
  writeFileSync(e.p.codeReposFile, "{not json");
  assert.deepEqual((await e.call("PUT", "/v1/admin/review-repos", e.k.admin, { items: [I("t/a")] })).json.warnings, []);
});

test("review-repos: 검사에 걸리면 422, 파일은 그대로", async () => {
  const e = await mkEnv();
  assert.equal((await e.call("PUT", "/v1/admin/review-repos", e.k.admin, { items: [I("t/ok")] })).status, 200);
  const before = readFileSync(e.p.reviewReposFile, "utf8");
  const cases: [unknown[], string][] = [
    [[I("no-slash")], "review-repos.json: item 0: github must be owner/repository"],
    [[I("t/a"), I("t/b", "../x")], "review-repos.json: item 1: invalid repo name"],
    [[I("t/a", "app", "a b")], "review-repos.json: item 0: invalid profile name"],
    [[I("t/a", "app", "rev", "all")], 'review-repos.json: item 0: comments must be "summary" or "inline"'],
    [[I("T/A"), I("t/a")], 'review-repos.json: duplicate github "t/a"'],
    [[{ github: "t/a", profile: "rev" }], "review-repos.json: item 0: repo must be a string"],
  ];
  for (const [items, msg] of cases) {
    const r = await e.call("PUT", "/v1/admin/review-repos", e.k.admin, { items });
    assert.equal(r.status, 422, JSON.stringify(items));
    assert.match(r.json.error, new RegExp(`^${msg.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}`));
  }
  assert.equal(readFileSync(e.p.reviewReposFile, "utf8"), before);
});

test("review-repos: 개수와 칸 길이는 본문 검사에서 400, 200개는 받는다", async () => {
  const e = await mkEnv();
  for (const items of [Array.from({ length: 201 }, (_, i) => I(`t/r${i}`)), [I(`t/${"a".repeat(199)}`)], [I("t/a", "a".repeat(65))], [I("t/a", "app", "a".repeat(65))], [I("t/a", "app", "rev", "s".repeat(17))], [1]]) {
    assert.equal((await e.call("PUT", "/v1/admin/review-repos", e.k.admin, { items })).status, 400, JSON.stringify(items).slice(0, 80));
  }
  assert.equal((await e.call("PUT", "/v1/admin/review-repos", e.k.admin, { items: Array.from({ length: 200 }, (_, i) => I(`t/r${i}`)) })).status, 200);
});

test("review-repos: 등록부가 깨져 있으면 빈 목록과 error(경로 없음), 손으로 201개를 적어도 error", async () => {
  const e = await mkEnv();
  mkdirSync(path.dirname(e.p.reviewReposFile), { recursive: true });
  writeFileSync(e.p.reviewReposFile, "[1]");
  const g = (await e.call("GET", "/v1/admin/review-repos", e.k.admin)).json;
  assert.deepEqual([g.items, g.error, g.warnings], [[], "review-repos.json: item 0 must be an object", []]);
  writeFileSync(e.p.reviewReposFile, JSON.stringify(Array.from({ length: 201 }, (_, i) => I(`t/r${i}`))));
  assert.equal((await e.call("GET", "/v1/admin/review-repos", e.k.admin)).json.error, "review-repos.json: at most 200 items");
  assert.equal((await e.call("PUT", "/v1/admin/review-repos", e.k.admin, { items: [I("t/a")] })).json.error, null);
});

test("review-repos: 감사 기록에는 github 이름 목록만", async () => {
  const e = await mkEnv();
  assert.equal((await e.call("PUT", "/v1/admin/review-repos", e.k.admin, { items: [I("t/one"), I("t/two", "app", "secret-profile")] })).status, 200);
  assert.equal((await e.call("PUT", "/v1/admin/review-repos", e.k.admin, { items: [I("bad")] })).status, 422);
  const lines = (await e.auditLines()).filter((l: any) => l.route === "/v1/admin/review-repos");
  assert.deepEqual(lines.map((l: any) => [l.event, l.method, l.status, l.target]), [["admin", "PUT", 200, "t/one,t/two"], ["admin", "PUT", 422, undefined]]);
  assert.ok(!JSON.stringify(lines).includes("secret-profile"));
});

test("review-repos: 등록부 폴더에 쓸 수 없으면 500 review repository registry is not writable(경로 없음)", async () => {
  const e = await mkEnv();
  mkdirSync(path.dirname(path.dirname(e.p.reviewReposFile)), { recursive: true });
  writeFileSync(path.dirname(e.p.reviewReposFile), "not a folder");
  const r = await e.call("PUT", "/v1/admin/review-repos", e.k.admin, { items: [I("t/a")] });
  assert.equal(r.status, 500);
  assert.equal(r.json.error, "review repository registry is not writable");
  assert.ok(!r.text.includes(e.root));
});

test("review-repos: owner나 저장소가 .이나 ..이면 422, 등록부가 1 MiB를 넘으면 GET은 error", async () => {
  const e = await mkEnv();
  for (const g of ["../x", "t/.", "./x"]) {
    const r = await e.call("PUT", "/v1/admin/review-repos", e.k.admin, { items: [I(g)] });
    assert.deepEqual([r.status, r.json.error], [422, "review-repos.json: item 0: github must be owner/repository"], g);
  }
  mkdirSync(path.dirname(e.p.reviewReposFile), { recursive: true });
  writeFileSync(e.p.reviewReposFile, "[" + " ".repeat(1 << 20) + "]");
  const g = (await e.call("GET", "/v1/admin/review-repos", e.k.admin)).json;
  assert.deepEqual([g.items, g.error], [[], "review-repos.json: file is larger than 1 MiB"]);
});

test("review-repos: 에이전트 서버가 빼는 코드 저장소 항목은 등록되지 않은 것으로 본다", async () => {
  const e = await mkEnv();
  addProfile(e, "rev", { codeRepos: ["app", "tok"], codePullRequests: true });
  mkdirSync(path.dirname(e.p.codeReposFile), { recursive: true });
  writeFileSync(e.p.codeReposFile, JSON.stringify([R("app"), { name: "tok", url: "https://u:p@h/x.git", branch: "main" }]));
  const put = await e.call("PUT", "/v1/admin/review-repos", e.k.admin, { items: [I("t/a"), I("t/b", "tok")] });
  assert.deepEqual(put.json.warnings, [{ github: "t/b", why: "repository is not registered" }]);
});
